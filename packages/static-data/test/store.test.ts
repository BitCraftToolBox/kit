import assert from "node:assert/strict";
import {mkdtemp, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {describe, it} from "node:test";

import {AlgebraicType, BinaryWriter} from "spacetimedb";

import {bsatn, createStaticStore, type DataSource, defineTable, httpSource, indexBy, groupBy, memoByRows, tagOrdinals} from "../src/index.ts";
import {fsSource} from "../src/node/index.ts";

const field = (name: string, algebraicType: AlgebraicType) => ({name, algebraicType});
const unit = AlgebraicType.Product({elements: []});
const kind = AlgebraicType.Sum({variants: [field("A", unit), field("B", unit), field("C", unit)]});
const rowType = AlgebraicType.Product({elements: [field("id", AlgebraicType.I32), field("group", AlgebraicType.I32), field("kind", kind)]});
type Row = {id: number; group: number; kind: {tag: "A" | "B" | "C"; value: {}}};
const things = defineTable<Row>("thing_desc", {algebraicType: rowType});

const rows: Row[] = [
    {id: 1, group: 0, kind: {tag: "A", value: {}}},
    {id: 2, group: 7, kind: {tag: "C", value: {}}},
    {id: 3, group: 7, kind: {tag: "B", value: {}}},
];

function encode(value: Row[]): Uint8Array {
    const writer = new BinaryWriter(64);
    AlgebraicType.makeSerializer(AlgebraicType.Array(rowType))(writer, value);
    return writer.getBuffer();
}

function countingSource(failFirst = 0): DataSource & {reads: number} {
    const source = {
        reads: 0,
        async bytes(file: string) {
            source.reads++;
            assert.equal(file, "thing_desc.bsatn");
            if (source.reads <= failFirst) throw new Error("boom");
            return encode(rows);
        },
        text: async () => "",
    };
    return source;
}

describe("createStaticStore", () => {
    it("shares one in-flight load and caches the result", async () => {
        const source = countingSource();
        const store = createStaticStore({source, codec: bsatn()});
        assert.equal(store.peek(things), undefined);
        const [a, b] = await Promise.all([store.load(things), store.load(things)]);
        assert.equal(a, b);
        assert.deepEqual(a, rows);
        await store.load(things);
        assert.equal(source.reads, 1);
        assert.equal(store.peek(things), a);
    });

    it("retries after a failed load and reports failures from preload", async () => {
        const source = countingSource(1);
        const store = createStaticStore({source, codec: bsatn({noEval: true})});
        const failed = await store.preload([things]);
        assert.equal(failed.length, 1);
        assert.equal(failed[0].table, "thing_desc");
        assert.equal(store.peek(things), undefined);
        assert.deepEqual(await store.preload([things]), []);
        assert.deepEqual(store.peek(things), rows);
    });

    it("notifies subscribers and builds cached lookups", async () => {
        const store = createStaticStore({source: countingSource(), codec: bsatn()});
        const seen: string[] = [];
        store.subscribe(name => seen.push(name));
        assert.equal(store.index(things, "id").size, 0);
        await store.load(things);
        assert.deepEqual(seen, ["thing_desc"]);
        const index = store.index(things, "id");
        assert.equal(index.get(2)?.id, 2);
        assert.equal(store.index(things, "id"), index);
        assert.deepEqual(store.multi(things, "group").get(7)?.map(r => r.id), [2, 3]);
        assert.equal(store.multi(things, "group").has(0), false);
        assert.equal(store.multi(things, "group", true).get(0)?.length, 1);
        assert.equal(store.tagOrdinals(things, "kind").get("C"), 2);
    });

    it("a throwing subscriber neither fails the load nor stops the others", async () => {
        const store = createStaticStore({source: countingSource(), codec: bsatn()});
        const seen: string[] = [];
        store.subscribe(() => {
            throw new Error("subscriber bug");
        });
        store.subscribe(name => seen.push(name));
        const logged = console.error;
        console.error = () => {};
        try {
            assert.deepEqual(await store.preload([things]), []);
        } finally {
            console.error = logged;
        }
        assert.deepEqual(seen, ["thing_desc"]);
        assert.equal(store.peek(things)?.length, 3);
    });
});

describe("derived", () => {
    it("rebuilds only when one of its tables has new rows", async () => {
        const other = defineTable<Row>("other_desc", {algebraicType: rowType});
        const source: DataSource = {bytes: async () => encode(rows), text: async () => ""};
        const store = createStaticStore({source, codec: bsatn()});
        let builds = 0;
        const total = store.derived([things, other], () => (builds++, (store.peek(things)?.length ?? 0) + (store.peek(other)?.length ?? 0)));
        assert.equal(total(), 0);
        assert.equal(total(), 0);
        assert.equal(builds, 1);
        await store.load(things);
        assert.equal(total(), 3);
        await store.load(other);
        assert.equal(total(), 6);
        assert.equal(total(), 6);
        assert.equal(builds, 3);
    });
});

describe("indexes", () => {
    it("skips zero keys unless allowed", () => {
        assert.deepEqual([...indexBy(rows, "group").keys()], [7]);
        assert.deepEqual([...indexBy(rows, "group", true).keys()], [0, 7]);
        assert.equal(groupBy(rows, "group").get(7)?.length, 2);
        const wide = [{id: 0n}, {id: 1n}];
        assert.deepEqual([...indexBy(wide, "id").keys()], [1n]);
        assert.deepEqual([...groupBy(wide, "id", true).keys()], [0n, 1n]);
    });

    it("memoByRows rebuilds only on a new array", () => {
        let current: Row[] | undefined;
        let builds = 0;
        const size = memoByRows(() => current, r => (builds++, r.length));
        assert.equal(size(), 0);
        assert.equal(size(), 0);
        current = rows;
        assert.equal(size(), 3);
        assert.equal(size(), 3);
        assert.equal(builds, 2);
    });

    it("tagOrdinals reads sum and array-of-sum fields", () => {
        const withArray = AlgebraicType.Product({elements: [field("kinds", AlgebraicType.Array(kind))]});
        assert.deepEqual([...tagOrdinals(withArray, "kinds")], [["A", 0], ["B", 1], ["C", 2]]);
        assert.throws(() => tagOrdinals(rowType, "id"), /not a sum/);
        assert.throws(() => tagOrdinals(rowType, "nope"), /not found/);
    });
});

describe("sources", () => {
    it("httpSource builds versioned URLs and reports HTTP errors", async () => {
        const urls: string[] = [];
        const fakeFetch = (async (url: string) => {
            urls.push(url);
            return url.includes("missing") ? new Response("nope", {status: 404}) : new Response("hello");
        }) as typeof fetch;
        let base = "https://a.example/static";
        const source = httpSource(() => base, {version: "v 1", fetch: fakeFetch});
        assert.equal(await source.text("x.csv"), "hello");
        base = "https://b.example/static";
        assert.deepEqual(await source.bytes("y.bsatn"), new TextEncoder().encode("hello"));
        assert.deepEqual(urls, ["https://a.example/static/x.csv?v=v%201", "https://b.example/static/y.bsatn?v=v%201"]);
        await assert.rejects(source.text("missing.csv"), /404 nope/);
    });

    it("fsSource reads files from a directory", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "static-data-"));
        await writeFile(path.join(dir, "thing_desc.bsatn"), encode(rows));
        const store = createStaticStore({source: fsSource(dir), codec: bsatn()});
        assert.deepEqual(await store.load(things), rows);
    });
});
