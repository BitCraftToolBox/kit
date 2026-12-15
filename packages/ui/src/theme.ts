/**
 * Color themes. `midnight` is a darker variant of `dark`: it has its own tier colors and shares
 * `dark`'s rarity colors and frames.
 */
export type Theme = "light" | "dark" | "midnight";

/** The theme whose frame images a theme uses (frames come in light and dark only). */
export function frameTheme(theme: Theme): "light" | "dark" {
    return theme === "light" ? "light" : "dark";
}
