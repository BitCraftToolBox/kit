import {type Accessor, createEffect, createRoot, createSignal} from "solid-js";
import {isServer} from "solid-js/web";
import type {AlgebraicType} from "spacetimedb";

import {type GameCatalog, loadGameCatalog, type TextSource} from "../catalog.ts";
import {createTranslator, type Translator} from "../translate.ts";

export interface GameTextOptions {
    /** Reads `<locale>.csv` from the asset repo's `I18N` folder, e.g. `httpSource("https://cdn.brico.app/I18N")`. */
    source: TextSource;
    onError?: (locale: string, error: unknown) => void;
}

/**
 * The client's game-text locale state. All reads are reactive. On the server every read stays on
 * `en` and `setDataLocale` throws: server state is shared by concurrent requests, so a per-request
 * locale must never be written into it.
 */
export interface GameText {
    /** The locale whose text is displayed. Advances to a requested locale only once its catalog is in hand (or failed), so a switch renders once. */
    readonly activeDataLocale: Accessor<string>;
    /** The locale last asked for; runs ahead of `activeDataLocale` while its catalog downloads. */
    readonly requestedDataLocale: Accessor<string>;
    /** True while a requested locale's catalog is downloading. */
    pending(): boolean;
    setDataLocale(locale: string): void;
    /** A locale's catalog, starting its download on first call. `undefined` while loading, after a failure, and for `en`. */
    catalogFor(locale: string): Accessor<GameCatalog | undefined>;
    /** The active locale's translator, or `undefined` for `en` and while loading. */
    translator(): Translator | undefined;
    /** Translates an exact English game string into the active locale; returns `source` on a miss. */
    text(source: string): string;
    /** Translates rows into the active locale (identity when nothing applies). Fits `solidTable`'s `transform`. */
    rows<T extends object>(rows: T[], rowType: AlgebraicType): T[];
}

export function createGameText({source, onError}: GameTextOptions): GameText {
    const [activeDataLocale, setActive] = createSignal("en");
    const [requestedDataLocale, setRequested] = createSignal("en");
    const [failed, setFailed] = createSignal<ReadonlySet<string>>(new Set());
    const translators = new Map<string, Accessor<Translator | undefined>>();

    function translatorFor(locale: string): Accessor<Translator | undefined> {
        if (isServer || locale === "en") return () => undefined;
        let read = translators.get(locale);
        if (!read) {
            const [get, set] = createSignal<Translator | undefined>(undefined);
            read = get;
            translators.set(locale, read);
            loadGameCatalog(locale, source).then(
                catalog => void set(createTranslator(catalog)),
                error => {
                    (onError ?? ((l, e) => console.error(`[i18n] ${l} game text unavailable, staying on English:`, e)))(locale, error);
                    setFailed(prev => new Set(prev).add(locale));
                },
            );
        }
        return read;
    }

    const translator = () => translatorFor(activeDataLocale())();

    if (!isServer) {
        // Lives as long as the app; createRoot keeps the effect unowned without a dispose warning.
        createRoot(() => createEffect(() => {
            const locale = requestedDataLocale();
            if (locale === "en" || translatorFor(locale)() !== undefined || failed().has(locale)) setActive(locale);
        }));
    }

    return {
        activeDataLocale,
        requestedDataLocale,
        pending: () => requestedDataLocale() !== activeDataLocale(),
        setDataLocale(locale) {
            if (isServer) throw new Error("[i18n] setDataLocale() must not be called on the server.");
            setRequested(locale);
        },
        catalogFor: locale => {
            const read = translatorFor(locale);
            return () => read()?.catalog;
        },
        translator,
        text: sourceText => (sourceText && translator()?.text(sourceText)) || sourceText,
        rows: (rows, rowType) => translator()?.rows(rows, rowType) ?? rows,
    };
}
