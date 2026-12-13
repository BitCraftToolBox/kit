import {test} from "node:test";
import assert from "node:assert/strict";
import type {DbConnectionBuilder} from "spacetimedb";
import {type AnyDbConnection, type ConnectionSpec, createMemoryTokenStore, createSupervisedConnection, type Logger} from "@bctb/live";

const silent: Logger = {debug() {}, info() {}, warn() {}, error() {}, child: () => silent};
const identity = {toHexString: () => "c0ffee"};

/** What one dial registered on the builder, plus the connection `build()` returned. */
class FakeConn {
    uri?: string;
    database?: string;
    token?: string;
    disconnected = false;
    onConnect!: (conn: FakeConn, identity: {toHexString(): string}, token: string) => void;
    onDisconnect!: (ctx: unknown, error?: Error) => void;
    onConnectError!: (ctx: unknown, error: Error) => void;
    disconnect() {
        this.disconnected = true;
    }
}

/** Stands in for a generated `DbConnection.builder()`; `throws` makes `build()` fail. */
function fakeBuilder(dials: FakeConn[], throws = false): () => DbConnectionBuilder<AnyDbConnection> {
    return () => {
        const conn = new FakeConn();
        const b = {
            withUri: (u: string) => ((conn.uri = u), b),
            withDatabaseName: (d: string) => ((conn.database = d), b),
            withToken: (t?: string) => ((conn.token = t), b),
            onConnect: (cb: FakeConn["onConnect"]) => ((conn.onConnect = cb), b),
            onDisconnect: (cb: FakeConn["onDisconnect"]) => ((conn.onDisconnect = cb), b),
            onConnectError: (cb: FakeConn["onConnectError"]) => ((conn.onConnectError = cb), b),
            build: () => {
                if (throws) throw new Error("bad uri");
                dials.push(conn);
                return conn;
            },
        };
        return b as unknown as DbConnectionBuilder<AnyDbConnection>;
    };
}

function harness(onConnected: ConnectionSpec<AnyDbConnection>["onConnected"] = () => {}) {
    const dials: FakeConn[] = [];
    const tokens = createMemoryTokenStore();
    const sup = createSupervisedConnection({
        label: "test",
        uri: "ws://localhost:3000",
        database: "db",
        builder: fakeBuilder(dials),
        onConnected,
    }, {tokens, log: silent, delayMs: 1, maxDelayMs: 4});
    return {sup, dials, tokens};
}

/** Fires the connect callback as the SDK would. */
const connect = (c: FakeConn, token: string) => c.onConnect(c, identity, token);

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

test("stores the issued token and reuses it on the next dial", async () => {
    const {sup, dials, tokens} = harness();
    sup.start();
    assert.equal(dials[0].uri, "ws://localhost:3000");
    assert.equal(dials[0].database, "db");
    assert.equal(dials[0].token, undefined);
    connect(dials[0], "tok-1");
    assert.equal(tokens.read("test:ws://localhost:3000/db/auth_token"), "tok-1");
    assert.equal(sup.status, "syncing");

    dials[0].onDisconnect({}, new Error("gone"));
    assert.equal(sup.status, "error");
    await tick();
    assert.equal(dials.length, 2);
    assert.equal(dials[1].token, "tok-1");
    sup.stop();
});

test("setLive marks the connection live; teardown runs on stop", () => {
    let tornDown = 0;
    const {sup, dials} = harness((_conn, ctx) => {
        ctx.setLive();
        return () => tornDown++;
    });
    sup.start();
    connect(dials[0], "t");
    assert.equal(sup.status, "live");
    assert.ok(sup.isLive);
    assert.equal(sup.connection, dials[0] as unknown);
    sup.stop();
    assert.equal(tornDown, 1);
    assert.ok(dials[0].disconnected);
    assert.equal(sup.status, "stopped");
    assert.equal(sup.connection, null);
    assert.throws(() => sup.start());
});

test("callbacks from a replaced connection are ignored", async () => {
    const {sup, dials, tokens} = harness();
    sup.start();
    sup.reconnect();
    assert.equal(dials.length, 2);
    connect(dials[0], "stale");
    dials[0].onDisconnect({});
    assert.equal(tokens.read("test:ws://localhost:3000/db/auth_token"), undefined);
    assert.equal(sup.status, "connecting");
    await tick();
    assert.equal(dials.length, 2);
    sup.stop();
});

test("connect error followed by disconnect schedules one retry", async () => {
    const {sup, dials} = harness();
    sup.start();
    dials[0].onConnectError({}, new Error("no such database"));
    dials[0].onDisconnect({});
    await tick();
    assert.equal(dials.length, 2);
    sup.stop();
});

test("a synchronous build failure is retried", async () => {
    const dials: FakeConn[] = [];
    let calls = 0;
    const failOnce = fakeBuilder(dials, true);
    const ok = fakeBuilder(dials);
    const sup = createSupervisedConnection({
        label: "throws",
        uri: "bad",
        database: "db",
        builder: () => (++calls === 1 ? failOnce() : ok()),
        onConnected: () => {},
    }, {tokens: createMemoryTokenStore(), log: silent, delayMs: 1, maxDelayMs: 4});
    sup.start();
    assert.equal(sup.status, "error");
    await tick();
    assert.equal(calls, 2);
    assert.equal(dials.length, 1);
    assert.equal(sup.status, "connecting");
    sup.stop();
});
