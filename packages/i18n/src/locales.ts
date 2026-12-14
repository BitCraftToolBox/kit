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
 * The data locale for a BCP-47 locale (the inverse of `displayLocaleTag`), or `en` when the game
 * has no text in that language. Regional tags fall back to their language (`es-ES` → `es`,
 * `ja-JP` → `jp`, `pt-PT` → `pt-BR`), and Chinese to its script (`zh-TW` → `zh-Hant`).
 */
export function dataLocaleFor(uiLocale: string): DataLocale {
    if (isDataLocale(uiLocale)) return uiLocale;
    let language: string;
    let script: string | undefined;
    try {
        const locale = new Intl.Locale(uiLocale).maximize();
        language = locale.language;
        script = locale.script;
    } catch {
        return "en";
    }
    if (language === "zh") return script === "Hant" ? "zh-Hant" : "zh-Hans";
    for (const code of DATA_LOCALES) {
        if (displayLocaleTag(code).split("-")[0] === language) return code;
    }
    return "en";
}
