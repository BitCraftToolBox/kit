import type {AlgebraicType} from "spacetimedb";

/** Shared empty array, so an unloaded table keeps a stable identity for `memoByRows`. */
const NO_ROWS: readonly never[] = [];

/**
 * Wraps `build` so it reruns only when the row array's *identity* changes. Stores hand out a new
 * array only when the data (or, for translated tables, the locale) changed, so this is as cheap as
 * a memo.
 *
 * Deliberately a plain closure, not a Solid `createMemo`. Lookups are cached for the life of a
 * table but first requested by whichever component needs them first; a memo would be owned by that
 * component and freeze at its last value once the component unmounts. A closure has no owner and
 * stays reactive by transitivity: called in a tracked scope, it reads `rows()`, which subscribes the
 * caller. On the server it also avoids pinning the first request's rows for the isolate's life.
 */
export function memoByRows<Row, Out>(rows: () => readonly Row[] | undefined, build: (rows: readonly Row[]) => Out): () => Out {
    let last: readonly Row[] | undefined;
    let cached: Out;
    return () => {
        const current = rows() ?? NO_ROWS;
        if (current !== last) {
            last = current;
            cached = build(current);
        }
        return cached;
    };
}

/** A field to key a lookup by. Its values should be numbers or strings; other values become keys as-is. */
export type KeyField<Row> = keyof Row & string;

/** The key type of a lookup keyed by `K`. */
export type KeyOf<Row, K extends keyof Row> = Row[K] & (string | number);

const isZero = (key: unknown) => key === 0 || key === 0n;

/** `field` → row; later rows win. Skips `null`/`undefined` keys, and `0`/`0n` unless `allowZero` (0 means "none" in most id columns). */
export function indexBy<Row, K extends KeyField<Row>>(rows: readonly Row[], field: K, allowZero = false): Map<KeyOf<Row, K>, Row> {
    const map = new Map<KeyOf<Row, K>, Row>();
    for (const row of rows) {
        const key = row[field] as KeyOf<Row, K>;
        if (key != null && (allowZero || !isZero(key))) map.set(key, row);
    }
    return map;
}

/** `field` → rows sharing it, in row order. Same key rules as `indexBy`. */
export function groupBy<Row, K extends KeyField<Row>>(rows: readonly Row[], field: K, allowZero = false): Map<KeyOf<Row, K>, Row[]> {
    const map = new Map<KeyOf<Row, K>, Row[]>();
    for (const row of rows) {
        const key = row[field] as KeyOf<Row, K>;
        if (key == null || (!allowZero && isZero(key))) continue;
        const group = map.get(key);
        if (group) group.push(row);
        else map.set(key, [row]);
    }
    return map;
}

/**
 * Variant name → ordinal for a sum-typed field (or an array of one) of a product row type. Converts
 * a tag such as `{tag: "GrassBird"}` into the number another table uses as its key
 * (`EnemyDesc.enemyType`).
 */
export function tagOrdinals(rowType: AlgebraicType, field: string): Map<string, number> {
    if (rowType.tag !== "Product") throw new Error(`[static-data] tagOrdinals needs a product type, got ${rowType.tag}`);
    const element = rowType.value.elements.find(e => e.name === field);
    if (!element) throw new Error(`[static-data] field '${field}' not found`);
    let type = element.algebraicType;
    if (type.tag === "Array") type = type.value;
    if (type.tag !== "Sum") throw new Error(`[static-data] field '${field}' is not a sum type`);
    return new Map(type.value.variants.map((v, i) => [v.name!, i]));
}
