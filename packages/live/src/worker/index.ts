/**
 * The connection host for a `SharedWorker`: one registry for every tab of an origin, so tabs
 * share one socket and one subscription per resource. Tabs connect with `@bctb/live/remote`.
 *
 * The worker script is app code, because it has to import the app's server descriptors:
 *
 *     // live.worker.ts
 *     serveSharedRegistry({servers: [PRISM_SERVER]});
 *
 * Each tab's claims are released when it says goodbye (`pagehide`) or stops pinging, since a
 * `MessagePort` reports no close of its own. A tab that was only silent (a throttled background tab,
 * or one restored from the back/forward cache) is told to `rejoin` on its next message.
 */
import type {Logger} from "../log.ts";
import {silentLogger} from "../log.ts";
import type {HostMessage, PortLike, TabMessage} from "../protocol.ts";
import {connectionKey, type ConnectionRegistry, createRegistry, type LiveConnection, type ResourceRequest, type ServerDescriptor} from "../registry.ts";
import {type RowBlock, tableIndex, tableInfo} from "../tables.ts";
import type {TokenStore} from "../token-store.ts";

/** How long a tab may stay silent before its claims are released. Tabs ping every `PING_INTERVAL_MS`. */
export const TAB_TIMEOUT_MS = 45_000;
export const PING_INTERVAL_MS = 10_000;

export interface HostOptions {
    servers: readonly ServerDescriptor<any>[];
    graceMs?: number;
    log?: Logger;
    tabTimeoutMs?: number;
}

export interface ConnectionHost {
    readonly registry: ConnectionRegistry;
    /** Serves one tab. */
    connect(port: PortLike): void;
}

