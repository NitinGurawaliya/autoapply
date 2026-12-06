# Wingman logo

Owner, 6 Dec 2026: the product is Wingman (site fuckjobboards.mom), and the logo is direction C of the three in `brand/`: the winged initial. `sheet.png` shows the whole set at once.

## The idea

The word "wingman" in Schibsted Grotesk 600, the app's own display face, with its first letter replaced by the Wings W: two ticks, the second in the accent orange and lifting higher. Two ticks: applied, applied. Together they are a W with its wings up. The Wings W alone is the symbol, the app icon and the favicon. No gradients, no third colour.

## Files

| File | What | Use it for |
|---|---|---|
| `wingman-logo.svg` | the logo, type in `currentColor`, the right wing in the accent | the app and the site: set `color` and it works on light and dark |
| `wingman-logo-on-dark.svg`, `-on-light.svg` | colours baked in; `-bg` variants carry their ground; `@4x.png` beside each | Figma, Canva, decks, posts, profiles |
| `wingman-logo-mono.svg`, `-ink.svg`, `-cream.svg` | one colour | the accent ground, print, embossing |
| `wingman-symbol.svg`, `-on-dark.svg`, `-on-light.svg`, `-mono.svg`, `@8x.png` | the Wings W alone in a square | avatars, the WhatsApp profile, badges, the mark in small UI |
| `wingman-logo-stacked.svg`, `-on-dark.svg`, `-on-light.svg`, `@4x.png` | the symbol over the plain wordmark | square places: posters, the share card, story covers |
| `wingman-app-icon.svg`, `-1024.png`, `-512.png` | the symbol at 58 % on the dark ground, square (the stores round it) | App Store, Play, PWA manifest |
| `wingman-app-icon-rounded.svg` | the same with the iOS radius | previews and the web |
| `wingman-app-icon-orange.svg`, `-1024.png` | the alternative on the accent ground | if the dark one disappears next to a wallpaper |
| `favicon.svg`, `favicon-16.png`, `-32.png`, `-180.png` | the dark tile with the symbol at 76 % | `<link rel="icon">`, apple-touch-icon |
| `brand/` | the three directions the owner chose from, and `brand-sheet.png` | history; A's symbol is the one the logo uses |

## Rules

- Colours: accent `#e2733f`, ink `#1a1814`, cream `#efebe5`, dark ground `#11100e`, light ground `#fffaf5`. The orange is the right wing only; never a gradient, never the type colour.
- The logo is always lowercase. In running text the product is "Wingman".
- Clear space: the height of the x-height on every side. Minimum sizes: logo 20 px tall, symbol 16 px; below that use the favicon tile.
- Do not set "wingman" in another face with a plain w, recolour the left wing, tilt or outline the ticks, or put the logo on a photo without the tile.
- The type takes the ink of the surface: cream on dark, near-black on light. On the accent ground use the one-colour version in ink.

## Rebuilding

```
uv run --with fonttools --with brotli --with uharfbuzz python -I design/logo/build.py
node design/logo/export.mjs
node design/logo/to-react.mjs
```

`to-react.mjs` writes `src/components/brand/logo.tsx` (`<Logo>` and `<Wings>`), which is how the app draws the logo: sign-in, the share page, the phone form, the opening animation and the share image. The app's icons are copies: `favicon.svg` → `src/app/icon.svg`, the 180 → `src/app/apple-icon.png`, the 16/32/48 packed into `src/app/favicon.ico`, the 192/512 and a maskable 512 in `public/`.

`build.py` holds the symbol's geometry (`LEFT`/`RIGHT`, stroke 21 with round ends in a 100 × 94 box) and outlines the word from the Schibsted Grotesk variable font the brag video ships in `brag-output/work/fonts/` (HarfBuzz shapes it with the font's kerning at weight 600). `export.mjs` renders the PNGs and `sheet.png` with the project's Playwright Chromium. `brand.py` + `brand-export.mjs` rebuild the three explorations in `brand/`.
