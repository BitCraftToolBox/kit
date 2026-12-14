import {AlgebraicType, BinaryReader} from "spacetimedb";

import {makeDeserializer} from "./deserialize.ts";

/** Turns one table file into rows. `ext` is the file extension the store reads (`<table>.<ext>`). */
export interface Codec {
    readonly ext: string;
    decode(data: Uint8Array, rowType: AlgebraicType): unknown[];
}

export interface BsatnOptions {
    /**
     * Use the closure-composing deserializer instead of the SDK's, which generates code with
     * `Function(...)`. Required where eval is blocked: Cloudflare Workers and strict CSP.
     */
    noEval?: boolean;
}

/** Decodes the `<table>.bsatn` files of BitCraft_BSATN_Data: one BSATN array of rows per table. */
export function bsatn(options: BsatnOptions = {}): Codec {
    return {
        ext: "bsatn",
        decode(data, rowType) {
            const tableType = AlgebraicType.Array(rowType);
            const deserialize = options.noEval ? makeDeserializer(tableType) : AlgebraicType.makeDeserializer(tableType);
            return deserialize(new BinaryReader(data)) as unknown[];
        },
    };
}
