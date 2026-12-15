/**
 * Value-based proposals: which table's primary keys an integer field's values fall into. Checked for
 * fields relgen left without an edge (`UNMAPPED`/`unreviewed`: at least half the sampled values must
 * be keys) and for any other unmapped integer whose name shares a word with the target table
 * (`chest_rarity` → `chest_rarity_desc`: at least 90 %). Advisory only, like the name heuristics:
 * accepting one means adding a spec entry. Rows are cereal-style JSON (snake_case keys, sum variants
 * as `{"Variant_": value}`).
 */
import type {RelgenResult} from "./relgen.ts";
import {INTEGER_PRIMS, migrationBase, type SchemaModel} from "./schema.ts";

export interface ValueProposal {
    table: string;
    path: string;
    target: string;
    /** Share of the sampled values that are keys of `target`. */
    matchRate: number;
    /** Share of `target`'s keys the sample hits: high for a tight match, low for a table many fields point into. */
    reverseRate: number;
    /** Other targets in the same match-rate tier. */
    alternates: string[];
    sampleSize: number;
    isList: boolean;
}

export interface ValueProposalOptions {
    /** Tables preferred when several tie (ECS center tables for generic entity ids). */
    preferred?: ReadonlySet<string>;
    /** Rows sampled per table. */
    sample?: number;
}

type JsonRow = Record<string, unknown>;

/** Every value at a dotted path, flattening arrays at any level. */
export function valuesAt(row: unknown, path: string): unknown[] {
    let cur: unknown[] = [row];
    for (const seg of path.split(".")) {
        const next: unknown[] = [];
        for (const v of cur) {
            if (Array.isArray(v)) {
                for (const el of v) if (el && typeof el === "object") next.push((el as JsonRow)[seg]);
            } else if (v && typeof v === "object") {
                next.push((v as JsonRow)[seg]);
            }
        }
        cur = next;
    }
    return cur.flatMap(v => (Array.isArray(v) ? v : [v]));
}

export function proposeFromValues(
    schema: SchemaModel,
    result: Pick<RelgenResult, "edges" | "lock">,
    rows: ReadonlyMap<string, readonly JsonRow[]>,
    options: ValueProposalOptions = {},
): ValueProposal[] {
    const sample = options.sample ?? 500;
    const mapped = new Set(result.edges.map(e => e.id));
    const keySets = new Map<string, Set<unknown>>();
    for (const [table, list] of rows) {
        const pk = schema.tables.get(table)?.primaryKey;
        if (!pk || !list.length) continue;
        keySets.set(table, new Set(list.map(r => String(r[pk]))));
    }

    const out: ValueProposal[] = [];
    for (const [table, list] of rows) {
        const info = schema.tables.get(table);
        if (!info || !list.length) continue;
        for (const leaf of info.leaves) {
            if (!leaf.prim || !INTEGER_PRIMS.has(leaf.prim) || leaf.path === info.primaryKey) continue;
            if (mapped.has(`${table}.${leaf.path}`) || result.lock[table]?.[leaf.path]?.startsWith("ignored")) continue;
            // Id-like fields relgen tracks, or any field whose name shares a word with the target
            // (`chest_rarity` → `chest_rarity_desc`); other integers are counts and sizes.
            const lockLine = result.lock[table]?.[leaf.path];
            const unmapped = !!lockLine && (lockLine.startsWith("UNMAPPED") || lockLine.startsWith("unreviewed"));
            const words = new Set(leaf.path.slice(leaf.path.lastIndexOf(".") + 1).split("_").map(w => w.replace(/ies$/, "y").replace(/s$/, "")));
            const values = new Set<string>();
            for (const row of list.slice(0, sample)) {
                for (const v of valuesAt(row, leaf.path)) if (v !== null && v !== undefined && v !== 0 && v !== "0") values.add(String(v));
            }
            if (!values.size) continue;
            if (values.size <= 6 && [...values].every(v => /^\d+$/.test(v) && Number(v) <= 10)) continue;
            const isEntity = /(^|_)entity_ids?$/.test(leaf.path);
            const scored: {name: string; forward: number; reverse: number; preferred: boolean}[] = [];
            for (const [target, keys] of keySets) {
                if (target === table || (isEntity && /_desc(_v\d+)?$/.test(target))) continue;
                let hits = 0;
                for (const v of values) if (keys.has(v)) hits++;
                const forward = hits / values.size;
                const named = migrationBase(target).base.replace(/_(desc|state)$/, "").split("_").some(w => w.length > 2 && words.has(w));
                if (forward >= (unmapped ? 0.5 : 0.9) && (unmapped || named)) scored.push({name: target, forward, reverse: hits / keys.size, preferred: !!options.preferred?.has(target)});
            }
            if (!scored.length) continue;
            const tier = (f: number) => Math.round(f * 100);
            scored.sort((a, b) => tier(b.forward) - tier(a.forward) || Number(b.preferred) - Number(a.preferred)
                || b.reverse - a.reverse || a.name.localeCompare(b.name));
            const best = scored[0]!;
            out.push({
                table, path: leaf.path, target: best.name, matchRate: best.forward, reverseRate: best.reverse,
                alternates: scored.slice(1).filter(s => tier(s.forward) === tier(best.forward)).slice(0, 4).map(s => s.name),
                sampleSize: values.size, isList: leaf.inList,
            });
        }
    }
    return out;
}
