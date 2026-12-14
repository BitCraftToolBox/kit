import type {AlgebraicType} from "spacetimedb";

/** A static table: its file name (the snake_case table name) and its row type. */
export interface TableDef<Row> {
    readonly name: string;
    readonly rowType: AlgebraicType;
    /** Phantom: carries `Row` for inference. Never set at runtime. */
    readonly __row?: Row;
}

export type RowOf<D> = D extends TableDef<infer Row> ? Row : never;

/**
 * Defines a static table from a generated row type builder, e.g.
 * `defineTable("item_desc", ItemDesc)` or `defineTable<ItemDesc>("item_desc", ItemDesc)`.
 */
export function defineTable<Row>(name: string, type: {readonly algebraicType: AlgebraicType; readonly type?: Row}): TableDef<Row> {
    return {name, rowType: type.algebraicType};
}
