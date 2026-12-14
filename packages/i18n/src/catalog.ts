import {parseCsv} from "./csv.ts";

/** English source string → translation, for one locale. */
export type GameCatalog = ReadonlyMap<string, string>;

/** Anything that can read a text file, such as `@bctb/static-data`'s `httpSource` or `fsSource`. */
export interface TextSource {
    text(file: string): Promise<string>;
}

/**
 * Builds a catalog from one of BitCraft's `I18N/<locale>.csv` files. Rows are matched by their
 * `source` column (the `index` column is not a stable key); empty translations are skipped, and the
 * first occurrence of a repeated source wins.
 */
export function parseGameCatalog(csv: string): GameCatalog {
    const [header, ...rows] = parseCsv(csv);
    const source = header?.indexOf("source") ?? -1;
    const translation = header?.indexOf("translation") ?? -1;
    if (source < 0 || translation < 0) throw new Error("[i18n] catalog has no source/translation columns");
    const map = new Map<string, string>();
    for (const row of rows) {
        const from = row[source];
        const to = row[translation];
        if (from && to && !map.has(from)) map.set(from, to);
    }
    return map;
}

/** Loads `<locale>.csv` from `source` (whose base is the asset repo's `I18N` folder). `en` is the source text and needs no file. */
export async function loadGameCatalog(locale: string, source: TextSource): Promise<GameCatalog> {
    if (locale === "en") return new Map();
    return parseGameCatalog(await source.text(`${encodeURIComponent(locale)}.csv`));
}
