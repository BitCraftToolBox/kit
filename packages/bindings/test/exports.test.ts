// Checks that the package's export map resolves to both binding submodules and that they load.
import {test} from "node:test";
import assert from "node:assert/strict";
import {ItemDesc, Rarity} from "@bctb/bindings/region/types";
import {DbConnection as RegionConnection, tables as regionTables} from "@bctb/bindings/region/index";
import {DbConnection as GlobalConnection, tables as globalTables} from "@bctb/bindings/global/index";

test("region types load as runtime type builders", () => {
  assert.equal(typeof ItemDesc.algebraicType, "object");
  assert.equal(typeof Rarity.algebraicType, "object");
});

test("region and global connections and tables load", () => {
  assert.equal(typeof RegionConnection.builder, "function");
  assert.equal(typeof GlobalConnection.builder, "function");
  assert.ok("itemDesc" in regionTables);
  assert.ok(Object.keys(globalTables).length > 0);
});
