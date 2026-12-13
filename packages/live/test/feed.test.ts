import {test} from "node:test";
import assert from "node:assert/strict";
import {attachFeed, createCoalescer, keyedFeed, type RowEvents} from "@bctb/live";

type Row = {id: number; v: string};
type Ctx = {event: {tag: string}};

function fakeTable() {
    const cbs: {insert?: (c: Ctx, r: Row) => void; delete?: (c: Ctx, r: Row) => void; update?: (c: Ctx, a: Row, b: Row) => void} = {};
    const table: RowEvents<Row> = {
        onInsert: cb => void (cbs.insert = cb),
        onDelete: cb => void (cbs.delete = cb),
        onUpdate: cb => void (cbs.update = cb),
    };
    return {table, cbs};
}

const tx: Ctx = {event: {tag: "Transaction"}};
const applied: Ctx = {event: {tag: "SubscribeApplied"}};

test("attachFeed forwards accepted events into a keyed feed", () => {
    const rows = new Map<number, Row>();
    const feed = keyedFeed<Row>(r => r.id, r => rows.set(r.id, r), r => rows.delete(r.id));
    const {table, cbs} = fakeTable();
    let changes = 0;
    attachFeed(table, feed, ctx => ctx.event.tag !== "SubscribeApplied", () => changes++, (a, b) => a.v !== b.v);

    cbs.insert!(applied, {id: 1, v: "skip"});
    assert.equal(rows.size, 0);

    cbs.insert!(tx, {id: 1, v: "a"});
    cbs.update!(tx, {id: 1, v: "a"}, {id: 1, v: "a"});
    assert.equal(changes, 1, "an unchanged update does not report a change");

    cbs.update!(tx, {id: 1, v: "a"}, {id: 2, v: "b"});
    assert.deepEqual([...rows.keys()], [2], "a key move removes the old key");
    cbs.delete!(tx, {id: 2, v: "b"});
    assert.equal(rows.size, 0);
    assert.equal(changes, 3);
});

test("coalescer runs only when marked, and flush runs immediately", async () => {
    let runs = 0;
    const c = createCoalescer(() => runs++, 5);
    c.start();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(runs, 0);
    c.mark();
    c.mark();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(runs, 1);
    c.flush();
    assert.equal(runs, 2);
    c.stop();
});
