/**
 * Lingui settings every app shares. Imports nothing else of the kit, so `lingui.config.ts` and
 * Vite configs can load it.
 */
export {UI_LOCALES, type UILocale} from "../locales.ts";

/**
 * Options for `@lingui/babel-plugin-lingui-macro`. `descriptorFields: "message"` keeps the English
 * `message` in compiled `msg` descriptors in production too (the default drops it), which
 * `gameLabel` needs to match game catalogs by English text.
 */
export const LINGUI_MACRO_OPTIONS = {descriptorFields: "message"} as const;

/** The macro plugin entry for a Babel `plugins` list (e.g. vite-plugin-solid's `babel.plugins`). */
export function linguiMacroPlugin(): [string, {descriptorFields: "message"}] {
    return ["@lingui/babel-plugin-lingui-macro", {...LINGUI_MACRO_OPTIONS}];
}
