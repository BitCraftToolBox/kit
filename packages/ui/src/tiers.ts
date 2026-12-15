import type {Theme} from "./theme.ts";

/** Highest tier with its own color and badge. */
export const MAX_TIER = 10;

/**
 * Every tier value game data uses, in order, with its roman numeral. `-1` marks untiered rows
 * (shown as "-"); `0` has no numeral.
 */
export const TIERS: readonly {readonly value: number; readonly roman: string}[] = [
    {value: -1, roman: "-"},
    {value: 0, roman: "0"},
    {value: 1, roman: "I"},
    {value: 2, roman: "II"},
    {value: 3, roman: "III"},
    {value: 4, roman: "IV"},
    {value: 5, roman: "V"},
    {value: 6, roman: "VI"},
    {value: 7, roman: "VII"},
    {value: 8, roman: "VIII"},
    {value: 9, roman: "IX"},
    {value: 10, roman: "X"},
];

/** Whether `tier` has a numbered badge (`badge-tier-number-N`); others show the blank container. */
export function hasTierBadge(tier: number): boolean {
    return Number.isInteger(tier) && tier >= 1 && tier <= MAX_TIER;
}

/** Index into the tier color tables: rounded and clamped to 0-10, so untiered rows take tier 0's color. */
export function tierColorIndex(tier: number): number {
    if (!Number.isFinite(tier)) return 0;
    return Math.min(Math.max(Math.round(tier), 0), MAX_TIER);
}

/**
 * Tier background colors, indexed 0-10. `colors.css` sets the same values as `--bc-tier-color-N`
 * (a test keeps the two equal).
 */
export const TIER_COLORS: Readonly<Record<Theme, readonly string[]>> = {
    light: ["#D4CDAF", "#868D98", "#AF8162", "#7D966A", "#788CBE", "#AB7BB2", "#CC6672", "#D6AC43", "#78BABA", "#4D505B", "#A9BBC6"],
    dark: ["#413A64", "#636A74", "#875F45", "#5C6F4D", "#49619C", "#814F87", "#983A44", "#947014", "#538484", "#464953", "#97AFBE"],
    midnight: ["#2c2744", "#4c5159", "#654834", "#435138", "#394b79", "#633c67", "#732c33", "#674e0e", "#3f6565", "#2f3137", "#7897aa"],
};

export function tierColor(tier: number, theme: Theme): string {
    return TIER_COLORS[theme][tierColorIndex(tier)]!;
}

/** `var(--bc-tier-color-N)`, following the page's theme. Needs `colors.css`. */
export function tierColorVar(tier: number): string {
    return `var(--bc-tier-color-${tierColorIndex(tier)})`;
}
