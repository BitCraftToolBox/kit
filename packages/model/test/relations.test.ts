import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {describe, it} from "node:test";
import {fileURLToPath, pathToFileURL} from "node:url";

import {createRelationGraph, distinctRows, itemListContainers, type RelationEdge} from "../src/index.ts";
import {
    type AlgebraicType, edgeJson, generateEdgesModule, ignored, isStrictTable, type ModuleSchema, poly, readSchema, ref, relgen,
    type RelationSpec, versionTagInRange,
} from "../src/relgen.ts";
import {EDGES, TABLE_KEYS} from "../src/relations/edges.generated.ts";

// ── a tiny schema builder ──
type Field = [string, AlgebraicType];
function schemaOf(build: (s: SchemaBuilder) => void): ModuleSchema {
    const b = new SchemaBuilder();
    build(b);
    return b.schema;
}
class SchemaBuilder {
    schema: ModuleSchema = {typespace: {types: []}, tables: [], types: []};
    named(name: string, t: AlgebraicType): AlgebraicType {
        const ty = this.schema.typespace.types.push(t) - 1;
        this.schema.types.push({name: {scope: [], name}, ty});
        return {Ref: ty};
    }
    product(name: string, fields: Field[]): AlgebraicType {
        return this.named(name, {Product: {elements: fields.map(([n, t]) => ({name: {some: n}, algebraic_type: t}))}});
    }
    sum(name: string, variants: [string, AlgebraicType][]): AlgebraicType {
        return this.named(name, {Sum: {variants: variants.map(([n, t]) => ({name: {some: n}, algebraic_type: t}))}});
    }
    enum(name: string, variants: string[]): AlgebraicType {
        return this.sum(name, variants.map(v => [v, {Product: {elements: []}}]));
    }
    table(name: string, rowType: string, fields: Field[], pk = 0) {
        const ref = this.product(rowType, fields);
        this.schema.tables.push({name, product_type_ref: ref.Ref!, primary_key: [pk], table_access: {Public: []}});
    }
}
const I32: AlgebraicType = {I32: []};
const list = (t: AlgebraicType): AlgebraicType => ({Array: t});
const option = (t: AlgebraicType): AlgebraicType => ({Sum: {variants: [{name: {some: "some"}, algebraic_type: t}, {name: {some: "none"}, algebraic_type: {Product: {elements: []}}}]}});

const emptySpec = (over: Partial<RelationSpec>): RelationSpec =>
    ({ignoreTables: [], types: {}, unions: {}, enums: {}, fields: {}, roles: {}, strict: [], ...over});

function fixture() {
    return schemaOf(s => {
        const itemType = s.enum("ItemType", ["Item", "Cargo"]);
        const enemyType = s.enum("EnemyType", ["None", "Wolf", "Bear"]);
        const stack = s.product("ItemStack", [["item_id", I32], ["quantity", I32], ["item_type", itemType]]);
        const req = s.sum("Requirement", [["Item", stack], ["Knowledge", I32], ["Level", I32], ["Nothing", {Product: {elements: []}}]]);
        s.table("item_desc", "ItemDesc", [["id", I32], ["item_list_id", I32]]);
        s.table("cargo_desc", "CargoDesc", [["id", I32]]);
        s.table("item_list_desc", "ItemListDesc", [["id", I32]]);
        s.table("knowledge_desc", "KnowledgeDesc", [["id", I32]]);
        s.table("enemy_desc", "EnemyDesc", [["enemy_type", enemyType]]);
        s.table("recipe_desc", "RecipeDesc", [
            ["id", I32], ["output", list(stack)], ["bonus", option(stack)], ["requirements", list(req)],
            ["required_knowledges", list(I32)], ["enemy", enemyType], ["counts", list(I32)], ["unknown_id", I32],
        ]);
    });
}

