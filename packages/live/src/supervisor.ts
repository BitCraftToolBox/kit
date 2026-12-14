/**
 * A supervised, self-healing SpacetimeDB connection for a long-running process: token
 * persistence, reconnect with jittered exponential backoff, and **generation-guarded callbacks**.
 * The SDK fires `onDisconnect` asynchronously, after the socket actually closes, so a deliberately
 * replaced connection's callback can still run once a newer one has been dialed. Every callback
 * therefore captures the generation it was created for and does nothing when that is stale.
 *
 * Generic over the module: the caller passes the generated `DbConnection.builder` and its own
 * subscriptions as a `ConnectionSpec`; the supervisor sets the URI, database, token and connection
 * callbacks on the builder itself, so nothing here imports bindings.
 *
 * The token key is `<label>:<uri>/<database>/auth_token`. Changing a label therefore means a new
 * identity unless the stored token is renamed too.
 *
 * `reconnect: "sdk"` hands drops of an established connection to the SDK's
 * `withAutomaticReconnect` (same connection object, subscriptions replayed, cache diffed); the
 * supervisor still retries a failed first dial and any loss the SDK gives up on. It needs server
 * support for session IDs and batched subscriptions.
 */
import type {DbConnectionBuilder, DbConnectionImpl, Identity} from "spacetimedb";

import type {Logger} from "./log.ts";
import type {TokenStore} from "./token-store.ts";

/** Any generated `DbConnection`. */
export type AnyDbConnection = DbConnectionImpl<any>;

export type Teardown = () => void;

/** Reported for observability only — reconnect decisions are driven by the SDK's callbacks. */
export type ConnectionStatus = "idle" | "connecting" | "syncing" | "live" | "error" | "stopped";

/** Handed to `onConnected` so the spec can report subscription progress back to the supervisor. */
export interface ConnectedContext {
    /** The initial subscription has been applied — the client cache is populated. */
    setLive(): void;
    /** A subscription (not the socket) failed. Does not itself trigger a reconnect. */
    setError(message: string): void;
    /** True while this connect attempt is still the current one — check before doing real work. */
    isCurrent(): boolean;
}

/** Who reconnects a dropped connection: the supervisor (new connection object) or the SDK (same object). */
export type ReconnectMode = "supervisor" | "sdk";

export interface ConnectionSpec<TConn extends AnyDbConnection> {
    label: string;
    uri: string;
    database: string;
    /**
     * A fresh builder per dial, normally the generated `DbConnection.builder`. Set any extra
     * options here (`() => DbConnection.builder().withLightMode(true)`). The supervisor then sets
     * the URI, database and token, and adds its own `onConnect`/`onDisconnect`/`onConnectError`
     * callbacks. Callbacks registered here run too, before the supervisor's and without its
     * generation guard, so they also fire for a connection that has already been replaced.
     */
    builder: () => DbConnectionBuilder<TConn>;
    /**
     * Register table callbacks and subscriptions. Runs inside the generation guard, immediately
     * after the token is stored. Return a teardown (typically `() => sub.unsubscribe()`).
     */
    onConnected(conn: TConn, ctx: ConnectedContext): Teardown | void;
    /**
     * `reconnect: "sdk"` only: the SDK re-established the same connection and is replaying its
     * subscriptions. Every subscription's `onApplied` fires again once the replay is applied, and
     * the replay's row callbacks carry the `SubscribeApplied` tag. Status is `syncing` until
     * `ctx.setLive()`.
     */
    onReconnected?(conn: TConn, ctx: ConnectedContext): void;
    /** `reconnect: "sdk"` only: the connection dropped and the SDK is retrying. Subscriptions stay registered. */
    onInterrupted?(conn: TConn): void;
}

export interface SupervisedConnection<TConn extends AnyDbConnection> {
    readonly label: string;
    readonly status: ConnectionStatus;
    readonly error: string | null;
    /** The live connection, or `null` when not currently connected. */
    readonly connection: TConn | null;
    /** True once the initial subscription has been applied. */
    readonly isLive: boolean;
    /** The identity of the current connection, from its last connect. */
    readonly identity: Identity | null;
    start(): void;
    /** Drop the current connection and dial again immediately, resetting backoff. */
    reconnect(): void;
    /** Permanent: cancels any pending reconnect and stops supervising. */
    stop(): void;
}

export interface SupervisorOptions {
    tokens: TokenStore;
    log: Logger;
    /** First reconnect delay. Doubles per consecutive failure, capped at `maxDelayMs`. */
    delayMs: number;
    maxDelayMs: number;
    /** Default `"supervisor"`. See the file header. */
    reconnect?: ReconnectMode;
    /**
     * Forget the stored token when a dial that used one fails before connecting, so the retry is
     * anonymous. For tokens that expire (OIDC), and anonymous tokens a reinstalled server no longer
     * accepts; a long-running service should keep its identity.
     */
    dropTokenOnConnectError?: boolean;
    /** Called on every status or error change, after the change. */
    onStatus?(status: ConnectionStatus, error: string | null): void;
}

