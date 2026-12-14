# BitCraftToolBox kit

Shared TypeScript packages for BitCraftToolBox apps (brico, etc.).
The packages export raw `.ts`, with no build step.

## Packages

| Package | Contents |
| --- | --- |
| `@bctb/bindings` | Generated BitCraft client bindings for SpacetimeDB SDK 2.x. `region/` and `global/` are submodules of `BitCraft_Bindings` (branches `ts-region-2` and `ts-global-2`). Import `@bctb/bindings/region/types`, `@bctb/bindings/global/index`, and so on. |
| `@bctb/prism-bindings` | Generated bindings for prism's `relay-module`. Import `@bctb/prism-bindings` (connection, tables) or `@bctb/prism-bindings/types`. |
| `@bctb/live` | Live connections for long-running processes. Root: `createSupervisedConnection` (token persistence, jittered backoff, generation-guarded callbacks), `createCoalescer`, `attachFeed`/`keyedFeed`, the `TokenStore` interface and `createMemoryTokenStore`. `@bctb/live/node`: `createFileTokenStore`. Module-agnostic: the caller's `ConnectionSpec` passes the generated `DbConnection.builder` and subscribes in `onConnected`; the supervisor sets the URI, database, token and connection callbacks. |

| `@bctb/static-data` | Static game data. Root: `defineTable(name, RowType)`, `httpSource`/`DataSource`, the `bsatn({noEval})` codec (`noEval` for Workers and strict CSP), `createStaticStore` (load once, shared in-flight loads, only successes cached, `index`/`multi`/`tagOrdinals` lookups, `derived(defs, build)` over several tables, `subscribe` fired whenever a table's rows change). Rows are replaced, never mutated: keep accessors, not the arrays or maps they return and the pure `indexBy`/`groupBy`/`memoByRows`/`tagOrdinals`. `./node`: `fsSource(dir)`. `./solid`: `solidTable(store, def, {transform})` (on the client a signal that follows the store; on the server direct store reads), `tablesReady`, `loadProgress`. |
| `@bctb/i18n` | Game-data text in the game's own per-locale catalogs (`BitCraft_Assets/I18N/<locale>.csv`). Root, locale passed explicitly: `DATA_LOCALES`, `dataLocaleFor`/`displayLocaleTag`, `loadGameCatalog`/`parseGameCatalog`, `createTranslator` (`text`, `template`, `row`, `rows`), `translateRow`/`sourceRow`, `TRANSLATABLE_FIELDS`, the tag → English name tables (`rarityName`, `equipmentSlotName`, …; each cites its client source), `characterStatNames`/`statName` over `character_stat_desc` rows, `interpolate`, `collatorFor`. `./solid`: `createGameText({source})`, the client's active data locale, which switches only once the catalog has loaded; its `rows` fits `solidTable`'s `transform`. |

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
