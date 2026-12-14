/**
 * The connection registry: one supervised connection per (host, module), shared by everything in
 * the process that asks for it, with reference-counted **resources** (named groups of
 * subscription queries) and per-table row feeds.
 *
 * - A connection is held by `hold()` claims and by resource requests. When the last one goes, it
 *   is closed after `graceMs`; a request inside the grace window cancels that. The registry keeps
 *   one `LiveConnection` per server for its whole life, so a closed one is reopened by its next claim.
 * - A resource is subscribed once however many requesters share its key, and unsubscribed
 *   `graceMs` after its last requester releases it. Route transitions (release, then request the
 *   same key a frame later) therefore cost nothing.
 * - Rows are read through the connection (`rows`, `count`, `listen`), never through `conn.db`, so
 *   the same consumer code works over a `SharedWorker` transport (`@bctb/live/remote`).
 *
 * Framework-free: `@bctb/live/solid` wraps it for components; Node services use it directly.
 */
import type {DbConnectionBuilder, Identity} from "spacetimedb";

import type {RowBatch, TableListener} from "./feed.ts";
import type {Logger} from "./log.ts";
import {silentLogger} from "./log.ts";
import {type AnyDbConnection, type ConnectedContext, type ConnectionStatus, createSupervisedConnection, type ReconnectMode, type SupervisedConnection} from "./supervisor.ts";
import {type AnyTableRef, type RowOf, tableIndex} from "./tables.ts";
import type {TokenStore} from "./token-store.ts";

/** Where a connection points and how to drive it. */
export interface ServerDescriptor<C extends AnyDbConnection = AnyDbConnection> {
    uri: string;
    module: string;
    /**
     * Prefix of the token key (`<tokenNamespace>:<uri>/<module>/auth_token`). Changing it, the
     * URI or the module name means a new identity unless the stored token is moved too.
     */
    tokenNamespace: string;
    /** The generated `DbConnection.builder`, plus any extra builder options. */
    builder: () => DbConnectionBuilder<C>;
    /** The generated `tables` object: names and row types of everything `rows`/`listen` may read. */
    tables: Record<string, AnyTableRef>;
    /** Default `"supervisor"`. `"sdk"` needs server support (see `createSupervisedConnection`). */
    reconnect?: ReconnectMode;
    /** Redial delay bounds (exponential with jitter). Default 5 s fixed. */
    backoff?: {minDelayMs: number; maxDelayMs: number};
    /** Forget a stored token when a dial that used it fails before connecting, so the retry is anonymous. For expiring (OIDC) and anonymous tokens. */
    dropTokenOnConnectError?: boolean;
}

/** The registry key of a server: one connection per (host, module). */
export function connectionKey(server: Pick<ServerDescriptor, "uri" | "module">): string {
    return `${server.uri}/${server.module}`;
}

/** `closed` until a dial is attempted, and again after `close()`. */
export type LiveStatus = "closed" | "connecting" | "syncing" | "live" | "error";

/** A query: SQL, or a generated query-builder query (`tables.x`, `tables.x.where(...)`). */
export type LiveQuery = string | {toSql(): string};

/** One table a resource needs: its SQL name, and the query that brings its rows in. */
export interface ResourceTable {
    table: string;
    query: LiveQuery;
}

/**
 * A named group of queries. `key` is the group's identity: requesters that pass the same key share
 * one subscription, so a per-object resource must fold its object's id into the key
 * (`crafts:detail:1234`).
 */
export interface ResourceSpec {
    key: string;
    tables: readonly ResourceTable[];
}

/** A whole-table resource entry. */
export function wholeTable(ref: AnyTableRef): ResourceTable {
    return {table: ref.sourceName, query: ref as unknown as LiveQuery};
}

/** A resource entry for part of a table (`tables.x.where(...)`, or SQL). */
export function someRows(ref: AnyTableRef, query: LiveQuery): ResourceTable {
    return {table: ref.sourceName, query};
}

/**
 * When a resource's subscription applies, in this order: listeners of its tables get `reset`, then
 * `ResourceRequest.onReady(true)` fires, then `onChange` of every resource covering those tables,
 * then the connection may become `live`.
 */