export function createConnectionHost(options: HostOptions): ConnectionHost {
    const log = options.log ?? silentLogger;
    const ports = new Set<PortLike>();
    const broadcast = (message: HostMessage) => {
        for (const port of ports) port.postMessage(message);
    };

    // Tabs hand their stored tokens over with each claim; every token the host stores or drops
    // goes back to the tabs, which keep the durable copy.
    const memory = new Map<string, string>();
    const tokens: TokenStore = {
        read: key => memory.get(key),
        write(key, token) {
            if (memory.get(key) === token) return;
            memory.set(key, token);
            broadcast({t: "token", key, token});
        },
        clear(key) {
            memory.delete(key);
            broadcast({t: "token", key, token: null});
        },
    };
    const tokenKey = (server: ServerDescriptor<any>) => `${server.tokenNamespace}:${server.uri}/${server.module}/auth_token`;

    const registry = createRegistry({tokens, graceMs: options.graceMs, log});
    const servers = new Map(options.servers.map(s => [connectionKey(s), s]));
    const tables = new Map(options.servers.map(s => [connectionKey(s), tableIndex(s.tables)]));

    function stateOf(live: LiveConnection<any>): HostMessage {
        return {t: "state", server: live.key, status: live.status(), error: live.error(), identity: live.identity()?.toHexString() ?? null};
    }

    // Every tab hears every connection's state; one watcher per connection.
    const watched = new WeakSet<LiveConnection<any>>();
    function connection(serverKey: string, token?: string): LiveConnection<any> | null {
        const server = servers.get(serverKey);
        if (!server) {
            log.warn("a tab asked for a server this worker does not serve", {server: serverKey});
            return null;
        }
        if (token !== undefined && tokens.read(tokenKey(server)) === undefined) memory.set(tokenKey(server), token);
        const live = registry.get(server);
        if (!watched.has(live)) {
            watched.add(live);
            live.onChange(() => broadcast(stateOf(live)));
        }
        return live;
    }

    return {
        registry,
        connect(port) {
            const claims = new Map<number, () => void>();
            const disposers = new Map<number, ResourceRequest>();
            let lastSeen = Date.now();
            const timeoutMs = options.tabTimeoutMs ?? TAB_TIMEOUT_MS;
            let watchdog: ReturnType<typeof setInterval> | null = null;

            const releaseAll = () => {
                for (const release of claims.values()) release();
                claims.clear();
                disposers.clear();
            };
            // While the tab is served: its claims are in force and it hears broadcasts. A silent tab
            // is suspended (claims released, port kept open) until its next message.
            const serve = () => {
                ports.add(port);
                watchdog = setInterval(() => {
                    if (Date.now() - lastSeen < timeoutMs) return;
                    log.info("tab went silent; releasing its claims", {claims: claims.size});
                    releaseAll();
                    ports.delete(port);
                    if (watchdog) clearInterval(watchdog);
                    watchdog = null;
                }, Math.min(timeoutMs, PING_INTERVAL_MS));
                (watchdog as {unref?(): void}).unref?.();
            };
            serve();

            const post = (message: HostMessage, transfer?: Transferable[]) => port.postMessage(message, transfer);

            port.addEventListener("message", event => {
                lastSeen = Date.now();
                const message = event.data as TabMessage;
                if (!watchdog && message.t !== "bye") {
                    serve();
                    post({t: "rejoin"});
                }
                // A claim the tab re-sends (rejoin, back/forward cache) that is still in force.
                if ((message.t === "hold" || message.t === "request" || message.t === "listen") && claims.has(message.id)) return;
                switch (message.t) {
                    case "ping":
                        return;
                    case "bye":
                        releaseAll();
                        return;
                    case "hold": {
                        const live = connection(message.server, message.token);
                        if (!live) return;
                        claims.set(message.id, live.hold());
                        post(stateOf(live));
                        return;
                    }
                    case "request": {
                        const live = connection(message.server, message.token);
                        if (!live) return;
                        const id = message.id;
                        const request = live.request(message.spec, {
                            onChange: () => post({t: "change", id}),
                            onDispose: () => post({t: "disposed", id}),
                        });
                        const off = request.onReady(ready => post({t: "ready", id, ready}));
                        claims.set(id, () => {
                            off();
                            request.release();
                        });
                        disposers.set(id, request);
                        post(stateOf(live));
                        if (request.ready()) post({t: "ready", id, ready: true});
                        return;
                    }
                    case "listen": {
                        const live = connection(message.server);
                        const ref = tables.get(message.server)?.get(message.table);
                        if (!live || !ref) return;
                        const info = tableInfo(ref);
                        const id = message.id;
                        const buffers = (...blocks: RowBlock[]) => blocks.flatMap(b => [b.data.buffer as ArrayBuffer, b.offsets.buffer as ArrayBuffer]);
                        claims.set(id, live.listen(ref, {
                            reset(rows) {
                                const block = info.encodeBlock(rows);
                                post({t: "reset", id, rows: block}, buffers(block));
                            },
                            batch(batch) {
                                const inserts = info.encodeBlock(batch.inserts);
                                const deletes = info.encodeBlock(batch.deletes);
                                const before = info.encodeBlock(batch.updates.map(u => u.before));
                                const after = info.encodeBlock(batch.updates.map(u => u.after));
                                post({t: "batch", id, inserts, deletes, before, after}, buffers(inserts, deletes, before, after));
                            },
                        }));
                        return;
                    }
                    case "release": {
                        claims.get(message.id)?.();
                        claims.delete(message.id);
                        disposers.delete(message.id);
                        return;
                    }
                    case "dispose": {
                        const request = disposers.get(message.id);
                        claims.get(message.id)?.();
                        claims.delete(message.id);
                        disposers.delete(message.id);
                        request?.dispose();
                        return;
                    }
                    case "open":
                    case "close":
                    case "reconnect":
                    case "clearToken": {
                        const live = connection(message.server);
                        live?.[message.t]();
                        return;
                    }
                    case "primeToken": {
                        connection(message.server)?.primeToken(message.token);
                        return;
                    }
                }
            });
            port.start?.();
            post({t: "hello"});
        },
    };
}

/** Runs a connection host in this `SharedWorker`. */
export function serveSharedRegistry(options: HostOptions): ConnectionHost {
    const host = createConnectionHost(options);
    const scope = globalThis as unknown as {addEventListener(type: "connect", cb: (event: {ports: readonly PortLike[]}) => void): void};
    scope.addEventListener("connect", event => {
        const port = event.ports[0];
        if (port) host.connect(port);
    });
    return host;
}
