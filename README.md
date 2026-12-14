# BitCraftToolBox kit

Shared TypeScript packages for BitCraftToolBox apps (brico, etc.).
The packages export raw `.ts`, with no build step.

## Packages

| Package | Contents |
| --- | --- |
| `@bctb/bindings` | Generated BitCraft client bindings for SpacetimeDB SDK 2.x. `region/` and `global/` are submodules of `BitCraft_Bindings` (branches `ts-region-2` and `ts-global-2`). Import `@bctb/bindings/region/types`, `@bctb/bindings/global/index`, and so on. |
| `@bctb/prism-bindings` | Generated bindings for prism's `relay-module`. Import `@bctb/prism-bindings` (connection, tables) or `@bctb/prism-bindings/types`. |
| `@bctb/live` | Live SpacetimeDB connections. Root: `createRegistry({tokens, graceMs, log, ssr})`, one supervised connection per (host, module) from a `ServerDescriptor` (`uri`, `module`, `tokenNamespace`, the generated `DbConnection.builder` and `tables`, `reconnect: "supervisor" \| "sdk"`, `backoff`, `dropTokenOnConnectError`). A `LiveConnection` has `hold()`, `request({key, tables}, {onChange, onDispose})` (ref-counted resources, shared by key, dropped after a grace period; every requester's `onDispose` runs then; `ready()` is false once released), `rows(ref)`/`count(ref)` (the last rows while the socket is down), `listen(ref, listener)` (a `reset` snapshot when a covering resource applies, then one `RowBatch` per server message), `conn()` for reducer calls, `status`/`error`/`identity`/`onChange`. Consumers read rows through the connection, never `conn.db`. Feeds: `TableFeed` (`insert`/`update`/`delete`/`reset`), `keyedFeed`, `feedListener`, `applyBatch`, `fanOut`. Also `createSupervisedConnection` (generation-guarded callbacks, jittered backoff, or the SDK's own reconnect with `reconnect: "sdk"`), `createCoalescer`, `TokenStore` with memory and `localStorage` stores, `wholeTable`/`someRows`, `tableInfo` (BSATN row codec and cache key). `./node`: `createFileTokenStore`. `./solid`: `RegistryProvider`, `useLiveConnection`, `useResource`, `useConnectionSnapshot`. `./worker`: `serveSharedRegistry({servers})` for a `SharedWorker` script. `./remote`: `createSharedRegistry({worker, shared, local, tokens})`, the tab side, falling back to `local` without SharedWorker or when the worker fails to start or answer (a tab the host timed out rejoins on its next message). `./testing`: a fake connection and builder. |
| `@bctb/static-data` | Static game data. Root: `defineTable(name, RowType)`, `httpSource`/`DataSource`, the `bsatn({noEval})` codec (`noEval` for Workers and strict CSP), `createStaticStore` (load once, shared in-flight loads, only successes cached, `index`/`multi`/`tagOrdinals` lookups, `derived(defs, build)` over several tables, `subscribe` fired whenever a table's rows change). Rows are replaced, never mutated: keep accessors, not the arrays or maps they return and the pure `indexBy`/`groupBy`/`memoByRows`/`tagOrdinals`. `./node`: `fsSource(dir)`. `./solid`: `solidTable(store, def, {transform})` (on the client a signal that follows the store; on the server direct store reads), `tablesReady`, `loadProgress`. |
| `@bctb/i18n` | Game-data text in the game's own per-locale catalogs (`BitCraft_Assets/I18N/<locale>.csv`). Root, locale passed explicitly: `DATA_LOCALES`, `dataLocaleFor`/`displayLocaleTag`, `loadGameCatalog`/`parseGameCatalog`, `createTranslator` (`text`, `template`, `row`, `rows`), `translateRow`/`sourceRow`, `TRANSLATABLE_FIELDS`, the tag → English name tables (`rarityName`, `equipmentSlotName`, …; each cites its client source), `characterStatNames`/`statName` over `character_stat_desc` rows, `interpolate`, `collatorFor`. `./solid`: `createGameText({source})`, the client's active data locale, which switches only once the catalog has loaded; its `rows` fits `solidTable`'s `transform`. |
| `@bctb/model` | Game rules over typed region rows. Root: `craftingRecipeDisplayName(recipe, names, sourceName?)` (the first crafted stack fills `{0}`, the first consumed stack `{1}`; a name without placeholders is completed with the stack `GENERIC_RECIPE_NAMES` lists for it, "Craft" with the output and "Unpack" with the input, plus ` (<input>)` for `ANIMAL_SWILL_ITEM_ID`), `formatCraftingRecipeName(template, output, input, outputItemId, sourceTemplate?)` for names already resolved (`GENERIC_RECIPE_NAMES` is keyed on English: pass the English name as the last argument for translated rows), `hasNamePlaceholder`, `itemStackName(stack, names)` and the `ItemNames` lookup (`item(id)`, `cargo(id)`). brico-bot's `recipe-names.test.ts` checks the names over the shipped game data and reports new placeholder-less names. Relations: `createRelationGraph({edges, keys, rows})` gives `out(table, row, {edge, role})`, `in({table, key}, {edge, role, sources})` (lazy reverse index per edge, rebuilt when a table's row array changes), `inAll(refs, filter)` (distinct rows by source table, then table order), `follow(refOrRow, [{in: edge}, {out: edge}, …])` for multi-step paths, `resolve(ref)`, `refOf(table, row)`, `edgesFrom`/`edgesTo`; `distinctRows`, `enumOrdinals`. Keys are primary keys, with enum keys as ordinals. Item lists count as edges: `itemListContainers(g, ref)` gives the items whose item list contains `ref` (any depth), and `withItemListContainers` adds `ref` itself, for "what produces this" queries. `./edges`: `EDGES` (typed extractors for every edge from a static table, generated by relgen), the `EdgeId` union (so a graph built from `EDGES` rejects unknown edge ids) and `TABLE_KEYS`. `./relgen` (pure; Node for the CLI): `readSchema` (a v9 schema JSON), `relgen(schema, spec, {versionTag, acceptHeuristics, strictSpec})` → edges, lock, proposals, unmapped, problems; `edgeJson` (cereal's `ForeignKeyMapping` plus `id`, `role`, `origin`), `generateEdgesModule`, `proposeFromValues` (unmapped fields whose values match a table's keys), the spec helpers (`ref`, `poly`, `ignored`) and the BitCraft `spec`. `npm run relgen` regenerates `relations.lock.json` and `edges.generated.ts`; see `CLAUDE.md`. |

