import {createMemoryTokenStore, createRegistry, type ServerDescriptor, wholeTable} from "@bctb/live";
import {createRemoteRegistry} from "@bctb/live/remote";
import {fakeBuilder, type FakeConnection, FakeTable} from "@bctb/live/testing";
import {createConnectionHost} from "@bctb/live/worker";
import {tables} from "@bctb/prism-bindings";
import assert from "node:assert/strict";
import {after, test} from "node:test";

type Region = {id: number; name: string; minChunkX: number; minChunkZ: number; widthChunks: number; heightChunks: number; initialized: boolean; allowPlayers: boolean; allowPlayerSpawns: boolean};
const region = (id: number, name: string): Region => ({id, name, minChunkX: 0, minChunkZ: 0, widthChunks: 1, heightChunks: 1, initialized: true, allowPlayers: true, allowPlayerSpawns: true});
const ports: MessagePort[] = [];
after(() => {
    for (const port of ports) port.close();
});

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function setup(hostOptions: {tabTimeoutMs?: number} = {}) {
    const dials: FakeConnection[] = [];
    const server: ServerDescriptor = {
        uri: "ws://relay",
        module: "prism",
        tokenNamespace: "prism",
        builder: fakeBuilder(dials, () => ({region: new FakeTable<Region>(r => r.id)})),
        tables,
    };
    const host = createConnectionHost({servers: [server], graceMs: 20, ...hostOptions});
    const tab = () => {
        const channel = new MessageChannel();
        ports.push(channel.port1, channel.port2);
        host.connect(channel.port1);
        const tokens = createMemoryTokenStore();
        const registry = createRemoteRegistry({port: channel.port2, shared: [server], local: createRegistry({tokens}), tokens});
        return {registry, tokens, channel};
    };
    return {dials, server, tab, host};
}

test("two tabs share one connection and one subscription; rows arrive decoded", async () => {
    const {dials, server, tab} = setup();
    const a = tab();
    const b = tab();
    const liveA = a.registry.get(server);
    const liveB = b.registry.get(server);
    let changesA = 0;
    const spec = {key: "regions", tables: [wholeTable(tables.region)]};
    const reqA = liveA.request(spec, {onChange: () => changesA++});
    const reqB = liveB.request(spec);
    await tick();
    assert.equal(dials.length, 1);
    const conn = dials[0]!;
    conn.connect("tok");
    assert.equal(conn.subscriptions.length, 1);
    assert.equal(conn.subscriptions[0]!.queries[0], 'SELECT * FROM "region"');
    conn.applySubscription(conn.subscriptions[0]!, {region: [region(1, "One")]});
    await tick();
    assert.ok(reqA.ready() && reqB.ready());
    assert.equal(liveA.status(), "live");
    assert.equal(liveA.identity()?.toHexString().length, 64);
    assert.deepEqual([...liveB.rows(tables.region)].map(r => r.name), ["One"]);
    assert.equal(changesA, 1);
    assert.equal(a.tokens.read("prism:ws://relay/prism/auth_token"), "tok");

    conn.transaction("region", [region(1, "Uno"), region(2, "Two")], [region(1, "One")]);
    await tick();
    assert.deepEqual([...liveA.rows(tables.region)].map(r => r.name).sort(), ["Two", "Uno"]);
    assert.equal(liveA.count(tables.region), 2);
    assert.equal(changesA, 2);
    a.registry.dispose();
    b.registry.dispose();
});

test("a tab that says goodbye releases its claims", async () => {
    const {dials, server, tab, host} = setup();
    const a = tab();
    a.registry.get(server).request({key: "regions", tables: [wholeTable(tables.region)]});
    await tick();
    dials[0]!.connect();
    assert.equal(host.registry.snapshot()[0]!.requests, 1);
    a.registry.dispose();
    await tick();
    assert.equal(host.registry.snapshot()[0]?.requests ?? 0, 0);
    await tick(60);
    assert.ok(dials[0]!.disconnected);
});