describe("readSchema", () => {
    it("walks structs, arrays, options and sum variants into leaves", () => {
        const model = readSchema(fixture());
        const recipe = model.tables.get("recipe_desc")!;
        const paths = recipe.leaves.map(l => l.path);
        assert.deepEqual(paths, [
            "id", "output.item_id", "output.quantity", "output.item_type", "bonus.item_id", "bonus.quantity", "bonus.item_type",
            "requirements.Item_.item_id", "requirements.Item_.quantity", "requirements.Item_.item_type",
            "requirements.Knowledge_", "requirements.Level_", "required_knowledges", "enemy", "counts", "unknown_id",
        ]);
        const knowledge = recipe.leaves.find(l => l.path === "requirements.Knowledge_")!;
        assert.deepEqual(knowledge.union, {type: "Requirement", variant: "Knowledge"});
        assert.equal(knowledge.inList, true);
        assert.deepEqual(recipe.leaves.find(l => l.path === "bonus.item_id")!.owner, {type: "ItemStack", field: "item_id"});
        assert.equal(model.tables.get("enemy_desc")!.primaryKeyEnum, "EnemyType");
    });
});

describe("relgen", () => {
    const spec = emptySpec({
        types: {ItemStack: {item_id: poly("item_type", {Item: "item_desc", Cargo: "cargo_desc"})}},
        unions: {Requirement: {Knowledge: ref("knowledge_desc", {role: "requires"}), Level: ignored("a level")}},
        enums: {EnemyType: "enemy_desc"},
        fields: {"*.required_knowledges": "knowledge_desc", "recipe_desc.counts": ignored("counts")},
        roles: {"recipe_desc.output": "produces", "*.required_knowledges": "requires"},
        strict: ["*_desc"],
    });

    it("resolves types, unions, enums and field keys, with roles", () => {
        const r = relgen(readSchema(fixture()), spec, {strictSpec: true});
        const byId = new Map(r.edges.map(e => [e.id, e]));
        const output = byId.get("recipe_desc.output.item_id")!;
        assert.deepEqual(output.targets.map(t => [t.table, t.when]), [["item_desc", "Item"], ["cargo_desc", "Cargo"]]);
        assert.equal(output.role, "produces");
        assert.equal(byId.get("recipe_desc.bonus.item_id")!.role, "ref");
        assert.equal(byId.get("recipe_desc.requirements.Knowledge_")!.role, "requires");
        assert.equal(byId.get("recipe_desc.required_knowledges")!.role, "requires");
        assert.equal(byId.get("recipe_desc.enemy")!.sourceEnum, "EnemyType");
        assert.deepEqual(byId.get("recipe_desc.enemy")!.targets, [{table: "enemy_desc", key: "enemy_type", keyEnum: "EnemyType"}]);
        assert.equal(r.lock["recipe_desc"]!["requirements.Level_"], "ignored: a level");
        assert.deepEqual(r.problems, []);
    });

    it("proposes heuristic matches in strict tables and accepts them elsewhere", () => {
        const strictRun = relgen(readSchema(fixture()), spec, {strictSpec: true});
        assert.deepEqual(strictRun.unmapped, ["item_desc.item_list_id", "recipe_desc.unknown_id"]);
        assert.match(strictRun.lock["item_desc"]!["item_list_id"]!, /^UNMAPPED \(proposed: item_list_desc/);
        const lenient = relgen(readSchema(fixture()), {...spec, strict: []});
        assert.equal(lenient.edges.find(e => e.id === "item_desc.item_list_id")?.origin, "heuristic");
    });

    it("reports spec keys that match nothing", () => {
        const r = relgen(readSchema(fixture()), {...spec, fields: {...spec.fields, "recipe_desc.typo_id": "item_desc"}}, {strictSpec: true});
        assert.deepEqual(r.problems, [`fields["recipe_desc.typo_id"] matches nothing in the schema`]);
    });

    it("limits targets to version tags", () => {
        const inRange: [string, string?, string?][] = [
            ["2026-07-09", "2026-07-09"], ["2026-07-09", undefined, "2026-07-10"], ["2026-07-09", "2026-07-09", "2026-07-10"],
            ["2026-07-09-1", "2026-07-09"], ["2026-07-09-1", "2026-07-09-1"], ["2026-07-09-2", "2026-07-09-1"],
            ["2026-07-09", undefined, "2026-07-09-1"], ["2026-07-09-1", undefined, "2026-07-09-2"], ["2026-07-09-1", undefined, "2026-07-10"],
        ];
        const outOfRange: [string, string?, string?][] = [
            ["2026-07-09", "2026-07-10"], ["2026-07-09", undefined, "2026-07-09"], ["2026-07-09", undefined, "2026-07-08"],
            ["2026-07-09-1", "2026-07-09-2"], ["2026-07-09-1", "2026-07-10"], ["2026-07-09-1", undefined, "2026-07-09-1"],
            ["2026-07-09-2", undefined, "2026-07-09-1"], ["2026-07-09-1", undefined, "2026-07-09"], ["2026-07-09-1", undefined, "2026-07-08"],
        ];
        for (const c of inRange) assert.equal(versionTagInRange(...c), true, c.join(" "));
        for (const c of outOfRange) assert.equal(versionTagInRange(...c), false, c.join(" "));
        const s = {...spec, fields: {...spec.fields, "recipe_desc.unknown_id": ["item_desc", {table: "cargo_desc", since: "2026-06-01"}]}};
        const old = relgen(readSchema(fixture()), s, {versionTag: "2026-05-01"});
        assert.deepEqual(old.edges.find(e => e.id === "recipe_desc.unknown_id")!.targets.map(t => t.table), ["item_desc"]);
    });

    it("writes cereal's manifest form", () => {
        const r = relgen(readSchema(fixture()), spec);
        const json = edgeJson(r.edges.find(e => e.id === "recipe_desc.output.item_id")!);
        assert.deepEqual(json.conditionalTargets, [
            {whenField: "output.item_type", whenValue: "Item", targetTable: "item_desc"},
            {whenField: "output.item_type", whenValue: "Cargo", targetTable: "cargo_desc"},
        ]);
        assert.equal(json.isList, true);
    });
});

describe("relgen resolution rules", () => {
    // loot_desc holds an ItemStack, a bare item_id and two enum fields; loot2_desc holds only a stack.
    function lootSchema() {
        return readSchema(schemaOf(s => {
            const itemType = s.enum("ItemType", ["Item", "Cargo"]);
            const enemyType = s.enum("EnemyType", ["None", "Wolf"]);
            const stack = s.product("ItemStack", [["item_id", I32], ["item_type", itemType]]);
            const req = s.sum("Req", [["Knowledge", I32], ["Skill", I32]]);
            s.table("item_desc", "ItemDesc", [["id", I32]]);
            s.table("cargo_desc", "CargoDesc", [["id", I32]]);
            s.table("knowledge_desc", "KnowledgeDesc", [["id", I32]]);
            s.table("enemy_desc", "EnemyDesc", [["enemy_type", enemyType]]);
            s.table("loot_desc", "LootDesc", [
                ["id", I32], ["stack", stack], ["item_id", I32], ["enemy", enemyType], ["boss", enemyType], ["req", req],
                ["kind", I32], ["knowledges", list(I32)], ["knowledge_ids", list(I32)],
            ]);
            s.table("loot2_desc", "Loot2Desc", [["id", I32], ["stack", stack]]);
            s.table("thing_desc", "ThingDesc", [["id", I32], ["owner_id", I32]]);
            s.table("thing_desc_v2", "ThingDescV2", [["id", I32], ["owner_id", I32]]);
            s.table("holder_state", "HolderState", [["entity_id", I32], ["thing_id", I32], ["item_id", I32], ["knowledges", list(I32)]]);
            s.table("dev_desc", "DevDesc", [["id", I32], ["item_id", I32]]);
        }));
    }
    const covered = emptySpec({
        ignoreTables: ["dev_"],
        types: {ItemStack: {item_id: "cargo_desc"}},
        unions: {Req: {Knowledge: "knowledge_desc", Skill: ignored("skill")}},
        enums: {EnemyType: "enemy_desc"},
        fields: {
            "loot_desc.stack.item_id": "knowledge_desc", "*.item_id": "item_desc", "*.boss": "knowledge_desc",
            "thing_desc.owner_id": "item_desc", "loot_desc.kind": ignored("a kind"),
            "loot_desc.knowledges": ignored("x"), "loot_desc.knowledge_ids": "knowledge_desc",
        },
        strict: ["*_desc"],
    });
    const withFields = (fields: RelationSpec["fields"], over: Partial<RelationSpec> = {}): RelationSpec =>
        ({...covered, ...over, fields: {...covered.fields, ...fields}});
    const edgeOf = (r: ReturnType<typeof relgen>, id: string) => r.edges.find(e => e.id === id);

    it("takes the exact field, then the struct type or union, then *.leaf, then the enum", () => {
        const r = relgen(lootSchema(), covered, {strictSpec: true});
        const got = (id: string) => [edgeOf(r, id)?.targets.map(t => t.table).join("|"), edgeOf(r, id)?.origin];
        assert.deepEqual(got("loot_desc.stack.item_id"), ["knowledge_desc", "field"]);
        assert.deepEqual(got("loot2_desc.stack.item_id"), ["cargo_desc", "type"]);
        assert.deepEqual(got("loot_desc.item_id"), ["item_desc", "leaf"]);
        assert.deepEqual(got("loot_desc.boss"), ["knowledge_desc", "leaf"]);
        assert.deepEqual(got("loot_desc.enemy"), ["enemy_desc", "enum"]);
        assert.deepEqual(got("loot_desc.req.Knowledge_"), ["knowledge_desc", "union"]);
        assert.equal(r.lock["loot_desc"]!["req.Skill_"], "ignored: skill");
        assert.deepEqual(r.problems, []);
        assert.deepEqual(r.unmapped, []);
    });

    it("picks roles: the entry's own, then the longest table.path, then Type.field, then *.field", () => {
        const r = relgen(lootSchema(), withFields({"loot_desc.knowledge_ids": ref("knowledge_desc", {role: "unlocks"})}, {
            roles: {
                "loot_desc.stack": "produces", "loot_desc.stack.item_id": "consumes", "ItemStack.item_id": "rewards",
                "*.item_id": "requires",
            },
        }), {strictSpec: true});
        assert.equal(edgeOf(r, "loot_desc.stack.item_id")!.role, "consumes");
        assert.equal(edgeOf(r, "loot2_desc.stack.item_id")!.role, "rewards");
        assert.equal(edgeOf(r, "loot_desc.item_id")!.role, "requires");
        assert.equal(edgeOf(r, "loot_desc.knowledge_ids")!.role, "unlocks");
        assert.equal(edgeOf(r, "loot_desc.enemy")!.role, "ref");
        assert.deepEqual(r.problems, []);
    });

    it("never falls back to a heuristic once a spec entry matched", () => {
        const since = withFields({"*.item_id": {table: "item_desc", since: "2026-06-01"}});
        const old = relgen(lootSchema(), since, {versionTag: "2026-05-01", acceptHeuristics: true});
        assert.equal(edgeOf(old, "loot_desc.item_id"), undefined);
        assert.equal(old.lock["loot_desc"]!["item_id"], "no edge: no target in 2026-05-01");
        const until = withFields({"*.item_id": [{table: "item_desc", until: "2026-06-01"}, "cargo_desc"]});
        const targets = (tag: string) => edgeOf(relgen(lootSchema(), until, {versionTag: tag}), "loot_desc.item_id")!.targets.map(t => t.table);
        assert.deepEqual(targets("2026-05-31"), ["item_desc", "cargo_desc"]);
        assert.deepEqual(targets("2026-06-01"), ["cargo_desc"]);
    });

    it("records a poly entry whose discriminator is not an enum", () => {
        const s = withFields({"loot_desc.item_id": poly("kind", {A: "item_desc"})});
        const lenient = relgen(lootSchema(), s);
        assert.equal(lenient.lock["loot_desc"]!["item_id"], `no edge: discriminator "kind" is not an enum field beside it`);
        assert.deepEqual(lenient.problems, []);
        assert.deepEqual(relgen(lootSchema(), s, {strictSpec: true}).problems, [`loot_desc.item_id: discriminator "kind" is not an enum field beside it`]);
    });

    it("reports bad targets, variants and type names only with strictSpec", () => {
        const s = withFields({"*.boss": "missing_desc", "thing_desc.owner_id": "dev_desc"}, {
            types: {ItemStack: {item_id: poly("item_type", {Item: "item_desc", Gem: "cargo_desc"})}, Nope: {x: "item_desc"}},
            unions: {...covered.unions, Nada: {X: "item_desc"}},
        });
        assert.deepEqual(relgen(lootSchema(), s).problems, []);
        assert.deepEqual(new Set(relgen(lootSchema(), s, {strictSpec: true}).problems), new Set([
            `loot2_desc.stack.item_id: ItemType has no variant "Gem"`,
            `loot_desc.boss: target table "missing_desc" does not exist or is excluded`,
            `thing_desc_v2.owner_id: target table "dev_desc" does not exist or is excluded`,
            "types.Nope: no such struct type",
            "types.Nope.x matches nothing in the schema",
            "unions.Nada: no such sum type",
            "unions.Nada.X matches nothing in the schema",
        ]));
    });

    it("marks what non-strict tables accept without review, and never fails on them", () => {
        const r = relgen(lootSchema(), covered, {strictSpec: true});
        const holder = r.lock["holder_state"]!;
        assert.equal(holder["thing_id"], "-> thing_desc_v2 (heuristic, unreviewed)");
        assert.equal(holder["item_id"], "-> item_desc");
        // A plain scalar list matched only by its singular name is proposed, not accepted.
        assert.equal(holder["knowledges"], "unreviewed (proposed: knowledge_desc, field name)");
        assert.deepEqual(r.unreviewed, ["holder_state.knowledges"]);
        assert.deepEqual(r.unmapped, []);
        // In a strict table the same name match fails the check, unless heuristics are accepted.
        const {"*.item_id": _, ...rest} = covered.fields;
        const noLeaf = {...covered, fields: rest};
        const strict = relgen(lootSchema(), noLeaf);
        assert.equal(strict.lock["loot_desc"]!["item_id"], "UNMAPPED (proposed: item_desc, field name)");
        assert.ok(strict.unmapped.includes("loot_desc.item_id"));
        const accepted = relgen(lootSchema(), noLeaf, {acceptHeuristics: true});
        assert.equal(edgeOf(accepted, "loot_desc.item_id")?.origin, "heuristic");
        assert.ok(!accepted.unmapped.includes("loot_desc.item_id"));
    });

    it("leaves out ignored tables and superseded versions, keying spec entries and strictness by base", () => {
        const r = relgen(lootSchema(), covered, {strictSpec: true});
        assert.equal(r.lock["dev_desc"], undefined);
        assert.equal(r.lock["thing_desc"], undefined);
        assert.equal(r.lock["thing_desc_v2"]!["owner_id"], "-> item_desc");
        assert.ok(!r.edges.some(e => e.source === "dev_desc" || e.targets.some(t => t.table === "dev_desc")));
        assert.equal(isStrictTable(covered, "thing_desc_v2"), true);
        assert.equal(isStrictTable(covered, "holder_state"), false);
    });

    it("writes multi-target, enum and null-case edges in cereal's form", () => {
        const r = relgen(lootSchema(), emptySpec({
            fields: {
                "loot_desc.item_id": ["item_desc", "cargo_desc"],
                "loot_desc.stack.item_id": poly("item_type", {Item: "item_desc", Cargo: null}),
            },
            enums: {EnemyType: "enemy_desc"},
        }));
        const multi = edgeJson(edgeOf(r, "loot_desc.item_id")!);
        assert.deepEqual(multi.targetTables, ["item_desc", "cargo_desc"]);
        assert.equal(multi.targetField, undefined);
        assert.equal(edgeJson(edgeOf(r, "loot_desc.enemy")!).enumConversion, "EnemyType");
        assert.deepEqual(edgeJson(edgeOf(r, "loot_desc.stack.item_id")!).conditionalTargets, [
            {whenField: "stack.item_type", whenValue: "Item", targetTable: "item_desc"},
            {whenField: "stack.item_type", whenValue: "Cargo", targetTable: null},
        ]);
    });
});

describe("generated extractors", () => {
    // Writes the generated module beside a stub enum module and imports it, so the extractors run.
    async function compile(spec: RelationSpec, schema = readSchema(fixture())) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relgen-"));
        fs.writeFileSync(path.join(dir, "types.ts"), [...schema.enums].map(([name, variants]) =>
            `export const ${name} = {algebraicType: {tag: "Sum", value: {variants: ${JSON.stringify(variants.map(v => ({name: v})))}}}};`).join("\n"));
        const graphUrl = pathToFileURL(fileURLToPath(new URL("../src/relations/graph.ts", import.meta.url))).href;
        const source = generateEdgesModule(schema, relgen(schema, spec).edges, {tables: () => true, bindings: "BINDINGS/", header: "//"})
            .replace(`"BINDINGS/types"`, JSON.stringify(pathToFileURL(path.join(dir, "types.ts")).href))
            .replace(`"./graph.ts"`, JSON.stringify(graphUrl));
        const file = path.join(dir, "edges.ts");
        fs.writeFileSync(file, source);
        try {
            return await import(pathToFileURL(file).href) as {EDGES: RelationEdge[]; TABLE_KEYS: Record<string, (r: any) => unknown>};
        } finally {
            fs.rmSync(dir, {recursive: true, force: true});
        }
    }
    const refsOf = (edges: readonly RelationEdge[], table: string, row: object) => {
        const out: string[] = [];
        for (const e of edges) if (e.source === table) e.refs(row, (t, key) => out.push(`${e.id} -> ${t}#${String(key)}`));
        return out;
    };
    const stack = (itemId: number, tag: string) => ({itemId, quantity: 1, itemType: {tag}});

    it("walk arrays, options and variants, pick poly targets, skip None and keep 0", async () => {
        const {EDGES: edges, TABLE_KEYS: keys} = await compile(emptySpec({
            types: {ItemStack: {item_id: poly("item_type", {Item: "item_desc", Cargo: "cargo_desc"})}},
            unions: {Requirement: {Knowledge: "knowledge_desc", Level: ignored("a level")}},
            enums: {EnemyType: "enemy_desc"},
            fields: {"*.required_knowledges": "knowledge_desc", "recipe_desc.counts": ignored("counts"), "recipe_desc.unknown_id": ignored("x")},
        }));
        const base = {id: 1, requiredKnowledges: [], counts: [], unknownId: 0};
        assert.deepEqual(refsOf(edges, "recipe_desc", {
            ...base, output: [stack(5, "Cargo"), stack(0, "Item")], bonus: undefined, enemy: {tag: "None"},
            requirements: [{tag: "Knowledge", value: 7}, {tag: "Level", value: 3}, {tag: "Item", value: stack(9, "Item")}, {tag: "Nothing", value: {}}],
        }), [
            "recipe_desc.output.item_id -> cargo_desc#5",
            "recipe_desc.output.item_id -> item_desc#0",
            "recipe_desc.requirements.Item_.item_id -> item_desc#9",
            "recipe_desc.requirements.Knowledge_ -> knowledge_desc#7",
        ]);
        assert.deepEqual(refsOf(edges, "recipe_desc", {
            ...base, output: [], bonus: stack(3, "Cargo"), enemy: {tag: "Bear"}, requirements: [], requiredKnowledges: [4, 0],
        }), [
            "recipe_desc.bonus.item_id -> cargo_desc#3",
            "recipe_desc.required_knowledges -> knowledge_desc#4",
            "recipe_desc.required_knowledges -> knowledge_desc#0",
            "recipe_desc.enemy -> enemy_desc#2",
        ]);
        assert.equal(keys.enemy_desc!({enemyType: {tag: "Wolf"}}), 1);
        // Source-only tables get a key too, so `refOf` and `follow` work from their rows.
        assert.equal(keys.recipe_desc!({id: 4}), 4);
    });

    it("run on the BitCraft bindings' row shapes", () => {
        const empireRank = EDGES.find(e => e.id === "extraction_recipe_desc.empire_rank_requirement")!;
        const ranks = (empireRankRequirement: number | undefined) => {
            const out: unknown[] = [];
            empireRank.refs({empireRankRequirement}, (_t, key) => out.push(key));
            return out;
        };
        assert.deepEqual(ranks(0), [0], "rank 0 is the Emperor");
        assert.deepEqual(ranks(undefined), []);
        for (const table of ["deconstruction_recipe_desc", "item_conversion_recipe_desc", "item_desc", "enemy_desc"]) {
            assert.equal(typeof (TABLE_KEYS as Record<string, unknown>)[table], "function", table);
        }
    });
});

