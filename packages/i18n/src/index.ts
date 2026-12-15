export {
    DATA_LOCALES,
    type DataLocale,
    dataLocaleFor,
    displayLocaleTag,
    isDataLocale,
    matchLocale,
    negotiateLocale,
    UI_LOCALES,
    type UILocale,
} from "./locales.ts";
export {parseCsv} from "./csv.ts";
export {type GameCatalog, loadGameCatalog, parseGameCatalog, type TextSource} from "./catalog.ts";
export {TRANSLATABLE_FIELDS, type TranslatableField, translatableFieldsOf} from "./fields.ts";
export {createTranslator, interpolate, sourceRow, translateRow, type Translator} from "./translate.ts";
export {
    characterStatNames,
    COLLECTIBLE_TYPE_NAMES,
    collectibleTypeName,
    DEPLOYABLE_TYPE_NAMES,
    deployableTypeName,
    EQUIPMENT_SLOT_NAMES,
    equipmentSlotName,
    type NameTable,
    RARITY_NAMES,
    rarityName,
    SKILL_CATEGORY_NAMES,
    skillCategoryName,
    splitCamelCase,
    statName,
    SURFACE_TYPE_NAMES,
    surfaceTypeName,
    tagName,
} from "./vocabulary.ts";
export {collatorFor} from "./collate.ts";
export {
    gameLabel,
    type GameLabel,
    isGameLabel,
    type Label,
    labelSource,
    type LabelTranslators,
    type MessageDescriptor,
    resolveLabel,
} from "./labels.ts";