test("listen gets a reset with the current rows", async () => {
    const {dials, server, tab} = setup();
    const a = tab();
    const live = a.registry.get(server);
    live.request({key: "regions", tables: [wholeTable(tables.region)]});
    await tick();
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!, {region: [region(3, "Three")]});
    await tick();
    const seen: string[][] = [];
    live.listen(tables.region, {reset: rows => seen.push([...rows].map(r => r.name)), batch() {}});
    assert.deepEqual(seen, [["Three"]]);
    a.registry.dispose();
});

test("tabs keep hearing status after the host closes an idle connection and opens it again", async () => {
    const {dials, server, tab} = setup();
    const a = tab();
    const live = a.registry.get(server);
    const spec = {key: "regions", tables: [wholeTable(tables.region)]};
    live.request(spec).release();
    await tick();
    dials[0]!.connect();
    await tick(60);
    assert.ok(dials[0]!.disconnected);
    live.request(spec);
    await tick();
    dials[1]!.connect();
    dials[1]!.applySubscription(dials[1]!.subscriptions[0]!, {region: [region(1, "One")]});
    await tick();
    assert.equal(live.status(), "live");
    a.registry.dispose();
});

test("a tab that went silent gets its claims back on its next message", async () => {
    const {dials, server, tab, host} = setup({tabTimeoutMs: 30});
    const a = tab();
    const live = a.registry.get(server);
    const request = live.request({key: "regions", tables: [wholeTable(tables.region)]});
    await tick();
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!, {region: [region(1, "One")]});
    await tick();
    assert.ok(request.ready());
    // The tab's 10 s ping never comes within the 30 ms timeout.
    await tick(80);
    assert.equal(host.registry.snapshot()[0]?.requests ?? 0, 0);
    const release = live.hold();
    await tick();
    assert.equal(host.registry.snapshot()[0]!.requests, 2, "the re-sent request plus the new hold");
    assert.ok(request.ready());
    assert.deepEqual([...live.rows(tables.region)].map(r => r.name), ["One"]);
    release();
    a.registry.dispose();
});

test("each tab hears onDispose for its own requests", async () => {
    const {dials, server, tab} = setup();
    const a = tab();
    const b = tab();
    const spec = {key: "regions", tables: [wholeTable(tables.region)]};
    const disposed: string[] = [];
    const reqA = a.registry.get(server).request(spec, {onDispose: () => disposed.push("a")});
    const reqB = b.registry.get(server).request(spec, {onDispose: () => disposed.push("b")});
    await tick();
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!);
    reqA.release();
    reqB.release();
    await tick(60);
    assert.deepEqual(disposed.sort(), ["a", "b"]);
    a.registry.dispose();
    b.registry.dispose();
});

test("without a hello from the host, connections move to the local registry with their claims", async () => {
    const channel = new MessageChannel();
    ports.push(channel.port1, channel.port2);
    const dials: FakeConnection[] = [];
    const server: ServerDescriptor = {
        uri: "ws://relay",
        module: "prism",
        tokenNamespace: "prism",
        builder: fakeBuilder(dials, () => ({region: new FakeTable<Region>(r => r.id)})),
        tables,
    };
    const tokens = createMemoryTokenStore();
    const registry = createRemoteRegistry({port: channel.port2, shared: [server], local: createRegistry({tokens}), tokens, helloTimeoutMs: 20});
    const live = registry.get(server);
    let changes = 0;
    const request = live.request({key: "regions", tables: [wholeTable(tables.region)]}, {onChange: () => changes++});
    assert.equal(dials.length, 0);
    await tick(40);
    assert.equal(dials.length, 1, "the local registry dialed");
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!, {region: [region(1, "One")]});
    await tick();
    assert.ok(request.ready());
    assert.equal(live.status(), "live");
    assert.equal(changes, 1);
    assert.deepEqual([...live.rows(tables.region)].map(r => r.name), ["One"]);
    assert.ok(live.conn(), "a local connection can call reducers");
    registry.dispose();
});
