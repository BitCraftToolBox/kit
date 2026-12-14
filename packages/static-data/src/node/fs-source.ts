import {readFile} from "node:fs/promises";
import path from "node:path";

import type {DataSource} from "../source.ts";

/** Reads files from a local directory, e.g. a BitCraft_BSATN_Data `static/` checkout. */
export function fsSource(dir: string): DataSource {
    return {
        async bytes(file) {
            const buffer = await readFile(path.join(dir, file));
            return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        },
        text: file => readFile(path.join(dir, file), "utf8"),
    };
}
