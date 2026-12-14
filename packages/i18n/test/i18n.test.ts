import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {AlgebraicType} from "spacetimedb";

import {
    characterStatNames,
    collatorFor,
    createTranslator,
    dataLocaleFor,
    displayLocaleTag,
    equipmentSlotName,
    interpolate,
    loadGameCatalog,
    parseCsv,
    parseGameCatalog,
    rarityName,
    sourceRow,
    statName,
    translatableFieldsOf,
} from "../src/index.ts";

const field = (name: string, algebraicType: AlgebraicType) => ({name, algebraicType});
const rowType = AlgebraicType.Product({
    elements: [
        field("id", AlgebraicType.I32),
        field("name", AlgebraicType.String),
        field("actions", AlgebraicType.Array(AlgebraicType.String)),
        field("iconAssetName", AlgebraicType.String),
        field("description", AlgebraicType.I32),
    ],
});

describe("parseCsv", () => {
    it("handles quotes, embedded separators, CRLF and a BOM", () => {
        const csv = '﻿a,b,c\r\n"x, y","say ""hi""","multi\nline"\n1,,\n';
        assert.deepEqual(parseCsv(csv), [["a", "b", "c"], ["x, y", 'say "hi"', "multi\nline"], ["1", "", ""]]);
    });

    it("keeps a last row without a line end", () => {
        assert.deepEqual(parseCsv("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
        assert.deepEqual(parseCsv('a\n""'), [["a"], [""]]);
        assert.deepEqual(parseCsv('a,"b\r\nc"'), [["a", "b\r\nc"]]);
    });

    it("keeps text after a closing quote in the same cell", () => {
        assert.deepEqual(parseCsv('"a"b,c\nd'), [["ab", "c"], ["d"]]);
    });
});

describe("catalogs", () => {
    const csv = "index,source,translation,validated\n1,Wood,Holz,1\n2,Stone,,0\n3,Wood,Holz2,1\n4,\"Tier {0}\",\"Stufe {0}\",1\n";

    it("maps source to translation, first occurrence wins, empties skipped", () => {
        const catalog = parseGameCatalog(csv);
        assert.equal(catalog.get("Wood"), "Holz");
        assert.equal(catalog.has("Stone"), false);
        assert.equal(catalog.size, 2);
    });

    it("loads <locale>.csv and needs no file for en", async () => {
        const files: string[] = [];
        const source = {text: async (file: string) => (files.push(file), csv)};
        assert.equal((await loadGameCatalog("en", source)).size, 0);
        assert.equal((await loadGameCatalog("pt-BR", source)).get("Wood"), "Holz");
        assert.deepEqual(files, ["pt-BR.csv"]);
    });
});

describe("translation", () => {
    const t = createTranslator(new Map([["Wood", "Holz"], ["Craft", "Herstellen"], ["Tier {0}", "Stufe {0}"]]));

    it("finds translatable string fields only", () => {
        assert.deepEqual(translatableFieldsOf(rowType), [{name: "name", isArray: false}, {name: "actions", isArray: true}]);
        assert.equal(translatableFieldsOf(rowType), translatableFieldsOf(rowType));
    });

    it("translates rows and keeps the source row reachable", () => {
        const row = {id: 1, name: "Wood", actions: ["Craft", "Open"], iconAssetName: "Wood", description: 0};
        const out = t.row(row, rowType);
        assert.deepEqual(Object.fromEntries(Object.entries(out)), {id: 1, name: "Holz", actions: ["Herstellen", "Open"], iconAssetName: "Wood", description: 0});
        assert.equal(sourceRow(out), row);
        assert.deepEqual(Object.keys(out), Object.keys(row));
        const untouched = {id: 2, name: "Iron", actions: [], iconAssetName: "", description: 0};
        assert.equal(t.row(untouched, rowType), untouched);
        assert.equal(sourceRow(untouched), untouched);
        const rows = [untouched];
        assert.equal(createTranslator(new Map()).rows(rows, rowType), rows);
    });

    it("translates text and templates", () => {
        assert.equal(t.text("Wood"), "Holz");
        assert.equal(t.text("Nope"), "Nope");
        assert.equal(t.text(""), "");
        assert.equal(t.template("Tier {0}", [3]), "Stufe 3");
        assert.equal(interpolate("{1} of {0}", {0: "a", 1: "b"}), "b of a");
        assert.equal(interpolate("Tier {tier} {x}", {n: 4}), "Tier 4 {x}");
        // A value taken by name is not reused by position.
        assert.equal(interpolate("{0} {name}", ["A", "B"]), "A B");
        assert.equal(interpolate("{name} {0}", ["A", "B"]), "B A");
        // Only the values' own keys match by name.
        assert.equal(interpolate("{length} {constructor}", ["A", "B"]), "A B");
        assert.equal(interpolate("{toString}", {}), "{toString}");
    });
});

describe("locales and vocabulary", () => {
    it("maps between filename codes and BCP-47", () => {
        assert.equal(displayLocaleTag("jp"), "ja");
        assert.equal(dataLocaleFor("ja"), "jp");
        assert.equal(dataLocaleFor("de"), "de");
        assert.equal(dataLocaleFor("zu"), "en");
        assert.equal(dataLocaleFor("es-ES"), "es");
        assert.equal(dataLocaleFor("ja-JP"), "jp");
        assert.equal(dataLocaleFor("pt-PT"), "pt-BR");
        assert.equal(dataLocaleFor("zh-CN"), "zh-Hans");
        assert.equal(dataLocaleFor("zh-TW"), "zh-Hant");
        assert.equal(dataLocaleFor("en-GB"), "en");
        assert.equal(dataLocaleFor("not a tag!"), "en");
    });

    it("names tags", () => {
        const names = characterStatNames([{statType: 0, name: "Maximum Health"}, {statType: 9999, name: "Nope"}]);
        assert.deepEqual([...names], [["MaxHealth", "Maximum Health"]]);
        assert.equal(statName(names, "MaxHealth"), "Maximum Health");
        assert.equal(statName(names, "CooldownMultiplier"), "Cooldown Multiplier");
        assert.equal(statName(names, undefined), "");
        assert.equal(equipmentSlotName("HeadArtifact"), "Heart");
        assert.equal(rarityName("Legendary"), "Legendary");
    });

    it("caches collators and survives bad tags", () => {
        assert.equal(collatorFor("de"), collatorFor("de"));
        assert.ok(collatorFor("not a tag!").compare("a", "b") < 0);
    });
});
