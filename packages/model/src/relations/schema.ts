/**
 * A SpacetimeDB `RawModuleDefV9` schema (the bindings' `schema.json`, or a cereal-data snapshot's
 * `region_schema.json`) walked into per-table leaves: every scalar or enum a row holds, at any depth,
 * with its path.
 */

export interface AlgebraicType {
    Product?: {elements: ProductElement[]};
    Sum?: {variants: SumVariant[]};
    Array?: AlgebraicType;
    Ref?: number;
    [primitive: string]: unknown;
}
export interface ProductElement {
    name: {some: string} | null;
    algebraic_type: AlgebraicType;
}
export interface SumVariant {
    name: {some: string} | null;
    algebraic_type: AlgebraicType;
}
export interface SchemaTable {
    name: string;
    product_type_ref: number;
    primary_key: number[];
    table_access?: {Public?: unknown; Private?: unknown};
}
export interface ModuleSchema {
    typespace: {types: AlgebraicType[]};
    tables: SchemaTable[];
    types: {name: {scope: string[]; name: string}; ty: number}[];
    misc_exports?: unknown[];
}

/** One step from a row to a leaf, in the shape the TS bindings give rows. */
export type PathStep =
    | {kind: "field"; name: string; js: string}
    | {kind: "array"}
    | {kind: "option"}
    | {kind: "variant"; name: string};

export interface Leaf {
    /** Dotted snake_case path; array and option levels are transparent, sum variants are `Variant_`. */
    path: string;
    steps: PathStep[];
    inList: boolean;
    /** Primitive kind (`I32`, `U64`, `String`, …) or a special product (`Identity`, `Timestamp`, …). */
    prim?: string;
    /** Set when the leaf is a C-style enum. */
    enumName?: string;
    enumVariants?: string[];
    /** The named product type that declares this leaf, and its field name there. */
    owner?: {type: string; field: string};
    /** Set when the leaf is the scalar payload of a sum variant. */
    union?: {type: string; variant: string};
    /** True when the leaf itself is an array element (a list of scalars), not a field of a listed struct. */
    scalarList: boolean;
    /** Path of the product holding this leaf ("" for row fields). */
    parentPath: string;
}

export interface TableInfo {
    name: string;
    rowType: string | undefined;
    primaryKey: string | undefined;
    /** The primary key's enum type when the key is a C-style enum (`enemy_desc.enemy_type`). */
    primaryKeyEnum: string | undefined;
    isPublic: boolean;
    leaves: Leaf[];
}

export interface SchemaModel {
    tables: Map<string, TableInfo>;
    /** Every C-style enum, by type name. */
    enums: Map<string, string[]>;
    /** Every named product type and its field names. */
    products: Map<string, string[]>;
    /** Every named non-enum sum type and its variant names. */
    unions: Map<string, string[]>;
}

const SPECIAL_PRODUCTS: Record<string, string> = {
    __identity__: "Identity",
    __connection_id__: "ConnectionId",
    __timestamp_micros_since_unix_epoch__: "Timestamp",
    __time_duration_micros__: "TimeDuration",
    __uuid__: "Uuid",
};

