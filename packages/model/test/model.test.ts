import type {InputItemStack, ItemStack} from "@bctb/bindings/region/types";
import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {ANIMAL_SWILL_ITEM_ID, craftingRecipeDisplayName, formatCraftingRecipeName, type ItemNames, itemStackName} from "../src/index.ts";

const names: ItemNames = {
    item: id => new Map([[1, "Plank"], [2, "Log"], [3, "Tamed Wolf"], [4, "Meat"]]).get(id),
    cargo: id => (id === 1 ? "Crate" : undefined),
};

const out = (itemId: number, tag: "Item" | "Cargo" = "Item"): ItemStack =>
    ({itemId, quantity: 1, itemType: {tag}, durability: undefined}) as ItemStack;
const input = (itemId: number, tag: "Item" | "Cargo" = "Item"): InputItemStack =>
    ({itemId, quantity: 1, itemType: {tag}, discoveryScore: 0, consumptionChance: 1}) as InputItemStack;

describe("formatCraftingRecipeName", () => {
    it("substitutes output and input names into the template", () => {
        assert.equal(formatCraftingRecipeName("Craft {0} from {1}", "Plank", "Log"), "Craft Plank from Log");
    });

    it("leaves a placeholder as-is when its name hasn't resolved", () => {
        assert.equal(formatCraftingRecipeName("Craft {0} from {1}", undefined, "Log"), "Craft {0} from Log");
        assert.equal(formatCraftingRecipeName("Craft {0} from {1}", "Plank", undefined), "Craft Plank from {1}");
    });

    it("completes a generic name with the stack it is listed with", () => {
        assert.equal(formatCraftingRecipeName("Craft", "Basic Skiff Hull", "Rough Timber", 1171), "Craft Basic Skiff Hull");
        assert.equal(formatCraftingRecipeName("Unpack", "Lost Treasure Loot", "Lost Treasure"), "Unpack Lost Treasure");
        assert.equal(formatCraftingRecipeName("Craft", undefined, "Rough Timber"), "Craft");
        assert.equal(formatCraftingRecipeName("Unpack", "Lost Treasure Loot", undefined), "Unpack");
    });

    it("gives an unlisted name without placeholders its output", () => {
        assert.equal(formatCraftingRecipeName("Assemble", "Cart", "Wheel"), "Assemble Cart");
    });

    it("adds the input for Animal Swill", () => {
        assert.equal(formatCraftingRecipeName("Craft", "Animal Swill", "Flawless Starbulb", ANIMAL_SWILL_ITEM_ID), "Craft Animal Swill (Flawless Starbulb)");
        assert.equal(formatCraftingRecipeName("Craft", "Animal Swill", undefined, ANIMAL_SWILL_ITEM_ID), "Craft Animal Swill");
    });

    it("decides on the English name when the template is translated", () => {
        assert.equal(formatCraftingRecipeName("Auspacken", "Beute", "Verlorener Schatz", undefined, "Unpack"), "Auspacken Verlorener Schatz");
        assert.equal(formatCraftingRecipeName("Herstellen", "Tierfutter", "Sternknolle", ANIMAL_SWILL_ITEM_ID, "Craft"), "Herstellen Tierfutter (Sternknolle)");
    });

    it("leaves templates with placeholders alone whatever the output", () => {
        assert.equal(formatCraftingRecipeName("Craft {0}", "Animal Swill", "Starbulb", ANIMAL_SWILL_ITEM_ID), "Craft Animal Swill");
    });
});

describe("itemStackName", () => {
    it("looks up items and cargo by the stack's item type", () => {
        assert.equal(itemStackName(out(1), names), "Plank");
        assert.equal(itemStackName(out(1, "Cargo"), names), "Crate");
        assert.equal(itemStackName(out(99), names), undefined);
        assert.equal(itemStackName(undefined, names), undefined);
    });
});

describe("craftingRecipeDisplayName", () => {
    const recipe = (name: string, crafted: ItemStack[], consumed: InputItemStack[]) => ({
        name,
        craftedItemStacks: crafted,
        consumedItemStacks: consumed,
    });

    it("uses the first crafted and first consumed stacks", () => {
        assert.equal(craftingRecipeDisplayName(recipe("Craft {0} from {1}", [out(1), out(3)], [input(2), input(4)]), names), "Craft Plank from Log");
        assert.equal(craftingRecipeDisplayName(recipe("Pack {0} into {1}", [out(1, "Cargo")], [input(1)]), names), "Pack Crate into Plank");
    });

    it("handles recipes without stacks or placeholders", () => {
        assert.equal(craftingRecipeDisplayName(recipe("Craft {0}", [], []), names), "Craft {0}");
        assert.equal(craftingRecipeDisplayName(recipe("Craft", [], []), names), "Craft");
        assert.equal(craftingRecipeDisplayName(recipe("Craft", [out(3)], [input(4)]), names), "Craft Tamed Wolf");
    });

    it("takes the English name for the generic-name decision", () => {
        assert.equal(craftingRecipeDisplayName(recipe("Auspacken", [out(3)], [input(4)]), names, "Unpack"), "Auspacken Meat");
    });
});
