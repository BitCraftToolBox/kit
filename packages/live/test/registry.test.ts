import {createMemoryTokenStore, createRegistry, feedListener, keyedFeed, type ServerDescriptor} from "@bctb/live";
import {fakeBuilder, type FakeConnection, FakeTable, fakeTableRef} from "@bctb/live/testing";
import assert from "node:assert/strict";
import {test} from "node:test";

type Row = {id: number; v: string};
const thing = fakeTableRef("thing");
const other = fakeTableRef("other");

function harness(graceMs = 30) {
    const dials: FakeConnection[] = [];
    const tokens = createMemoryTokenStore();
    const server: ServerDescriptor = {
        uri: "ws://host",
        module: "mod",
        tokenNamespace: "ns",
        builder: fakeBuilder(dials, () => ({thing: new FakeTable<Row>(r => r.id), other: new FakeTable<Row>(r => r.id)})),
        tables: {thing, other},
        backoff: {minDelayMs: 1, maxDelayMs: 1},
    };
    const registry = createRegistry({tokens, graceMs});
    return {registry, server, dials, tokens, live: registry.get(server)};
}

const spec = (key: string, ...tables: string[]) => ({key, tables: tables.map(table => ({table, query: `SELECT * FROM ${table}`}))});
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test("one subscription per resource key, shared by requesters", async () => {
    const {live, dials} = harness();
    const a = live.request(spec("r", "thing"));
    const b = live.request(spec("r", "thing"));
    assert.equal(dials.length, 1);
    dials[0]!.connect();
    assert.equal(dials[0]!.subscriptions.length, 1);
    assert.equal(live.status(), "syncing");
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!, {thing: [{id: 1, v: "a"}]});
    assert.ok(a.ready() && b.ready());
    assert.equal(live.status(), "live");
    assert.deepEqual([...live.rows(thing)], [{id: 1, v: "a"}]);
    a.release();
    b.release();
});

test("the token is stored under <namespace>:<uri>/<module>/auth_token", () => {
    const {live, dials, tokens} = harness();
    live.request(spec("r", "thing"));
    dials[0]!.connect("secret");
    assert.equal(tokens.read("ns:ws://host/mod/auth_token"), "secret");
});

test("listen: reset at apply without the SubscribeApplied duplicates, then one batch per delivery", async () => {
    const {live, dials} = harness();
    const rows = new Map<number, Row>();
    let changes = 0;
    let resets = 0;
    const feed = keyedFeed<Row>(r => r.id, r => rows.set(r.id, r), r => rows.delete(r.id), () => {
        resets += 1;
        rows.clear();
    });
    live.listen(thing, feedListener(feed, () => changes++));
    let onChange = 0;
    live.request(spec("r", "thing"), {onChange: () => onChange++});
    const conn = dials[0]!;
    conn.connect();
    conn.applySubscription(conn.subscriptions[0]!, {thing: [{id: 1, v: "a"}, {id: 2, v: "b"}]});
    assert.equal(resets, 1);
    assert.equal(rows.size, 2);
    assert.equal(onChange, 1);
    await tick();
    assert.equal(changes, 1, "the applied rows must not arrive again as a batch");

    conn.transaction("thing", [{id: 3, v: "c"}, {id: 1, v: "a2"}], [{id: 1, v: "a"}, {id: 2, v: "b"}]);
    await tick();
    assert.equal(changes, 2);
    assert.equal(onChange, 2);
    assert.deepEqual([...rows.values()].sort((x, y) => x.id - y.id), [{id: 1, v: "a2"}, {id: 3, v: "c"}]);
});

test("onChange only for resources covering the changed table", async () => {
    const {live, dials} = harness();
    let thingChanges = 0;
    let otherChanges = 0;
    live.request(spec("t", "thing"), {onChange: () => thingChanges++});
    live.request(spec("o", "other"), {onChange: () => otherChanges++});
    const conn = dials[0]!;
    conn.connect();
    for (const sub of conn.subscriptions) conn.applySubscription(sub);
    conn.transaction("other", [{id: 1, v: "x"}]);
    await tick();
    assert.equal(thingChanges, 1);
    assert.equal(otherChanges, 2);
});

