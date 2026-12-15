import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

import {Rarity} from "@bctb/bindings/region/types";

import {
    createAssetResolver,
    parseSpritePath,
    RARITIES,
    RARITY_COLORS,
    rarityColor,
    rarityFrameSlug,
    rarityOrdinal,
    spritePathFor,
    TIER_COLORS,
    tierColor,
    tierColorIndex,
    tierColorVar,
} from "../src/index.ts";

/** `{selector → {variable → value}}` from colors.css; declarations are lower-cased for comparison. */
function cssBlocks(): Map<string, Map<string, string>> {
    const css = readFileSync(new URL("../src/colors.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks = new Map<string, Map<string, string>>();
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)}/g)) {
        const vars = new Map<string, string>();
        for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(name!, value!.trim().toLowerCase());
        blocks.set(selector!.trim(), vars);
    }
    return blocks;
}

test("colors.css matches TIER_COLORS and RARITY_COLORS", () => {
    const blocks = [...cssBlocks().values()];
    assert.equal(blocks.length, 3);
    const [light, dark, midnight] = blocks as [Map<string, string>, Map<string, string>, Map<string, string>];
    const check = (vars: Map<string, string>, prefix: string, colors: readonly string[]) => {
        colors.forEach((hex, i) => assert.equal(vars.get(`${prefix}${i}`), hex.toLowerCase(), `${prefix}${i}`));
        assert.equal(vars.get(`${prefix}${colors.length}`), undefined);
    };
    check(light, "--bc-tier-color-", TIER_COLORS.light);
    check(dark, "--bc-tier-color-", TIER_COLORS.dark);
    check(midnight, "--bc-tier-color-", TIER_COLORS.midnight);
    check(light, "--bc-rarity-color-", RARITY_COLORS.light);
    check(dark, "--bc-rarity-color-", RARITY_COLORS.dark);
    assert.equal([...midnight.keys()].some(k => k.startsWith("--bc-rarity-")), false);
});

test("tier colors clamp to 0-10", () => {
    assert.equal(tierColorIndex(-1), 0);
    assert.equal(tierColorIndex(4.4), 4);
    assert.equal(tierColorIndex(12), 10);
    assert.equal(tierColorIndex(NaN), 0);
    assert.equal(tierColor(7, "dark"), "#947014");
    assert.equal(tierColorVar(3), "var(--bc-tier-color-3)");
});

test("rarities", () => {
    assert.deepEqual([...RARITIES], Rarity.algebraicType.value.variants.map((v: {name: string}) => v.name));
    assert.deepEqual(RARITIES.map(rarityOrdinal), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(rarityOrdinal(undefined), 0);
    assert.equal(rarityOrdinal("Nope"), 0);
    assert.equal(rarityFrameSlug("Default"), "basic");
    assert.equal(rarityFrameSlug(undefined), "basic");
    assert.equal(rarityFrameSlug("Legendary"), "legendary");
    assert.equal(rarityColor("Mythic", "midnight"), RARITY_COLORS.dark[6]);
});

test("sprite variants", () => {
    assert.deepEqual(parseSpritePath("Items/HexCoin[,500,3,10]"), {base: "Items/HexCoin", variants: [3, 10, 500]});
    assert.deepEqual(parseSpritePath("Items/Plain"), {base: "Items/Plain", variants: []});
    assert.equal(spritePathFor("Items/HexCoin[,3,10,500]"), "Items/HexCoin");
    assert.equal(spritePathFor("Items/HexCoin[,3,10,500]", 1), "Items/HexCoin3");
    assert.equal(spritePathFor("Items/HexCoin[,3,10,500]", 10), "Items/HexCoin10");
    assert.equal(spritePathFor("Items/HexCoin[,3,10,500]", 499), "Items/HexCoin10");
    assert.equal(spritePathFor("Items/HexCoin[,3,10,500]", 9999), "Items/HexCoin500");
    assert.equal(spritePathFor("Items/Plain", 5), "Items/Plain");
});

test("asset resolver", () => {
    const assets = createAssetResolver({base: "https://cdn.test"});
    assert.equal(assets.sprite("Items/HexCoin[,3,10]", 4), "https://cdn.test/sprites/Items/HexCoin3.webp");
    assert.equal(assets.sprite(""), "https://cdn.test/sprites/Unknown.webp");
    assert.equal(createAssetResolver({unknown: "/x.webp"}).sprite(""), "/x.webp");
    assert.deepEqual(assets.spriteVariants("A/B[,2]"), ["https://cdn.test/sprites/A/B.webp", "https://cdn.test/sprites/A/B2.webp"]);
    assert.equal(assets.frame("tall", "Rare", "midnight"), "https://cdn.test/UI/Frames/item-frame-rare-dark.webp");
    assert.equal(assets.frame("square", undefined, "light"), "https://cdn.test/UI/Frames/creaturebuildingresource-frame-basic-light.webp");
    assert.equal(assets.tierBadge(5), "https://cdn.test/UI/Badges/badge-tier-number-5.webp");
    assert.equal(assets.tierBadge(0), "https://cdn.test/UI/Badges/badge-tier-container.webp");
    assert.equal(assets.ui("Banners/skill-banner"), "https://cdn.test/UI/Banners/skill-banner.webp");
});