export interface RequestOptions {
    /**
     * Runs after any delivery that changed the resource's tables (once per delivery, not per
     * row), when its subscription applies, and once for a requester that joins an already-applied
     * resource.
     */
    onChange?(): void;
    /**
     * Runs once when the resource is dropped (unsubscribed), even if this request was released
     * before that, during the grace period.
     */
    onDispose?(): void;
}

/** A claim on a resource. */
export interface ResourceRequest {
    /** True once the resource's rows have arrived, until it is released. */
    ready(): boolean;
    /** Fires on every readiness change until the request is released. */
    onReady(cb: (ready: boolean) => void): () => void;
    /** Idempotent. Starts the grace timer if this was the last claim. */
    release(): void;
    /** Releases, and unsubscribes at once (no grace) when no other requester shares the resource. */
    dispose(): void;
}

export interface LiveConnection<C extends AnyDbConnection = AnyDbConnection> {
    readonly server: ServerDescriptor<C>;
    readonly key: string;
    status(): LiveStatus;
    /** Human-readable failure, or `null`. */
    error(): string | null;
    identity(): Identity | null;
    /**
     * The SDK connection while connected, for reducer and procedure calls. `null` when
     * disconnected, and always `null` over a remote transport. Read rows through `rows`/`listen`.
     */
    conn(): C | null;
    /** Fires after status, error, identity or `conn()` change. */
    onChange(cb: () => void): () => void;
    /** Keeps the connection from being closed until the returned function is called. Does not dial. */
    hold(): () => void;
    /** Dials, unless already dialing or connected. */
    open(): void;
    /** Drops the socket and stops redialing. Resources stay registered and resubscribe on the next `open()`. */
    close(): void;
    /** Drops the socket and dials again immediately. */
    reconnect(): void;
    /** Stores a token obtained out of band (OIDC) for the next dial. */
    primeToken(token: string): void;
    clearToken(): void;
    /** Claims a resource; dials if needed. */
    request(spec: ResourceSpec, options?: RequestOptions): ResourceRequest;
    /**
     * The table's current rows: those of every applied resource on this connection that covers it.
     * While the socket is down they are the rows as of the last delivery; `close()` empties them.
     */
    rows<R extends AnyTableRef>(ref: R): IteratorObject<RowOf<R>, undefined>;
    count(ref: AnyTableRef): number;
    /**
     * Feeds a table to `listener`: a `reset` with the current rows now (once anything has connected) and
     * whenever a resource covering the table applies, then a batch per delivery.
     */
    listen<R extends AnyTableRef>(ref: R, listener: TableListener<RowOf<R>>): () => void;
}

/** Read access to a connection's rows: what a function that only reads needs to take. */
export type RowSource = Pick<LiveConnection, "rows" | "count">;

export interface ResourceSnapshot {
    key: string;
    requests: number;
    ready: boolean;
}

export interface ConnectionSnapshot {
    key: string;
    uri: string;
    module: string;
    status: LiveStatus;
    error: string | null;
    /** Holds plus resource requests. */
    requests: number;
    resources: ResourceSnapshot[];
}

export interface ConnectionRegistry {
    get<C extends AnyDbConnection>(server: ServerDescriptor<C>): LiveConnection<C>;
    /** Every connection and what it holds, for a status view. */
    snapshot(): ConnectionSnapshot[];
    /** Fires after anything `snapshot()` reports changes. Idle, closed connections are left out. */
    onChange(cb: () => void): () => void;
    /** Closes every connection immediately, ignoring grace. */
    dispose(): void;
}

export interface RegistryOptions {
    tokens: TokenStore;
    /** How long a released resource or an idle connection is kept. Default 20 s. */
    graceMs?: number;
    log?: Logger;
    /** Never dial (server-side rendering). */
    ssr?: boolean;
}

const DEFAULT_GRACE_MS = 20_000;
const DEFAULT_BACKOFF = {minDelayMs: 5_000, maxDelayMs: 5_000};

type Timer = ReturnType<typeof setTimeout>;

interface Resource {
    spec: ResourceSpec;
    refs: number;
    requesters: Set<RequestOptions>;
    /** Every requester's `onDispose`, kept past its release. */
    disposers: Set<() => void>;
    readyListeners: Set<(ready: boolean) => void>;
    ready: boolean;
    subscription: {unsubscribe(): void; isEnded(): boolean} | null;
    graceTimer: Timer | null;
}

