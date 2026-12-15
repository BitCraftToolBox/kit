import type {Theme} from "./theme.ts";

/** The `Rarity` enum's tags in ascending order; a tag's index is its ordinal (`Default` is 0). A test checks them against the bindings. */
export const RARITIES = ["Default", "Common", "Uncommon", "Rare", "Epic", "Legendary", "Mythic"] as const;

export type RarityTag = (typeof RARITIES)[number];

/** Ordinal of a rarity tag (0-6); unknown and missing tags count as `Default`. */
export function rarityOrdinal(tag: string | undefined): number {
    const index = tag ? (RARITIES as readonly string[]).indexOf(tag) : -1;
    return index < 0 ? 0 : index;
}

/** Slug in frame file names (`item-frame-<slug>-dark.webp`): the lower-case tag, or `basic` for `Default` and unknown tags. */
export function rarityFrameSlug(tag: string | undefined): string {
    const ordinal = rarityOrdinal(tag);
    return ordinal === 0 ? "basic" : RARITIES[ordinal]!.toLowerCase();
}

/**
 * Rarity border colors, indexed by ordinal. `midnight` uses `dark`'s. `colors.css` sets the same
 * values as `--bc-rarity-color-N` (a test keeps the two equal).
 */
export const RARITY_COLORS: Readonly<Record<"light" | "dark", readonly string[]>> = {
    light: ["#8c8c8c", "#a79170", "#a67064", "#627a98", "#c27313", "#0f87b6", "#5a4ae5"],
    dark: ["#636363", "#7b674a", "#775142", "#495774", "#8b550e", "#0b5c7d", "#3c32dc"],
};

export function rarityColor(tag: string | undefined, theme: Theme): string {
    return RARITY_COLORS[theme === "light" ? "light" : "dark"][rarityOrdinal(tag)]!;
}

/** `var(--bc-rarity-color-N)`, following the page's theme. Needs `colors.css`. */
export function rarityColorVar(tag: string | undefined): string {
    return `var(--bc-rarity-color-${rarityOrdinal(tag)})`;
}
