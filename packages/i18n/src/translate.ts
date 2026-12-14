import type {AlgebraicType} from "spacetimedb";

import type {GameCatalog} from "./catalog.ts";
import {type TranslatableField, translatableFieldsOf} from "./fields.ts";

/**
 * Key on every translated row pointing at the English original. A symbol, so it never collides with
 * a game field and is skipped by `Object.keys` and `JSON.stringify`. It does not survive structured
 * clone, so translate after any worker or message boundary.
 */
const SOURCE_ROW = Symbol.for("bctb.i18n.sourceRow");

/**
 * The untranslated (English) row. Use it wherever code compares a game value against an English
 * literal (`sourceRow(resource).tag === "World Event"`), so behavior does not follow the display
 * locale. Returns untranslated rows unchanged.
 */
export function sourceRow<T>(row: T): T {
    return (row as any)?.[SOURCE_ROW] ?? row;
}

/**
 * A copy of `row` with each translatable field replaced by its catalog entry, or `row` itself when
 * nothing matched, so row identity stays stable for downstream memos and keys.
 */
export function translateRow<T extends object>(row: T, fields: readonly TranslatableField[], catalog: GameCatalog): T {
    let translated: any;
    for (const field of fields) {
        const value = (row as any)[field.name];
        if (field.isArray) {
            if (!Array.isArray(value) || value.length === 0) continue;
            let replaced: string[] | undefined;
            for (let i = 0; i < value.length; i++) {
                const hit = typeof value[i] === "string" ? catalog.get(value[i]) : undefined;
                if (hit === undefined) continue;
                replaced ??= [...value];
                replaced[i] = hit;
            }
            if (replaced) {
                translated ??= {...row, [SOURCE_ROW]: row};
                translated[field.name] = replaced;
            }
            continue;
        }
        if (typeof value !== "string" || value.length === 0) continue;
        const hit = catalog.get(value);
        if (hit === undefined) continue;
        translated ??= {...row, [SOURCE_ROW]: row};
        translated[field.name] = hit;
    }
    return translated ?? row;
}

/**
 * Fills `{0}` / `{name}` placeholders with `values`. Matches by name first, then by argument
 * order, because translators reorder positional placeholders and Lingui names a placeholder after a
 * plain identifier (`Tier {tier}`) but numbers it otherwise (`Tier {0}`). Unmatched placeholders are
 * left in place.
 */
export function interpolate(template: string, values: Record<string, unknown> | readonly unknown[] | undefined): string {
    if (!values) return template;
    // Keys in order: array indices, or the object's own keys. A placeholder takes its own key when
    // there is one, else the first key that no placeholder in the template names.
    const keys = Object.keys(values);
    const own = new Set(keys);
    const named = values as Record<string, unknown>;
    const taken = new Set<string>();
    for (const [, name] of template.matchAll(/\{(\w+)\}/g)) if (own.has(name!)) taken.add(name!);
    let next = 0;
    return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
        let key: string | undefined;
        if (own.has(name)) key = name;
        else {
            while (next < keys.length && taken.has(keys[next]!)) next++;
            key = keys[next];
            if (key !== undefined) taken.add(key);
        }
        if (key === undefined) return placeholder;
        const value = named[key];
        return value === undefined ? placeholder : String(value);
    });
}

/** Game-text translation for one locale. */
export interface Translator {
    readonly catalog: GameCatalog;
    /** The translation of an exact English game string, or `source` on a miss. */
    text(source: string): string;
    /** `text`, then `interpolate` with `values`. */
    template(source: string, values: Record<string, unknown> | readonly unknown[]): string;
    /** `translateRow` with the row type's translatable fields. */
    row<T extends object>(row: T, rowType: AlgebraicType): T;
    /** `row` over an array; returns `rows` itself when the type has no translatable fields or the catalog is empty. */
    rows<T extends object>(rows: T[], rowType: AlgebraicType): T[];
}

export function createTranslator(catalog: GameCatalog): Translator {
    const text = (source: string) => (source && catalog.get(source)) || source;
    return {
        catalog,
        text,
        template: (source, values) => interpolate(text(source), values),
        row: (row, rowType) => translateRow(row, translatableFieldsOf(rowType), catalog),
        rows(rows, rowType) {
            const fields = translatableFieldsOf(rowType);
            if (fields.length === 0 || catalog.size === 0) return rows;
            return rows.map(row => translateRow(row, fields, catalog));
        },
    };
}
