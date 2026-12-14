import type {CraftingRecipeDesc, ItemStack} from "@bctb/bindings/region/types";

/** Resolves item and cargo ids to display names; `undefined` when the id is unknown. */
export interface ItemNames {
    item(id: number): string | undefined;
    cargo(id: number): string | undefined;
}

/** The recipe fields `craftingRecipeDisplayName` reads. */
export type CraftingRecipeNameFields = Pick<CraftingRecipeDesc, "name" | "craftedItemStacks" | "consumedItemStacks">;

/**
 * Every recipe name the game data has without a `{0}`/`{1}` placeholder, and the stack that
 * completes it. Many recipes share each name (the compendium lists over twenty plain "Craft"
 * recipes for Animal Swill), so they are named `<name> <output>` or `<name> <input>` instead. A new
 * placeholder-less name needs checking before it is added here; until then it gets the output.
 */
export const GENERIC_RECIPE_NAMES: ReadonlyMap<string, "output" | "input"> = new Map([
    ["Craft", "output"],
    ["Unpack", "input"],
]);

/**
 * Animal Swill: its generic recipes differ only in their input, so their names also carry the
 * input, `Craft Animal Swill (Flawless Starbulb)`.
 */
export const ANIMAL_SWILL_ITEM_ID = 1780651102;

/** True when the template names its output or input through `{0}`/`{1}`. */
export function hasNamePlaceholder(template: string): boolean {
    return template.includes("{0}") || template.includes("{1}");
}

/** The name of a stack's item or cargo (`itemType` picks the table), or `undefined` for no stack or an unknown id. */
export function itemStackName(stack: Pick<ItemStack, "itemId" | "itemType"> | undefined, names: ItemNames): string | undefined {
    if (!stack) return undefined;
    return stack.itemType.tag === "Cargo" ? names.cargo(stack.itemId) : names.item(stack.itemId);
}

/**
 * A crafting recipe's display name from already-resolved names. `{0}`/`{1}` in the template become
 * the main output/input names; an `undefined` name leaves its placeholder as-is. A template without
 * placeholders gets the stack `GENERIC_RECIPE_NAMES` gives it (`Craft Sagi Bird Food`,
 * `Unpack Lost Treasure`; Animal Swill also gets its input), or stays as-is while that name is
 * unresolved.
 *
 * `GENERIC_RECIPE_NAMES` is keyed on the English name: when `template` is translated, pass the
 * English one as `sourceTemplate` (`sourceRow(recipe).name` from `@bctb/i18n`).
 */
export function formatCraftingRecipeName(
    template: string,
    outputName: string | undefined,
    inputName: string | undefined,
    outputItemId?: number,
    sourceTemplate: string = template,
): string {
    if (!hasNamePlaceholder(template)) {
        if (GENERIC_RECIPE_NAMES.get(sourceTemplate) === "input") return inputName ? `${template} ${inputName}` : template;
        if (!outputName) return template;
        const name = `${template} ${outputName}`;
        return outputItemId === ANIMAL_SWILL_ITEM_ID && inputName ? `${name} (${inputName})` : name;
    }
    return template
        .replace("{1}", inputName || "{1}")
        .replace("{0}", outputName || "{0}");
}

/**
 * A crafting recipe's display name: the first crafted stack is the output, the first consumed stack
 * the input. For a translated row, pass its English name as `sourceName` (see `formatCraftingRecipeName`).
 */
export function craftingRecipeDisplayName(recipe: CraftingRecipeNameFields, names: ItemNames, sourceName: string = recipe.name): string {
    const output = recipe.craftedItemStacks[0];
    return formatCraftingRecipeName(
        recipe.name,
        itemStackName(output, names),
        itemStackName(recipe.consumedItemStacks[0], names),
        output?.itemId,
        sourceName,
    );
}
