import {interpolate} from "./translate.ts";

/** The parts of a Lingui `MessageDescriptor` (from the `msg` macro) that labels read. */
export interface MessageDescriptor {
    id: string;
    /** The English source. The macro must keep it in every build mode (`LINGUI_MACRO_OPTIONS`). */
    message?: string;
    values?: Record<string, unknown>;
    comment?: string;
}

/**
 * A label whose text the game already translates. `source` is the exact English string looked up in
 * the game catalogs; `fallback` is the UI message used when that lookup misses, which covers `en`
 * and app wording the game has no entry for.
 */
export interface GameLabel {
    readonly kind: "game";
    readonly source: string;
    readonly fallback: MessageDescriptor;
}

/** Display text from either translation system: a UI message, or game vocabulary (`gameLabel`). */
export type Label = MessageDescriptor | GameLabel;

export function isGameLabel(label: Label | string): label is GameLabel {
    return typeof label !== "string" && (label as GameLabel).kind === "game";
}

/**
 * Marks a UI message as game vocabulary, translated through the game catalogs. `source` defaults to
 * the message's English text; pass it only when the game words it differently
 * (`gameLabel(msg\`Experience\`, "EXP")`). Interpolated messages work because the game's strings
 * carry the same `{0}` placeholders the macro leaves in the message: `msg\`Tier ${n}\`` matches
 * "Tier {0}".
 */
export function gameLabel(fallback: MessageDescriptor, source?: string): GameLabel {
    return {kind: "game", source: source ?? fallback.message ?? fallback.id, fallback};
}

/** The English text of a label, untranslated: for keys and other values that must not change with the locale. */
export function labelSource(label: Label | string): string {
    if (typeof label === "string") return label;
    if (isGameLabel(label)) return interpolate(label.source, label.fallback.values);
    return interpolate(label.message ?? label.id, label.values);
}

export interface LabelTranslators {
    /** The UI translator, Lingui's `i18n._`. */
    ui: (descriptor: MessageDescriptor) => string;
    /** Game text in the active data locale; returns `source` unchanged on a miss. */
    game: (source: string) => string;
}

/**
 * Display text of a label. A game label takes, in order: a UI translation that differs from the
 * message's English (a translator's override), the game catalog's text, then the UI text.
 */
export function resolveLabel(label: Label | string, {ui, game}: LabelTranslators): string {
    if (typeof label === "string") return label;
    if (!isGameLabel(label)) return ui(label);
    const values = label.fallback.values;
    const uiText = ui(label.fallback);
    // An untranslated UI catalog returns the message's own English, interpolated; compare against
    // that, not `source`, which differs whenever the app's wording does.
    const english = interpolate(label.fallback.message ?? label.source, values);
    if (uiText !== english) return uiText;
    const translated = game(label.source);
    return translated === label.source ? uiText : interpolate(translated, values);
}
