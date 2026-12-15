import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {gameLabel, labelSource, matchLocale, type MessageDescriptor, negotiateLocale, resolveLabel, UI_LOCALES} from "../src/index.ts";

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
        const ui = (d: MessageDescriptor) => d.message === "Items" ? "Gegenstände" : english(d);
        assert.equal(resolveLabel(gameLabel(msg("Items")), {ui, game}), "Gegenstände");
    });

    it("falls back to the UI text on a game miss, and uses an explicit source", () => {
        assert.equal(resolveLabel(gameLabel(msg("Quest Chains")), {ui: english, game}), "Quest Chains");
        assert.equal(resolveLabel(gameLabel(msg("All items"), "Items"), {ui: english, game}), "Objets");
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
        assert.equal(matchLocale("zh-TW", ["en", "zh-Hans"]), undefined);
    });

    it("negotiates the first match", () => {
        assert.equal(negotiateLocale(["ko-KR", "fr-CA", "de"], UI_LOCALES), "fr");
        assert.equal(negotiateLocale(["ko"], UI_LOCALES), undefined);
    });
});
