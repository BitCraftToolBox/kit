/**
 * Runtime relation graph over loaded rows: outgoing refs of a row, incoming references to an
 * object, multi-step paths and ref resolution. Indexes are built lazily and kept until a table's row
 * array changes identity, so callers pass the current arrays on every read and never hold the indexes.
 */
import type {AlgebraicType} from "spacetimedb";
import type {Role} from "./spec.ts";

/**
 * A primary key value. The graph compares keys by value after turning a bigint within the safe
 * integer range into a number, so a `u64` reference meets an `i32` key (`player_action_state.target`).
 */
export type Key = number | bigint | string;

const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const normalize = (key: Key): Key => (typeof key === "bigint" && key >= MIN_SAFE && key <= MAX_SAFE ? Number(key) : key);

/** A reference to one object: its table and primary key (enum keys by ordinal). */
export interface Ref {
    table: string;
    key: Key;
}

export interface RelationEdge<Id extends string = string> {
    id: Id;
    source: string;
    targets: readonly string[];
    role: Role;
    list: boolean;
    /** Calls `emit` once per reference the row holds through this edge. */
    refs(row: any, emit: (table: string, key: Key) => void): void;
}

export interface EdgeFilter<Id extends string = string> {
    edge?: Id | readonly Id[];
    role?: Role | readonly Role[];
}

export interface RelationGraphOptions<Id extends string = string> {
    edges: readonly RelationEdge<Id>[];
    /** Primary key of each table the graph resolves into. */
    keys: Readonly<Record<string, (row: any) => Key>>;
    /**
     * The current rows of a table, or `undefined` when it is not loaded. Called on every query, so a
     * reactive source (a Solid table accessor) makes the queries reactive.
     */
    rows(table: string): readonly object[] | undefined;
}

/** A row and its table. */
export interface Located<R = any> {
    table: string;
    row: R;
}

export interface Incoming<R = any, Id extends string = string> extends Located<R> {
    edge: RelationEdge<Id>;
}

export interface Outgoing<Id extends string = string> {
    edge: RelationEdge<Id>;
    ref: Ref;
}

/** One step of `follow`: back along edges to the rows holding them, or forward along them to the rows they name. */
export type FollowStep<Id extends string = string> = {in: Id | readonly Id[]} | {out: Id | readonly Id[]};

export interface RelationGraph<Id extends string = string> {
    /** References `row` (from `table`) holds, in edge order. */
    out(table: string, row: object, filter?: EdgeFilter<Id>): Outgoing<Id>[];
    /** Rows that reference `ref`, once per (edge, row), in edge then row order. */
    in(ref: Ref, filter?: EdgeFilter<Id> & {sources?: readonly string[]}): Incoming<any, Id>[];
    /**
     * Rows that reference any of `refs`, each once: by source table in the order edges first reach
     * it, then in the table's row order.
     */
    inAll<R = any>(refs: readonly Ref[], filter?: EdgeFilter<Id> & {sources?: readonly string[]}): Located<R>[];
    /**
     * Rows reached from `start` by taking each step in turn, distinct per step and in first-seen order.
     * An `{in}` step after the first, or from a `Located` start, needs the current rows' keys, so
     * those tables need a `keys` entry (the generated `TABLE_KEYS` has one for every keyed edge table).
     */
    follow<R = any>(start: Ref | Located, steps: readonly FollowStep<Id>[]): Located<R>[];
    /** The row `ref` points at, if its table is loaded and has it. */
    resolve<R = any>(ref: Ref): R | undefined;
    /** The ref of a row, if its table has a key. */
    refOf(table: string, row: object): Ref | undefined;
    /** Edges leaving / entering a table. */
    edgesFrom(table: string): readonly RelationEdge<Id>[];
    edgesTo(table: string): readonly RelationEdge<Id>[];
}

const asSet = <T>(v: T | readonly T[] | undefined): Set<T> | undefined =>
    v === undefined ? undefined : new Set(Array.isArray(v) ? v : [v as T]);
const asArray = <T>(v: T | readonly T[]): readonly T[] => (Array.isArray(v) ? v : [v as T]);

