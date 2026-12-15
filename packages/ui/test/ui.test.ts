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
    SHAPES,
    spritePathFor,
    TIER_COLORS,
    tierColor,
    tierColorIndex,
    tierColorVar,
} from "../src/index.ts";

/** colors.css as `[selector list, {variable → value}]` in source order; values are lower-cased. */
function cssBlocks(): [string, Map<string, string>][] {
    const css = readFileSync(new URL("../src/colors.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const blocks: [string, Map<string, string>][] = [];
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)}/g)) {
        const vars = new Map<string, string>();
        for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(name!, value!.trim().toLowerCase());
        blocks.push([selector!.trim(), vars]);
    }
    return blocks;
}

/** An element: its classes and attributes. */
type El = {classes?: string[]; attrs?: Record<string, string>};

const splitTopLevel = (list: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < list.length; i++) {
        if (list[i] === "(") depth++;
        else if (list[i] === ")") depth--;
        else if (list[i] === "," && depth === 0) {
            out.push(list.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(list.slice(start).trim());
    return out;
};

/** Whether a compound selector matches the root element `el`; throws on syntax this test does not know. */
function matches(selector: string, el: El): boolean {
    let rest = selector.trim();
    while (rest) {
        let m: RegExpExecArray | null;
        if ((m = /^:root/.exec(rest))) {
            rest = rest.slice(m[0].length);
        } else if ((m = /^\.([\w-]+)/.exec(rest))) {
            if (!el.classes?.includes(m[1]!)) return false;
            rest = rest.slice(m[0].length);
        } else if ((m = /^\[([\w-]+)(?:="([^"]*)")?]/.exec(rest))) {
            const value = el.attrs?.[m[1]!];
            if (value === undefined || (m[2] !== undefined && value !== m[2])) return false;
            rest = rest.slice(m[0].length);
        } else if (rest.startsWith(":is(")) {
            let depth = 0;
            let end = 3;
            for (; end < rest.length; end++) {
                if (rest[end] === "(") depth++;
                else if (rest[end] === ")" && --depth === 0) break;
            }
            if (!splitTopLevel(rest.slice(4, end)).some(s => matches(s, el))) return false;
            rest = rest.slice(end + 1);
        } else {
            throw new Error(`unsupported selector syntax: ${rest}`);
        }
    }
    return true;
}

/** The variables in effect on the root element `el`: later matching blocks win (colors.css keeps specificity non-decreasing). */
function effectiveVars(el: El): Map<string, string> {
    const vars = new Map<string, string>();
    for (const [selector, block] of cssBlocks()) {
        if (splitTopLevel(selector).some(s => matches(s, el))) for (const [k, v] of block) vars.set(k, v);
    }
    return vars;
}

test("colors.css gives each theme the TIER_COLORS and RARITY_COLORS values", () => {
    const states: [string, El, "light" | "dark" | "midnight"][] = [
        ["no theme", {}, "light"],
        ["data-bc-theme=light", {attrs: {"data-bc-theme": "light"}}, "light"],
        [".dark", {classes: ["dark"]}, "dark"],
        ["Kobalte dark", {attrs: {"data-kb-theme": "dark"}}, "dark"],
        ["data-bc-theme=dark", {attrs: {"data-bc-theme": "dark"}}, "dark"],
        ["data-bc-theme=midnight", {attrs: {"data-bc-theme": "midnight"}}, "midnight"],
        [".dark with data-bc-midnight", {classes: ["dark"], attrs: {"data-bc-midnight": ""}}, "midnight"],
        ["Kobalte dark with data-bc-midnight", {attrs: {"data-kb-theme": "dark", "data-bc-midnight": ""}}, "midnight"],
        ["data-bc-midnight in light mode", {attrs: {"data-bc-midnight": ""}}, "light"],
    ];
    const blankFilters = new Set<string>();
    for (const [name, el, theme] of states) {
        const vars = effectiveVars(el);
        const check = (prefix: string, colors: readonly string[]) => {
            colors.forEach((hex, i) => assert.equal(vars.get(`${prefix}${i}`), hex.toLowerCase(), `${name}: ${prefix}${i}`));
            assert.equal(vars.get(`${prefix}${colors.length}`), undefined, name);
        };
        check("--bc-tier-color-", TIER_COLORS[theme]);
        check("--bc-rarity-color-", theme === "light" ? RARITY_COLORS.light : RARITY_COLORS.dark);
        const filter = vars.get("--bc-tier-badge-blank-filter");
        assert.ok(filter, `${name}: blank badge filter`);
        if (name === "no theme" || name === ".dark" || name === "data-bc-theme=midnight") blankFilters.add(filter);
    }
    assert.equal(blankFilters.size, 3, "each theme tints the blank badge differently");
});

test("icon shapes fit the sprite inside its container", () => {
    for (const [shape, info] of Object.entries(SHAPES)) {
        for (const size of ["large", "small"] as const) {
            const {container, sprite} = info[size];
            assert.ok(sprite.width <= container.width && sprite.height <= container.height, `${shape} ${size}`);
            assert.ok(sprite.width > 0 && sprite.height > 0, `${shape} ${size}`);
        }
        assert.ok(info.small.container.width < info.large.container.width, shape);
    }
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
    // Paths with spaces, hyphens and parentheses exist in game data; a suffix is removed from any of them.
    assert.deepEqual(parseSpritePath("Buildings/Brick Road(Black)-a[,2]"), {base: "Buildings/Brick Road(Black)-a", variants: [2]});
    assert.deepEqual(parseSpritePath("Items/Odd[x]"), {base: "Items/Odd", variants: []});
});

test("asset resolver", () => {
    const assets = createAssetResolver({base: "https://cdn.test"});
    assert.equal(assets.sprite("Items/HexCoin[,3,10]", 4), "https://cdn.test/sprites/Items/HexCoin3.webp");
    assert.equal(assets.sprite(""), "https://cdn.test/sprites/Unknown.webp");
    assert.equal(createAssetResolver({unknown: "/x.webp"}).sprite(""), "/x.webp");
    assert.deepEqual(assets.spriteVariants("A/B[,2]"), ["https://cdn.test/sprites/A/B.webp", "https://cdn.test/sprites/A/B2.webp"]);
    assert.deepEqual(assets.spriteVariants(""), [assets.sprite("")]);
    assert.equal(assets.frame("tall", "Rare", "midnight"), "https://cdn.test/UI/Frames/item-frame-rare-dark.webp");
    assert.equal(assets.frame("square", undefined, "light"), "https://cdn.test/UI/Frames/creaturebuildingresource-frame-basic-light.webp");
    assert.equal(assets.tierBadge(5), "https://cdn.test/UI/Badges/badge-tier-number-5.webp");
    // Only tiers 1-10 have a number; anything else gets the blank container.
    for (const tier of [0, -1, 4.5, 11, NaN]) assert.equal(assets.tierBadge(tier), assets.tierBadgeContainer(), String(tier));
    assert.equal(assets.tierBadge(10), "https://cdn.test/UI/Badges/badge-tier-number-10.webp");
    assert.equal(assets.ui("Banners/skill-banner"), "https://cdn.test/UI/Banners/skill-banner.webp");
});
