# @bctb/live

Live SpacetimeDB connections: a supervised connection over a generated `DbConnection` builder, a registry of shared connections with reference-counted resources and row feeds, token stores and a coalescer. The root export is framework-free.

## Root

- `createRegistry({tokens, graceMs, log, ssr})`: one supervised connection per (host, module), built from a `ServerDescriptor` (`uri`, `module`, `tokenNamespace`, the generated `DbConnection.builder` and `tables`, `reconnect: "supervisor" | "sdk"`, `backoff`, `dropTokenOnConnectError`).
- A `LiveConnection` offers:
  - `hold()`;
  - `request({key, tables}, {onChange, onDispose})`: ref-counted resources, shared by key and dropped after a grace period (every requester's `onDispose` runs then; `ready()` is false once released);
  - `rows(ref)` / `count(ref)`: the last rows while the socket is down;
  - `listen(ref, listener)`: a `reset` snapshot when a covering resource applies, then one `RowBatch` per server message;
  - `conn()` for reducer calls; `status`, `error`, `identity`, `onChange`.

  Consumers read rows through the connection, never `conn.db`.
- Feeds: `TableFeed` (`insert`/`update`/`delete`/`reset`), `keyedFeed`, `feedListener`, `applyBatch`, `fanOut`.
- `createSupervisedConnection`: generation-guarded callbacks, jittered backoff, or the SDK's own reconnect (`reconnect: "sdk"`).
- `createCoalescer`; `TokenStore` with `createMemoryTokenStore` and `createLocalStorageTokenStore`; `wholeTable` / `someRows`; `tableInfo` (BSATN row codec and cache key).

## Subpaths

- `./node`: `createFileTokenStore`.
- `./solid`: `RegistryProvider`, `useLiveConnection`, `useResource`, `useConnectionSnapshot`.
- `./worker`: `serveSharedRegistry({servers})` for a `SharedWorker` script.
- `./remote`: `createSharedRegistry({worker, shared, local, tokens})`, the tab side. Falls back to `local` without `SharedWorker`, or when the worker fails to start or answer (a tab the host timed out rejoins on its next message).
- `./testing`: a fake connection and builder.

`spacetimedb` and `solid-js` (optional) are peer dependencies. Used by brico (frontend and bot).
