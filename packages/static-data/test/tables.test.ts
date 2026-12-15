import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {isStaticSchemaTable, isStaticTable, isStaticView, regionModules} from "../src/tables.ts";

describe("static tables", () => {
    it("matches desc tables, their versions and the extras", () => {
        for (const name of ["item_desc", "item_desc_v2", "claim_tile_cost", "compendium_resource_biomes"]) assert.ok(isStaticTable(name), name);
        for (const name of ["player_state", "item_desc_state", "descriptor", "claim_tile_cost_state"]) assert.ok(!isStaticTable(name), name);
    });

    it("keeps views out of the table list and private tables out of both", () => {
        const pub = {Public: []};
        assert.ok(isStaticView("compendium_resource_biomes"));
        assert.ok(isStaticSchemaTable({name: "item_desc", table_access: pub}));
        assert.ok(!isStaticSchemaTable({name: "compendium_resource_biomes", table_access: pub}));
        assert.ok(!isStaticSchemaTable({name: "item_desc", table_access: {Private: []}}));
    });

    it("derives region modules from the trailing number", () => {
        assert.deepEqual(regionModules("idc-2", [7, 8]), ["idc-7", "idc-8"]);
        assert.equal(regionModules("idc-2").length, 9);
        assert.deepEqual(regionModules("global"), ["global"]);
    });
});
