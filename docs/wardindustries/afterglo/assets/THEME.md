# AFTERGLO app theme: notes for the Ward Industries page

**The full guide is `STYLE-GUIDE.md` in this folder.** It is the app's own style guide (written 2026-12-20,
from the code of app 5.5.3, build 118). Its source is `Desktop/RIDGELINE/AFTERGLO-APP-CONTEXT.md` on
Shane's PC. Only the style part was copied, because this repo is public; the app and firmware status part stays local.
This file is the short version for building the web page. If the two disagree, the guide wins, and the
app's code wins over both.

Code: gamesum/Afterglo-Fable, branch `feature/dec17-customer-fixes`: `app/lib/theme/ag_theme.dart`,
`app/lib/widgets/glass.dart`, `DESIGN_RULES.md`. Fable `main` still has the old liquid-glass theme, so don't use it.

## The look
Near-black, slightly warm, flat and quiet. Cards are solid dark gray with a one-pixel hairline: no glass,
glow, shadow or gradient. Text is warm cream, never pure white. Gold is rare and always means something:
one solid gold button per group, the selected thing, or the one key number. The lights themselves
(the house photo and rows of LED dots) are the only bright, glowing, moving things. Dark only, no light theme.

Don't use blue, purple or teal accents, UI gradients, blue-gray surfaces or the old brown gold `#C8921E`.

## Colours
| Token | Value | Use |
|---|---|---|
| canvas | `#0C0C0E` | page background |
| card | `#16161A` | cards, panels |
| dialog | `#1B1B20` | dialogs, sheets, toasts |
| raised | `#1D1D22` | tab bar, chips, icon tiles, banners |
| hairline | `rgba(255,255,255,.09)` | 1px border on every surface |
| cream | `#F5EFE2` | page and dialog titles |
| cream-soft | `#F2EAD8` | card titles, ghost button text |
| body | `#EEE8DA` | body text |
| text-dim / faint / ghost | white 70% / 58% / 50% | secondary text / captions and section labels / disabled |
| gold | `#D4A43A` | main button, selected tab, toggle on, links, key value |
| on-gold | `#171007` | text on gold (never white) |
| gold-border | gold 60% | selected card, focused input |
| card-selected | `#29241D` | selected card fill (gold 10% over card) |
| online / offline | `#59D97E` / `#FF5A5A` | status, always with words |

`BRAND.md` in the website repo is older than this. It uses `#0F0F11`, `#F2F2F4`, `#9A9AA2` and `#F0C04A` for small gold text. To match the app, use the values above instead.

## Fonts
- **Outfit**: wordmark (800, +0.06em), page titles (700, 30–32px, -0.01em), card titles (600, 15–16px)
- **Inter**: everything you read or press. Body 500 at 14–15px, line height 1.45. Buttons 600 at 14.5px.
- **Chakra Petch**: small section labels only (600, 11.5px, uppercase, 1.7px tracking, text-faint)
- **JetBrains Mono**: numbers, times, specs (400, 12px, tabular figures)

Use sentence case everywhere. Section labels and the wordmark are the only caps. Nothing above weight 700 except the wordmark.

## Shape, spacing, motion
- Radii: chip and segment 10, input 12, card 16, dialog and sheet 20, buttons and pills 999.
- Spacing: 4px grid, 20px page margin, 16px card padding, 12px between cards. One centred column, max 640px.
- Gold button: solid gold, about 52px tall, padding 17×28, fully round. Ghost button: white 6% fill with a white 14% border.
- Tab bar: a floating `raised` pill, words only (Home, Presets, Design, Timers, Setup). The current tab is a gold pill.
- Motion: press 120ms (scale 0.97), tab 160, fast 180, base 260, sheet 300, slow 340.
  Ease `cubic-bezier(.23,1,.32,1)`; for moves, `cubic-bezier(.77,0,.175,1)`. No bounce, no pulsing.
- Ready-made CSS variables and classes: section 10 of `STYLE-GUIDE.md`.

## The one glow: the lights
- House preview: a dark house photo with real light drawn on the roofline. Radius 16, about 16:11. Gold border when the lights are on.
- LED dots: 5–7px dots in the pattern's real colours. These do glow and move.
- How the app draws a light (`house_scene.dart`):
  - Bulb: a 64px radial gradient, from white → colour 70% at .22 → 20% at .55 → transparent.
  - Beam: a 64×192 cone below it, colour 80% → 25% at .35 → transparent, with a 5px blur.
  - House card background: `#030409` → `#14161D`.
- In CSS, the bulb is `radial-gradient(circle, #fff 0, color-mix(in srgb, C 70%, transparent) 22%, color-mix(in srgb, C 20%, transparent) 55%, transparent)`.
- Where there are no lights to show, don't invent a glow. Use one strong photo or one key number.

## LED palette (kLedPalette, screen colours)
Red `#FF0000` · Deep red `#A00000` · Orange-red `#FF4500` · Orange `#FF8000` · Gold `#FFD700` ·
Yellow `#FFE100` · Brown `#8B4513` · Lime `#64FF00` · Green `#00C800` · Deep green `#006400` ·
Mint `#3CFFA0` · Teal `#00B4A0` · Cyan `#19C8D8` · Sky blue `#0080FF` · Blue `#0028FF` ·
Navy `#000096` · Purple `#8000FF` · Violet `#4B0082` · Magenta `#FF00FF` · Pink `#FF1478` ·
Hot pink `#FF0050` · Pastel pink `#FF8CC8` · Baby blue `#8CC8FF` · Pastel yellow `#FFE68C` ·
Pastel green `#8CFFB4` · Lavender `#C88CFF` · Bright white `#FFFFFF` · Warm white `#FFDCA3` ·
Dim white `#606060`

## Logo, icon, fonts
- `app-icon.png` (512×512) and `afterglo-wordmark.webp` (1530×329, transparent) are in this folder.
- In the app the wordmark is text: `AFTER` in cream and `GLO` in gold, Outfit 800, +0.06em, no glow.
- App repo `app/assets/`: `icon/app_icon.png`, `logos/` (afterglo.png, logo.jpg, new_header.jpg, icons.svg),
  `house/model_home.jpg`, `fonts/` (Outfit, Inter, JetBrains Mono, Chakra Petch).
- Web icons: `app/web/icons/`.

## Screenshots in this folder
All are from the final 5.5.3+118 build, rendered in test mode with simulated controllers. They are WebP, quality 82.

| File | Shows | Source |
|---|---|---|
| store-header.webp | Store feature graphic, 1600 wide | `Desktop/RIDGELINE/Afterglo-store-screenshots/header/` (Dec 18 00:13) |
| app-home.webp | Home, house playing Christmas Chase | store set, iphone_6.9 (Dec 17 23:53) |
| app-home-ipad.webp | Home on iPad | store set, ipad_13 |
| app-house-preview.webp | Full-screen house, Golden Glow Full | store set |
| app-presets.webp | Presets | store set |
| app-holidays.webp | Holidays folder | store set |
| app-game-day.webp | Game Day folder | store set |
| app-design.webp | Design, Build tab | store set |
| app-timers.webp | Timers with the location prompt | store set |
| app-setup.webp | Setup, LED sections folded | Claude scratchpad `setupshots/phone_leds_folded.png` (Dec 17 23:26) |

The full-size store PNGs (iPhone 6.9 and 6.3, iPad 13, Android) are in `Desktop/RIDGELINE/Afterglo-store-screenshots/`.
