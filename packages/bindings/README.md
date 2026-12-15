# @bctb/bindings

Generated BitCraft client bindings for SpacetimeDB SDK 2.x. Never edit them in place.

- `region/` and `global/` are git submodules of `BitCraft_Bindings` (branches `ts-region-2` and `ts-global-2`). Each carries a `schema.json`, which `@bctb/model`'s relgen reads.
- Import row types from `…/types`, not `…/index`: the index pulls in every table, reducer and procedure.
  ```ts
  import type {ItemDesc} from "@bctb/bindings/region/types";
  import {DbConnection} from "@bctb/bindings/global/index";
  ```
- The package declares `"sideEffects": false`. With automata's `/*#__PURE__*/` annotations on `types.ts`, bundlers drop the row types an app never imports.
- The region bindings serve offline BSATN decoding (`@bctb/static-data`) and live region connections; the global bindings serve `idc-global`.

Update by bumping the submodules in the kit: `git submodule update --remote packages/bindings/region packages/bindings/global`, commit, then bump the consumers. `update-bindings.yml` does this automatically.
