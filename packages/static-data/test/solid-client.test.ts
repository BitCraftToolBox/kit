import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {createRoot, createSignal} from "solid-js";
import {isServer} from "solid-js/web";
import {AlgebraicType, BinaryWriter} from "spacetimedb";

import {bsatn, createStaticStore, type DataSource, defineTable} from "../src/index.ts";
import {solidTable} from "../src/solid/index.ts";

const field = (name: string, algebraicType: AlgebraicType) => ({name, algebraicType});
const rowType = AlgebraicType.Product({elements: [field("id", AlgebraicType.I32), field("name", AlgebraicType.String)]});
type Row = {id: number; name: string};
const things = defineTable<Row>("thing_desc", {algebraicType: rowType});

function source(rows: Row[], fail: boolean | (() => boolean) = false): DataSource {
    return {
        async bytes() {
            if (typeof fail === "function" ? fail() : fail) throw new Error("boom");
            const writer = new BinaryWriter(64);
            AlgebraicType.makeSerializer(AlgebraicType.Array(rowType))(writer, rows);
            return writer.getBuffer();
        },
        text: async () => "",
    };
}

// Runs under `--conditions=browser` (npm run test:solid), which selects Solid's client build.
describe("solidTable (client)", {skip: isServer && "needs --conditions=browser"}, () => {
    it("loads into a signal that other tables over the same store share", async () => {
        const store = createStaticStore({source: source([{id: 1, name: "Wood"}]), codec: bsatn()});
        const table = solidTable(store, things);
        assert.equal(table.loading(), true);
        await table.load();
        assert.equal(table.loading(), false);
        assert.equal(table.get()?.[0].name, "Wood");
        assert.equal(table.indexedBy("id")().get(1)?.name, "Wood");

        // A second table over the same store and def starts from the stored rows.
        assert.equal(solidTable(store, things).get(), table.get());
    });

    it("applies the transform reactively", async () => {
        const store = createStaticStore({source: source([{id: 1, name: "Wood"}]), codec: bsatn()});
        const [suffix, setSuffix] = createSignal("");
        const table = createRoot(() => solidTable(store, things, {transform: rows => suffix() ? rows.map(r => ({...r, name: r.name + suffix()})) : rows}));
        await table.load();
        assert.equal(table.get()?.[0].name, "Wood");
        setSuffix("!");
        assert.equal(table.get()?.[0].name, "Wood!");
    });

    it("reports a failed load and retries on the next load", async () => {
        let fail = true;
        const table = solidTable(createStaticStore({source: source([{id: 1, name: "Wood"}], () => fail), codec: bsatn()}), things);
        await table.load();
        assert.equal(table.loading(), false);
        assert.match(String(table.error()), /boom/);
        fail = false;
        await table.load();
        assert.equal(table.error(), undefined);
        assert.equal(table.get()?.[0].name, "Wood");
    });
});
