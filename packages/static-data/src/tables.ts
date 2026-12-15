/**
 * Which tables and views count as "static" game data, and which region modules are scanned for the
 * per-region views. This file is the source of truth.
 *
 * KEEP IN SYNC: the same rules are copied by hand (with a comment pointing back here) in
 * - automata `scripts/bsatn/gamedata-bsatn.ts` (TS, no kit dependency)
 * - automata `scripts/sats-json/gamedata_sats_json.py`
 * - automata `scripts/cereal-cs/Program.cs`
 * Any change here must be copied to those three.
 */

/** `foo_desc` and its migrated `foo_desc_v2` forms. */
export const STATIC_DESC_PATTERN = /_desc(_v\d+)?$/;

/** Static tables whose names do not end in `_desc`. */
export const STATIC_EXTRA_TABLES: readonly string[] = ["claim_tile_cost"];

/**
 * Static views. They hold per-region data (each region module decides what it spawns), so the
 * static version is the union of their rows over `DEFAULT_SCAN_REGIONS`.
 */
export const STATIC_EXTRA_VIEWS: readonly string[] = ["compendium_resource_biomes"];

/** The regions in use (usually the middle 3x3 of the 5x5 grid). */
export const DEFAULT_SCAN_REGIONS: readonly number[] = [7, 8, 9, 12, 13, 14, 17, 18, 19];

/** True for a static table or view name (`*_desc[_vN]` or an extra). */
export function isStaticTable(name: string): boolean {
    return STATIC_DESC_PATTERN.test(name) || STATIC_EXTRA_TABLES.includes(name) || STATIC_EXTRA_VIEWS.includes(name);
}

/** True for a static view name; views live under `misc_exports` in the schema, not `tables`. */
export function isStaticView(name: string): boolean {
    return STATIC_EXTRA_VIEWS.includes(name);
}

/**
 * True for a schema table entry that is public and static. Private tables are never dumped. The
 * `_state` suffix needs no check: no state table matches the static names.
 */
export function isStaticSchemaTable(tbl: {name: string; table_access: Record<string, unknown>}): boolean {
    return "Public" in tbl.table_access && !isStaticView(tbl.name) && isStaticTable(tbl.name);
}

/**
 * Module names of the regions to scan, derived from the configured module by swapping its trailing
 * number (`idc-2` gives `idc-7`, ...). A module name without a trailing number is returned as is.
 */
export function regionModules(module: string, regions: readonly number[] = DEFAULT_SCAN_REGIONS): string[] {
    const m = module.match(/^(.*?)(\d+)$/);
    return m ? regions.map(r => `${m[1]}${r}`) : [module];
}
