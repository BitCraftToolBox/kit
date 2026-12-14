import type {Codec} from "./codec.ts";
import {groupBy, indexBy, type KeyField, type KeyOf, memoByRows, tagOrdinals} from "./indexes.ts";
import type {DataSource} from "./source.ts";
import type {TableDef} from "./table.ts";

export interface StaticStoreOptions {
    source: DataSource;
    codec: Codec;
}

export interface TableLoadError {
    table: string;
    error: unknown;
}

/**
 * Loads each table at most once. Concurrent loads share one fetch, only successes are cached, and a
 * failed load is retried by the next call, so a transient error never poisons a long-lived process.
 *
 * A table's rows are replaced, never mutated: a new array means new data. Keep accessors (`peek`,
 * `index`, `derived`) rather than the arrays or maps they return, so readers see the current rows.
 */
export interface StaticStore {
    /** Resolves with the rows at the time of loading; read `peek` or an accessor afterwards. */
    load<Row>(def: TableDef<Row>): Promise<Row[]>;
    /** The rows if loaded, else `undefined`. Never starts a load. */
    peek<Row>(def: TableDef<Row>): Row[] | undefined;
    /** Loads every table, resolving (never rejecting) with the ones that failed. */
    preload(defs: readonly TableDef<any>[]): Promise<TableLoadError[]>;
    /** Called with the table name whenever that table's rows change, including its first load. */
    subscribe(listener: (table: string) => void): () => void;
    /** `field` → row over the loaded rows (empty until loaded), cached per table and field. */
    index<Row, K extends KeyField<Row>>(def: TableDef<Row>, field: K, allowZero?: boolean): Map<KeyOf<Row, K>, Row>;
    /** `field` → rows, as `index`. */
    multi<Row, K extends KeyField<Row>>(def: TableDef<Row>, field: K, allowZero?: boolean): Map<KeyOf<Row, K>, Row[]>;
    tagOrdinals<Row>(def: TableDef<Row>, field: keyof Row & string): Map<string, number>;
    /**
     * A value computed from several tables, rebuilt only when one of `defs` has new rows. `build`
     * reads them through `peek`/`index`/`multi`. Create it once and share the accessor.
     */
    derived<Out>(defs: readonly TableDef<any>[], build: () => Out): () => Out;
}

export function createStaticStore({source, codec}: StaticStoreOptions): StaticStore {
    const rows = new Map<string, unknown[]>();
    const inflight = new Map<string, Promise<unknown[]>>();
    const listeners = new Set<(table: string) => void>();
    const lookups = new Map<string, () => unknown>();
    const ordinals = new Map<string, Map<string, number>>();

    function peek<Row>(def: TableDef<Row>): Row[] | undefined {
        return rows.get(def.name) as Row[] | undefined;
    }

    /** A throwing subscriber is logged, so it cannot fail the load that triggered it or skip the others. */
    function notify(table: string): void {
        for (const listener of [...listeners]) {
            try {
                listener(table);
            } catch (cause) {
                console.error(`static-data: a subscriber threw on ${table}`, cause);
            }
        }
    }

    function load<Row>(def: TableDef<Row>): Promise<Row[]> {
        const cached = peek(def);
        if (cached) return Promise.resolve(cached);
        let pending = inflight.get(def.name);
        if (!pending) {
            pending = source.bytes(`${def.name}.${codec.ext}`)
                .then(data => {
                    const decoded = codec.decode(data, def.rowType);
                    rows.set(def.name, decoded);
                    notify(def.name);
                    return decoded;
                })
                .finally(() => inflight.delete(def.name));
            inflight.set(def.name, pending);
        }
        return pending as Promise<Row[]>;
    }

    function lookup<Out>(key: string, def: TableDef<any>, build: (rows: readonly any[]) => Out): Out {
        let get = lookups.get(key) as (() => Out) | undefined;
        if (!get) {
            get = memoByRows(() => peek(def), build);
            lookups.set(key, get);
        }
        return get();
    }

    return {
        load,
        peek,
        async preload(defs) {
            const results = await Promise.allSettled(defs.map(load));
            const failed: TableLoadError[] = [];
            results.forEach((r, i) => {
                if (r.status === "rejected") failed.push({table: defs[i]!.name, error: r.reason});
            });
            return failed;
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        index: (def, field, allowZero = false) =>
            lookup(`${def.name}\0i\0${field}\0${allowZero}`, def, r => indexBy(r, field, allowZero)),
        multi: (def, field, allowZero = false) =>
            lookup(`${def.name}\0m\0${field}\0${allowZero}`, def, r => groupBy(r, field, allowZero)),
        derived(defs, build) {
            let last: (unknown[] | undefined)[] | undefined;
            let cached: ReturnType<typeof build>;
            return () => {
                const current = defs.map(def => rows.get(def.name));
                if (!last || current.some((r, i) => r !== last![i])) {
                    last = current;
                    cached = build();
                }
                return cached;
            };
        },
        tagOrdinals(def, field) {
            const key = `${def.name}\0${field}`;
            let map = ordinals.get(key);
            if (!map) {
                map = tagOrdinals(def.rowType, field);
                ordinals.set(key, map);
            }
            return map;
        },
    };
}
