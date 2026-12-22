# AFTERGLO app theme: notes for the Ward Industries page

Taken from the newest app UI: branch `feature/dec17-customer-fixes` in gamesum/Afterglo-Fable
(app 5.5.3+118, Dec 17 design pass). Fable `main` still has the older "Midnight Command"
liquid-glass theme, which is now out of date.

Source files (all under `app/` on that branch):
- `lib/theme/ag_theme.dart`: colours, type, radii, motion
- `lib/widgets/glass.dart`: card/panel surface
- `lib/widgets/wordmark.dart`: text wordmark
- `lib/widgets/house_scene.dart`: LED light rendering
- `lib/data/device_api.dart`: `kLedPalette`
- `DESIGN_RULES.md` (repo root): the design rules

## Look in one line
Dark, warm neutral surfaces. Depth comes from surface steps and hairlines, not glow. Gold is used
only for the primary action, the current selection and the one key value. The house preview
with real LED light is the one "moment" on screen.

The Dec 17 redesign **removed** glass blur, gold glows, coloured shadows and the top gold
gradient. The only glow left is the light from the LEDs.

## Colours
| Token | Hex | Use |
|---|---|---|
| void (canvas) | `#0C0C0E` | page background |
| glass (card) | `#16161A` | cards, panels |
| glassPill (raised) | `#1D1D22` | pills, inputs, raised rows |
| glassBorder | `rgba(255,255,255,.09)` | 1px hairline on every card |
| gold | `#D4A43A` | primary action, selection, key value |
| goldBorder | `rgba(212,164,58,.60)` | border of the selected card |
| goldFill | `rgba(212,164,58,.10)` | fill of the selected card |
| goldGlow | `rgba(212,164,58,.12)` | used as a fill only, never as a blur |
| onGold | `#171007` | text on a gold button |
| cream | `#F5EFE2` | headings |
| creamSoft | `#F2EAD8` | card titles |
| body | `#EEE8DA` | body text |
| textDim | white 70% | secondary text |
| textFaint | white 58% | tertiary text |
| textGhost | white 50% | hints |
| online | `#59D97E` | controller online |
| offline | `#FF5A5A` | controller offline |

House card background: a vertical gradient from `#030409` to `#14161D`.

For comparison, the site brand kit (`BRAND.md`) uses bg `#0F0F11`, gold `#D4A43A`,
bright gold `#F0C04A`, text `#F2F2F4` and muted `#9A9AA2`. The gold is the same; the app canvas is a bit darker and its text is warmer (cream).

## Fonts
| Role | Font | Weight / tracking |
|---|---|---|
| brand / wordmark | Outfit | 800, +0.06em |
| display headings | Outfit | 700, -0.01em |
| card titles | Outfit | 600 |
| eyebrow (small section labels only) | Chakra Petch | 600, +0.16em, uppercase |
| labels / buttons | Inter | 600 |
| body | Inter | 500, line-height 1.45 |
| numbers / specs | JetBrains Mono | tabular figures |

Labels are in sentence case. Minimum text size is 11px.

## Shape and motion
- Radii: chip 10, tile 16, sheet 20, pill 999.
- Cards: solid `#16161A` with a 1px hairline. When selected, add the gold fill and gold border. On press, scale to 0.97.
- Durations: press 120ms, fast 180ms, base 260ms, slow 340ms, tab swap 160ms.
- Easing: `cubic-bezier(0.23,1,0.32,1)`. For moves: `cubic-bezier(0.77,0,0.175,1)`.
- Spacing: 4px grid. Hit targets at least 44px. Contrast at least 4.5:1.

## The one glow: LED light (house_scene.dart)
Each LED is drawn as two layers, both tinted with the LED's colour:
- Bulb: a 64px radial gradient, white at 0 → `B3` (70%) at .22 → `33` (20%) at .55 → transparent at 1.
- Beam: a 64×192 cone below the bulb, linear `CC` (80%) at 0 → `40` (25%) at .35 → transparent at 1, blurred 5px.

CSS equivalent:
`radial-gradient(circle, #fff 0, color-mix(in srgb, C 70%, transparent) 22%, color-mix(in srgb, C 20%, transparent) 55%, transparent 100%)`

## LED palette (kLedPalette)
Approved colours. All presets snap to these. Screen hex is how each colour is drawn on screen,
where it differs from the value sent to the LEDs.

Red `#FF0000` · Deep red `#A00000` · Orange-red `#FF4500` · Orange `#FF8000` · Gold `#FFD700` ·
Yellow `#FFE100` · Brown `#8B4513` · Lime `#64FF00` · Green `#00C800` · Deep green `#006400` ·
Mint `#3CFFA0` · Teal `#00B4A0` · Cyan `#19C8D8` · Sky blue `#0080FF` · Blue `#0028FF` ·
Navy `#000096` · Purple `#8000FF` · Violet `#4B0082` · Magenta `#FF00FF` · Pink `#FF1478` ·
Hot pink `#FF0050` · Pastel pink `#FF8CC8` · Baby blue `#8CC8FF` · Pastel yellow `#FFE68C` ·
Pastel green `#8CFFB4` · Lavender `#C88CFF` · Bright white `#FFFFFF` · Warm white `#FFDCA3` ·
Dim white `#606060`

## Logo, icon, fonts
In this folder:
- `app-icon.png`: app icon, 512×512 ("AG", with the A in white and the G in gold, on dark)
- `afterglo-wordmark.webp`: "AFTERGLO / LIGHTING CO." wordmark, 1530×329, transparent

In the app repo (`app/assets/` on the branch above):
- `icon/app_icon.png`
- `logos/afterglo.png`, `logos/logo.jpg` (1200×240), `logos/new_header.jpg`, `logos/icons.svg` (holiday icons)
- `house/model_home.jpg` (house photo used behind the light preview)
- `fonts/`: Outfit-Variable, Inter-Variable, JetBrainsMono-Variable, ChakraPetch (400/500/600/700)
- Web icons are in `app/web/icons/` (192 and 512, plus maskable versions) and `app/web/favicon.png`.

Inside the app, the wordmark is text, not an image: "AFTER" in cream `#F5EFE2` and "GLO" in gold `#D4A43A`,
Outfit 800, +0.06em, no glow.

## Screenshots in this folder
All are from the Dec 17 2026 design-pass run (app 5.5.3+118, test mode with simulated controllers).
They are WebP, quality 82. The debug ribbon was painted out of app-design and app-color-picker.

| File | Shows |
|---|---|
| app-home.webp | Home, controller connected |
| app-home-house.webp | Home with the house preview |
| app-house-preview.webp | Full-screen house preview ("Gold and blue") |
| app-presets.webp | Presets overview |
| app-holidays.webp | Holidays folder |
| app-design.webp | Design / build a pattern |
| app-color-picker.webp | Colour picker grid |
| app-timers-curated.webp | Timers, curated list |
| app-new-timer.webp | New timer wizard |
| app-setup.webp | Setup, LED settings |

The full-size original PNGs are in a Claude temp scratchpad
(`AppData\Local\Temp\claude\s\737513578997\scratchpad\final\`), which may be cleared.
