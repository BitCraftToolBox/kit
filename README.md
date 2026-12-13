# BitCraftToolBox kit

Shared TypeScript packages for BitCraftToolBox apps (brico, etc.).
The packages export raw `.ts`, with no build step.

## Packages

| Package | Contents |
| --- | --- |
| `@bctb/bindings` | Generated BitCraft client bindings for SpacetimeDB SDK 2.x. `region/` and `global/` are submodules of `BitCraft_Bindings` (branches `ts-region-2` and `ts-global-2`). Import `@bctb/bindings/region/types`, `@bctb/bindings/global/index`, and so on. |
| `@bctb/prism-bindings` | Generated bindings for prism's `relay-module`. Import `@bctb/prism-bindings` (connection, tables) or `@bctb/prism-bindings/types`. |
| `@bctb/live` | Live connections for long-running processes. Root: `createSupervisedConnection` (token persistence, jittered backoff, generation-guarded callbacks), `createCoalescer`, `attachFeed`/`keyedFeed`, the `TokenStore` interface and `createMemoryTokenStore`. `@bctb/live/node`: `createFileTokenStore`. Module-agnostic: the caller's `ConnectionSpec` passes the generated `DbConnection.builder` and subscribes in `onConnected`; the supervisor sets the URI, database, token and connection callbacks. |

Import row types from `…/types`, not from `…/index`: the index pulls in every table, reducer and procedure.

## Using the kit in an app

1. Add the submodule at the repo root: `git submodule add https://github.com/BitCraftToolBox/kit kit`, then `git submodule update --init --recursive`.
2. Add `"kit/packages/*"` to the root `package.json` `workspaces`.
3. Depend on packages by name (`"@bctb/bindings": "*"`). Never import kit files by relative path.
4. Declare `spacetimedb` with the same exact version as every other workspace in the app (currently `2.14.0`). It is a peer dependency of the kit packages, so npm hoists one copy. Two copies mean two row and connection class registries.
5. Use `moduleResolution: "bundler"` and a TS-aware loader (Vite, or `tsx` for Node). Node's own type stripping cannot load the generated bindings: they contain `export namespace`. `tsconfig.base.json` holds the shared compiler settings.
6. CI checkouts need `submodules: recursive`, because the bindings are nested submodules of the kit.
7. Never run `npm install` inside an app's `kit/` checkout. A `kit/node_modules` there would give kit packages their own `spacetimedb` copy, found before the app's hoisted one.

## Changing the kit

Edit inside an app's `kit/` checkout (or this one), commit and push from there, then move the other apps to the new commit. In the BitCraftToolBox working folder (apps checked out side by side), `scripts/bump-kit.sh` does that: it moves each app's `kit` submodule to `origin/main` (or `-r <branch>`) and stages it, without committing.

Updating the BitCraft bindings is a submodule bump inside the kit: `git submodule update --remote packages/bindings/region packages/bindings/global`, commit, then bump the apps.

Regenerate the relay bindings from prism with `just generate-kit-bindings` (writes `packages/prism-bindings/src` of the sibling `kit/` checkout).

## Checks

```sh
npm install
npm test          # node --test, through tsx
npm run typecheck
```