describe("createRelationGraph", () => {
    type Row = {id: number; parts?: {kind: string; id: number}[]; list?: number};
    const edges: RelationEdge[] = [
        {id: "recipe.parts", source: "recipe", targets: ["item", "cargo"], role: "consumes", list: true,
            refs: (r: Row, emit) => r.parts?.forEach(p => emit(p.kind, p.id))},
        {id: "item.list", source: "item", targets: ["list"], role: "ref", list: false,
            refs: (r: Row, emit) => r.list && emit("list", r.list)},
    ];
    const data: Record<string, Row[]> = {
        recipe: [{id: 1, parts: [{kind: "item", id: 10}, {kind: "item", id: 10}, {kind: "cargo", id: 10}]}, {id: 2, parts: [{kind: "item", id: 11}]}],
        item: [{id: 10, list: 5}, {id: 11}],
        cargo: [{id: 10}],
        list: [{id: 5}],
    };
    const keys = {recipe: (r: Row) => r.id, item: (r: Row) => r.id, cargo: (r: Row) => r.id, list: (r: Row) => r.id};

    it("follows edges both ways and resolves refs", () => {
        const g = createRelationGraph({edges, keys, rows: t => data[t]});
        assert.deepEqual(g.out("recipe", data.recipe![0]!).map(o => `${o.ref.table}#${o.ref.key}`), ["item#10", "item#10", "cargo#10"]);
        assert.deepEqual(g.in({table: "item", key: 10}).map(i => i.row.id), [1]);
        assert.deepEqual(g.in({table: "cargo", key: 10}, {role: "consumes"}).map(i => i.row.id), [1]);
        assert.deepEqual(g.in({table: "cargo", key: 10}, {role: "produces"}), []);
        assert.equal(g.resolve({table: "list", key: 5}), data.list![0]);
        assert.deepEqual(distinctRows(g.in({table: "list", key: 5})), [data.item![0]]);
        assert.deepEqual(g.edgesTo("list").map(e => e.id), ["item.list"]);
        // recipe 2 holds item 11, recipe 1 holds item 10: table order, not query order
        assert.deepEqual(g.inAll([{table: "item", key: 11}, {table: "item", key: 10}, {table: "cargo", key: 10}]).map(l => l.row.id), [1, 2]);
    });

    it("filters incoming references by edge and source table", () => {
        const g = createRelationGraph({edges, keys, rows: t => data[t]});
        assert.deepEqual(g.in({table: "list", key: 5}, {edge: "recipe.parts"}), []);
        assert.deepEqual(g.in({table: "list", key: 5}, {edge: ["recipe.parts", "item.list"]}).map(i => i.row.id), [10]);
        assert.deepEqual(g.in({table: "item", key: 10}, {sources: ["item"]}), []);
    });

    it("orders inAll by the source table first reached, then by row order", () => {
        type Kit = {name: string; items: number[]};
        const kitEdge: RelationEdge = {id: "kit.items", source: "kit", targets: ["item"], role: "contains", list: true,
            refs: (r: Kit, emit) => r.items.forEach(i => emit("item", i))};
        const rows: Record<string, object[]> = {...data, kit: [{name: "k1", items: [11]}, {name: "k2", items: [10]}]};
        const g = createRelationGraph({edges: [...edges, kitEdge], keys, rows: t => rows[t]});
        const label = (l: {table: string; row: any}) => `${l.table}:${l.row.id ?? l.row.name}`;
        // Item 11 is reached first, through recipe 2 and then k1; the rows come back in table order.
        assert.deepEqual(g.inAll([{table: "item", key: 11}, {table: "item", key: 10}]).map(label),
            ["recipe:1", "recipe:2", "kit:k1", "kit:k2"]);
    });

    it("reuses indexes until a table's rows are replaced", () => {
        let calls = 0;
        const counted: RelationEdge[] = edges.map(e => ({...e, refs: (row, emit) => (calls++, e.refs(row, emit))}));
        const current: Record<string, Row[]> = {...data};
        const g = createRelationGraph({edges: counted, keys, rows: t => current[t]});
        assert.deepEqual(g.in({table: "item", key: 11}).map(i => i.row.id), [2]);
        const built = calls;
        assert.deepEqual(g.in({table: "item", key: 10}).map(i => i.row.id), [1]);
        assert.equal(calls, built, "an unchanged rows array keeps its index");
        current.recipe = [{id: 3, parts: [{kind: "item", id: 11}]}];
        assert.deepEqual(g.in({table: "item", key: 11}).map(i => i.row.id), [3]);
        current.list = [{id: 5}, {id: 6}];
        assert.equal(g.resolve({table: "list", key: 6}), current.list[1]);
        assert.equal(g.resolve({table: "missing", key: 1}), undefined);
    });

    it("matches a bigint reference to the same number key", () => {
        const wide: RelationEdge = {id: "action.target", source: "action", targets: ["item"], role: "ref", list: false,
            refs: (r: {target: bigint}, emit) => emit("item", r.target)};
        const rows: Record<string, object[]> = {...data, action: [{target: 10n}]};
        const g = createRelationGraph({edges: [wide], keys, rows: t => rows[t]});
        assert.deepEqual(g.in({table: "item", key: 10}).map(i => i.row), [{target: 10n}]);
        assert.deepEqual(g.in({table: "item", key: 10n}).length, 1);
        assert.equal(g.resolve({table: "item", key: 10n}), data.item![0]);
    });

    it("follows from a row through its key, and finds nothing from a table without one", () => {
        const g = createRelationGraph({edges, keys, rows: t => data[t]});
        assert.deepEqual(g.follow({table: "item", row: data.item![1]!}, [{in: "recipe.parts"}]).map(l => l.row.id), [2]);
        const {item: _, ...keyless} = keys;
        const g2 = createRelationGraph({edges, keys: keyless, rows: t => data[t]});
        assert.deepEqual(g2.follow({table: "item", row: data.item![1]!}, [{in: "recipe.parts"}]), []);
    });
});

