import {type Accessor, createMemo, createRoot, createSignal} from "solid-js";
import {isServer} from "solid-js/web";
import type {AlgebraicType} from "spacetimedb";

import {groupBy, indexBy, type KeyOf, memoByRows} from "../indexes.ts";
import type {StaticStore} from "../store.ts";
import type {TableDef} from "../table.ts";

export interface SolidTableOptions<Row> {
    /**
     * Rewrites the loaded rows for display, e.g. translation into the active locale. Runs inside a
     * memo, so it may read signals; return `rows` itself when nothing changes. Client-only: on the
     * server `get` returns the stored rows, because server state is shared across requests.
     */
    transform?: (rows: Row[], rowType: AlgebraicType) => Row[];
}

/**
 * A static table as Solid accessors. On the client, `get` is a signal that follows the store, so it
 * updates whenever the table's rows change; on the server it reads the store directly, so the server
 * must `store.preload` before rendering.
 */
export interface SolidTable<Row> {
    readonly name: string;
    readonly rowType: AlgebraicType;
    readonly get: Accessor<Row[] | undefined>;
    /** True until the first load settles. */
    readonly loading: Accessor<boolean>;
    /** The last load's failure, cleared when a load succeeds. */
    readonly error: Accessor<unknown>;
    /**
     * Client: starts a load unless one is running or has succeeded, and never rejects (see `error`);
     * after a failure the next call retries. Server: loads into the store, rejecting on failure.
     */
    load(): Promise<void>;
    /** `key` → row, cached per key. Skips `0` keys unless `allowZero`. */
    indexedBy<K extends string & keyof Row>(key: K, allowZero?: boolean): Accessor<Map<KeyOf<Row, K>, Row>>;
    /** `key` → rows sharing it, cached per key. */
    indexedByMulti<K extends string & keyof Row>(key: K, allowZero?: boolean): Accessor<Map<KeyOf<Row, K>, Row[]>>;
    /** Variant name → ordinal for a sum-typed field; see `tagOrdinals`. */
    tagToOrdinal(field: string & keyof Row): Map<string, number>;
    /**
     * Any other lookup over the rows, rebuilt only when they change. Call once at module scope and
     * share the accessor; never build one inside a component.
     */
    derived<Out>(build: (rows: readonly Row[]) => Out): Accessor<Out>;
}

export function solidTable<Row>(store: StaticStore, def: TableDef<Row>, options: SolidTableOptions<Row> = {}): SolidTable<Row> {
    let get: Accessor<Row[] | undefined>;
    let loading: Accessor<boolean>;
    let error: Accessor<unknown>;
    let load: () => Promise<void>;

    if (isServer) {
        // Shared by every request on the isolate, like the store itself.
        let failure: unknown;
        get = () => store.peek(def);
        loading = () => store.peek(def) === undefined && failure === undefined;
        error = () => failure;
        load = () => store.load(def).then(() => {
            failure = undefined;
        }, e => {
            failure = e ?? new Error("load failed");
            throw e;
        });
    } else {
        const [data, setData] = createSignal<Row[] | undefined>(store.peek(def));
        const [failure, setFailure] = createSignal<unknown>(undefined);
        // Never unsubscribed: tables live as long as the app.
        store.subscribe(name => {
            if (name !== def.name) return;
            setData(() => store.peek(def));
            setFailure(undefined);
        });
        const transform = options.transform;
        // createRoot: tables are built at module load and live as long as the app; an unowned memo
        // would trigger Solid's "never disposed" warning.
        get = transform
            ? createRoot(() => createMemo(() => {
                const rows = data();
                return rows === undefined ? undefined : transform(rows, def.rowType);
            }))
            : data;
        loading = () => data() === undefined && failure() === undefined;
        error = failure;
        let started: Promise<void> | undefined;
        load = () => started ??= store.load(def).then(() => {}, e => {
            setFailure(() => e ?? new Error("load failed"));
            started = undefined;
        });
    }

    const single = new Map<string, Accessor<Map<any, Row>>>();
    const multi = new Map<string, Accessor<Map<any, Row[]>>>();
    return {
        name: def.name,
        rowType: def.rowType,
        get,
        loading,
        error,
        load,
        indexedBy(key, allowZero = false) {
            const cacheKey = `${key}\0${allowZero}`;
            let index = single.get(cacheKey);
            if (!index) single.set(cacheKey, index = memoByRows(get, rows => indexBy(rows, key, allowZero)));
            return index;
        },
        indexedByMulti(key, allowZero = false) {
            const cacheKey = `${key}\0${allowZero}`;
            let index = multi.get(cacheKey);
            if (!index) multi.set(cacheKey, index = memoByRows(get, rows => groupBy(rows, key, allowZero)));
            return index;
        },
        tagToOrdinal: field => store.tagOrdinals(def, field),
        derived: build => memoByRows(get, build),
    };
}

/** True once every table has finished loading, successfully or not. */
export function tablesReady(tables: readonly SolidTable<any>[]): boolean {
    return tables.every(t => !t.loading());
}

/** How many tables have finished loading, for a progress bar. */
export function loadProgress(tables: readonly SolidTable<any>[]): {loaded: number; total: number} {
    return {loaded: tables.filter(t => !t.loading()).length, total: tables.length};
}
