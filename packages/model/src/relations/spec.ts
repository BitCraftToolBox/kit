/**
 * The relation spec format: which schema fields reference which tables. Keys use schema names
 * (snake_case tables and fields, PascalCase types and variants). `relgen` checks every key against
 * the schema, so a typo fails the run instead of silently dropping an edge.
 */

/**
 * What an edge means, for consumers that ask by meaning rather than by edge (`g.in(ref, {role})`).
 * `ref` is the default: a plain reference with no stronger meaning.
 */
export type Role =
    | "ref"
    | "produces" | "consumes"
    | "requires" | "blocks" | "discovers"
    | "rewards" | "contains" | "spawns" | "unlocks";

/** A target table, optionally limited to a range of cereal-data version tags (min inclusive, max exclusive). */
export type TableTarget = string | {table: string; since?: string; until?: string};

export interface EdgeOptions {
    role?: Role;
    /** Why the edge exists or what is odd about it; carried into the lockfile. */
    note?: string;
}

/** Points at one table, or at any of several (a generic `entity_id`). */
export interface RefTarget extends EdgeOptions {
    to: TableTarget | TableTarget[];
}

/**
 * The target depends on a sibling enum field of the same struct: `ItemStack.item_id` is an
 * `item_desc` id when `item_type` is `Item` and a `cargo_desc` id when it is `Cargo`.
 */
export interface PolyTarget extends EdgeOptions {
    poly: string;
    cases: Record<string, string | null>;
}

/** A field that looks like a reference but is not one, or that the game does not read. */
export interface Ignored {
    ignore: string;
}

export type TargetSpec = TableTarget | TableTarget[] | RefTarget | PolyTarget | Ignored;

export interface RelationSpec {
    /** Table name prefixes left out entirely (neither sources nor targets). */
    ignoreTables: string[];
    /** By named struct type and field, wherever the struct appears. */
    types: Record<string, Record<string, TargetSpec>>;
    /**
     * By named sum type and variant, for scalar payloads. A variant whose payload is a struct is
     * walked into without an entry; `ignored` covers variants whose scalar payload is not an id.
     */
    unions: Record<string, Record<string, TargetSpec>>;
    /**
     * A C-style enum whose ordinal is the primary key of a table (`EnemyType` → `enemy_desc.enemy_type`).
     * A `None` variant references nothing.
     */
    enums: Record<string, string>;
    /**
     * By `table.path` (exact, the highest priority) or `*.leaf` (the last path segment in any table).
     * Paths are dotted, with array levels left out and sum variants written `Variant_`.
     */
    fields: Record<string, TargetSpec>;
    /**
     * Roles for edges the entry itself gives none. Keys: `table.path` prefix, `*.field` (a row field
     * in any table) or `Type.field`. The longest matching `table.path` wins, then `Type.field`, then `*.field`.
     * Unlike `*.leaf` in `fields` (the last path segment), `*.field` here is the first one, so
     * `*.output` covers every leaf under a row's `output`.
     */
    roles: Record<string, Role>;
    /**
     * Table globs (`*` wildcard) that need an entry for every id-like field: there a name-based
     * heuristic match is only proposed, and an unmapped field fails `relgen --check`. In other
     * tables heuristic matches become edges.
     */
    strict: string[];
}

export const ignored = (reason: string): Ignored => ({ignore: reason});
export const poly = (field: string, cases: Record<string, string | null>, options: EdgeOptions = {}): PolyTarget =>
    ({poly: field, cases, ...options});
export const ref = (to: TableTarget | TableTarget[], options: EdgeOptions = {}): RefTarget => ({to, ...options});

export const isIgnored = (t: TargetSpec): t is Ignored => typeof t === "object" && !Array.isArray(t) && "ignore" in t;
export const isPoly = (t: TargetSpec): t is PolyTarget => typeof t === "object" && !Array.isArray(t) && "poly" in t;
export const isRef = (t: TargetSpec): t is RefTarget => typeof t === "object" && !Array.isArray(t) && "to" in t;

/** `*` matches any run of characters. */
export function globMatch(pattern: string, name: string): boolean {
    const re = new RegExp(`^${pattern.split("*").map(s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    return re.test(name);
}
