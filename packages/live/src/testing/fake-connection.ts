/**
 * An in-memory stand-in for a generated `DbConnection` and its builder, for tests of code built on
 * the registry. It keeps the SDK's ordering: a subscription's `onApplied` runs with the cache
 * already updated and before that subscription's row callbacks, which carry `SubscribeApplied`.
 * Unsubscribing removes the rows no other active subscription covers, with `UnsubscribeApplied`
 * delete callbacks, a microtask later and only while connected.
 */
import type {DbConnectionBuilder} from "spacetimedb";

import type {AnyDbConnection} from "../supervisor.ts";
import type {AnyTableRef} from "../tables.ts";

type Ctx = {event: {tag: string; id: string}};

let nextEvent = 0;
type RowCb = (ctx: Ctx, ...rows: any[]) => void;

/** A table reference with only the names, for tests that never encode rows. */
export function fakeTableRef(name: string): AnyTableRef {
    return {sourceName: name, accessorName: name, columns: {}, rowType: {elements: []}};
}

/** Stands in for an `Identity`: only `toHexString` is used. */
export const fakeIdentity = {toHexString: () => "c0ffee".padStart(64, "0")};

export class FakeTable<T = any> {
    rows = new Map<unknown, T>();
    cbs = {insert: new Set<RowCb>(), delete: new Set<RowCb>(), update: new Set<RowCb>()};
    constructor(readonly key: (row: T) => unknown) {}
    onInsert(cb: RowCb) { this.cbs.insert.add(cb); }
    onDelete(cb: RowCb) { this.cbs.delete.add(cb); }
    onUpdate(cb: RowCb) { this.cbs.update.add(cb); }
    removeOnInsert(cb: RowCb) { this.cbs.insert.delete(cb); }
    removeOnDelete(cb: RowCb) { this.cbs.delete.delete(cb); }
    removeOnUpdate(cb: RowCb) { this.cbs.update.delete(cb); }
    iter() { return this.rows.values(); }
    count() { return BigInt(this.rows.size); }
    /** Applies changes to the cache and returns the callbacks to fire, as the SDK does. */
    apply(tag: string, inserts: T[], deletes: T[] = []): (() => void)[] {
        const ctx = {event: {tag, id: String(nextEvent++)}};
        const calls: (() => void)[] = [];
        const deleted = new Map(deletes.map(r => [this.key(r), r]));
        for (const row of inserts) {
            const k = this.key(row);
            const before = deleted.get(k);
            this.rows.set(k, row);
            if (before !== undefined) {
                deleted.delete(k);
                for (const cb of this.cbs.update) calls.push(() => cb(ctx, before, row));
            } else {
                for (const cb of this.cbs.insert) calls.push(() => cb(ctx, row));
            }
        }
        for (const [k, row] of deleted) {
            this.rows.delete(k);
            for (const cb of this.cbs.delete) calls.push(() => cb(ctx, row));
        }
        return calls;
    }
}

export interface FakeSubscription {
    queries: unknown[];
    /** The rows `applySubscription` brought in, by table. */
    rows: Record<string, unknown[]>;
    applied?: () => void;
    error?: (ctx: {event?: unknown}) => void;
    ended: boolean;
}

export class FakeConnection {
    uri?: string;
    database?: string;
    token?: string;
    disconnected = false;
    subscriptions: FakeSubscription[] = [];
    onConnect!: (conn: FakeConnection, identity: {toHexString(): string}, token: string) => void;
    onDisconnect!: (ctx: unknown, error?: Error, attempt?: number, delayMs?: number) => void;
    onConnectError!: (ctx: unknown, error: Error, attempt?: number, delayMs?: number) => void;
    onAutomaticReconnect?: (conn: FakeConnection, identity: {toHexString(): string}, token: string) => void;
    automaticReconnect = false;

    constructor(readonly db: Record<string, FakeTable>) {}

    disconnect() {
        this.disconnected = true;
    }

    subscriptionBuilder() {
        const sub: FakeSubscription = {queries: [], rows: {}, ended: false};
        const b = {
            onApplied: (cb: () => void) => ((sub.applied = cb), b),
            onError: (cb: (ctx: {event?: unknown}) => void) => ((sub.error = cb), b),
            subscribe: (queries: unknown[]) => {
                sub.queries = queries;
                this.subscriptions.push(sub);
                return {
                    isEnded: () => sub.ended,
                    unsubscribe: () => {
                        if (sub.ended) throw new Error("already ended");
                        sub.ended = true;
                        // The server's `UnsubscribeApplied` arrives later, and never on a closed socket.
                        queueMicrotask(() => {
                            if (!this.disconnected) this.#dropRows(sub);
                        });
                    },
                };
            },
        };
        return b;
    }

    /** Server applies `sub`: rows go into the cache, then `onApplied`, then the row callbacks. */
    applySubscription(sub: FakeSubscription, rows: Record<string, unknown[]> = {}) {
        sub.rows = rows;
        const calls = Object.entries(rows).flatMap(([table, r]) => this.db[table]!.apply("SubscribeApplied", r));
        sub.applied?.();
        for (const c of calls) c();
    }

    /** A transaction: cache updated, then row callbacks. */
    transaction(table: string, inserts: unknown[], deletes: unknown[] = []) {
        for (const c of this.db[table]!.apply("Transaction", inserts, deletes)) c();
    }

    #dropRows(sub: FakeSubscription) {
        const calls: (() => void)[] = [];
        for (const [table, rows] of Object.entries(sub.rows)) {
            const t = this.db[table]!;
            const kept = new Set(this.subscriptions
                .filter(other => other !== sub && !other.ended)
                .flatMap(other => (other.rows[table] ?? []).map(r => t.key(r))));
            const gone = rows.filter(r => !kept.has(t.key(r)));
            calls.push(...t.apply("UnsubscribeApplied", [], gone));
        }
        for (const c of calls) c();
    }

    connect(token = "token") {
        this.onConnect(this, fakeIdentity, token);
    }
}

/** A builder factory that records every connection it builds into `dials`. */
export function fakeBuilder(
    dials: FakeConnection[],
    tables: () => Record<string, FakeTable>,
): () => DbConnectionBuilder<AnyDbConnection> {
    return () => {
        const conn = new FakeConnection(tables());
        const b = {
            withUri: (u: string) => ((conn.uri = u), b),
            withDatabaseName: (d: string) => ((conn.database = d), b),
            withToken: (t?: string) => ((conn.token = t), b),
            onConnect: (cb: FakeConnection["onConnect"]) => ((conn.onConnect = cb), b),
            onDisconnect: (cb: FakeConnection["onDisconnect"]) => ((conn.onDisconnect = cb), b),
            onConnectError: (cb: FakeConnection["onConnectError"]) => ((conn.onConnectError = cb), b),
            withAutomaticReconnect: () => ((conn.automaticReconnect = true), b),
            onAutomaticReconnect: (cb: FakeConnection["onAutomaticReconnect"]) => ((conn.onAutomaticReconnect = cb), b),
            build: () => {
                dials.push(conn);
                return conn;
            },
        };
        return b as unknown as DbConnectionBuilder<AnyDbConnection>;
    };
}
