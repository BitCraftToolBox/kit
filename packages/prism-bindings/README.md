# @bctb/prism-bindings

Generated SpacetimeDB 2.x client bindings for prism's `relay-module` (`prism-release`). Never hand-edit `src/`.

- `import … from "@bctb/prism-bindings"` gives the connection builder and tables; `@bctb/prism-bindings/types` the row types.
- Regenerate from the prism repo with `just generate-kit-bindings` (writes `packages/prism-bindings/src` of the sibling `kit/` checkout), commit in the kit, then bump the apps.
- Adding a relay table starts in `prism/relay-module` and the prism pipeline.
- Pass the generated `DbConnection.builder` and `tables` to `@bctb/live`'s `ServerDescriptor` to connect.