interface PendingBatch {
    inserts: unknown[];
    deletes: unknown[];
    updates: {before: unknown; after: unknown}[];
}

/** One table on one connection: its listeners and the SDK callbacks feeding them. */
interface Channel {
    ref: AnyTableRef;
    listeners: Set<TableListener<unknown>>;
    pending: PendingBatch | null;
    /** The SDK event (one per server message) the pending batch belongs to. */
    pendingEvent: string | undefined;
    /** Set while a resource's `onApplied` has just reset this table: drops the `SubscribeApplied` row callbacks that follow it. */
    suppressApplied: boolean;
    detach: (() => void) | null;
}

export function createRegistry(options: RegistryOptions): ConnectionRegistry {
    const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    const log = options.log ?? silentLogger;
    const entries = new Map<string, Entry>();
    let disposed = false;
    const watchers = new Set<() => void>();
    const changed = () => {
        for (const w of [...watchers]) w();
    };

    interface Entry {
        live: LiveConnection<any>;
        refs: number;
        graceTimer: Timer | null;
        shutdown(): void;
        /** `null` while idle and closed. */
        snapshot(): ConnectionSnapshot | null;
    }

    function createEntry<C extends AnyDbConnection>(server: ServerDescriptor<C>): Entry {
        const key = connectionKey(server);
        const refsByName = tableIndex(server.tables);
        const resources = new Map<string, Resource>();
        const channels = new Map<string, Channel>();
        const statusWatchers = new Set<() => void>();

        let supervisor: SupervisedConnection<C> | null = null;
        let conn: C | null = null;
        /** `conn`, or after a drop the previous connection, whose cache still holds the last rows. */
        let readConn: C | null = null;
        let ctx: ConnectedContext | null = null;
        let status: LiveStatus = "closed";
        let error: string | null = null;
        let flushScheduled = false;
        const dirty = new Set<string>();

        const notify = () => {
            for (const w of [...statusWatchers]) w();
            changed();
        };

        function channelFor(table: string): Channel | null {
            let channel = channels.get(table);
            if (channel) return channel;
            const ref = refsByName.get(table);
            if (!ref) {
                log.warn("table is not in the server's `tables`; no row callbacks for it", {table, server: key});
                return null;
            }
            channel = {ref, listeners: new Set(), pending: null, pendingEvent: undefined, suppressApplied: false, detach: null};
            channels.set(table, channel);
            if (conn) attachChannel(conn, channel);
            return channel;
        }

        function attachChannel(c: C, channel: Channel): void {
            const handle = (c.db as Record<string, any>)[channel.ref.accessorName];
            if (!handle) return;
            const name = channel.ref.sourceName;
            type CbCtx = {event?: {tag: string; id?: string}};
            // A batch never spans two server messages: when several are processed in one task,
            // the earlier message's batch goes out before the next one's first row, so batches
            // apply in order.
            const pending = (cbCtx: CbCtx) => {
                const event = cbCtx.event?.id;
                if (channel.pending && event !== channel.pendingEvent) deliverBatch(name);
                channel.pendingEvent = event;
                return (channel.pending ??= {inserts: [], deletes: [], updates: []});
            };
            const skip = (cbCtx: CbCtx) => channel.suppressApplied && cbCtx.event?.tag === "SubscribeApplied";
            const onInsert = (cbCtx: CbCtx, row: unknown) => {
                if (skip(cbCtx)) return;
                pending(cbCtx).inserts.push(row);
                markDirty(name);
            };
            const onDelete = (cbCtx: CbCtx, row: unknown) => {
                if (skip(cbCtx)) return;
                pending(cbCtx).deletes.push(row);
                markDirty(name);
            };
            const onUpdate = (cbCtx: CbCtx, before: unknown, after: unknown) => {
                if (skip(cbCtx)) return;
                pending(cbCtx).updates.push({before, after});
                markDirty(name);
            };
            handle.onInsert(onInsert);
            handle.onDelete(onDelete);
            handle.onUpdate?.(onUpdate);
            channel.detach = () => {
                handle.removeOnInsert(onInsert);
                handle.removeOnDelete(onDelete);
                handle.removeOnUpdate?.(onUpdate);
            };
        }

        function markDirty(table: string): void {
            dirty.add(table);
            if (flushScheduled) return;
            flushScheduled = true;
            // The SDK fires every row callback of one message synchronously, so a microtask
            // flush delivers one batch per table per message.
            queueMicrotask(flush);
        }

        function flush(): void {
            flushScheduled = false;
            if (dirty.size === 0) return;
            const tables = [...dirty];
            dirty.clear();
            for (const table of tables) deliverBatch(table);
            notifyResources(tables);
        }

        function deliverBatch(table: string): void {
            const channel = channels.get(table);
            const batch = channel?.pending;
            if (!channel || !batch) return;
            channel.pending = null;
            const delivered: RowBatch<unknown> = {table, ...batch};
            for (const listener of [...channel.listeners]) {
                try {
                    listener.batch(delivered);
                } catch (cause) {
                    log.error("table listener threw on a batch", {table, error: String(cause)});
                }
            }
        }

        function deliverReset(table: string): void {
            const channel = channels.get(table);
            if (!channel || !conn) return;
            // Changes queued before this point are already in the cache the reset reads.
            channel.pending = null;
            dirty.delete(table);
            const rows = [...rowsOf(channel.ref)];
            for (const listener of [...channel.listeners]) {
                try {
                    listener.reset(rows);
                } catch (cause) {
                    log.error("table listener threw on a reset", {table, error: String(cause)});
                }
            }
        }

        function notifyResources(tables: readonly string[]): void {
            const touched = new Set(tables);
            const requesters = new Set<RequestOptions>();
            for (const resource of resources.values()) {
                if (!resource.ready) continue;
                if (!resource.spec.tables.some(t => touched.has(t.table))) continue;
                for (const r of resource.requesters) requesters.add(r);
            }
            for (const r of requesters) {
                try {
                    r.onChange?.();
                } catch (cause) {
                    log.error("resource onChange threw", {error: String(cause)});
                }
            }
        }

        function handleOf(ref: AnyTableRef): any {
            return readConn ? (readConn.db as Record<string, any>)[ref.accessorName] : undefined;
        }

        function rowsOf(ref: AnyTableRef): IteratorObject<any, undefined> {
            const handle = handleOf(ref);
            return handle ? handle.iter() : ([] as unknown[]).values();
        }

        function setReady(resource: Resource, ready: boolean): void {
            if (resource.ready === ready) return;
            resource.ready = ready;
            for (const cb of [...resource.readyListeners]) cb(ready);
            changed();
        }

        function subscribe(c: C, resource: Resource): void {
            const owner = ctx;
            for (const t of resource.spec.tables) channelFor(t.table);
            resource.subscription = c
                .subscriptionBuilder()
                .onApplied(() => {
                    if (!owner?.isCurrent() || resources.get(resource.spec.key) !== resource) return;
                    // `onApplied` runs before the SDK dispatches this subscription's row callbacks,
                    // with the cache already updated: reset from the cache and drop those callbacks.
                    const tables = [...new Set(resource.spec.tables.map(t => t.table))];
                    for (const table of tables) {
                        const channel = channels.get(table);
                        if (!channel) continue;
                        deliverReset(table);
                        channel.suppressApplied = true;
                        queueMicrotask(() => {
                            channel.suppressApplied = false;
                        });
                    }
                    setReady(resource, true);
                    notifyResources(tables);
                    refreshLive();
                })
                .onError(errorCtx => {
                    if (!owner?.isCurrent()) return;
                    setReady(resource, false);
                    const message = `subscription ${resource.spec.key} failed: ${errorCtx.event ? String(errorCtx.event) : "unknown error"}`;
                    owner.setError(message);
                })
                .subscribe(resource.spec.tables.map(t => t.query) as never);
        }

        function unsubscribe(resource: Resource): void {
            const sub = resource.subscription;
            resource.subscription = null;
            if (!sub) return;
            try {
                // The SDK throws on unsubscribing an ended subscription.
                if (!sub.isEnded()) sub.unsubscribe();
            } catch (cause) {
                log.debug("unsubscribe threw", {resource: resource.spec.key, error: String(cause)});
            }
        }

        /** `syncing` → `live` once every resource has applied. One-way: a resource added later doesn't flip it back. */
        function refreshLive(): void {
            if (status !== "syncing" || !ctx) return;
            for (const resource of resources.values()) if (!resource.ready) return;
            ctx.setLive();
        }

        function onStatus(next: ConnectionStatus, nextError: string | null): void {
            status = next === "idle" || next === "stopped" ? "closed" : next;
            error = nextError;
            notify();
        }

        function open(): void {
            if (options.ssr || disposed || supervisor) return;
            const backoff = server.backoff ?? DEFAULT_BACKOFF;
            supervisor = createSupervisedConnection<C>({
                label: server.tokenNamespace,
                uri: server.uri,
                database: server.module,
                builder: server.builder,
                onConnected(c, connectedCtx) {
                    conn = c;
                    readConn = c;
                    ctx = connectedCtx;
                    for (const channel of channels.values()) attachChannel(c, channel);
                    for (const resource of resources.values()) subscribe(c, resource);
                    notify();
                    refreshLive();
                    return () => {
                        for (const resource of resources.values()) {
                            unsubscribe(resource);
                            setReady(resource, false);
                        }
                        for (const channel of channels.values()) {
                            channel.detach?.();
                            channel.detach = null;
                            channel.pending = null;
                        }
                        dirty.clear();
                        if (conn === c) {
                            conn = null;
                            ctx = null;
                        }
                        notify();
                    };
                },
                onInterrupted() {
                    for (const resource of resources.values()) setReady(resource, false);
                },
                onReconnected() {
                    // The SDK replays every subscription; each `onApplied` fires again.
                    for (const resource of resources.values()) setReady(resource, false);
                    refreshLive();
                },
            }, {
                tokens: options.tokens,
                log,
                delayMs: backoff.minDelayMs,
                maxDelayMs: backoff.maxDelayMs,
                reconnect: server.reconnect,
                dropTokenOnConnectError: server.dropTokenOnConnectError,
                onStatus,
            });
            supervisor.start();
        }

        function close(): void {
            const s = supervisor;
            supervisor = null;
            s?.stop();
            readConn = null;
            status = "closed";
            error = null;
            notify();
        }

        const tokenKey = `${server.tokenNamespace}:${server.uri}/${server.module}/auth_token`;

        function dropResource(resource: Resource): void {
            if (resource.graceTimer) clearTimeout(resource.graceTimer);
            resource.graceTimer = null;
            unsubscribe(resource);
            setReady(resource, false);
            resources.delete(resource.spec.key);
            for (const onDispose of resource.disposers) {
                try {
                    onDispose();
                } catch (cause) {
                    log.error("resource onDispose threw", {resource: resource.spec.key, error: String(cause)});
                }
            }
            changed();
        }

        const entry: Entry = {
            refs: 0,
            graceTimer: null,
            live: null as unknown as LiveConnection<C>,
            shutdown() {
                if (entry.graceTimer) clearTimeout(entry.graceTimer);
                entry.graceTimer = null;
                for (const resource of [...resources.values()]) dropResource(resource);
                close();
                changed();
            },
            snapshot: () => entry.refs === 0 && status === "closed" && resources.size === 0 ? null : ({
                key,
                uri: server.uri,
                module: server.module,
                status,
                error,
                requests: entry.refs,
                resources: [...resources.values()].map(r => ({key: r.spec.key, requests: r.refs, ready: r.ready})),
            }),
        };

        function claim(): () => void {
            if (entry.graceTimer) clearTimeout(entry.graceTimer);
            entry.graceTimer = null;
            entry.refs += 1;
            changed();
            let released = false;
            return () => {
                if (released) return;
                released = true;
                entry.refs -= 1;
                changed();
                if (entry.refs > 0 || disposed) return;
                entry.graceTimer = setTimeout(() => {
                    entry.graceTimer = null;
                    if (entry.refs === 0) entry.shutdown();
                }, graceMs);
            };
        }

        const live: LiveConnection<C> = {
            server,
            key,
            status: () => status,
            error: () => error,
            identity: () => supervisor?.identity ?? null,
            conn: () => conn,
            onChange(cb) {
                statusWatchers.add(cb);
                return () => statusWatchers.delete(cb);
            },
            hold: claim,
            open,
            close,
            reconnect() {
                if (options.ssr) return;
                if (supervisor) supervisor.reconnect();
                else open();
            },
            primeToken(token) {
                if (!options.ssr) options.tokens.write(tokenKey, token);
            },
            clearToken() {
                if (!options.ssr) options.tokens.clear(tokenKey);
            },
            request(spec, requestOptions = {}) {
                const unclaim = claim();
                let resource = resources.get(spec.key);
                if (resource) {
                    if (resource.graceTimer) clearTimeout(resource.graceTimer);
                    resource.graceTimer = null;
                } else {
                    resource = {
                        spec, refs: 0, requesters: new Set(), disposers: new Set(), readyListeners: new Set(), ready: false,
                        subscription: null, graceTimer: null,
                    };
                    resources.set(spec.key, resource);
                    if (conn) subscribe(conn, resource);
                }
                const claimed = resource;
                claimed.refs += 1;
                // A distinct object per request, so one requester's release never removes another's callbacks.
                const requester: RequestOptions = {onChange: requestOptions.onChange};
                claimed.requesters.add(requester);
                if (requestOptions.onDispose) claimed.disposers.add(requestOptions.onDispose);
                const readyListeners = new Set<(ready: boolean) => void>();
                const onReady = (ready: boolean) => {
                    for (const cb of [...readyListeners]) cb(ready);
                };
                claimed.readyListeners.add(onReady);
                changed();
                open();

                let released = false;
                if (requestOptions.onChange && claimed.ready) {
                    // Joining an applied resource: no `onApplied` will come, so nudge once. Deferred
                    // so a caller requesting during setup isn't re-entered.
                    queueMicrotask(() => {
                        if (!released) requestOptions.onChange?.();
                    });
                }

                const release = () => {
                    if (released) return;
                    released = true;
                    claimed.requesters.delete(requester);
                    claimed.readyListeners.delete(onReady);
                    claimed.refs -= 1;
                    changed();
                    if (claimed.refs === 0 && resources.get(spec.key) === claimed) {
                        claimed.graceTimer = setTimeout(() => {
                            claimed.graceTimer = null;
                            if (claimed.refs === 0 && resources.get(spec.key) === claimed) dropResource(claimed);
                        }, graceMs);
                    }
                    unclaim();
                };
                return {
                    ready: () => !released && claimed.ready && resources.get(spec.key) === claimed,
                    onReady(cb) {
                        readyListeners.add(cb);
                        return () => readyListeners.delete(cb);
                    },
                    release,
                    dispose() {
                        release();
                        if (claimed.refs === 0 && resources.get(spec.key) === claimed) dropResource(claimed);
                    },
                };
            },
            rows: (<R extends AnyTableRef>(ref: R) => rowsOf(ref)) as LiveConnection<C>["rows"],
            count(ref) {
                const handle = handleOf(ref);
                return handle ? Number(handle.count()) : 0;
            },
            listen(ref, listener) {
                const channel = channelFor(ref.sourceName);
                if (!channel) return () => {};
                const l = listener as TableListener<unknown>;
                channel.listeners.add(l);
                if (readConn) l.reset([...rowsOf(ref)]);
                return () => {
                    channel.listeners.delete(l);
                };
            },
        };
        entry.live = live;
        return entry;
    }

    return {
        get<C extends AnyDbConnection>(server: ServerDescriptor<C>): LiveConnection<C> {
            const key = connectionKey(server);
            let entry = entries.get(key);
            if (!entry) {
                if (disposed) throw new Error("connection registry is disposed");
                entry = createEntry(server);
                entries.set(key, entry);
                changed();
            }
            return entry.live as LiveConnection<C>;
        },
        snapshot: () => [...entries.values()].flatMap(e => e.snapshot() ?? []),
        onChange(cb) {
            watchers.add(cb);
            return () => watchers.delete(cb);
        },
        dispose() {
            disposed = true;
            for (const entry of [...entries.values()]) entry.shutdown();
            entries.clear();
        },
    };
}
