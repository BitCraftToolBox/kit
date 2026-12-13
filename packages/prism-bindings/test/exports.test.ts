// Checks that the package's export map resolves and the generated bindings load.
import {test} from "node:test";
import assert from "node:assert/strict";
import {DbConnection, tables} from "@bctb/prism-bindings";
import type {CraftMeta} from "@bctb/prism-bindings/types";

test("relay connection and tables load", () => {
  assert.equal(typeof DbConnection.builder, "function");
  assert.ok(Object.keys(tables).length > 0);
  const meta: CraftMeta | undefined = undefined;
  assert.equal(meta, undefined);
});
