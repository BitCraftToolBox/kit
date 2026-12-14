/**
 * The tab side of a shared connection host (`@bctb/live/worker`): a `ConnectionRegistry` whose
 * connections for the shared servers live in a `SharedWorker`. Rows of the tables this tab's
 * resources and listeners cover are mirrored into the tab, so `rows`, `count` and `listen` work as
 * they do in-tab. `conn()` is always `null`: reducer and procedure calls need an in-tab connection,
 * so only share servers the tab only reads from.
 */
import {Identity} from "spacetimedb";

import type {TableListener} from "../feed.ts";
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

export interface RemoteRegistryOptions {
    port: PortLike;
    /** The servers the host serves. Everything else goes to `local`. */
    shared: readonly ServerDescriptor<any>[];
    /** Serves the servers that are not shared. */
    local: ConnectionRegistry;
    /** The tab's durable token store: tokens go to the host with each claim and come back from it. */
    tokens: TokenStore;
    log?: Logger;
}

/** One table mirrored into the tab: rows by cache key, fed by one host listen. */
interface MirroredTable {
    info: TableInfo;
    rows: Map<unknown, unknown>;
    listeners: Set<TableListener<unknown>>;
    users: number;
    listenId: number;
}

function parseIdentity(hex: string): Identity | null {
    try {
        return Identity.fromString(hex);
    } catch {
        return null;
    }
}

