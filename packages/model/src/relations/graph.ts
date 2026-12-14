/**
 * Runtime relation graph over loaded rows: outgoing refs of a row, incoming references to an
 * object, and ref resolution. Indexes are built lazily and kept until a table's row array changes
 * identity, so callers pass the current arrays on every read and never hold the indexes.
 */
import type {AlgebraicType} from "spacetimedb";
import type {Role} from "./spec.ts";

export type Key = number | bigint | string;

/** A reference to one object: its table and primary key (enum keys by ordinal). */
export interface Ref {
    table: string;
    key: Key;
}

export interface RelationEdge {
    id: string;
    source: string;
    targets: readonly string[];
    role: Role;
    list: boolean;
    /** Calls `emit` once per reference the row holds through this edge. */
    refs(row: any, emit: (table: string, key: Key) => void): void;
}

export interface EdgeFilter {
    edge?: string | readonly string[];
    role?: Role | readonly Role[];
}

export interface RelationGraphOptions {
    edges: readonly RelationEdge[];
    /** Primary key of each table the graph resolves into. */
    keys: Readonly<Record<string, (row: any) => Key>>;
    /**
     * The current rows of a table, or `undefined` when it is not loaded. Called on every query, so a
     * reactive source (a Solid table accessor) makes the queries reactive.
     */
    rows(table: string): readonly object[] | undefined;
}

export interface Incoming<R = any> {
    edge: RelationEdge;
    table: string;
    row: R;
}

export interface Outgoing {
    edge: RelationEdge;
    ref: Ref;
}

export interface RelationGraph {
    /** References `row` (from `table`) holds, in edge order. */
    out(table: string, row: object, filter?: EdgeFilter): Outgoing[];
    /** Rows that reference `ref`, once per (edge, row), in edge then row order. */
    in(ref: Ref, filter?: EdgeFilter & {sources?: readonly string[]}): Incoming[];
    /** The row `ref` points at, if its table is loaded and has it. */
    resolve<R = any>(ref: Ref): R | undefined;
    /** Edges leaving / entering a table. */
    edgesFrom(table: string): readonly RelationEdge[];
    edgesTo(table: string): readonly RelationEdge[];
}

const asSet = <T>(v: T | readonly T[] | undefined): Set<T> | undefined =>
    v === undefined ? undefined : new Set(Array.isArray(v) ? v : [v as T]);

export function createRelationGraph(options: RelationGraphOptions): RelationGraph {
    const {edges, keys, rows} = options;
    const from = new Map<string, RelationEdge[]>();
    const to = new Map<string, RelationEdge[]>();
    for (const e of edges) {
        (from.get(e.source) ?? from.set(e.source, []).get(e.source)!).push(e);
        for (const t of new Set(e.targets)) (to.get(t) ?? to.set(t, []).get(t)!).push(e);
    }

    // rows array → primary key index
    const keyIndexes = new WeakMap<readonly object[], Map<Key, object>>();
    // edge → (source rows array → target table → key → rows)
    const reverse = new Map<RelationEdge, WeakMap<readonly object[], Map<string, Map<Key, object[]>>>>();

    const keyIndex = (table: string): Map<Key, object> | undefined => {
        const list = rows(table);
        const keyOf = keys[table];
        if (!list || !keyOf) return undefined;
        let index = keyIndexes.get(list);
        if (!index) {
            index = new Map();
            for (const row of list) index.set(keyOf(row), row);
            keyIndexes.set(list, index);
        }
        return index;
    };

    const reverseIndex = (edge: RelationEdge): Map<string, Map<Key, object[]>> | undefined => {
        const list = rows(edge.source);
        if (!list) return undefined;
        let byRows = reverse.get(edge);
        if (!byRows) reverse.set(edge, byRows = new WeakMap());
        let index = byRows.get(list);
        if (!index) {
            const built = new Map<string, Map<Key, object[]>>();
            for (const row of list) {
                edge.refs(row, (table, key) => {
                    let byKey = built.get(table);
                    if (!byKey) built.set(table, byKey = new Map());
                    const hits = byKey.get(key);
                    if (!hits) byKey.set(key, [row]);
                    else if (hits[hits.length - 1] !== row) hits.push(row);
                });
            }
            byRows.set(list, index = built);
        }
        return index;
    };

    const matches = (e: RelationEdge, edgeIds?: Set<string>, roles?: Set<Role>) =>
        (!edgeIds || edgeIds.has(e.id)) && (!roles || roles.has(e.role));

    return {
        out(table, row, filter = {}) {
            const edgeIds = asSet(filter.edge);
            const roles = asSet(filter.role);
            const out: Outgoing[] = [];
            for (const edge of from.get(table) ?? []) {
                if (!matches(edge, edgeIds, roles)) continue;
                edge.refs(row, (t, key) => out.push({edge, ref: {table: t, key}}));
            }
            return out;
        },
        in(ref, filter = {}) {
            const edgeIds = asSet(filter.edge);
            const roles = asSet(filter.role);
            const sources = asSet(filter.sources);
            const out: Incoming[] = [];
            for (const edge of to.get(ref.table) ?? []) {
                if (!matches(edge, edgeIds, roles) || (sources && !sources.has(edge.source))) continue;
                for (const row of reverseIndex(edge)?.get(ref.table)?.get(ref.key) ?? []) out.push({edge, table: edge.source, row});
            }
            return out;
        },
        resolve(ref) {
            return keyIndex(ref.table)?.get(ref.key) as never;
        },
        edgesFrom: table => from.get(table) ?? [],
        edgesTo: table => to.get(table) ?? [],
    };
}

/** Distinct rows of `incoming`, keeping first-seen order (a row can reference an object through several edges). */
export function distinctRows<R>(incoming: readonly Incoming<R>[]): R[] {
    const seen = new Set<R>();
    for (const i of incoming) seen.add(i.row);
    return [...seen];
}

/** Variant name → ordinal of a generated C-style enum type (`EnemyType`), the form enum keys take. */
export function enumOrdinals(type: {readonly algebraicType: AlgebraicType}): Record<string, number> {
    const t = type.algebraicType;
    if (t.tag !== "Sum") throw new Error("enumOrdinals needs a sum type");
    return Object.fromEntries(t.value.variants.map((v, i) => [v.name!, i]));
}
