import {CharacterStatType} from "@bctb/bindings/region/types";
import type {
    CollectibleType,
    DeployableType,
    EquipmentSlotType,
    Rarity,
    SkillCategory,
    SurfaceType,
} from "@bctb/bindings/region/types";

import {sourceRow} from "./translate.ts";

/**
 * Official English display names for sum-type tags, the first of two steps to show a tag: tag →
 * English name here, then English name → translation through the game catalog. Tags stay
 * canonical in the data (rarity drives colors, stat tags are filter keys); only display text is
 * translated.
 *
 * Tables list only tags whose name differs from `splitCamelCase(tag)`. They are hand-maintained
 * from the game client's wording; a missing entry degrades to the split tag. Each table names its
 * source in the BitCraftPublic client (paths under `Assets/_Project/Scripts/`).
 */
export type NameTable<T extends string> = Partial<Record<T, string>>;

/** `"MaxHealth"` → `"Max Health"`. */
export function splitCamelCase(text: string): string {
    return text.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function tagName<T extends string>(table: NameTable<T>, tag: string | undefined): string {
    if (!tag) return "";
    return table[tag as T] ?? splitCamelCase(tag);
}

let statTags: readonly string[] | undefined;

/**
 * Stat tag → official English name, from the `character_stat_desc` static table, which is what the
 * client shows (`CharacterStatType.GetTitle()` in `UI/Main/Views/Character/CharacterStatsExtensions.cs`).
 * Rows may be translated; the English name is taken through `sourceRow`. `statType` is the enum
 * ordinal of `CharacterStatType`.
 */
export function characterStatNames(rows: readonly {statType: number; name: string}[]): Map<string, string> {
    statTags ??= CharacterStatType.algebraicType.value.variants.map(v => v.name!);
    const names = new Map<string, string>();
    for (const row of rows) {
        const tag = statTags[row.statType];
        if (tag) names.set(tag, sourceRow(row).name);
    }
    return names;
}

/**
 * English name for a stat tag, given `characterStatNames`. Tool powers show on the stat sheet as
 * "{0} Power" (the ToolType name); they are not stat types.
 */
export function statName(names: ReadonlyMap<string, string>, tag: string | undefined): string {
    if (!tag) return "";
    return names.get(tag) ?? splitCamelCase(tag);
}

/**
 * The names of the Vault's Closet category icons and other Vault tabs. Source:
 * `UI/Main/Views/Vault/VaultModalExtensions.cs` (`CollectibleType.GetText()` and
 * `VaultModal.Tab.GetTitle()`; `Deployable` is the Travel tab, titled "Deployables").
 * `Lib/ProtobufExtensions/CollectibleDesc.cs` `CategoryNames` is a second, differing map ("Hairstyle").
 */
export const COLLECTIBLE_TYPE_NAMES: NameTable<CollectibleType["tag"]> = {
    Hair: "Hair Style",
    ClothesHead: "Head",
    ClothesTorso: "Torso",
    ClothesBelt: "Belt",
    ClothesCape: "Cape",
    ClothesLegs: "Legs",
    ClothesArms: "Hands",
    ClothesFeet: "Feet",
    DeployableAppearanceOverride: "Deployable Appearance",
    Deployable: "Deployables",
    Pet: "Pets",
    PremiumItem: "Premium Items",
    Emote: "Emotes",
    HousingWalls: "Walls",
    HousingFloor: "Floors",
};

/** Rarity tags read as their own names; the client has no rarity name map. */
export const RARITY_NAMES: NameTable<Rarity["tag"]> = {};

/** Source: `Lib/ProtobufExtensions/EquipmentSlot.cs` (`EquipmentSlotType.GetName()`). */
export const EQUIPMENT_SLOT_NAMES: NameTable<EquipmentSlotType["tag"]> = {
    MainHand: "Main Hand Equipment",
    OffHand: "Off Hand Equipment",
    HeadArtifact: "Heart",
    HandArtifact: "Jewelry",
    FeetArtifact: "Trinket",
    HeadClothing: "Head",
    TorsoClothing: "Torso",
    HandClothing: "Hands",
    BeltClothing: "Belt",
    LegClothing: "Legs",
    FeetClothing: "Feet",
};

/** No client source for the singular; the character and achievement tabs say "Professions" and "Skills". */
export const SKILL_CATEGORY_NAMES: NameTable<SkillCategory["tag"]> = {
    Adventure: "Skill",
};

/** Source: `UI/Main/Views/Vault/VaultModalExtensions.cs` (`DeployableType.GetText()`). */
export const DEPLOYABLE_TYPE_NAMES: NameTable<DeployableType["tag"]> = {
    Stall: "Trader Stand",
};

/** Not a client string: "Open Ocean" is the `biome_desc` name of the ocean biome. */
export const SURFACE_TYPE_NAMES: NameTable<SurfaceType["tag"]> = {
    OceanBiome: "Open Ocean",
};

/** English names for tags. Use these for sorting, filter keys, URLs and comparisons; translate them only for display. */
export const collectibleTypeName = (tag: string | undefined) => tagName(COLLECTIBLE_TYPE_NAMES, tag);
export const rarityName = (tag: string | undefined) => tagName(RARITY_NAMES, tag);
export const equipmentSlotName = (tag: string | undefined) => tagName(EQUIPMENT_SLOT_NAMES, tag);
export const skillCategoryName = (tag: string | undefined) => tagName(SKILL_CATEGORY_NAMES, tag);
export const deployableTypeName = (tag: string | undefined) => tagName(DEPLOYABLE_TYPE_NAMES, tag);
export const surfaceTypeName = (tag: string | undefined) => tagName(SURFACE_TYPE_NAMES, tag);
