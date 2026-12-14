/**
 * The tab side of a shared connection host (`@bctb/live/worker`): a `ConnectionRegistry` whose
 * connections for the shared servers live in a `SharedWorker`. Rows of the tables this tab's
 * resources and listeners cover are mirrored into the tab, so `rows`, `count` and `listen` work as
 * they do in-tab. `conn()` is always `null`: reducer and procedure calls need an in-tab connection,
 * so only share servers the tab only reads from.
 *
 * If the host fails (the worker's `error` event, or no `hello` within `helloTimeoutMs`), every
 * shared connection moves to `local`, carrying its claims and listeners over.
 */
import {Identity} from "spacetimedb";

import type {RowBatch, TableListener} from "../feed.ts";
import type {Logger} from "../log.ts";
import {silentLogger} from "../log.ts";
import {type HostMessage, type PortLike, type TabMessage, toSql} from "../protocol.ts";
import {
    connectionKey,
    type ConnectionRegistry,
    type ConnectionSnapshot,
    type LiveConnection,
    type LiveStatus,
    type RequestOptions,
    type ResourceRequest,
    type ResourceSpec,
    type ServerDescriptor,
} from "../registry.ts";
import type {AnyDbConnection} from "../supervisor.ts";
import {type AnyTableRef, tableIndex, type TableInfo, tableInfo} from "../tables.ts";
import type {TokenStore} from "../token-store.ts";
import {PING_INTERVAL_MS} from "../worker/index.ts";

/** How long a new port may go without the host's `hello` before the tab falls back to `local`. */
export const HELLO_TIMEOUT_MS = 15_000;

export interface RemoteRegistryOptions {
    port: PortLike;
    /** The servers the host serves. Everything else goes to `local`. */
    shared: readonly ServerDescriptor<any>[];
    /** Serves the servers that are not shared, and the shared ones once the host has failed. */
    local: ConnectionRegistry;
    /** The tab's durable token store: tokens go to the host with each claim and come back from it. */
    tokens: TokenStore;
    log?: Logger;
    helloTimeoutMs?: number;
}

export interface RemoteRegistry extends ConnectionRegistry {
    /** Moves every shared connection to `local` for good. Idempotent. */
    fallBack(reason: string): void;
}

/** One table mirrored into the tab: rows by cache key, fed by a host listen (or, after a fallback, a local one). */
interface MirroredTable {
    ref: AnyTableRef;
    info: TableInfo;
    rows: Map<unknown, unknown>;
    /** True once the first reset has arrived. */
    synced: boolean;
    listeners: Set<TableListener<unknown>>;
    users: number;
    listenId: number;
    /** Ends the local listen after a fallback. */
    offLocal: (() => void) | null;
}

function parseIdentity(hex: string): Identity | null {
    try {
        return Identity.fromString(hex);
    } catch {
        return null;
    }
}