export function createRelationGraph<Id extends string>(options: RelationGraphOptions<Id>): RelationGraph<Id> {
    const {edges, keys, rows} = options;
    const from = new Map<string, RelationEdge<Id>[]>();
    const to = new Map<string, RelationEdge<Id>[]>();
    for (const e of edges) {
        (from.get(e.source) ?? from.set(e.source, []).get(e.source)!).push(e);
        for (const t of new Set(e.targets)) (to.get(t) ?? to.set(t, []).get(t)!).push(e);
    }

    // rows array → primary key index
    const keyIndexes = new WeakMap<readonly object[], Map<Key, object>>();
    // edge → (source rows array → target table → key → rows)
    const reverse = new Map<RelationEdge<Id>, WeakMap<readonly object[], Map<string, Map<Key, object[]>>>>();

    const keyIndex = (table: string): Map<Key, object> | undefined => {
        const list = rows(table);
        const keyOf = keys[table];
        if (!list || !keyOf) return undefined;
        let index = keyIndexes.get(list);
        if (!index) {
            index = new Map();
            for (const row of list) index.set(normalize(keyOf(row)), row);
            keyIndexes.set(list, index);
        }
        return index;
    };

    const reverseIndex = (edge: RelationEdge<Id>): Map<string, Map<Key, object[]>> | undefined => {
        const list = rows(edge.source);
        if (!list) return undefined;
        let byRows = reverse.get(edge);
        if (!byRows) reverse.set(edge, byRows = new WeakMap());
        let index = byRows.get(list);
        if (!index) {
            const built = new Map<string, Map<Key, object[]>>();
            for (const row of list) {
                edge.refs(row, (table, raw) => {
                    const key = normalize(raw);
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

    // rows array → row → position
    const positions = new WeakMap<readonly object[], Map<object, number>>();
    const positionOf = (table: string, row: object): number => {
        const list = rows(table);
        if (!list) return 0;
        let index = positions.get(list);
        if (!index) positions.set(list, index = new Map(list.map((r, i) => [r, i])));
        return index.get(row) ?? 0;
    };

    const matches = (e: RelationEdge<Id>, edgeIds?: Set<string>, roles?: Set<Role>) =>
        (!edgeIds || edgeIds.has(e.id)) && (!roles || roles.has(e.role));

    const graph: RelationGraph<Id> = {
        out(table, row, filter = {}) {
            const edgeIds = asSet<string>(filter.edge);
            const roles = asSet(filter.role);
            const out: Outgoing<Id>[] = [];
            for (const edge of from.get(table) ?? []) {
                if (!matches(edge, edgeIds, roles)) continue;
                edge.refs(row, (t, key) => out.push({edge, ref: {table: t, key: normalize(key)}}));
            }
            return out;
        },
        in(ref, filter = {}) {
            const edgeIds = asSet<string>(filter.edge);
            const roles = asSet(filter.role);
            const sources = asSet(filter.sources);
            const out: Incoming<any, Id>[] = [];
            for (const edge of to.get(ref.table) ?? []) {
                if (!matches(edge, edgeIds, roles) || (sources && !sources.has(edge.source))) continue;
                for (const row of reverseIndex(edge)?.get(ref.table)?.get(normalize(ref.key)) ?? []) out.push({edge, table: edge.source, row});
            }
            return out;
        },
        inAll(refs, filter = {}) {
            const tableOrder = new Map<string, number>();
            const hits = new Map<object, Located>();
            for (const ref of refs) {
                for (const i of graph.in(ref, filter)) {
                    if (!tableOrder.has(i.table)) tableOrder.set(i.table, tableOrder.size);
                    if (!hits.has(i.row)) hits.set(i.row, {table: i.table, row: i.row});
                }
            }
            return [...hits.values()].sort((a, b) =>
                tableOrder.get(a.table)! - tableOrder.get(b.table)! || positionOf(a.table, a.row) - positionOf(b.table, b.row));
        },
        follow(start, steps) {
            let refs: Ref[] = "row" in start ? [] : [start];
            let frontier: Located[] = "row" in start ? [start] : [];
            for (const step of steps) {
                const next = new Map<object, Located>();
                const add = (l: Located) => {
                    if (!next.has(l.row)) next.set(l.row, l);
                };
                if ("in" in step) {
                    const edge = asArray(step.in);
                    const targets = refs.length ? refs : frontier.flatMap(l => graph.refOf(l.table, l.row) ?? []);
                    for (const ref of targets) for (const i of graph.in(ref, {edge})) add({table: i.table, row: i.row});
                } else {
                    const edge = asArray(step.out);
                    const current = refs.length
                        ? refs.flatMap(ref => {
                            const row = graph.resolve(ref);
                            return row ? [{table: ref.table, row}] : [];
                        })
                        : frontier;
                    for (const l of current) {
                        for (const o of graph.out(l.table, l.row, {edge})) {
                            const row = graph.resolve(o.ref);
                            if (row) add({table: o.ref.table, row});
                        }
                    }
                }
                refs = [];
                frontier = [...next.values()];
            }
            return frontier;
        },
        resolve(ref) {
            return keyIndex(ref.table)?.get(normalize(ref.key)) as never;
        },
        refOf(table, row) {
            const keyOf = keys[table];
            return keyOf ? {table, key: normalize(keyOf(row))} : undefined;
        },
        edgesFrom: table => from.get(table) ?? [],
        edgesTo: table => to.get(table) ?? [],
    };
    return graph;
}

/** Distinct rows, keeping first-seen order (a row can reference an object through several edges). */
export function distinctRows<R>(located: readonly {row: R}[]): R[] {
    const seen = new Set<R>();
    for (const l of located) seen.add(l.row);
    return [...seen];
}

/** Variant name → ordinal of a generated C-style enum type (`EnemyType`), the form enum keys take. */
export function enumOrdinals(type: {readonly algebraicType: AlgebraicType}): Record<string, number> {
    const t = type.algebraicType;
    if (t.tag !== "Sum") throw new Error("enumOrdinals needs a sum type");
    return Object.fromEntries(t.value.variants.map((v, i) => [v.name!, i]));
}
