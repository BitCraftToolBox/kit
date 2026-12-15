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

/**
 * The languages BitCraft ships, as BCP-47 tags: the UI locales an app can offer so that every game
 * language also has UI text. `DATA_LOCALES` holds the same languages as upstream file codes.
 */
export const UI_LOCALES = ["en", "de", "es", "fr", "pl", "pt-BR", "ru", "ja", "zh-Hans", "zh-Hant"] as const;

export type UILocale = typeof UI_LOCALES[number];

/** Tags that do not reduce to the right locale by dropping subtags: `zh-TW` must not become `zh-Hans`. */
const LOCALE_ALIASES: Record<string, string> = {
    "zh-tw": "zh-Hant",
    "zh-hk": "zh-Hant",
    "zh-mo": "zh-Hant",
    "zh-cn": "zh-Hans",
    "zh-sg": "zh-Hans",
    "zh-hans": "zh-Hans",
    "zh-hant": "zh-Hant",
    "zh": "zh-Hans",
    "pt": "pt-BR",
    "pt-pt": "pt-BR",
};

/**
 * The best of `locales` for one BCP-47 tag (`de-AT` → `de`, `zh-TW` → `zh-Hant`,
 * `zh-Hant-HK` → `zh-Hant`), or `undefined`.
 */
export function matchLocale<L extends string>(tag: string, locales: readonly L[]): L | undefined {
    const find = (candidate: string) => locales.find(l => l.toLowerCase() === candidate);
    const [language = "", ...subtags] = tag.toLowerCase().split("-");
    const script = subtags.find(s => /^[a-z]{4}$/.test(s));
    const region = subtags.find(s => /^([a-z]{2}|\d{3})$/.test(s));
    // From the most specific form down, the first one that is offered or has an alias decides: a
    // tag with its own alias goes nowhere else, so zh-TW and zh-Hant-TW never fall back to zh's zh-Hans.
    const forms = [tag.toLowerCase(), script && `${language}-${script}`, region && `${language}-${region}`, language];
    for (const form of forms) {
        if (!form) continue;
        const offered = find(form);
        if (offered) return offered;
        if (Object.hasOwn(LOCALE_ALIASES, form)) return find(LOCALE_ALIASES[form]!.toLowerCase());
    }
    return undefined;
}

/** The first of `preferred` (e.g. `navigator.languages`) that matches one of `locales`. */
export function negotiateLocale<L extends string>(preferred: readonly string[], locales: readonly L[]): L | undefined {
    for (const tag of preferred) {
        const match = tag ? matchLocale(tag, locales) : undefined;
        if (match) return match;
    }
    return undefined;
}