export function createRemoteRegistry(options: RemoteRegistryOptions): RemoteRegistry {
    const {port, local, tokens} = options;
    const log = options.log ?? silentLogger;
    const watchers = new Set<() => void>();
    const changed = () => {
        for (const w of [...watchers]) w();
    };

    let nextId = 1;
    let failed = false;
    /** Claim messages still in force, re-sent on `rejoin` and when the page comes back from the back/forward cache. */
    const outstanding = new Map<number, TabMessage>();
    const handlers = new Map<number, (message: HostMessage) => void>();
    const send = (message: TabMessage) => {
        if (!failed) port.postMessage(message);
    };
    const claim = (message: TabMessage & {id: number}) => {
        outstanding.set(message.id, message);
        send(message);
    };
    const resendClaims = () => {
        for (const message of outstanding.values()) send(message);
    };

    const remotes = new Map<string, RemoteConnection>();

    const helloTimer = setTimeout(() => fallBack("the shared worker did not answer"), options.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    (helloTimer as {unref?(): void}).unref?.();

    port.addEventListener("message", event => {
        if (failed) return;
        const message = event.data as HostMessage;
        switch (message.t) {
            case "hello":
                clearTimeout(helloTimer);
                return;
            case "rejoin":
                resendClaims();
                return;
            case "state":
                remotes.get(message.server)?.setState(message.status, message.error, message.identity);
                return;
            case "token":
                if (message.token === null) tokens.clear(message.key);
                else tokens.write(message.key, message.token);
                return;
            default:
                handlers.get(message.id)?.(message);
        }
    });
    port.start?.();

    const ping = setInterval(() => send({t: "ping"}), PING_INTERVAL_MS);
    (ping as {unref?(): void}).unref?.();
    const onPageHide = () => send({t: "bye"});
    const onPageShow = (event: {persisted?: boolean}) => {
        if (event.persisted) resendClaims();
    };
    const pageEvents = globalThis as unknown as {
        addEventListener?(type: string, cb: (event: any) => void): void;
        removeEventListener?(type: string, cb: (event: any) => void): void;
    };
    pageEvents.addEventListener?.("pagehide", onPageHide);
    pageEvents.addEventListener?.("pageshow", onPageShow);

    function stopPort(): void {
        clearTimeout(helloTimer);
        clearInterval(ping);
        pageEvents.removeEventListener?.("pagehide", onPageHide);
        pageEvents.removeEventListener?.("pageshow", onPageShow);
    }

    function fallBack(reason: string): void {
        if (failed) return;
        log.warn("shared connection host failed; connections move to this tab", {reason});
        send({t: "bye"});
        failed = true;
        stopPort();
        port.close?.();
        outstanding.clear();
        handlers.clear();
        for (const remote of remotes.values()) remote.moveToLocal();
        changed();
    }

    interface RemoteConnection extends LiveConnection<any> {
        setState(status: LiveStatus, error: string | null, identity: string | null): void;
        moveToLocal(): void;
        snapshot(): ConnectionSnapshot | null;
    }

    function createRemote(server: ServerDescriptor<any>): RemoteConnection {
        const key = connectionKey(server);
        const refs = tableIndex(server.tables);
        const tokenKey = `${server.tokenNamespace}:${server.uri}/${server.module}/auth_token`;
        const statusWatchers = new Set<() => void>();
        const mirrored = new Map<string, MirroredTable>();
        /** Live requests and holds, with what moving them to `local` needs. */
        const requests = new Map<number, {spec: ResourceSpec; ready: boolean; moveToLocal(): void}>();
        const holds = new Map<number, {moveToLocal(): void}>();
        let status: LiveStatus = "closed";
        let error: string | null = null;
        let identity: Identity | null = null;
        /** The local connection, once the host has failed. */
        let fallback: LiveConnection<any> | null = null;

        const token = () => tokens.read(tokenKey);
        const notify = () => {
            for (const w of [...statusWatchers]) w();
            changed();
        };

        function applyReset(m: MirroredTable, rows: Iterable<{row: unknown; bytes?: Uint8Array}>): void {
            m.rows.clear();
            for (const {row, bytes} of rows) m.rows.set(m.info.keyOf(row, bytes), row);
            m.synced = true;
            const all = [...m.rows.values()];
            for (const l of [...m.listeners]) l.reset(all);
        }

        function applyBatch(m: MirroredTable, batch: {
            inserts: {row: unknown; bytes?: Uint8Array}[];
            deletes: {row: unknown; bytes?: Uint8Array}[];
            before: {row: unknown; bytes?: Uint8Array}[];
            after: {row: unknown; bytes?: Uint8Array}[];
        }): void {
            const {info} = m;
            for (const d of batch.deletes) m.rows.delete(info.keyOf(d.row, d.bytes));
            for (const b of batch.before) m.rows.delete(info.keyOf(b.row, b.bytes));
            for (const a of batch.after) m.rows.set(info.keyOf(a.row, a.bytes), a.row);
            for (const i of batch.inserts) m.rows.set(info.keyOf(i.row, i.bytes), i.row);
            const delivered: RowBatch<unknown> = {
                table: info.sourceName,
                inserts: batch.inserts.map(i => i.row),
                deletes: batch.deletes.map(d => d.row),
                updates: batch.before.map((b, i) => ({before: b.row, after: batch.after[i]!.row})),
            };
            for (const l of [...m.listeners]) l.batch(delivered);
        }

        function listenLocally(m: MirroredTable): void {
            m.offLocal = fallback!.listen(m.ref, {
                reset: rows => applyReset(m, [...rows].map(row => ({row}))),
                batch: b => applyBatch(m, {
                    inserts: b.inserts.map(row => ({row})),
                    deletes: b.deletes.map(row => ({row})),
                    before: b.updates.map(u => ({row: u.before})),
                    after: b.updates.map(u => ({row: u.after})),
                }),
            });
        }

        function mirror(table: string): MirroredTable | null {
            const existing = mirrored.get(table);
            if (existing) {
                existing.users += 1;
                return existing;
            }
            const ref = refs.get(table);
            if (!ref) {
                log.warn("table is not in the server's `tables`", {table, server: key});
                return null;
            }
            const m: MirroredTable = {ref, info: tableInfo(ref), rows: new Map(), synced: false, listeners: new Set(), users: 1, listenId: nextId++, offLocal: null};
            mirrored.set(table, m);
            if (fallback) {
                listenLocally(m);
                return m;
            }
            handlers.set(m.listenId, message => {
                if (message.t === "reset") applyReset(m, m.info.decodeBlock(message.rows));
                else if (message.t === "batch") {
                    applyBatch(m, {
                        inserts: m.info.decodeBlock(message.inserts),
                        deletes: m.info.decodeBlock(message.deletes),
                        before: m.info.decodeBlock(message.before),
                        after: m.info.decodeBlock(message.after),
                    });
                }
            });
            claim({t: "listen", id: m.listenId, server: key, table});
            return m;
        }

        function unmirror(table: string): void {
            const m = mirrored.get(table);
            if (!m || --m.users > 0) return;
            mirrored.delete(table);
            if (m.offLocal) {
                m.offLocal();
                m.offLocal = null;
            } else {
                unclaim(m.listenId);
            }
        }

        function unclaim(id: number, kind: "release" | "dispose" = "release"): void {
            outstanding.delete(id);
            handlers.delete(id);
            send({t: kind, id});
        }

        const remote: RemoteConnection = {
            server,
            key,
            setState(nextStatus, nextError, nextIdentity) {
                if (fallback) return;
                status = nextStatus;
                error = nextError;
                if (nextIdentity === null) identity = null;
                else if (identity?.toHexString() !== nextIdentity) identity = parseIdentity(nextIdentity);
                notify();
            },
            moveToLocal() {
                if (fallback) return;
                fallback = local.get(server);
                fallback.onChange(notify);
                for (const m of mirrored.values()) listenLocally(m);
                for (const h of holds.values()) h.moveToLocal();
                for (const r of requests.values()) r.moveToLocal();
                notify();
            },
            snapshot: () => {
                if (fallback || (holds.size === 0 && requests.size === 0 && status === "closed")) return null;
                const byKey = new Map<string, {key: string; requests: number; ready: boolean}>();
                for (const r of requests.values()) {
                    const s = byKey.get(r.spec.key) ?? {key: r.spec.key, requests: 0, ready: false};
                    s.requests += 1;
                    s.ready ||= r.ready;
                    byKey.set(r.spec.key, s);
                }
                return {key, uri: server.uri, module: server.module, status, error, requests: holds.size + requests.size, resources: [...byKey.values()]};
            },
            status: () => fallback?.status() ?? status,
            error: () => (fallback ? fallback.error() : error),
            identity: () => (fallback ? fallback.identity() : identity),
            conn: () => fallback?.conn() ?? null,
            onChange(cb) {
                statusWatchers.add(cb);
                return () => statusWatchers.delete(cb);
            },
            hold() {
                if (fallback) return fallback.hold();
                const id = nextId++;
                let localRelease: (() => void) | null = null;
                holds.set(id, {moveToLocal: () => (localRelease = fallback!.hold())});
                changed();
                claim({t: "hold", id, server: key, token: token()});
                let released = false;
                return () => {
                    if (released) return;
                    released = true;
                    holds.delete(id);
                    changed();
                    if (localRelease) localRelease();
                    else unclaim(id);
                };
            },
            open: () => (fallback ? fallback.open() : send({t: "open", server: key})),
            close: () => (fallback ? fallback.close() : send({t: "close", server: key})),
            reconnect: () => (fallback ? fallback.reconnect() : send({t: "reconnect", server: key})),
            primeToken(t) {
                if (fallback) return fallback.primeToken(t);
                tokens.write(tokenKey, t);
                send({t: "primeToken", server: key, token: t});
            },
            clearToken() {
                if (fallback) return fallback.clearToken();
                tokens.clear(tokenKey);
                send({t: "clearToken", server: key});
            },
            request(spec: ResourceSpec, requestOptions: RequestOptions = {}): ResourceRequest {
                if (fallback) {
                    const tables = [...new Set(spec.tables.map(t => t.table))];
                    for (const table of tables) mirror(table);
                    const request = fallback.request(spec, requestOptions);
                    let done = false;
                    const end = (kind: "release" | "dispose") => {
                        if (done) return;
                        done = true;
                        request[kind]();
                        for (const table of tables) unmirror(table);
                    };
                    return {ready: request.ready, onReady: cb => request.onReady(cb), release: () => end("release"), dispose: () => end("dispose")};
                }
                const id = nextId++;
                const tables = [...new Set(spec.tables.map(t => t.table))];
                // Mirrors first, so their resets arrive before this request's readiness.
                for (const table of tables) mirror(table);
                const readyListeners = new Set<(ready: boolean) => void>();
                const setReady = (ready: boolean) => {
                    if (state.ready === ready) return;
                    state.ready = ready;
                    for (const cb of [...readyListeners]) cb(ready);
                    changed();
                };
                let localRequest: ResourceRequest | null = null;
                const state = {
                    spec,
                    ready: false,
                    moveToLocal() {
                        handlers.delete(id);
                        localRequest = fallback!.request(spec, requestOptions);
                        setReady(localRequest.ready());
                        localRequest.onReady(setReady);
                    },
                };
                requests.set(id, state);
                handlers.set(id, message => {
                    if (message.t === "ready") setReady(message.ready);
                    else if (message.t === "change") requestOptions.onChange?.();
                    else if (message.t === "disposed") requestOptions.onDispose?.();
                });
                claim({
                    t: "request",
                    id,
                    server: key,
                    spec: {key: spec.key, tables: spec.tables.map(t => ({table: t.table, query: toSql(t.query)}))},
                    token: token(),
                });
                changed();
                let released = false;
                const end = (kind: "release" | "dispose") => {
                    if (released) return;
                    released = true;
                    requests.delete(id);
                    readyListeners.clear();
                    if (localRequest) {
                        localRequest[kind]();
                    } else {
                        outstanding.delete(id);
                        // `disposed` may still arrive after the release; keep listening for it.
                        handlers.set(id, message => {
                            if (message.t === "disposed") {
                                handlers.delete(id);
                                requestOptions.onDispose?.();
                            }
                        });
                        send({t: kind, id});
                    }
                    for (const table of tables) unmirror(table);
                    changed();
                };
                return {
                    ready: () => state.ready && !released,
                    onReady(cb) {
                        readyListeners.add(cb);
                        return () => readyListeners.delete(cb);
                    },
                    release: () => end("release"),
                    dispose: () => end("dispose"),
                };
            },
            rows: (<R extends AnyTableRef>(ref: R) => (mirrored.get(ref.sourceName)?.rows ?? new Map()).values()) as LiveConnection["rows"],
            count: ref => mirrored.get(ref.sourceName)?.rows.size ?? 0,
            listen(ref, listener) {
                const m = mirror(ref.sourceName);
                if (!m) return () => {};
                const l = listener as TableListener<unknown>;
                m.listeners.add(l);
                if (m.synced) l.reset([...m.rows.values()]);
                let done = false;
                return () => {
                    if (done) return;
                    done = true;
                    m.listeners.delete(l);
                    unmirror(ref.sourceName);
                };
            },
        };
        return remote;
    }

    const shared = new Map(options.shared.map(s => [connectionKey(s), s]));
    const offLocal = local.onChange(changed);

    return {
        get<C extends AnyDbConnection>(server: ServerDescriptor<C>): LiveConnection<C> {
            const key = connectionKey(server);
            if (!shared.has(key)) return local.get(server);
            let remote = remotes.get(key);
            if (!remote) {
                remote = createRemote(server);
                if (failed) remote.moveToLocal();
                remotes.set(key, remote);
                changed();
            }
            return remote as unknown as LiveConnection<C>;
        },
        snapshot: () => [...local.snapshot(), ...[...remotes.values()].flatMap(r => r.snapshot() ?? [])],
        onChange(cb) {
            watchers.add(cb);
            return () => watchers.delete(cb);
        },
        fallBack,
        dispose() {
            if (!failed) {
                send({t: "bye"});
                failed = true;
                stopPort();
                port.close?.();
            }
            offLocal();
            local.dispose();
        },
    };
}

export interface SharedRegistryOptions extends Omit<RemoteRegistryOptions, "port"> {
    /** Creates the worker, e.g. `() => new SharedWorker(new URL("./live.worker.ts", import.meta.url), {type: "module"})`. */
    worker: () => {port: PortLike; addEventListener?(type: "error", cb: (event: unknown) => void): void};
}

/**
 * A remote registry over a new `SharedWorker`, or `local` alone where `SharedWorker` is missing
 * (Chrome on Android) or cannot be created. A worker that fails later (its script does not load,
 * or it never answers) hands its connections to `local`.
 */
export function createSharedRegistry(options: SharedRegistryOptions): ConnectionRegistry {
    if (typeof (globalThis as {SharedWorker?: unknown}).SharedWorker !== "function") return options.local;
    try {
        const worker = options.worker();
        const registry = createRemoteRegistry({...options, port: worker.port});
        worker.addEventListener?.("error", () => registry.fallBack("the shared worker failed to start"));
        return registry;
    } catch (cause) {
        (options.log ?? silentLogger).warn("SharedWorker unavailable; connections stay in this tab", {error: String(cause)});
        return options.local;
    }
}