describe("follow and item lists", () => {
    type Row = {id: number; listId?: number; items?: number[]; params?: number[]; enemy?: number};
    const edges: RelationEdge[] = [
        {id: "item_list_desc.possibilities.items.item_id", source: "item_list_desc", targets: ["item_desc"], role: "contains", list: true,
            refs: (r: Row, emit) => r.items?.forEach(i => emit("item_desc", i))},
        {id: "item_desc.item_list_id", source: "item_desc", targets: ["item_list_desc"], role: "produces", list: false,
            refs: (r: Row, emit) => r.listId && emit("item_list_desc", r.listId)},
        {id: "resource.params", source: "resource", targets: ["params"], role: "spawns", list: true,
            refs: (r: Row, emit) => r.params?.forEach(p => emit("params", p))},
        {id: "params.enemy", source: "params", targets: ["enemy"], role: "ref", list: false,
            refs: (r: Row, emit) => r.enemy && emit("enemy", r.enemy)},
    ];
    const data: Record<string, Row[]> = {
        // box 3 opens list 100 (item 1, box 4); box 4 opens list 101 (item 1, item 2); box 5 opens list 102 (box 3)
        item_desc: [{id: 1}, {id: 2}, {id: 3, listId: 100}, {id: 4, listId: 101}, {id: 5, listId: 102}],
        item_list_desc: [{id: 100, items: [1, 4]}, {id: 101, items: [1, 2]}, {id: 102, items: [3]}],
        resource: [{id: 7, params: [20, 21]}, {id: 8, params: [21]}],
        params: [{id: 20, enemy: 30}, {id: 21, enemy: 30}],
        enemy: [{id: 30}],
    };
    const keys = Object.fromEntries(Object.keys(data).map(t => [t, (r: Row) => r.id]));
    const g = createRelationGraph({edges, keys, rows: t => data[t]});

    it("follows multi-step paths both ways, distinct per step", () => {
        assert.deepEqual(g.follow({table: "resource", key: 7}, [{out: "resource.params"}, {out: "params.enemy"}]).map(l => l.row.id), [30]);
        assert.deepEqual(g.follow({table: "enemy", key: 30}, [{in: "params.enemy"}, {in: "resource.params"}]).map(l => l.row.id), [7, 8]);
        assert.deepEqual(g.follow({table: "resource", row: data.resource![1]!}, [{out: "resource.params"}]).map(l => l.row.id), [21]);
    });

    it("finds item-list containers transitively, nearest first", () => {
        assert.deepEqual(itemListContainers(g, {table: "item_desc", key: 1}).map(r => r.key), [3, 4, 5]);
        assert.deepEqual(itemListContainers(g, {table: "item_desc", key: 2}).map(r => r.key), [4, 3, 5]);
        assert.deepEqual(itemListContainers(g, {table: "item_desc", key: 5}), []);
    });
});
