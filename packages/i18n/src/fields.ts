import type {AlgebraicType} from "spacetimedb";

/**
 * Game-data fields that carry player-facing text, by camelCase field name. An allow-list, so a new
 * asset-path or identifier field upstream is left alone rather than mangled. After a game update,
 * review new string fields (brico's `npm run i18n:audit-fields` lists them) for additions.
 */
export const TRANSLATABLE_FIELDS: ReadonlySet<string> = new Set([
    "name",
    "abilityName",     // AbilityCustomDesc's name
    "description",
    "tag",             // category labels
    "title",
    "verbPhrase",      // "Mine", "Chop", "Fish"
    "actions",         // BuildingTypeDesc (string[]): "Craft", "Open Bank"
    "content",         // KnowledgeScrollDesc lore
    "hazardLevel",     // BiomeDesc: "Blazing Heat"
    "stringContext",   // ItemConversionRecipeDesc: "Convert"
    "displayString",   // CollectibleDesc: "[GM]"
    "breadcrumbFoundMessage",
    "breadcrumbFoundBySomeoneElseMessage",
    "resourceUncoveredMessage",
    "resourceUncoveredBySomeoneElseMessage",
]);

/** A translatable field of one table. */
export interface TranslatableField {
    name: string;
    /** `true` for `string[]` fields. */
    isArray: boolean;
}

const fieldCache = new WeakMap<AlgebraicType, TranslatableField[]>();

/**
 * The `TRANSLATABLE_FIELDS` a row type actually has as top-level `string` or `string[]` fields.
 * Cached per type object. Nested values (sum-type tags, structs) are never included.
 */
export function translatableFieldsOf(rowType: AlgebraicType): TranslatableField[] {
    let fields = fieldCache.get(rowType);
    if (fields) return fields;
    fields = [];
    if (rowType.tag === "Product") {
        for (const element of rowType.value.elements) {
            if (!element.name || !TRANSLATABLE_FIELDS.has(element.name)) continue;
            const type = element.algebraicType;
            if (type.tag === "String") fields.push({name: element.name, isArray: false});
            else if (type.tag === "Array" && type.value.tag === "String") fields.push({name: element.name, isArray: true});
        }
    }
    fieldCache.set(rowType, fields);
    return fields;
}
