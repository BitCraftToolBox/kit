/**
 * relgen: resolves a relation spec against a schema into edges, plus a lock of every id-like
 * field and how it was resolved. Pure; the CLI and cereal's generator do the file I/O.
 */
import {INTEGER_PRIMS, type Leaf, migrationBase, migrationInfo, type PathStep, type SchemaModel} from "./schema.ts";
import {
    type EdgeOptions, globMatch, isIgnored, isPoly, isRef, type RelationSpec, type Role, type TableTarget, type TargetSpec,
} from "./spec.ts";

export type EdgeOrigin = "field" | "type" | "union" | "leaf" | "enum" | "heuristic";

export interface EdgeTarget {
    table: string;
    /** The target's key column (its primary key); unset for key-less tables and views. */
    key?: string;
    /** Set when the key column is a C-style enum: values compare by that enum's ordinal. */
    keyEnum?: string;
    /** For a polymorphic edge, the discriminator value that selects this target. */
    when?: string;
}

export interface Edge {
    /** `table.path`; one edge per source field. */
    id: string;
    source: string;
    path: string;
    steps: PathStep[];
    isList: boolean;
    targets: EdgeTarget[];
    /** Polymorphic edges: the sibling enum field that picks the target, and values that point nowhere. */
    discriminator?: {path: string; field: string; js: string; nullCases: string[]};
    /** Set when the source field is a C-style enum whose ordinal is the target key. */
    sourceEnum?: string;
    role: Role;
    origin: EdgeOrigin;
    note?: string;
}

/** cereal's `ForeignKeyMapping`, plus the edge id, role and origin. */
export interface EdgeJson {
    id: string;
    sourceTable: string;
    sourceField: string;
    targetTable: string;
    targetField?: string;
    isList: boolean;
    targetTables?: string[];
    enumConversion?: string;
    conditionalTargets?: {whenField: string; whenValue: string; targetTable: string | null}[];
    role: Role;
    origin: EdgeOrigin;
}

export interface Proposal {
    table: string;
    path: string;
    target: string;
    reason: string;
}

export interface RelgenOptions {
    /** cereal-data version tag, for targets limited with `since`/`until`. */
    versionTag?: string;
    /**
     * Accept heuristic matches in strict tables too, as edges with origin `heuristic`. For schemas
     * the spec was not reviewed against: historical snapshots have fields the spec never covered.
     */
    acceptHeuristics?: boolean;
    /**
     * Fail on spec entries that match nothing in the schema. Use for the current schema; historical
     * schemas legitimately lack newer fields.
     */
    strictSpec?: boolean;
}

export interface RelgenResult {
    edges: Edge[];
    /** Heuristic matches that were not accepted as edges. */
    proposals: Proposal[];
    /**
     * table → path → resolution, for every id-like or mapped field:
     * - `-> table` (with role, note): an edge from a spec entry;
     * - `-> table (heuristic, unreviewed)`: a name match accepted without a spec entry (non-strict
     *   tables, or every table with `acceptHeuristics`);
     * - `ignored: reason`;
     * - `no edge: reason`: a spec entry matched but gave no target in this schema or version;
     * - `UNMAPPED` (strict tables, fails `relgen --check`) or `unreviewed` (other tables), either
     *   with `(proposed: table, reason)` when a name heuristic matched but was not accepted.
     */
    lock: Record<string, Record<string, string>>;
    /** Id-like fields with no mapping, in tables the spec marks strict. */
    unmapped: string[];
    /** Id-like fields in non-strict tables that no spec entry covers and no heuristic accepted. */
    unreviewed: string[];
    /** Spec entries that matched nothing, or targets that do not exist. */
    problems: string[];
}

const leafName = (path: string) => path.slice(path.lastIndexOf(".") + 1);

/** Whether the spec marks a table strict; `_vN` tables count as their base (`foo_desc_v2` is `foo_desc`). */
export function isStrictTable(spec: Pick<RelationSpec, "strict">, table: string): boolean {
    const base = migrationBase(table).base;
    return spec.strict.some(g => globMatch(g, base));
}

/** Inclusive min, exclusive max; tags are `YYYY-MM-DD` with an optional `-N` patch suffix. */
export function versionTagInRange(tag: string, since?: string, until?: string): boolean {
    const split = (t: string) => {
        const m = t.match(/^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/);
        return m ? [m[1]!, m[2] ? parseInt(m[2], 10) : 0] as const : undefined;
    };
    const cur = split(tag);
    if (!cur) return true;
    const cmp = (a: readonly [string, number], b: readonly [string, number]) =>
        a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] - b[1];
    if (since) {
        const s = split(since);
        if (s && cmp(cur, s) < 0) return false;
    }
    if (until) {
        const u = split(until);
        if (u && cmp(cur, u) >= 0) return false;
    }
    return true;
}

