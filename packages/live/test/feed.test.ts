import {createCoalescer, fanOut, feedListener, keyedFeed} from "@bctb/live";
import assert from "node:assert/strict";
import {test} from "node:test";

type Row = {id: number; v: string};

function keyed() {
    const rows = new Map<number, Row>();
    const feed = keyedFeed<Row>(r => r.id, r => rows.set(r.id, r), r => rows.delete(r.id), () => rows.clear());
    return {rows, feed};
}

test("keyedFeed reset replaces everything", () => {
    const {rows, feed} = keyed();
    feed.insert({id: 9, v: "old"});
    feed.reset([{id: 1, v: "a"}]);
    assert.deepEqual([...rows.keys()], [1]);
});

test("keyedFeed update that moves a key removes the old one", () => {
    const {rows, feed} = keyed();
    feed.insert({id: 1, v: "a"});
    feed.update({id: 1, v: "a"}, {id: 2, v: "a"});
    assert.deepEqual([...rows.keys()], [2]);
});

test("feedListener applies deletes before inserts and reports only non-empty batches", () => {
    const {rows, feed} = keyed();
    let changes = 0;
    const listener = feedListener(feed, () => changes++);
    listener.reset([{id: 1, v: "a"}]);
    listener.batch({table: "t", inserts: [{id: 1, v: "b"}], deletes: [{id: 1, v: "a"}], updates: []});
    listener.batch({table: "t", inserts: [], deletes: [], updates: []});
    assert.deepEqual(rows.get(1), {id: 1, v: "b"});
    assert.equal(changes, 2);
});

test("fanOut gives every listener the same snapshot", () => {
    const a = keyed();
    const b = keyed();
    const listener = fanOut(feedListener(a.feed), feedListener(b.feed));
    listener.reset(new Map([[1, {id: 1, v: "a"}]]).values());
    assert.equal(a.rows.size, 1);
    assert.equal(b.rows.size, 1);
});

test("coalescer runs only when marked", async () => {
    let runs = 0;
    const c = createCoalescer(() => runs++, 5);
    c.start();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(runs, 0);
    c.mark();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(runs, 1);
    c.stop();
});
