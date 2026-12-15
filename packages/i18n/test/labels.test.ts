import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {
    DATA_LOCALES, dataLocaleFor, displayLocaleTag, gameLabel, labelSource, matchLocale, type MessageDescriptor, negotiateLocale,
    resolveLabel, UI_LOCALES,
} from "../src/index.ts";

const msg = (message: string, values?: Record<string, unknown>): MessageDescriptor => ({id: `hash:${message}`, message, values});
const english = (d: MessageDescriptor) => labelSource(d);

describe("labels", () => {
    const catalog = new Map([["Tier {0}", "Palier {0}"], ["Items", "Objets"]]);
    const game = (source: string) => catalog.get(source) ?? source;

    it("takes the game's text when the UI catalog is untranslated", () => {
        assert.equal(resolveLabel(gameLabel(msg("Items")), {ui: english, game}), "Objets");
        assert.equal(resolveLabel(gameLabel(msg("Tier {0}", {0: 3})), {ui: english, game}), "Palier 3");
    });

    it("prefers a UI translator's override", () => {
        const ui = (d: MessageDescriptor) => d.message === "Items" ? "Gegenstände"
            : d.message === "Tier {0}" ? `Stufe ${String(d.values?.[0])}` : english(d);
        assert.equal(resolveLabel(gameLabel(msg("Items")), {ui, game}), "Gegenstände");
        assert.equal(resolveLabel(gameLabel(msg("Tier {0}", {0: 3})), {ui, game}), "Stufe 3");
    });

    it("falls back to the UI text on a game miss, and uses an explicit source", () => {
        assert.equal(resolveLabel(gameLabel(msg("Quest Chains")), {ui: english, game}), "Quest Chains");
        assert.equal(resolveLabel(gameLabel(msg("All items"), "Items"), {ui: english, game}), "Objets");
        // The app's wording differs from the game's, and both carry the same placeholder values.
        assert.equal(resolveLabel(gameLabel(msg("Tier {0} gear", {0: 2}), "Tier {0}"), {ui: english, game}), "Palier 2");
    });

    it("shows the UI text when a descriptor lost its English message", () => {
        // Without `message` (a macro build without LINGUI_MACRO_OPTIONS) the game lookup can only
        // miss, so the label must not pick up some other catalog entry.
        const stripped: MessageDescriptor = {id: "Items"};
        assert.equal(resolveLabel(gameLabel({id: "hash:Items"}), {ui: () => "UI text", game}), "UI text");
        assert.equal(gameLabel(stripped).source, "Items");
    });

    it("resolves plain messages and strings through the UI side only", () => {
        assert.equal(resolveLabel(msg("Items"), {ui: () => "ui", game}), "ui");
        assert.equal(resolveLabel("raw", {ui: () => "ui", game}), "raw");
    });

    it("labelSource gives English", () => {
        assert.equal(labelSource(gameLabel(msg("Tier {0}", {0: 4}))), "Tier 4");
        assert.equal(labelSource(gameLabel(msg("All items"), "Items")), "Items");
        assert.equal(labelSource({id: "only-id"}), "only-id");
    });
});

describe("UI locale matching", () => {
    it("matches regional and script tags", () => {
        assert.equal(matchLocale("de-AT", UI_LOCALES), "de");
        assert.equal(matchLocale("zh-TW", UI_LOCALES), "zh-Hant");
        assert.equal(matchLocale("zh", UI_LOCALES), "zh-Hans");
        assert.equal(matchLocale("pt-PT", UI_LOCALES), "pt-BR");
        assert.equal(matchLocale("PT-br", UI_LOCALES), "pt-BR");
        assert.equal(matchLocale("ko", UI_LOCALES), undefined);
        assert.equal(matchLocale("pt", UI_LOCALES), "pt-BR");
        assert.equal(matchLocale("en-US", UI_LOCALES), "en");
        assert.equal(matchLocale("de-Latn-AT", UI_LOCALES), "de");
    });

    it("keeps Chinese tags on their script, with or without a region", () => {
        for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-TW", "zh-Hant-HK", "zh-hant-cn"]) {
            assert.equal(matchLocale(tag, UI_LOCALES), "zh-Hant", tag);
        }
        for (const tag of ["zh", "zh-CN", "zh-SG", "zh-Hans", "zh-Hans-CN", "zh-Hans-TW"]) {
            assert.equal(matchLocale(tag, UI_LOCALES), "zh-Hans", tag);
        }
        // Traditional Chinese never falls back to Simplified, whichever form the tag takes.
        for (const tag of ["zh-TW", "zh-Hant", "zh-Hant-TW"]) assert.equal(matchLocale(tag, ["en", "zh-Hans"]), undefined, tag);
    });

    it("negotiates the first match, skipping tags whose only match would be wrong", () => {
        assert.equal(negotiateLocale(["ko-KR", "fr-CA", "de"], UI_LOCALES), "fr");
        assert.equal(negotiateLocale(["ko"], UI_LOCALES), undefined);
        assert.equal(negotiateLocale(["zh-Hant-TW", "de"], ["en", "zh-Hans", "de"]), "de");
        assert.equal(negotiateLocale(["", "ja-JP"], UI_LOCALES), "ja");
    });

    it("offers a UI locale for every language the game has text in", () => {
        assert.deepEqual(new Set(UI_LOCALES.map(dataLocaleFor)), new Set(DATA_LOCALES));
        for (const data of DATA_LOCALES) assert.equal(dataLocaleFor(matchLocale(displayLocaleTag(data), UI_LOCALES)!), data, data);
    });
});
