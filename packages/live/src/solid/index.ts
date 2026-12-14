/**
 * Solid bindings for the connection registry. Mount `RegistryProvider` once above the routes, so
 * the registry outlives the route transitions that release and re-request the same resources.
 */
import {type Accessor, createComponent, createComputed, createContext, createSignal, getOwner, type JSX, onCleanup, untrack, useContext} from "solid-js";
import {isServer} from "solid-js/web";
import type {Identity} from "spacetimedb";

import {
    type ConnectionRegistry,
    type ConnectionSnapshot,
    createRegistry,
    type LiveConnection,
    type LiveStatus,
    type RequestOptions,
    type ResourceSpec,
    type ServerDescriptor,
} from "../registry.ts";
import type {AnyDbConnection} from "../supervisor.ts";
import type {AnyTableRef, RowOf} from "../tables.ts";
import {createLocalStorageTokenStore, createMemoryTokenStore} from "../token-store.ts";

const RegistryContext = createContext<ConnectionRegistry>();

/**
 * Provides `registry`, or a new one (localStorage tokens in the browser; never dials on the
 * server). Either way the provider disposes it on cleanup. `registry` is read once.
 */
export function RegistryProvider(props: {registry?: ConnectionRegistry; graceMs?: number; children: JSX.Element}) {
    const registry = untrack(() => props.registry) ?? createRegistry({
        tokens: isServer ? createMemoryTokenStore() : createLocalStorageTokenStore(),
        graceMs: untrack(() => props.graceMs),
        ssr: isServer,
    });
    onCleanup(() => registry.dispose());
    return createComponent(RegistryContext.Provider, {
        value: registry,
        get children() {
            return props.children;
        },
    });
}

export function useRegistry(): ConnectionRegistry {
    const registry = useContext(RegistryContext);
    if (!registry) throw new Error("useRegistry: no RegistryProvider above this component.");
    return registry;
}

/** A resource claim whose readiness is a signal. */
export interface SolidResourceRequest {
    ready: Accessor<boolean>;
    release(): void;
    dispose(): void;
}

export interface SolidConnection<C extends AnyDbConnection> {
    readonly live: LiveConnection<C>;
    status: Accessor<LiveStatus>;
    error: Accessor<string | null>;
    identity: Accessor<Identity | null>;
    /** The SDK connection while connected, for reducers and procedures. Rows go through `rows`. */
    active: Accessor<C | null>;
    open(): void;
    close(): void;
    reconnect(): void;
    primeToken(token: string): void;
    clearToken(): void;
    /**
     * Claims a resource until `release()` or until the calling owner is disposed. Requests made
     * outside an owner (in a timer) must be released by hand.
     */
    request(spec: ResourceSpec, options?: RequestOptions): SolidResourceRequest;
    rows<R extends AnyTableRef>(ref: R): IteratorObject<RowOf<R>, undefined>;
    count(ref: AnyTableRef): number;
}

/** Signals over `live`'s status, released when the calling owner is disposed. */
function connectionSignals<C extends AnyDbConnection>(live: LiveConnection<C>) {
    const [status, setStatus] = createSignal(live.status());
    const [error, setError] = createSignal(live.error());
    const [identity, setIdentity] = createSignal(live.identity(), {equals: false});
    const [active, setActive] = createSignal(live.conn(), {equals: false});
    const off = live.onChange(() => {
        setStatus(live.status());
        setError(live.error());
        if (identity() !== live.identity()) setIdentity(() => live.identity());
        if (active() !== live.conn()) setActive(() => live.conn());
    });
    if (getOwner()) onCleanup(off);
    return {status, error, identity, active};
}

/** Wraps `live` for components: status as signals, requests released with the calling owner. */
export function solidConnection<C extends AnyDbConnection>(live: LiveConnection<C>): SolidConnection<C> {
    const signals = connectionSignals(live);
    return {
        live,
        ...signals,
        open: () => live.open(),
        close: () => live.close(),
        reconnect: () => live.reconnect(),
        primeToken: token => live.primeToken(token),
        clearToken: () => live.clearToken(),
        request(spec, options) {
            const request = live.request(spec, options);
            const [ready, setReady] = createSignal(request.ready());
            const off = request.onReady(setReady);
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                off();
                request.release();
            };
            if (getOwner()) onCleanup(release);
            return {
                ready,
                release,
                dispose() {
                    release();
                    request.dispose();
                },
            };
        },
        rows: ref => live.rows(ref),
        count: ref => live.count(ref),
    };
}

/**
 * The connection to `server`, held for the lifetime of the calling component. Holding does not
 * dial: a `request` does, or `open()`.
 */
export function useLiveConnection<C extends AnyDbConnection>(server: ServerDescriptor<C>): SolidConnection<C> {
    const live = useRegistry().get(server);
    const release = live.hold();
    if (getOwner()) onCleanup(release);
    return solidConnection(live);
}

/**
 * Keeps the resource `spec()` claimed while it returns a spec, switching when its key changes
 * (the new resource is requested before the old one is released, so shared tables stay
 * subscribed). Returns whether the current resource is ready.
 */
export function useResource(
    connection: SolidConnection<any>,
    spec: () => ResourceSpec | undefined,
    options?: RequestOptions,
): Accessor<boolean> {
    const [ready, setReady] = createSignal(false);
    let current: {key: string; release(): void; off(): void} | null = null;
    const apply = (next: ResourceSpec | undefined) => {
        if (next?.key === current?.key) return;
        const previous = current;
        current = null;
        if (next) {
            const request = connection.live.request(next, options);
            setReady(request.ready());
            const off = request.onReady(setReady);
            current = {key: next.key, release: () => request.release(), off};
        } else {
            setReady(false);
        }
        previous?.off();
        previous?.release();
    };
    // Never claims on the server: nothing there dials or reads rows.
    if (isServer) return ready;
    createComputed(() => {
        const next = spec();
        untrack(() => apply(next));
    });
    if (getOwner()) onCleanup(() => apply(undefined));
    return ready;
}

/** Every connection in the registry and what it holds, as a signal. For status indicators. */
export function useConnectionSnapshot(): Accessor<ConnectionSnapshot[]> {
    const registry = useRegistry();
    const [snapshot, setSnapshot] = createSignal(registry.snapshot());
    let scheduled = false;
    const off = registry.onChange(() => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            setSnapshot(registry.snapshot());
        });
    });
    if (getOwner()) onCleanup(off);
    return snapshot;
}