export function createRemoteRegistry(options: RemoteRegistryOptions): ConnectionRegistry {
    const {port, local, tokens} = options;
    const log = options.log ?? silentLogger;
    const watchers = new Set<() => void>();
    const changed = () => {
        for (const w of [...watchers]) w();
    };

    let nextId = 1;
    /** Claim messages still in force, re-sent after a `bye` when the page comes back from the back/forward cache. */
    const outstanding = new Map<number, TabMessage>();
    const handlers = new Map<number, (message: HostMessage) => void>();
    const send = (message: TabMessage) => port.postMessage(message);
    const claim = (message: TabMessage & {id: number}) => {
        outstanding.set(message.id, message);
        send(message);
    };
    const unclaim = (id: number, kind: "release" | "dispose" = "release") => {
        outstanding.delete(id);
        handlers.delete(id);
        send({t: kind, id});
    };

    const remotes = new Map<string, RemoteConnection>();

    port.addEventListener("message", event => {
        const message = event.data as HostMessage;
        switch (message.t) {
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
        if (!event.persisted) return;
        for (const message of outstanding.values()) send(message);
    };
    const pageEvents = globalThis as unknown as {
        addEventListener?(type: string, cb: (event: any) => void): void;
        removeEventListener?(type: string, cb: (event: any) => void): void;
    };
    pageEvents.addEventListener?.("pagehide", onPageHide);
    pageEvents.addEventListener?.("pageshow", onPageShow);

    interface RemoteConnection extends LiveConnection<any> {
        setState(status: LiveStatus, error: string | null, identity: string | null): void;
        snapshot(): ConnectionSnapshot;
    }

    function createRemote(server: ServerDescriptor<any>): RemoteConnection {
        const key = connectionKey(server);
        const refs = tableIndex(server.tables);
        const tokenKey = `${server.tokenNamespace}:${server.uri}/${server.module}/auth_token`;
        const statusWatchers = new Set<() => void>();
        const mirrored = new Map<string, MirroredTable>();
        const requests = new Map<number, {key: string; ready: boolean}>();
        let holds = 0;
        let status: LiveStatus = "closed";
        let error: string | null = null;
        let identity: Identity | null = null;

        const token = () => tokens.read(tokenKey);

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
            const m: MirroredTable = {info: tableInfo(ref), rows: new Map(), listeners: new Set(), users: 1, listenId: nextId++};
            mirrored.set(table, m);
            handlers.set(m.listenId, message => {
                if (message.t === "reset") {
                    m.rows.clear();
                    for (const {row, bytes} of m.info.decodeBlock(message.rows)) m.rows.set(m.info.keyOf(row, bytes), row);
                    const rows = [...m.rows.values()];
                    for (const l of [...m.listeners]) l.reset(rows);
                } else if (message.t === "batch") {
                    const deletes = m.info.decodeBlock(message.deletes);
                    const before = m.info.decodeBlock(message.before);
                    const after = m.info.decodeBlock(message.after);
                    const inserts = m.info.decodeBlock(message.inserts);
                    for (const d of deletes) m.rows.delete(m.info.keyOf(d.row, d.bytes));
                    for (const b of before) m.rows.delete(m.info.keyOf(b.row, b.bytes));
                    for (const a of after) m.rows.set(m.info.keyOf(a.row, a.bytes), a.row);
                    for (const i of inserts) m.rows.set(m.info.keyOf(i.row, i.bytes), i.row);
                    const batch = {
                        table,
                        inserts: inserts.map(i => i.row),
                        deletes: deletes.map(d => d.row),
                        updates: before.map((b, i) => ({before: b.row, after: after[i]!.row})),
                    };
                    for (const l of [...m.listeners]) l.batch(batch);
                }
            });
            claim({t: "listen", id: m.listenId, server: key, table});
            return m;
        }

        function unmirror(table: string): void {
            const m = mirrored.get(table);
            if (!m || --m.users > 0) return;
            mirrored.delete(table);
            unclaim(m.listenId);
        }

        const notify = () => {
            for (const w of [...statusWatchers]) w();
            changed();
        };

        const remote: RemoteConnection = {
            server,
            key,
            setState(nextStatus, nextError, nextIdentity) {
                status = nextStatus;
                error = nextError;
                if (nextIdentity === null) identity = null;
                else if (identity?.toHexString() !== nextIdentity) identity = parseIdentity(nextIdentity);
                notify();
            },
            snapshot: () => ({
                key,
                uri: server.uri,
                module: server.module,
                status,
                error,
                requests: holds + requests.size,
                resources: [...new Map([...requests.values()].map(r => [r.key, r])).values()].map(r => ({
                    key: r.key,
                    requests: [...requests.values()].filter(o => o.key === r.key).length,
                    ready: r.ready,
                })),
            }),
            status: () => status,
            error: () => error,
            identity: () => identity,
            conn: () => null,
            onChange(cb) {
                statusWatchers.add(cb);
                return () => statusWatchers.delete(cb);
            },
            hold() {
                const id = nextId++;
                holds += 1;
                changed();
                claim({t: "hold", id, server: key, token: token()});
                let released = false;
                return () => {
                    if (released) return;
                    released = true;
                    holds -= 1;
                    changed();
                    unclaim(id);
                };
            },
            open: () => send({t: "open", server: key}),
            close: () => send({t: "close", server: key}),
            reconnect: () => send({t: "reconnect", server: key}),
            primeToken(t) {
                tokens.write(tokenKey, t);
                send({t: "primeToken", server: key, token: t});
            },
            clearToken() {
                tokens.clear(tokenKey);
                send({t: "clearToken", server: key});
            },
            request(spec: ResourceSpec, requestOptions: RequestOptions = {}): ResourceRequest {
                const id = nextId++;
                const tables = [...new Set(spec.tables.map(t => t.table))];
                // Mirrors first, so their resets arrive before this request's readiness.
                for (const table of tables) mirror(table);
                const state = {key: spec.key, ready: false};
                requests.set(id, state);
                const readyListeners = new Set<(ready: boolean) => void>();
                handlers.set(id, message => {
                    if (message.t === "ready") {
                        state.ready = message.ready;
                        for (const cb of [...readyListeners]) cb(message.ready);
                        changed();
                    } else if (message.t === "change") {
                        requestOptions.onChange?.();
                    } else if (message.t === "disposed") {
                        requestOptions.onDispose?.();
                    }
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
                    // `disposed` may still arrive after the release; keep listening for it.
                    handlers.set(id, message => {
                        if (message.t === "disposed") {
                            handlers.delete(id);
                            requestOptions.onDispose?.();
                        }
                    });
                    outstanding.delete(id);
                    send({t: kind, id});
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
                if (m.rows.size > 0) l.reset([...m.rows.values()]);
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
                remotes.set(key, remote);
                changed();
            }
            return remote as unknown as LiveConnection<C>;
        },
        snapshot: () => [...local.snapshot(), ...[...remotes.values()].map(r => r.snapshot())],
        onChange(cb) {
            watchers.add(cb);
            return () => watchers.delete(cb);
        },
        dispose() {
            clearInterval(ping);
            pageEvents.removeEventListener?.("pagehide", onPageHide);
            pageEvents.removeEventListener?.("pageshow", onPageShow);
            send({t: "bye"});
            port.close?.();
            offLocal();
            local.dispose();
        },
    };
}

export interface SharedRegistryOptions extends Omit<RemoteRegistryOptions, "port"> {
    /** Creates the worker, e.g. `() => new SharedWorker(new URL("./live.worker.ts", import.meta.url), {type: "module"})`. */
    worker: () => {port: PortLike};
}

/**
 * A remote registry over a new `SharedWorker`, or `local` alone where `SharedWorker` is missing
 * (Chrome on Android) or cannot be created.
 */
export function createSharedRegistry(options: SharedRegistryOptions): ConnectionRegistry {
    if (typeof (globalThis as {SharedWorker?: unknown}).SharedWorker !== "function") return options.local;
    try {
        const worker = options.worker();
        return createRemoteRegistry({...options, port: worker.port});
    } catch (cause) {
        (options.log ?? silentLogger).warn("SharedWorker unavailable; connections stay in this tab", {error: String(cause)});
        return options.local;
    }
}
