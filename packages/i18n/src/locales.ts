/**
 * Every locale BitCraft publishes game text for, plus `en`, the source text (there is no `en.csv`).
 * These are upstream *filename* codes, not always BCP-47: Japanese ships as `jp`. Use
 * `displayLocaleTag` before handing one to `Intl`.
 */
export const DATA_LOCALES = [
    "en", "de", "es", "fr", "jp", "pl", "pt-BR", "ru", "zh-Hans", "zh-Hant",
] as const;

export type DataLocale = typeof DATA_LOCALES[number];

export function isDataLocale(locale: string): locale is DataLocale {
    return (DATA_LOCALES as readonly string[]).includes(locale);
}

/** Upstream filename code → BCP-47 tag, where they differ. */
const DISPLAY_TAG_OVERRIDES: Record<string, string> = {
    jp: "ja",
};

/** The BCP-47 tag for a data locale code, for `Intl.*` use only. */
export function displayLocaleTag(locale: string): string {
    return DISPLAY_TAG_OVERRIDES[locale] ?? locale;
}

/**
 * The data locale for a BCP-47 UI locale (the inverse of `displayLocaleTag`), or `en` when the game
 * has no text in that language.
 */
export function dataLocaleFor(uiLocale: string): DataLocale {
    if (isDataLocale(uiLocale)) return uiLocale;
    for (const [code, tag] of Object.entries(DISPLAY_TAG_OVERRIDES)) {
        if (tag === uiLocale && isDataLocale(code)) return code;
    }
    return "en";
}
