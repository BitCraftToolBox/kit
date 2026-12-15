# @bctb/ui

Game-styled display primitives, with no dependencies: tier, rarity and icon-shape tables with their colors, sprite and frame URLs on the asset CDN (`cdn.brico.app`), and the CSS variables behind them.

## Root

- Tiers: `TIERS`, `TIER_COLORS` (light, dark, midnight), `tierColor` / `tierColorVar`, `hasTierBadge`.
- Rarities: `RARITIES`, `rarityOrdinal`, `rarityFrameSlug`, `RARITY_COLORS`, `rarityColor` / `rarityColorVar`.
- Shapes: `SHAPES` (`tall`, `wide`, `square`: frame prefix and container and sprite boxes at `large` and `small`), `shapeSize`, `boxStyle`.
- Assets: `createAssetResolver({base, unknown})` → `sprite(path, quantity)` (picks the `[,n,…]` quantity variant), `spriteVariants`, `frame(shape, rarity, theme)`, `tierBadge`, `tierBadgeContainer`, `ui(path)`; `parseSpritePath`, `spritePathFor`.

## Subpaths

- `./colors.css`: `--bc-tier-color-N`, `--bc-rarity-color-N` and `--bc-tier-badge-blank-filter` for light (`:root`), dark (`.dark`, `[data-kb-theme="dark"]`, `[data-bc-theme="dark"]`) and midnight (`[data-bc-theme="midnight"]`, or `[data-bc-midnight]` on a dark element). A test keeps it equal to the TS tables. Import it into a layer: `@import "@bctb/ui/colors.css" layer(base);`.
- `./theme.css`: Tailwind v4 colors `tier-N` and `rarity-N` over those variables.
- `./solid` (`.tsx`, compiled by the app's `vite-plugin-solid`): `IconFrame` (sprite on its tier color in the rarity frame, sized from `SHAPES`; links and tooltips stay in the app), `TierBadge`, `UIEnvProvider` / `useUIEnv` (the asset resolver).

`solid-js` is an optional peer dependency. Used by brico (frontend and bot) and cereal.