/** The TS bindings' field name for a schema field (the SDK's `toCamelCase`). */
export function jsName(snake: string): string {
    const s = snake.replace(/[-_]+/g, "_").replace(/_([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());
    return s.charAt(0).toLowerCase() + s.slice(1);
}

const nameOf = (n: {some: string} | null | undefined): string | undefined => (n && "some" in n ? n.some : undefined);

function optionPayload(t: AlgebraicType): AlgebraicType | undefined {
    const v = t.Sum?.variants;
    if (!v || v.length !== 2) return undefined;
    const some = v.find(x => nameOf(x.name) === "some");
    return some && v.some(x => nameOf(x.name) === "none") ? some.algebraic_type : undefined;
}

function isUnit(t: AlgebraicType): boolean {
    return !!t.Product && t.Product.elements.length === 0;
}

function specialProduct(t: AlgebraicType): string | undefined {
    const els = t.Product?.elements;
    if (!els || els.length !== 1) return undefined;
    return SPECIAL_PRODUCTS[nameOf(els[0]!.name) ?? ""];
}

function primOf(t: AlgebraicType): string | undefined {
    for (const k of Object.keys(t)) if (k !== "Product" && k !== "Sum" && k !== "Array" && k !== "Ref") return k;
    return undefined;
}

/** Add the module's views that return `Array<Ref>` as key-less tables (real tables win on a name clash). */
function viewTables(schema: ModuleSchema): SchemaTable[] {
    const have = new Set(schema.tables.map(t => t.name));
    const out: SchemaTable[] = [];
    for (const e of schema.misc_exports ?? []) {
        const v = (e as {View?: {name: string; is_public?: boolean; return_type?: {Array?: {Ref?: number}}}}).View;
        const ref = v?.return_type?.Array?.Ref;
        if (!v || ref === undefined || have.has(v.name)) continue;
        have.add(v.name);
        out.push({name: v.name, product_type_ref: ref, primary_key: [], table_access: v.is_public === false ? {Private: []} : {Public: []}});
    }
    return out;
}

export function readSchema(schema: ModuleSchema): SchemaModel {
    const types = schema.typespace.types;
    const typeName = new Map<number, string>(schema.types.map(t => [t.ty, t.name.name]));
    const enums = new Map<string, string[]>();
    const products = new Map<string, string[]>();
    const unions = new Map<string, string[]>();

    for (const [i, t] of types.entries()) {
        const name = typeName.get(i);
        if (!name) continue;
        if (t.Product && !specialProduct(t)) products.set(name, t.Product.elements.map(e => nameOf(e.name) ?? ""));
        if (t.Sum && !optionPayload(t)) {
            const variants = t.Sum.variants.map(v => nameOf(v.name) ?? "");
            if (t.Sum.variants.every(v => isUnit(v.algebraic_type))) enums.set(name, variants);
            else unions.set(name, variants);
        }
    }

    const tables = new Map<string, TableInfo>();
    for (const table of [...schema.tables, ...viewTables(schema)]) {
        const leaves: Leaf[] = [];
        const rowType = typeName.get(table.product_type_ref);
        const row = types[table.product_type_ref];
        if (row?.Product) walkProduct(row, rowType, "", [], false, leaves, new Set([table.product_type_ref]));
        const pkIndex = table.primary_key.length === 1 ? table.primary_key[0]! : undefined;
        const pkEl = pkIndex !== undefined ? row?.Product?.elements[pkIndex] : undefined;
        const pkRef = pkEl?.algebraic_type.Ref;
        const pkTypeName = pkRef !== undefined ? typeName.get(pkRef) : undefined;
        tables.set(table.name, {
            name: table.name,
            rowType,
            primaryKey: pkEl ? nameOf(pkEl.name) : undefined,
            primaryKeyEnum: pkTypeName && enums.has(pkTypeName) ? pkTypeName : undefined,
            isPublic: !table.table_access || "Public" in table.table_access,
            leaves,
        });
    }
    return {tables, enums, products, unions};

    function walkProduct(t: AlgebraicType, owner: string | undefined, path: string, steps: PathStep[], inList: boolean, out: Leaf[], seen: Set<number>) {
        for (const el of t.Product!.elements) {
            const field = nameOf(el.name);
            if (!field) continue;
            walk(el.algebraic_type, path ? `${path}.${field}` : field, [...steps, {kind: "field", name: field, js: jsName(field)}],
                inList, false, owner ? {type: owner, field} : undefined, undefined, path, out, seen);
        }
    }

    function walk(
        t: AlgebraicType, path: string, steps: PathStep[], inList: boolean, scalarList: boolean,
        owner: Leaf["owner"], union: Leaf["union"], parentPath: string, out: Leaf[], seen: Set<number>,
    ): void {
        if (t.Ref !== undefined) {
            if (seen.has(t.Ref)) return;
            const resolved = types[t.Ref];
            if (!resolved) return;
            const name = typeName.get(t.Ref);
            if (name && enums.has(name)) {
                out.push({path, steps, inList, enumName: name, enumVariants: enums.get(name), owner, union, scalarList, parentPath});
                return;
            }
            const special = specialProduct(resolved);
            if (special) {
                out.push({path, steps, inList, prim: special, owner, union, scalarList, parentPath});
                return;
            }
            const inner = new Set(seen).add(t.Ref);
            if (resolved.Product) return walkProduct(resolved, name, path, steps, inList, out, inner);
            if (resolved.Sum) return walkSum(resolved, name, path, steps, inList, owner, parentPath, out, inner);
            return walk(resolved, path, steps, inList, scalarList, owner, union, parentPath, out, inner);
        }
        if (t.Array) return walk(t.Array, path, [...steps, {kind: "array"}], true, true, owner, union, parentPath, out, seen);
        const some = optionPayload(t);
        if (some) return walk(some, path, [...steps, {kind: "option"}], inList, scalarList, owner, union, parentPath, out, seen);
        const special = specialProduct(t);
        if (special) {
            out.push({path, steps, inList, prim: special, owner, union, scalarList, parentPath});
            return;
        }
        if (t.Product) return walkProduct(t, undefined, path, steps, inList, out, seen);
        if (t.Sum) return walkSum(t, undefined, path, steps, inList, owner, parentPath, out, seen);
        out.push({path, steps, inList, prim: primOf(t), owner, union, scalarList, parentPath});
    }

    function walkSum(
        t: AlgebraicType, name: string | undefined, path: string, steps: PathStep[], inList: boolean,
        owner: Leaf["owner"], parentPath: string, out: Leaf[], seen: Set<number>,
    ) {
        for (const v of t.Sum!.variants) {
            const variant = nameOf(v.name);
            if (!variant || isUnit(v.algebraic_type)) continue;
            walk(v.algebraic_type, `${path}.${variant}_`, [...steps, {kind: "variant", name: variant}], inList, false,
                owner, name ? {type: name, variant} : undefined, path, out, seen);
        }
    }
}

export const INTEGER_PRIMS = new Set(["U8", "U16", "U32", "U64", "U128", "U256", "I8", "I16", "I32", "I64", "I128", "I256"]);

/** `deployable_state_v2` → `{base: "deployable_state", version: 2}`. */
export function migrationBase(name: string): {base: string; version: number} {
    const m = name.match(/^(.*)_v(\d+)$/);
    return m ? {base: m[1]!, version: parseInt(m[2]!, 10)} : {base: name, version: 0};
}

/**
 * Migrated `_vN` tables: the current version of a base is the highest N present in this schema
 * (a world wipe can collapse a chain back to the bare base). Older versions are superseded.
 */
export function migrationInfo(tableNames: Iterable<string>) {
    const best = new Map<string, {table: string; version: number}>();
    for (const name of tableNames) {
        const {base, version} = migrationBase(name);
        const existing = best.get(base);
        if (!existing || version > existing.version) best.set(base, {table: name, version});
    }
    const resolveCurrent = (table: string): string => best.get(migrationBase(table).base)?.table ?? table;
    return {resolveCurrent, isSuperseded: (table: string) => resolveCurrent(table) !== table};
}
