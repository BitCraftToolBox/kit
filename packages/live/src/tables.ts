/**
 * Generated table references (`tables.craftMeta` from a module's bindings) as this package uses
 * them: names, row types, and a row codec for carrying rows across a `MessagePort`.
 */
import {AlgebraicType, BinaryReader, BinaryWriter, type InferTypeOfRow, ProductType} from "spacetimedb";

/** The slice of a generated table reference (`tables.x`) this package reads. */
export interface AnyTableRef {
    readonly sourceName: string;
    readonly accessorName: string;
    readonly columns: Record<string, any>;
    readonly rowType: unknown;
}

/** The row type of a generated table reference. */
export type RowOf<R extends AnyTableRef> = InferTypeOfRow<R["columns"]>;

/** What a resource or a transport needs to know about one table. */
export interface TableInfo {
    sourceName: string;
    accessorName: string;
    /** The cache key of a row: its primary key when the table has one, else its encoded bytes. */
    keyOf(row: unknown, bytes?: Uint8Array): unknown;
    encode(row: unknown): Uint8Array;
    decode(bytes: Uint8Array): unknown;
    /** Many rows in one buffer, for carrying across a `MessagePort` with a single transfer. */
    encodeBlock(rows: Iterable<unknown>): RowBlock;
    /** Each row of a block with its own bytes (for `keyOf`). */
    decodeBlock(block: RowBlock): {row: unknown; bytes: Uint8Array}[];
}

/** Rows encoded back to back; row `i` is `data[offsets[i], offsets[i + 1])`. */
export interface RowBlock {
    data: Uint8Array;
    offsets: Uint32Array;
}

const infoCache = new WeakMap<AnyTableRef, TableInfo>();

export function tableInfo(ref: AnyTableRef): TableInfo {
    const cached = infoCache.get(ref);
    if (cached) return cached;
    const rowType = ref.rowType as ProductType;
    const serialize = ProductType.makeSerializer(rowType);
    const deserialize = ProductType.makeDeserializer(rowType);
    const writer = new BinaryWriter(256);
    const pk = Object.entries(ref.columns).find(([, column]) => column?.columnMetadata?.isPrimaryKey === true);
    const pkName = pk?.[0];
    const pkType = pkName === undefined
        ? undefined
        : rowType.elements.find(e => e.name === pkName)?.algebraicType;
    const encode = (row: unknown): Uint8Array => {
        writer.clear();
        serialize(writer, row);
        return writer.getBuffer().slice();
    };
    const info: TableInfo = {
        sourceName: ref.sourceName,
        accessorName: ref.accessorName,
        keyOf: pkName !== undefined && pkType !== undefined
            ? row => AlgebraicType.intoMapKey(pkType, (row as Record<string, unknown>)[pkName])
            : (row, bytes) => bytesKey(bytes ?? encode(row)),
        encode,
        decode: bytes => deserialize(new BinaryReader(bytes)),
        encodeBlock(rows) {
            const block = new BinaryWriter(4096);
            const offsets = [0];
            for (const row of rows) {
                serialize(block, row);
                offsets.push(block.offset);
            }
            return {data: block.getBuffer().slice(), offsets: Uint32Array.from(offsets)};
        },
        decodeBlock({data, offsets}) {
            const out: {row: unknown; bytes: Uint8Array}[] = [];
            for (let i = 0; i + 1 < offsets.length; i++) {
                const bytes = data.subarray(offsets[i]!, offsets[i + 1]!);
                out.push({row: deserialize(new BinaryReader(bytes)), bytes});
            }
            return out;
        },
    };
    infoCache.set(ref, info);
    return info;
}

function bytesKey(bytes: Uint8Array): string {
    let key = "";
    for (let i = 0; i < bytes.length; i += 4096) key += String.fromCharCode(...bytes.subarray(i, i + 4096));
    return key;
}

/** Name → reference for every table in a generated `tables` object (deprecated snake_case aliases included). */
export function tableIndex(tables: Record<string, AnyTableRef>): Map<string, AnyTableRef> {
    const bySource = new Map<string, AnyTableRef>();
    for (const ref of Object.values(tables)) {
        if (typeof ref?.sourceName === "string" && typeof ref.accessorName === "string") bySource.set(ref.sourceName, ref);
    }
    return bySource;
}