test("a requester joining an applied resource gets one nudge", async () => {
    const {live, dials} = harness();
    live.request(spec("r", "thing"));
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!);
    let nudges = 0;
    live.request(spec("r", "thing"), {onChange: () => nudges++});
    await tick();
    assert.equal(nudges, 1);
});

test("release keeps the subscription for the grace period; a re-request inside it reuses it", async () => {
    const {live, dials} = harness(20);
    let disposed = 0;
    const a = live.request(spec("r", "thing"), {onDispose: () => disposed++});
    const conn = dials[0]!;
    conn.connect();
    conn.applySubscription(conn.subscriptions[0]!);
    a.release();
    await tick(5);
    const b = live.request(spec("r", "thing"));
    assert.ok(b.ready());
    assert.equal(conn.subscriptions.length, 1);
    b.release();
    await tick(40);
    assert.equal(disposed, 1);
    assert.ok(conn.subscriptions[0]!.ended);
});

test("dispose unsubscribes at once; the connection closes after its own grace", async () => {
    const {live, dials, registry} = harness(10);
    const a = live.request(spec("r", "thing"));
    const conn = dials[0]!;
    conn.connect();
    a.dispose();
    a.dispose();
    assert.ok(conn.subscriptions[0]!.ended);
    assert.equal(registry.snapshot()[0]!.resources.length, 0);
    await tick(30);
    assert.ok(conn.disconnected);
    assert.equal(registry.snapshot().length, 0);
});

test("a hold keeps the connection without dialing", async () => {
    const {live, dials} = harness(5);
    const release = live.hold();
    assert.equal(dials.length, 0);
    assert.equal(live.status(), "closed");
    const r = live.request(spec("r", "thing"));
    r.release();
    await tick(20);
    assert.equal(dials[0]!.disconnected, false);
    release();
    await tick(20);
    assert.ok(dials[0]!.disconnected);
});

test("a supervisor redial resubscribes held resources and resets listeners", async () => {
    const {live, dials} = harness();
    let resets = 0;
    live.listen(thing, {reset: () => resets++, batch: () => {}});
    const r = live.request(spec("r", "thing"));
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!);
    dials[0]!.onDisconnect({}, new Error("gone"));
    assert.equal(r.ready(), false);
    assert.equal(live.status(), "error");
    await tick(20);
    assert.equal(dials.length, 2);
    dials[1]!.connect();
    assert.equal(dials[1]!.subscriptions.length, 1);
    dials[1]!.applySubscription(dials[1]!.subscriptions[0]!);
    assert.ok(r.ready());
    assert.equal(resets, 2);
});

test("sdk reconnect: same connection, resources go not-ready until the replay applies", async () => {
    const h = harness();
    const server = {...h.server, module: "mod2", reconnect: "sdk" as const};
    const live = h.registry.get(server);
    let resets = 0;
    live.listen(thing, {reset: () => resets++, batch: () => {}});
    const r = live.request(spec("r", "thing"));
    const conn = h.dials[0]!;
    assert.ok(conn.automaticReconnect);
    conn.connect();
    conn.applySubscription(conn.subscriptions[0]!);
    conn.onDisconnect({}, new Error("drop"), 1, 1000);
    assert.equal(live.status(), "error");
    conn.onAutomaticReconnect!(conn, {toHexString: () => "c0ffee"}, "t2");
    assert.equal(live.status(), "syncing");
    assert.equal(r.ready(), false);
    conn.applySubscription(conn.subscriptions[0]!);
    assert.equal(live.status(), "live");
    assert.equal(resets, 2);
    assert.equal(h.dials.length, 1);
});

