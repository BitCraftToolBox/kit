export {defineTable, type RowOf, type TableDef} from "./table.ts";
export {type DataSource, httpSource, type HttpSourceOptions} from "./source.ts";
export {bsatn, type BsatnOptions, type Codec} from "./codec.ts";
export {type Deserializer, makeDeserializer} from "./deserialize.ts";
export {groupBy, indexBy, type KeyField, type KeyOf, memoByRows, tagOrdinals} from "./indexes.ts";
export {createStaticStore, type StaticStore, type StaticStoreOptions, type TableLoadError} from "./store.ts";
export {
    DEFAULT_SCAN_REGIONS, isStaticSchemaTable, isStaticTable, isStaticView, regionModules, STATIC_DESC_PATTERN, STATIC_EXTRA_TABLES, STATIC_EXTRA_VIEWS,
} from "./tables.ts";
