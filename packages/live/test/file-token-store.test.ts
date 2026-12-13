import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, readdirSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createFileTokenStore} from "@bctb/live/node";

test("file token store round-trips and sanitises key names", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bctb-live-"));
    try {
        const store = createFileTokenStore(path.join(dir, "state"));
        const key = "relay:wss://example.test/db/auth_token";
        assert.equal(store.read(key), undefined);
        store.write(key, "secret");
        assert.equal(store.read(key), "secret");
        assert.equal(createFileTokenStore(path.join(dir, "state")).read(key), "secret");
        assert.deepEqual(readdirSync(path.join(dir, "state")), ["relay_wss_example.test_db_auth_token.token"]);
    } finally {
        rmSync(dir, {recursive: true, force: true});
    }
});