export function relgen(schema: SchemaModel, spec: RelationSpec, options: RelgenOptions = {}): RelgenResult {
    const problems: string[] = [];
    // Historical schemas legitimately lack newer tables, fields and variants.
    const specProblem = (message: string) => {
        if (options.strictSpec) problems.push(message);
    };
    const {resolveCurrent, isSuperseded} = migrationInfo(schema.tables.keys());
    const isIgnoredTable = (name: string) => spec.ignoreTables.some(p => name.startsWith(p));
    const excluded = (name: string) => isIgnoredTable(name) || isSuperseded(name);
    const used = new Set<string>();

    // ── name heuristics (cereal's pass 3, schema-only) ──
    const baseToDesc = new Map<string, string>();
    const baseToState = new Map<string, string>();
    const baseToAny = new Map<string, string>();
    for (const name of schema.tables.keys()) {
        if (excluded(name)) continue;
        const {base} = migrationBase(name);
        const desc = base.match(/^(.*)_desc$/);
        const state = base.match(/^(.*)_state$/);
        const key = desc?.[1] ?? state?.[1] ?? base;
        if (desc) baseToDesc.set(key, name);
        if (state && !baseToState.has(key)) baseToState.set(key, name);
        if (!baseToAny.has(key)) baseToAny.set(key, name);
    }
    const heuristicTarget = (leaf: Leaf): {target: string; reason: string} | undefined => {
        const name = leafName(leaf.path);
        const entity = name.match(/^(.+)_entity_ids?$/);
        if (entity) {
            const t = baseToState.get(entity[1]!);
            return t ? {target: t, reason: "entity name"} : undefined;
        }
        if (name.endsWith("_")) {
            const camel = name.slice(0, -1);
            const snake = camel.replace(/([A-Z])/g, m => `_${m.toLowerCase()}`).replace(/^_/, "");
            const t = baseToAny.get(snake) ?? baseToAny.get(camel.toLowerCase());
            return t ? {target: t, reason: "variant name"} : undefined;
        }
        const singular = (w: string) => w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.endsWith("s") ? w.slice(0, -1) : w;
        let base: string;
        if (name.endsWith("_id")) base = name.slice(0, -3);
        else if (name.endsWith("_ids")) base = name.slice(0, -4);
        else if (name.endsWith("_type")) base = name;
        else if (leaf.scalarList) base = name.split("_").map(singular).join("_");
        else return undefined;
        base = base.replace(/_description$/, "").replace(/^description$/, "");
        const parts = base.split("_").filter(Boolean);
        for (let start = 0; start < parts.length; start++) {
            for (let end = parts.length; end > start; end--) {
                const t = baseToDesc.get(parts.slice(start, end).join("_"));
                if (t) return {target: t, reason: "field name"};
            }
        }
        return undefined;
    };

    // ── targets ──
    const keyOf = (table: string) => {
        const info = schema.tables.get(table)!;
        return {key: info.primaryKey, keyEnum: info.primaryKeyEnum};
    };
    const resolveTables = (raw: TableTarget[], where: string): string[] => {
        const out: string[] = [];
        for (const t of raw) {
            const {table, since, until} = typeof t === "string" ? {table: t} : t;
            if (options.versionTag && !versionTagInRange(options.versionTag, since, until)) continue;
            const current = resolveCurrent(table);
            if (!schema.tables.has(current) || excluded(current)) {
                specProblem(`${where}: target table "${table}" does not exist or is excluded`);
                continue;
            }
            if (!out.includes(current)) out.push(current);
        }
        return out;
    };

    const edges: Edge[] = [];
    const proposals: Proposal[] = [];
    const lock: Record<string, Record<string, string>> = {};
    const unmapped: string[] = [];
    const unreviewed: string[] = [];

    // Role keys: `table.path` matches a path prefix, `Type.field` a struct field, and `*.field` the
    // first path segment (a row field). In `fields`, by contrast, `*.leaf` is the last segment.
    const roleFor = (table: string, leaf: Leaf): Role | undefined => {
        const base = migrationBase(table).base;
        let best: {len: number; role: Role} | undefined;
        for (const [key, role] of Object.entries(spec.roles)) {
            const dot = key.indexOf(".");
            const head = key.slice(0, dot);
            const rest = key.slice(dot + 1);
            if (head !== table && head !== base) continue;
            if (leaf.path === rest || leaf.path.startsWith(`${rest}.`)) {
                used.add(`roles:${key}`);
                if (!best || rest.length > best.len) best = {len: rest.length, role};
            }
        }
        if (best) return best.role;
        if (leaf.owner) {
            const key = `${leaf.owner.type}.${leaf.owner.field}`;
            if (key in spec.roles) {
                used.add(`roles:${key}`);
                return spec.roles[key];
            }
        }
        const top = `*.${leaf.path.split(".")[0]}`;
        if (top in spec.roles) {
            used.add(`roles:${top}`);
            return spec.roles[top];
        }
        return undefined;
    };

    for (const [table, info] of schema.tables) {
        if (excluded(table)) continue;
        const base = migrationBase(table).base;
        const strict = isStrictTable(spec, table);
        const leaves = new Map(info.leaves.map(l => [l.path, l]));

        for (const leaf of info.leaves) {
            const name = leafName(leaf.path);
            const isInt = !!leaf.prim && INTEGER_PRIMS.has(leaf.prim);
            // A table's own key is tracked only when something maps it (`equipment_desc.item_id`).
            const ownKey = leaf.path === info.primaryKey && (heuristicTarget(leaf)?.target ?? table) === table;
            const idLike = isInt && !ownKey && (/_ids?$/.test(name) || /_type$/.test(name) || !!leaf.union || leaf.scalarList);

            // Find the most specific spec entry for this leaf.
            let spec_: TargetSpec | undefined;
            let origin: EdgeOrigin | undefined;
            let usedKey: string | undefined;
            const tryKey = (k: string, o: EdgeOrigin, v: TargetSpec | undefined) => {
                if (spec_ === undefined && v !== undefined) {
                    spec_ = v;
                    origin = o;
                    usedKey = k;
                }
            };
            tryKey(`fields:${table}.${leaf.path}`, "field", spec.fields[`${table}.${leaf.path}`]);
            tryKey(`fields:${base}.${leaf.path}`, "field", spec.fields[`${base}.${leaf.path}`]);
            if (leaf.union) tryKey(`unions:${leaf.union.type}.${leaf.union.variant}`, "union", spec.unions[leaf.union.type]?.[leaf.union.variant]);
            if (leaf.owner && !leaf.union) tryKey(`types:${leaf.owner.type}.${leaf.owner.field}`, "type", spec.types[leaf.owner.type]?.[leaf.owner.field]);
            if (!name.endsWith("_")) tryKey(`fields:*.${name}`, "leaf", spec.fields[`*.${name}`]);
            if (leaf.enumName && spec.enums[leaf.enumName] !== undefined) tryKey(`enums:${leaf.enumName}`, "enum", spec.enums[leaf.enumName]);

            const record = (line: string) => ((lock[table] ??= {})[leaf.path] = line);

            if (spec_ !== undefined) {
                // Once a spec entry matches, the field is decided by it: no heuristic fallback, even
                // when the entry yields no target here (version range, a table this schema lacks).
                used.add(usedKey!);
                const where = `${table}.${leaf.path}`;
                if (isIgnored(spec_)) {
                    record(`ignored: ${spec_.ignore}`);
                    continue;
                }
                const options_: EdgeOptions = isRef(spec_) || isPoly(spec_) ? spec_ : {};
                const role = options_.role ?? roleFor(table, leaf) ?? "ref";
                const note = options_.note;
                let edge: Edge | undefined;
                if (isPoly(spec_)) {
                    const discPath = leaf.parentPath ? `${leaf.parentPath}.${spec_.poly}` : spec_.poly;
                    const disc = leaves.get(discPath);
                    if (!disc?.enumName) {
                        const reason = `discriminator "${spec_.poly}" is not an enum field beside it`;
                        specProblem(`${where}: ${reason}`);
                        record(`no edge: ${reason}`);
                        continue;
                    }
                    const targets: EdgeTarget[] = [];
                    const nullCases: string[] = [];
                    for (const [value, t] of Object.entries(spec_.cases)) {
                        if (!disc.enumVariants!.includes(value)) specProblem(`${where}: ${disc.enumName} has no variant "${value}"`);
                        if (t === null) {
                            nullCases.push(value);
                            continue;
                        }
                        const [resolved] = resolveTables([t], where);
                        if (resolved) targets.push({table: resolved, ...keyOf(resolved), when: value});
                    }
                    if (targets.length) {
                        const last = disc.steps[disc.steps.length - 1];
                        edge = {
                            id: where, source: table, path: leaf.path, steps: leaf.steps, isList: leaf.inList, targets,
                            discriminator: {path: discPath, field: spec_.poly, js: last?.kind === "field" ? last.js : spec_.poly, nullCases},
                            role, origin: origin!, note,
                        };
                    }
                } else {
                    const raw = isRef(spec_) ? spec_.to : spec_;
                    const tables = resolveTables(Array.isArray(raw) ? raw : [raw as TableTarget], where);
                    if (tables.length) {
                        edge = {
                            id: where, source: table, path: leaf.path, steps: leaf.steps, isList: leaf.inList,
                            targets: tables.filter(t => t !== table || leaf.path !== info.primaryKey).map(t => ({table: t, ...keyOf(t)})),
                            sourceEnum: leaf.enumName,
                            role, origin: origin!, note,
                        };
                    }
                }
                if (edge && edge.targets.length) {
                    edges.push(edge);
                    record(describe(edge));
                } else {
                    record(options.versionTag ? `no edge: no target in ${options.versionTag}` : "no edge: no target in this schema");
                }
                continue;
            }

            if (!idLike) continue;
            const h = heuristicTarget(leaf);
            if (h && h.target !== table) {
                // A list matched only by its singularized name (`biomes`) is too often packed data or
                // counts to accept without review; `*_ids` lists are accepted like scalars.
                const accept = (options.acceptHeuristics || !strict) && (!leaf.scalarList || /_ids?$/.test(name));
                if (accept) {
                    const edge: Edge = {
                        id: `${table}.${leaf.path}`, source: table, path: leaf.path, steps: leaf.steps, isList: leaf.inList,
                        targets: [{table: h.target, ...keyOf(h.target)}], role: roleFor(table, leaf) ?? "ref", origin: "heuristic",
                    };
                    edges.push(edge);
                    record(describe(edge));
                    continue;
                }
                proposals.push({table, path: leaf.path, target: h.target, reason: h.reason});
                record(`${strict ? "UNMAPPED" : "unreviewed"} (proposed: ${h.target}, ${h.reason})`);
            } else {
                record(strict ? "UNMAPPED" : "unreviewed");
            }
            (strict ? unmapped : unreviewed).push(`${table}.${leaf.path}`);
        }
    }

    // ── spec keys that matched nothing ──
    const report = (key: string, what: string) => {
        if (!used.has(key)) specProblem(`${what} matches nothing in the schema`);
    };
    for (const key of Object.keys(spec.fields)) report(`fields:${key}`, `fields["${key}"]`);
    for (const [type, fields] of Object.entries(spec.types)) {
        if (!schema.products.has(type)) specProblem(`types.${type}: no such struct type`);
        for (const f of Object.keys(fields)) report(`types:${type}.${f}`, `types.${type}.${f}`);
    }
    for (const [type, variants] of Object.entries(spec.unions)) {
        if (!schema.unions.has(type)) specProblem(`unions.${type}: no such sum type`);
        for (const v of Object.keys(variants)) report(`unions:${type}.${v}`, `unions.${type}.${v}`);
    }
    for (const e of Object.keys(spec.enums)) report(`enums:${e}`, `enums.${e}`);
    for (const key of Object.keys(spec.roles)) report(`roles:${key}`, `roles["${key}"]`);

    const sortedLock: Record<string, Record<string, string>> = {};
    for (const t of Object.keys(lock).sort()) {
        sortedLock[t] = Object.fromEntries(Object.entries(lock[t]!).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return {edges, proposals, lock: sortedLock, unmapped, unreviewed, problems};
}

function describe(e: Edge): string {
    const targets = e.discriminator
        ? `${e.targets.map(t => `${t.when}: ${t.table}`).join(", ")} by ${e.discriminator.field}`
        : e.targets.map(t => t.table).join(" | ");
    const extra = [e.role !== "ref" ? e.role : undefined, e.origin === "heuristic" ? "heuristic, unreviewed" : undefined, e.note]
        .filter(Boolean).join("; ");
    return `-> ${targets}${extra ? ` (${extra})` : ""}`;
}

/** cereal's manifest form of an edge. */
export function edgeJson(e: Edge): EdgeJson {
    const first = e.targets[0]!;
    const out: EdgeJson = {
        id: e.id,
        sourceTable: e.source,
        sourceField: e.path,
        targetTable: first.table,
        targetField: first.key,
        isList: e.isList,
        role: e.role,
        origin: e.origin,
    };
    if (e.discriminator) {
        out.conditionalTargets = [
            ...e.targets.map(t => ({whenField: e.discriminator!.path, whenValue: t.when!, targetTable: t.table as string | null})),
            ...e.discriminator.nullCases.map(v => ({whenField: e.discriminator!.path, whenValue: v, targetTable: null})),
        ];
    } else if (e.targets.length > 1) {
        out.targetTables = e.targets.map(t => t.table);
        delete out.targetField;
    }
    if (e.sourceEnum) out.enumConversion = e.sourceEnum;
    return out;
}
