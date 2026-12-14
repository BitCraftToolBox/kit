/**
 * Row feeds: how a table's rows reach a consumer's own state. A feed delivers a snapshot
 * (`reset`) and then batches of changes, whatever the transport underneath (the SDK's row
 * callbacks in this process, or a `SharedWorker`).
 */

/** The changes one delivery made to one table. An SDK message (one transaction, or a subscription applying) is one delivery. */
export interface RowBatch<T> {
    readonly table: string;
    readonly inserts: readonly T[];
    readonly deletes: readonly T[];
    /** Rows replaced under the same primary key, as the SDK's `onUpdate` reports them. */
    readonly updates: readonly {readonly before: T; readonly after: T}[];
}

/** What a feed calls. `reset` replaces everything with a snapshot; batches follow it. */
export interface TableListener<T> {
    reset(rows: Iterable<T>): void;
    batch(batch: RowBatch<T>): void;
}

/**
 * A consumer's row-at-a-time state for one table. `reset` must clear what the target holds and
 * take `rows` as the whole table.
 */
export interface TableFeed<T> {
    insert(row: T): void;
    update(before: T, after: T): void;
    delete(row: T): void;
    reset(rows: Iterable<T>): void;
}

/**
 * A listener that applies each batch to `target` row by row (deletes, then updates, then
 * inserts), and calls `onChange` after each reset and each batch that changed anything.
 */
export function feedListener<T>(target: TableFeed<T>, onChange: () => void = () => {}): TableListener<T> {
    return {
        reset(rows) {
            target.reset(rows);
            onChange();
        },
        batch(batch) {
            applyBatch(target, batch);
            if (batch.inserts.length + batch.deletes.length + batch.updates.length > 0) onChange();
        },
    };
}

export function applyBatch<T>(target: TableFeed<T>, batch: RowBatch<T>): void {
    for (const row of batch.deletes) target.delete(row);
    for (const {before, after} of batch.updates) target.update(before, after);
    for (const row of batch.inserts) target.insert(row);
}

/**
 * A feed for a table keyed by `key`: an update that moves a row to a different key removes the
 * old key first, like the SDK's table cache. `clear` empties the target before a reset.
 */
export function keyedFeed<T>(
    key: (row: T) => unknown,
    set: (row: T) => void,
    remove: (row: T) => void,
    clear: () => void,
): TableFeed<T> {
    return {
        insert: set,
        update: (before, after) => {
            if (key(before) !== key(after)) remove(before);
            set(after);
        },
        delete: remove,
        reset: rows => {
            clear();
            for (const row of rows) set(row);
        },
    };
}

/** Feeds several targets from one feed. */
export function fanOut<T>(...listeners: TableListener<T>[]): TableListener<T> {
    return {
        reset(rows) {
            const all = [...rows];
            for (const l of listeners) l.reset(all);
        },
        batch(batch) {
            for (const l of listeners) l.batch(batch);
        },
    };
}
