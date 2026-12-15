import {rarityFrameSlug} from "./rarities.ts";
import {type IconShape, SHAPES} from "./shapes.ts";
import {frameTheme, type Theme} from "./theme.ts";
import {hasTierBadge} from "./tiers.ts";

/** The asset CDN (`BitCraft_Assets` on Cloudflare Pages). */
export const DEFAULT_ASSET_BASE = "https://cdn.brico.app";

export interface SpritePath {
    /** The path without its variant suffix. */
    base: string;
    /** Quantity thresholds, ascending; empty when the path has no variants. */
    variants: number[];
}

const VARIANT_SUFFIX = /^(.*?)\[([^\]]*)]$/;

/**
 * Splits an `icon_asset_name` into its path and quantity variants. A name like
 * `Items/HexCoin[,3,10,500]` (only hex coins have one today) has one sprite per threshold:
 * `Items/HexCoin3`, `Items/HexCoin10`, … and the plain `Items/HexCoin`. A bracket suffix is always
 * removed from the path; entries in it that are not numbers are dropped.
 */
export function parseSpritePath(path: string): SpritePath {
    const match = VARIANT_SUFFIX.exec(path);
    if (!match) return {base: path, variants: []};
    const variants = match[2]!.split(",").filter(s => /^\s*\d+\s*$/.test(s)).map(Number).sort((a, b) => a - b);
    return {base: match[1]!, variants};
}

/**
 * The sprite path for a stack of `quantity`: the largest threshold not above it (the smallest when
 * all are above it), or the plain path without a quantity or variants.
 */
export function spritePathFor(path: string, quantity?: number): string {
    const {base, variants} = parseSpritePath(path);
    if (!quantity || variants.length === 0) return base;
    let selected = variants[0]!;
    for (const n of variants) {
        if (quantity < n) break;
        selected = n;
    }
    return `${base}${selected}`;
}

export interface AssetResolverOptions {
    /** CDN root, without a trailing slash. Default `DEFAULT_ASSET_BASE`. */
    base?: string;
    /** URL for an empty sprite path. Default the CDN's `sprites/Unknown.webp`. */
    unknown?: string;
}

export interface AssetResolver {
    readonly base: string;
    /** Sprite URL for an `icon_asset_name` (paths under `sprites/`), picking the quantity variant. */
    sprite(path: string, quantity?: number): string;
    /** Every sprite URL of a path: the plain one, then one per quantity variant (the unknown sprite for an empty path). */
    spriteVariants(path: string): string[];
    /** Rarity frame for an icon shape. */
    frame(shape: IconShape, rarityTag: string | undefined, theme: Theme): string;
    /** Tier badge number image, or the blank container for tiers without a number. Mask it with `tierBadgeContainer()`. */
    tierBadge(tier: number): string;
    tierBadgeContainer(): string;
    /** Any file under the CDN's `UI/` folder, without the `.webp` extension. */
    ui(path: string): string;
}

export function createAssetResolver({base = DEFAULT_ASSET_BASE, unknown}: AssetResolverOptions = {}): AssetResolver {
    const spriteUrl = (path: string) => `${base}/sprites/${path}.webp`;
    const ui = (path: string) => `${base}/UI/${path}.webp`;
    const unknownUrl = unknown ?? spriteUrl("Unknown");
    return {
        base,
        sprite: (path, quantity) => (path ? spriteUrl(spritePathFor(path, quantity)) : unknownUrl),
        spriteVariants(path) {
            if (!path) return [unknownUrl];
            const {base: plain, variants} = parseSpritePath(path);
            return [spriteUrl(plain), ...variants.map(n => spriteUrl(`${plain}${n}`))];
        },
        frame: (shape, rarityTag, theme) => ui(`Frames/${SHAPES[shape].frame}-${rarityFrameSlug(rarityTag)}-${frameTheme(theme)}`),
        tierBadge: tier => ui(hasTierBadge(tier) ? `Badges/badge-tier-number-${tier}` : "Badges/badge-tier-container"),
        tierBadgeContainer: () => ui("Badges/badge-tier-container"),
        ui,
    };
}

