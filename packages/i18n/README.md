# @bctb/i18n

Game-data text through the game's own per-locale catalogs (`BitCraft_Assets/I18N/<locale>.csv`), plus UI locale matching and labels that resolve through either the UI or the game translation. The root export is framework-free and takes the locale explicitly.

## Root

- Locales: `DATA_LOCALES`, `dataLocaleFor`, `displayLocaleTag`; `UI_LOCALES` (BitCraft's languages as BCP-47 tags), `matchLocale(tag, locales)` (`de-AT` → `de`, `zh-TW` → `zh-Hant`), `negotiateLocale(preferred, locales)`.
- Catalogs and rows: `loadGameCatalog` / `parseGameCatalog`, `createTranslator` (`text`, `template`, `row`, `rows`), `translateRow` / `sourceRow`, `TRANSLATABLE_FIELDS`, `interpolate`, `collatorFor`.
- Vocabulary: the tag → English name tables (`rarityName`, `equipmentSlotName`, …; each cites its client source); `characterStatNames` / `statName` over `character_stat_desc` rows.
- Labels: `Label` (a Lingui `MessageDescriptor` or a `GameLabel`), `gameLabel(msg, source?)` for game vocabulary, `resolveLabel(label, {ui, game})` (a UI translator's override, then the game catalog, then the UI text), `labelSource` (English).

## Subpaths

- `./lingui` (imports nothing else, safe for config files): `UI_LOCALES`, `linguiMacroPlugin()` (the macro with `descriptorFields: "message"`, which `gameLabel` needs).
- `./solid`: `createGameText({source})`, the client's active data locale, which switches only once the catalog has loaded. Its `rows` fits `solidTable`'s `transform` (from `@bctb/static-data/solid`).

`spacetimedb` and `solid-js` (optional) are peer dependencies. Used by the brico frontend.