Import row types from `…/types`, not from `…/index`: the index pulls in every table, reducer and procedure. `@bctb/bindings` declares `"sideEffects": false`; with automata's `/*#__PURE__*/` annotations on `types.ts`, bundlers drop the row types an app never imports.

## Using the kit in an app

1. Add the submodule at the repo root: `git submodule add https://github.com/BitCraftToolBox/kit kit`, then `git submodule update --init --recursive`.
2. Add `"kit/packages/*"` to the root `package.json` `workspaces`.
3. Depend on packages by name (`"@bctb/bindings": "*"`). Never import kit files by relative path.
4. Declare `spacetimedb` with the same exact version as every other workspace in the app (currently `2.14.0`). It is a peer dependency of the kit packages, so npm hoists one copy. Two copies mean two row and connection class registries.
5. Use `moduleResolution: "bundler"` and a TS-aware loader (Vite, or `tsx` for Node). Node's own type stripping cannot load the generated bindings: they contain `export namespace`. `tsconfig.base.json` holds the shared compiler settings.
6. CI checkouts need `submodules: recursive`, because the bindings are nested submodules of the kit.
7. Never run `npm install` inside an app's `kit/` checkout. A `kit/node_modules` there would give kit packages their own `spacetimedb` copy, found before the app's hoisted one.

## Changing the kit

Edit inside an app's `kit/` checkout (or this one), commit and push from there, then move the other apps to the new commit. In the BitCraftToolBox working folder (apps checked out side by side), `scripts/bump-kit.sh` does that: it moves each app's `kit` submodule to `origin/main` (or `-r <branch>`) and stages it, without committing.

Updating the BitCraft bindings is a submodule bump inside the kit: `git submodule update --remote packages/bindings/region packages/bindings/global`, commit, then bump the apps.

Regenerate the relay bindings from prism with `just generate-kit-bindings` (writes `packages/prism-bindings/src` of the sibling `kit/` checkout).

## Checks

```sh
npm install
npm test          # node --test through tsx, then the Solid client tests under --conditions=browser
npm run typecheck
```
