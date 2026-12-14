import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {createRelationGraph, distinctRows, itemListContainers, type RelationEdge} from "../src/index.ts";
import {
    type AlgebraicType, edgeJson, generateEdgesModule, ignored, type ModuleSchema, poly, readSchema, ref, relgen,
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

describe("generated extractors", () => {
    it("compile from the spec and emit typed refs", () => {
        const schema = readSchema(fixture());
        const source = generateEdgesModule(schema, relgen(schema, {...emptySpec({}), ...{
            types: {ItemStack: {item_id: poly("item_type", {Item: "item_desc", Cargo: "cargo_desc"})}},
            unions: {Requirement: {Knowledge: "knowledge_desc"}},
            enums: {EnemyType: "enemy_desc"},
        }}).edges, {tables: () => true, bindings: "x/", header: "//"});
        assert.match(source, /if \(o\d\.itemType\.tag === "Item" \? "item_desc"|const t = o\d\.itemType\.tag === "Item"/);
        assert.match(source, /if \(r\.enemy\.tag !== "None"\)/);
        assert.match(source, /enemy_desc: \(r: R_enemy_desc\) => ORDINAL_EnemyType\[r\.enemyType\.tag\]!/);
    });

    it("cover the BitCraft static tables", () => {
        const ids = new Set<string>(EDGES.map(e => e.id));
        for (const id of [
            "crafting_recipe_desc.crafted_item_stacks.item_id", "item_list_desc.possibilities.items.item_id",
            "quest_chain_desc.requirements.QuestChain_", "enemy_ai_params_desc.enemy_type", "building_spawn_desc.spawn_ids",
        ]) assert.ok(ids.has(id), id);
        assert.equal(typeof TABLE_KEYS.item_desc, "function");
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

    it("rebuilds indexes when a table's rows are replaced", () => {
        const current = {...data};
        const g = createRelationGraph({edges, keys, rows: t => current[t]});
        assert.deepEqual(g.in({table: "item", key: 11}).map(i => i.row.id), [2]);
        current.recipe = [{id: 3, parts: [{kind: "item", id: 11}]}];
        assert.deepEqual(g.in({table: "item", key: 11}).map(i => i.row.id), [3]);
        assert.equal(g.resolve({table: "missing", key: 1}), undefined);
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