export function createSupervisedConnection<TConn extends AnyDbConnection>(
    spec: ConnectionSpec<TConn>,
    options: SupervisorOptions,
): SupervisedConnection<TConn> {
    const log = options.log.child(spec.label);
    const tokenKey = `${spec.label}:${spec.uri}/${spec.database}/auth_token`;

    let connection: TConn | null = null;
    let teardownSubscriptions: Teardown | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let status: ConnectionStatus = "idle";
    let error: string | null = null;
    let isLive = false;
    let identity: Identity | null = null;
    const sdkReconnect = options.reconnect === "sdk";

    function setStatus(next: ConnectionStatus, nextError: string | null = error): void {
        if (next === status && nextError === error) return;
        status = next;
        error = nextError;
        options.onStatus?.(status, error);
    }
    let stopped = false;
    let attempt = 0;
    // See the file header: every callback captures this and bails if it has moved on.
    let generation = 0;

    function clearReconnectTimer(): void {
        if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    }

    function teardown(): void {
        try {
            teardownSubscriptions?.();
        } catch (cause) {
            log.debug("subscription teardown threw", {error: describe(cause)});
        }
        teardownSubscriptions = null;
        isLive = false;
        if (connection) {
            try {
                connection.disconnect();
            } catch (cause) {
                log.debug("disconnect threw", {error: describe(cause)});
            }
            connection = null;
        }
    }

    /** Exponential backoff with jitter, so a relay restart doesn't get a synchronised stampede. */
    function nextDelayMs(): number {
        const base = Math.min(options.delayMs * 2 ** Math.max(attempt - 1, 0), options.maxDelayMs);
        return Math.round(base * (0.75 + Math.random() * 0.5));
    }

    function scheduleReconnect(message: string): void {
        if (stopped) return;
        // A single failed attempt fires *both* `onConnectError` and `onDisconnect` (observed
        // against SpacetimeDB 2.10 for a nonexistent database), and each of them is a legitimate
        // reason to reconnect. Retiring the generation here makes whichever arrives second no-op,
        // so one failure costs one `attempt` — without this the backoff doubles twice per cycle
        // and a brief outage escalates to the maximum delay in half the intended time.
        generation += 1;
        clearReconnectTimer();
        teardown();
        attempt += 1;
        setStatus("error", message);
        const delay = nextDelayMs();
        log.warn(message, {retryInMs: delay, attempt});
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, delay);
    }

    function connect(): void {
        clearReconnectTimer();
        teardown();
        if (stopped) return;

        const gen = ++generation;
        setStatus("connecting");
        log.info("dialing", {uri: spec.uri, database: spec.database});

        const ctx: ConnectedContext = {
            isCurrent: () => gen === generation && !stopped,
            setLive: () => {
                if (gen !== generation || stopped) return;
                isLive = true;
                setStatus("live", null);
                // Only a *fully* established connection resets backoff. Resetting it in
                // `onConnect` would turn a module that accepts sockets and then fails every
                // subscription into a tight reconnect loop.
                attempt = 0;
                log.info("live");
            },
            setError: message => {
                if (gen !== generation || stopped) return;
                setStatus("error", message);
                log.error(message);
            },
        };

        let token: string | undefined;
        try {
            token = options.tokens.read(tokenKey);
            let builder = spec.builder()
                .withUri(spec.uri)
                .withDatabaseName(spec.database)
                .withToken(token)
                .onConnect((conn, id, newToken) => {
                    if (gen !== generation || stopped) return;
                    options.tokens.write(tokenKey, newToken);
                    identity = id;
                    setStatus("syncing", null);
                    log.info("connected", {identity: id.toHexString()});
                    teardownSubscriptions = spec.onConnected(conn, ctx) ?? null;
                })
                .onDisconnect((_ctx, cause, _attempt, retryInMs) => {
                    if (gen !== generation || stopped) return;
                    if (sdkReconnect && retryInMs !== undefined) {
                        isLive = false;
                        setStatus("error", `disconnected: ${describe(cause)}`);
                        log.warn("disconnected; the SDK is reconnecting", {retryInMs});
                        if (connection) spec.onInterrupted?.(connection);
                        return;
                    }
                    scheduleReconnect(`disconnected: ${describe(cause)}`);
                })
                .onConnectError((_ctx, cause, _attempt, retryInMs) => {
                    if (gen !== generation || stopped) return;
                    if (sdkReconnect && retryInMs !== undefined) {
                        setStatus("error", `connect error: ${describe(cause)}`);
                        log.warn("reconnect attempt failed; the SDK retries", {retryInMs});
                        return;
                    }
                    if (options.dropTokenOnConnectError && token !== undefined) {
                        options.tokens.clear(tokenKey);
                    }
                    scheduleReconnect(`connect error: ${describe(cause)}`);
                });
            if (sdkReconnect) {
                builder = builder
                    .withAutomaticReconnect({minDelayMs: options.delayMs, maxDelayMs: options.maxDelayMs})
                    .onAutomaticReconnect((conn, id, newToken) => {
                        if (gen !== generation || stopped) return;
                        options.tokens.write(tokenKey, newToken);
                        identity = id;
                        isLive = false;
                        setStatus("syncing", null);
                        log.info("reconnected by the SDK", {identity: id.toHexString()});
                        spec.onReconnected?.(conn, ctx);
                    });
            }
            connection = builder.build();
        } catch (cause) {
            // `build()` can throw synchronously (bad URI, bad module name); that path never fires
            // `onConnectError`, so it needs its own retry or the supervisor would silently die.
            scheduleReconnect(`dial failed: ${describe(cause)}`);
        }
    }

    return {
        label: spec.label,
        get status() {
            return status;
        },
        get error() {
            return error;
        },
        get connection() {
            return connection;
        },
        get isLive() {
            return isLive;
        },
        get identity() {
            return identity;
        },
        start() {
            if (stopped) throw new Error(`connection ${spec.label} was stopped and cannot restart`);
            if (status !== "idle") return;
            connect();
        },
        reconnect() {
            attempt = 0;
            connect();
        },
        stop() {
            stopped = true;
            clearReconnectTimer();
            teardown();
            setStatus("stopped", null);
        },
    };
}

function describe(cause: unknown): string {
    if (cause === undefined || cause === null) return "no reason given";
    if (cause instanceof Error) return cause.message || cause.name;
    return String(cause);
}