test("dropTokenOnConnectError forgets a token whose first dial fails", async () => {
    const h = harness();
    const server = {...h.server, module: "mod3", dropTokenOnConnectError: true};
    const live = h.registry.get(server);
    live.primeToken("stale");
    live.request(spec("r", "thing"));
    assert.equal(h.dials[0]!.token, "stale");
    h.dials[0]!.onConnectError({}, new Error("401"));
    await tick(20);
    assert.equal(h.dials[1]!.token, undefined);
});

test("two messages in one task arrive as two batches, in order", async () => {
    const {live, dials} = harness();
    const batches: {inserts: number; deletes: number}[] = [];
    live.listen(thing, {reset() {}, batch: b => batches.push({inserts: b.inserts.length, deletes: b.deletes.length})});
    live.request(spec("r", "thing"));
    const conn = dials[0]!;
    conn.connect();
    conn.applySubscription(conn.subscriptions[0]!);
    conn.transaction("thing", [{id: 1, v: "a"}]);
    conn.transaction("thing", [], [{id: 1, v: "a"}]);
    await tick();
    assert.deepEqual(batches, [{inserts: 1, deletes: 0}, {inserts: 0, deletes: 1}]);
});

test("unsubscribing one of two overlapping resources removes only its own rows", async () => {
    const {live, dials} = harness();
    const deleted: number[] = [];
    live.listen(thing, {reset() {}, batch: b => deleted.push(...(b.deletes as Row[]).map(r => r.id))});
    live.request(spec("a", "thing"));
    const b = live.request(spec("b", "thing"));
    const conn = dials[0]!;
    conn.connect();
    conn.applySubscription(conn.subscriptions[0]!, {thing: [{id: 1, v: "a"}, {id: 2, v: "b"}]});
    conn.applySubscription(conn.subscriptions[1]!, {thing: [{id: 2, v: "b"}, {id: 3, v: "c"}]});
    b.dispose();
    await tick();
    assert.deepEqual(deleted, [3]);
    assert.deepEqual([...live.rows(thing)].map(r => (r as Row).id).sort(), [1, 2]);
});

test("rows stay readable while the socket is down, and close() empties them", async () => {
    const {live, dials} = harness();
    live.request(spec("r", "thing"));
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!, {thing: [{id: 1, v: "a"}]});
    dials[0]!.onDisconnect({}, new Error("gone"));
    assert.equal(live.conn(), null);
    assert.equal(live.count(thing), 1);
    let resets = 0;
    live.listen(thing, {reset: rows => (resets++, assert.equal([...rows].length, 1)), batch() {}});
    assert.equal(resets, 1);
    live.close();
    assert.equal(live.count(thing), 0);
});

test("every requester's onDispose runs when the resource is dropped, released or not", async () => {
    const {live, dials} = harness(10);
    const disposed: string[] = [];
    const a = live.request(spec("r", "thing"), {onDispose: () => disposed.push("a")});
    const b = live.request(spec("r", "thing"), {onDispose: () => disposed.push("b")});
    dials[0]!.connect();
    dials[0]!.applySubscription(dials[0]!.subscriptions[0]!);
    a.release();
    assert.equal(a.ready(), false, "a released request is no longer ready");
    assert.equal(b.ready(), true);
    b.release();
    await tick(30);
    assert.deepEqual(disposed, ["a", "b"]);
});

test("a connection closed after its grace is the same object when claimed again", async () => {
    const {registry, server, live, dials} = harness(5);
    let changes = 0;
    live.onChange(() => changes++);
    live.request(spec("r", "thing")).release();
    await tick(20);
    assert.ok(dials[0]!.disconnected);
    assert.equal(registry.snapshot().length, 0, "an idle, closed connection is left out of the snapshot");
    assert.equal(registry.get(server), live);
    const before = changes;
    live.request(spec("r", "thing"));
    assert.equal(dials.length, 2);
    dials[1]!.connect();
    assert.ok(changes > before, "watchers of the first object still hear the redial");
    assert.equal(registry.snapshot().length, 1);
});
