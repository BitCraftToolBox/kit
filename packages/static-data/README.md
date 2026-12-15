# @bctb/static-data

Static BitCraft game data: table definitions, data sources, the BSATN codec, a load-once store and identity-memoized indexes. Data comes from `BitCraft_BSATN_Data` (`static/*.bsatn`, one file per table).

## Root

- `defineTable(name, RowType)`; `httpSource` / `DataSource`.
- `bsatn({noEval})` codec (`noEval` for Workers and strict CSP).
- `createStaticStore`: loads once, shares in-flight loads, caches only successes. Provides `index` / `multi` / `tagOrdinals` lookups, `derived(defs, build)` over several tables, and `subscribe`, fired whenever a table's rows change.
- Rows are replaced, never mutated. Keep accessors, not the arrays or maps they return. Pure helpers: `indexBy`, `groupBy`, `memoByRows`, `tagOrdinals`.

## Subpaths

- `./tables`: which tables and views are static (`isStaticTable`, `isStaticSchemaTable`, `isStaticView`), `DEFAULT_SCAN_REGIONS` and `regionModules`. Framework-free, and the source of truth: automata's TS, Python and C# dump scripts keep commented copies that must be updated by hand.
- `./node`: `fsSource(dir)`.
- `./solid`: `solidTable(store, def, {transform})` (on the client a signal that follows the store; on the server direct store reads), `tablesReady`, `loadProgress`.

`spacetimedb` and `solid-js` (optional) are peer dependencies. Used by brico (frontend and bot).
