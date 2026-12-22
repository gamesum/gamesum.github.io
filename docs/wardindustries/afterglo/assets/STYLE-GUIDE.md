<!-- Copied 2026-12-22 from Part 1 of Desktop/RIDGELINE/AFTERGLO-APP-CONTEXT.md (written 2026-12-20). Part 2, the app and firmware status, is left out because this repo is public. -->

# Afterglo app: style guide

Read this before designing or building any Afterglo software. The goal: **everything we make should look like it came from the same hand as the Afterglo app.**

- Values come from the app's code at version 5.5.3 (build 118), read 2026-12-20.

If this file and the code disagree, the code wins. Source files, all in gamesum/Afterglo-Fable (branch `feature/dec17-customer-fixes`):

| What | File |
|---|---|
| Design rules | `DESIGN_RULES.md` |
| Colors, type, radii, motion | `app/lib/theme/ag_theme.dart` |
| Cards, buttons, toggle, section label | `app/lib/widgets/glass.dart` |
| Dialogs and sheets | `app/lib/widgets/ag_dialog.dart` |
| Toasts | `app/lib/widgets/error_snack.dart` |
| Folding sections | `app/lib/widgets/fold_section.dart` |
| Tab bar, wordmark | `app/lib/widgets/dock.dart`, `wordmark.dart` |
| Page shell | `app/lib/main.dart` |
| Font files | `app/assets/fonts/` |

---

# Part 1: Style

## 1. The look in one paragraph

Near-black, slightly warm, flat and quiet. Cards are solid dark gray with a one-pixel hairline, never glass, glow or shadow. Text is warm cream, not white. Gold is rare and always means something: the main action, the selected thing, or the one number that matters. The lights themselves (the house picture and the rows of LED dots) are the only bright, glowing, moving things on screen. Everything else is there to stay out of their way.

**The gold test:** if more than a few things on a screen are gold, take some away. There is one solid gold button per screen or group of actions.

There is **no light theme**. The app is dark only.

## 2. Color

### Surfaces (darkest to lightest)

| Token | Hex | Use |
|---|---|---|
| `canvas` | `#0C0C0E` | Page background |
| `card` | `#16161A` | Cards, panels, segmented control track |
| `dialog` | `#1B1B20` | Dialogs, bottom sheets, toasts |
| `raised` | `#1D1D22` | Tab bar, chips, icon tiles, banners, dropdown menus |
| `hairline` | white 9% (`rgba(255,255,255,.09)`) | The 1px border on every surface |

Depth comes only from stepping up this list and from hairlines.

### Text

| Token | Value | Use | Contrast on card |
|---|---|---|---|
| `cream` | `#F5EFE2` | Page titles, dialog titles | 15.8:1 |
| `cream-soft` | `#F2EAD8` | Card titles, ghost button text | about the same |
| `body` | `#EEE8DA` | Body text | 14.8:1 |
| `text-dim` | white 70% | Secondary text, unselected tabs, quiet actions | 9.2:1 |
| `text-faint` | white 58% | Captions, helper text, section labels | 6.7:1 |
| `text-ghost` | white 50% | Disabled text, chevrons, hint icons | 5.3:1 |

Never use pure white for text. Pure white is for toggle and slider thumbs and for actual lights.

### Gold

| Token | Value | Use |
|---|---|---|
| `gold` | `#D4A43A` | Main button, selected tab, toggle on, slider fill, links, key value |
| `on-gold` | `#171007` | Text and icons on gold. **Always this, never white** (8.2:1) |
| `gold-border` | gold 60% | Border of a selected card, focus border of an input |
| `gold-fill` | gold 10% | Tint over the card color when selected (works out to `#29241D`) |

### Status

| Token | Hex | Use |
|---|---|---|
| `online` | `#59D97E` | Connected, on now, success icon |
| `offline` | `#FF5A5A` | Errors, disconnected, destructive actions |

- Status dots are flat, 7 to 8px, no glow and no pulsing.
- Never use color alone. Pair the dot or icon with words ("Not responding").
- Warnings that aren't errors use a gold warning triangle beside cream text, not yellow or orange.
- "Still checking" is gray, never green.

### Do not use
Blue, purple or teal accents, gradients on UI, neutral blue-gray surfaces, or the old brown gold `#C8921E`. Other colors appear only when they show what the lights will do (swatches, LED dots, the house).

## 3. Type

Four font families, each with one job:

| Family | Job |
|---|---|
| **Outfit** | Wordmark, page titles, card titles, dialog titles |
| **Inter** | Everything you read or press: body, captions, buttons, tabs, chips |
| **Chakra Petch** | Small tracked-caps section labels only |
| **JetBrains Mono** | Numbers, times, specs, percentages, IPs, versions (tabular figures) |

### Roles, at the size they actually draw

The app's code enlarges small text automatically, so these are the finished sizes. Use these on the web and elsewhere.

| Role | Family, weight | Size | Line height | Tracking | Color |
|---|---|---|---|---|---|
| Wordmark | Outfit 800 | 21px in the header | 1.0 | +0.06em | cream + gold |
| Page title | Outfit 700 | 30 to 32px | 1.15 | -0.01em | cream |
| Sub-page title | Outfit 700 | 28px | 1.15 | -0.01em | cream |
| Step or sheet title | Outfit 700 | 20 to 26px | 1.15 | -0.01em | cream |
| Dialog title | Outfit 600 | 17px | 1.25 | 0 | cream |
| Card title | Outfit 600 | 15 to 16px (14px on small tiles) | 1.25 | 0 | cream-soft |
| Body | Inter 500 | 14 to 15px | 1.45 | 0 | body |
| Secondary, helper | Inter 400 | 13 to 13.75px | 1.5 | 0 | text-faint or text-dim |
| Smallest caption | Inter 400 | 12.5px | 1.5 | 0 | text-faint |
| Button label | Inter 600 | 14.5px | normal | 0.1px | on-gold or cream-soft |
| Dialog action | Inter 600 | 14px | normal | 0.1px | see Dialogs |
| Chip, segmented tab | Inter 600 | 13.5px | normal | 0.1px | text-dim |
| Bottom tab label | Inter 600 | 13.25px | normal | 0.1px | text-dim |
| Section label | Chakra Petch 600 | 11.5px, UPPERCASE | normal | 1.7px | text-faint |
| Numbers and specs | JetBrains Mono 400 | 12px | normal | 0 | text-dim |

### Type rules
- Sentence case everywhere: "Save changes", not "Save Changes" or "SAVE CHANGES".
- Section labels are the **only** uppercase text, apart from the wordmark.
- Show importance with size and color, not heavier weights. Nothing above 700 except the wordmark.
- Buttons never wrap. Card titles run 1 to 2 lines, then an ellipsis.
- Minimum 11px anywhere; aim for 12.5px.

### Wordmark
`AFTERGLO`, all caps, Outfit 800, +0.06em. `AFTER` in cream, `GLO` in gold. No glow. On a gold surface it is one solid dark color.

## 4. Spacing, layout and shape

**Spacing:** 4px grid. The common gaps are 4, 8, 12, 16, 20 and 24px (10px also appears often between stacked buttons).

| Where | Value |
|---|---|
| Page side margin | 20px |
| Card padding | 16px (20px for empty states) |
| Between cards in a list | 12px |
| Section label to its content | 8px |
| Between page sections | 16 to 24px |
| Title to first content | 16 to 20px |
| Icon to text in a row | 12 to 14px |
| Card title to its subtitle | 2 to 4px |
| Between stacked buttons | 10px |

**Radii:**

| Thing | Radius |
|---|---|
| Chips-as-tiles, icon tiles, toasts, segments | 10px |
| Text inputs | 12px |
| Cards and banners | 16px |
| Dialogs, top corners of sheets | 20px |
| Buttons, tab bar, toggles, pills | Fully round (999px) |

A shape inside another shape uses the outer radius minus the padding.

**Page:**
- One centered column, max **640px** wide, even on tablets. Tablets scale the whole layout up as much as 1.3x instead of stretching it.
- Header is 52px tall with the wordmark at the left and nothing else but status badges.
- Order on a page: small greeting or context line (optional), large title at the left with one action pill at the right, the hero, then sections.
- Leave 140px plus the safe area at the bottom so the floating tab bar never covers content.

**Touch:** every target is at least 44x44px, and Material buttons are 48px, even when the drawn part is smaller.

**Don't:** put cards inside cards, build walls of identical cards, or split rows in a panel into separate cards. Use a hairline divider with 12px above and below.

## 5. Components

### Card
`card` background, 1px hairline, radius 16, padding 16. No shadow.
**Selected:** `#29241D` background and `gold-border`. Nothing else changes: no glow, no thicker border, no size change.
**Pressed:** scales to 0.97 in 120ms. No ripple.

### Buttons
| Kind | Look |
|---|---|
| **Gold** (primary) | Solid gold, `on-gold` text, fully round, padding 17px by 28px, about 52px tall. Disabled: gold at 35%. Busy: the label becomes a 16px spinner and the button keeps its place |
| **Ghost** (secondary) | White 6% fill, white 14% border, `cream-soft` text, same size and shape |
| **Text** (quiet) | No box. `text-dim`, or gold if it moves you forward. 44 to 48px tall |
| **Action pill** (page header) | `raised`, hairline, gold plus icon and cream label, for example "+ Add" |

On phones, stack buttons full width: gold on top, ghost under it, text last.

### Toggle
56x33px (small version 42x24px in a 48px target). Off: white 10% track, white 12% border, knob white 45%. On: gold track, white knob. 2px inset. The knob slides over 260ms with no bounce. Tapping anywhere on the row flips it.

### Slider
5px track, gold filled part, white 10% remainder, white round thumb. In a row: 82px label at the left, slider, then a 44px right-aligned mono value ("80%", "1.00x").

### Segmented control (tabs within a page)
44px tall, `card` background, hairline, radius 13, 3px padding. The selected segment is solid gold, radius 10, `on-gold` text. Others are `text-dim`.

### Bottom tab bar
A floating pill, `raised` with a white 10% border, 5px padding, 46px items with 15px side padding, **words only, no icons**: Home, Presets, Design, Timers, Setup. Current tab is a solid gold pill. Only the color changes, over 120ms. It sits 4px above the phone's safe area (20px if there is none).

### Choice pills and chips
At least 40px tall, `raised`, hairline, `text-dim` label. Selected: gold 10% fill, `gold-border`, gold or cream label, sometimes with a 15px gold check. Use solid gold only when the chip is a filter or view switch.

### Text input
White 5% fill, no border, radius 12, padding 12px by 14px, hint in `text-faint`. Focused: 1px `gold-border`. Search boxes get an 18px ghost search icon at the left.

### Section label
Small tracked caps in `text-faint`, 8px above its content. May have a small gold info icon that opens a plain-English dialog. Add that icon only where someone could get it wrong.

### Navigation row
A card with a 40x40 icon tile (`raised`, radius 10, 19px icon), 14px gap, card title with a caption under it, and a 14px ghost chevron at the right. The icon turns gold when that row is active.

### Folding section
A card row with a title, a one-line summary of the current setting, and a chevron that turns 180 degrees. Closed by default. If something inside needs attention, the summary shows a gold warning triangle so folding never hides it. Opens in 180ms, closes in 140ms.

### List of facts
Label at the left in `text-faint`, value at the right in mono. Only the one value that matters is gold.

### Dialog
`dialog` background, hairline, radius 20, 24px side padding, 24px from the screen edge. Title 17px, message in `text-dim`. Text-only actions at the bottom right: gold for the one that moves forward, red for one that removes something, `text-dim` for the rest. The verb says what happens: "Turn on", "Remove", not "OK".

### Bottom sheet
Same surface and hairline, only the top corners rounded (20px), 20 to 24px padding. Use it for menus and short tasks. Menu rows are icon plus label; destructive rows are red.

### Toast
Floating, `dialog` background, radius 10, 16px side margins, 90px from the bottom so it clears the tab bar. 16px icon and one short line, two at most. Info: hairline border, green check, 2.5s. Error: red 40% border, red icon, 3s. Never show a raw error message.

### Inline banner
`raised`, hairline, radius 16, 18px faint icon, short text, one gold text action or a close X. For a connection problem: red 10% fill, red 30% border, radius 10.

### Unsaved changes bar
A card with a `gold-border`, 8px gold dot, "Unsaved changes" and a small gold Save button. It floats over content, so it is the one place with a dark shadow.

### Loading and empty
- Spinner: 16 to 22px, 2px stroke, `text-dim` or gold, with a short line under it ("Searching your network…"). No skeleton shimmer.
- Empty: one card, one or two plain sentences on what to do next, then the gold button.
- Reserve the space before data arrives so nothing jumps.

### Badges
Fully round, padding 3px by 8px, label size 12px. Solid gold with dark text for "On". Red 12% fill, red 60% border and red text for "Test mode".

## 6. The lights (the signature element)

- **House preview:** a dark photo of a house with real light drawn on the roofline, in the actual colors and motion playing now. Radius 16, about 16:11, 180 to 320px tall. Border is gold when the lights are on, hairline when off. Title at the top left, round 44px expand button at the top right, large On/Off pill at the bottom left.
- **LED strip:** a row of 5 to 7px dots in the pattern's real colors, evenly spaced across the card. These dots **do** glow and move, because they show the product.
- Swatches are plain circles with a hairline and a 44px target, and a gold ring when selected.
- Every pattern, preset or timer shows its real colors as dots, never a stock icon or picture.
- **Never change how colors fade in moving patterns.** Shane calls it one of our biggest selling points.
- LED colors look different on a screen than on the house (the LED value for orange, `#FF5F00`, is drawn as `#FFA400`). Use the app's approved palette and `ledDisplayHex`, not raw values.

In software with no lights to show, don't invent a glowing replacement. One strong photo or one key number can take that spot.

## 7. Icons

Material Icons, outlined style, one color. 16px inline, 18 to 20px in rows, 22px for controls. `text-dim` or `text-faint` by default, gold only for the active or primary one. Rating stars are gold. No emoji, no multicolor icons, no icons in colored circles. On the web, use Material Symbols Outlined or matching inline SVG strokes.

## 8. Motion

| Token | Time | Use |
|---|---|---|
| press | 120ms | Press scale 0.97, tab bar color |
| tab | 160ms | New tab fades in from 98.5% scale |
| fast | 180ms | Selection, dropdowns, folds, chips |
| base | 260ms | Toggles, content resizing |
| sheet | 300ms | Sheets (design rule) |
| slow | 340ms | Full-screen state changes |

- Entering or changing: `cubic-bezier(0.23, 1, 0.32, 1)`. Moving something already on screen: `cubic-bezier(0.77, 0, 0.175, 1)`.
- No bounce or overshoot. Exits are faster than entrances.
- Never cross-fade two screens; the old one is gone before the new one shows.
- Never scale up from zero. No entrance animations on lists people see every day.
- Nothing loops or pulses unless it is live (lights, a spinner).
- Animations can be interrupted, never block input, and respect reduced motion.

## 9. Words

Write for a homeowner, not an engineer.
- Short, plain, calm. No hype, no exclamation marks, no emoji.
- Say what is happening and what to do: "No controllers yet. Make sure the controller is powered and on the same WiFi as this phone, then search."
- Errors are one human line: "Timed out reaching the controller."
- Buttons are verbs: "Save preset", "Preview on lights", "Find controllers".
- Join short facts with a middle dot: "214 lights · Solid White playing".
- Times are 12-hour: "6:00 PM". Write "WiFi".
- Always say "lights" to customers, not "LEDs" or "pixels", outside technical screens.

## 10. Copy-paste CSS

```css
:root {
  color-scheme: dark;
  /* surfaces */
  --canvas: #0C0C0E;
  --card: #16161A;
  --dialog: #1B1B20;
  --raised: #1D1D22;
  --hairline: rgba(255,255,255,.09);
  /* text */
  --cream: #F5EFE2;
  --cream-soft: #F2EAD8;
  --body: #EEE8DA;
  --text-dim: rgba(255,255,255,.70);
  --text-faint: rgba(255,255,255,.58);
  --text-ghost: rgba(255,255,255,.50);
  /* gold and status */
  --gold: #D4A43A;
  --on-gold: #171007;
  --gold-border: rgba(212,164,58,.60);
  --gold-fill: rgba(212,164,58,.10);
  --card-selected: #29241D;
  --online: #59D97E;
  --offline: #FF5A5A;
  /* shape */
  --r-chip: 10px; --r-input: 12px; --r-card: 16px; --r-sheet: 20px; --r-pill: 999px;
  /* motion */
  --press: 120ms; --fast: 180ms; --base: 260ms; --slow: 340ms;
  --ease-out: cubic-bezier(.23,1,.32,1);
  --ease-move: cubic-bezier(.77,0,.175,1);
  /* type */
  --f-display: 'Outfit', sans-serif;
  --f-ui: 'Inter', sans-serif;
  --f-label: 'Chakra Petch', sans-serif;
  --f-mono: 'JetBrains Mono', monospace;
}

body { background: var(--canvas); color: var(--body); font: 500 15px/1.45 var(--f-ui); }
.page { max-width: 640px; margin: 0 auto; padding: 0 20px 140px; }

h1 { font: 700 30px/1.15 var(--f-display); letter-spacing: -.01em; color: var(--cream); }
.card-title { font: 600 15px/1.25 var(--f-display); color: var(--cream-soft); }
.secondary { font: 400 13px/1.5 var(--f-ui); color: var(--text-faint); }
.section-label { font: 600 11.5px var(--f-label); letter-spacing: 1.7px;
  text-transform: uppercase; color: var(--text-faint); margin-bottom: 8px; }
.num { font: 400 12px var(--f-mono); font-variant-numeric: tabular-nums; color: var(--text-dim); }

.wordmark { font: 800 21px/1 var(--f-display); letter-spacing: .06em; color: var(--cream); }
.wordmark span { color: var(--gold); }        /* AFTER<span>GLO</span> */

.card { background: var(--card); border: 1px solid var(--hairline);
  border-radius: var(--r-card); padding: 16px;
  transition: background var(--fast) var(--ease-out), border-color var(--fast) var(--ease-out),
              transform var(--press) var(--ease-out); }
.card.selected { background: var(--card-selected); border-color: var(--gold-border); }
button.card:active, a.card:active { transform: scale(.97); }

.btn { font: 600 14.5px var(--f-ui); letter-spacing: .1px; white-space: nowrap;
  min-height: 52px; padding: 0 28px; border-radius: var(--r-pill);
  border: 1px solid transparent; cursor: pointer; transition: transform var(--press) var(--ease-out); }
.btn:active { transform: scale(.97); }
.btn-gold { background: var(--gold); color: var(--on-gold); }
.btn-gold:disabled { background: rgba(212,164,58,.35); }
.btn-ghost { background: rgba(255,255,255,.06); border-color: rgba(255,255,255,.14); color: var(--cream-soft); }

.input { background: rgba(255,255,255,.05); color: var(--body); border: 1px solid transparent;
  border-radius: var(--r-input); padding: 12px 14px; min-height: 44px; }
.input:focus { border-color: var(--gold-border); outline: none; }
.btn:focus-visible, a:focus-visible, button:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }

.segmented { display: flex; height: 44px; padding: 3px; background: var(--card);
  border: 1px solid var(--hairline); border-radius: 13px; }
.segmented button { flex: 1; border: 0; background: none; border-radius: 10px;
  font: 600 13.5px var(--f-ui); color: var(--text-dim); }
.segmented button[aria-selected=true] { background: var(--gold); color: var(--on-gold); }

@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
```

For Flutter projects, copy `ag_theme.dart`, `glass.dart`, `ag_dialog.dart` and the font files instead of rebuilding them.

## 11. Taking it to other software

These are **recommendations**, not things the app already does.

- **Desktop and admin screens:** keep the tokens, type and components. The 640px column can widen for tables and dashboards, but keep reading text to about 70 characters.
- **Navigation:** the floating pill suits 5 or fewer places. For more, use a left sidebar on the `canvas` color with a hairline at its right and a gold-tinted selected row.
- **Tables:** one card, hairlines between rows, section-label style column heads, mono right-aligned numbers, 44px or taller rows, no zebra stripes.
- **Hover** (the app has none): step the surface up once, `card` to `raised`. Don't lift, glow or turn things gold.
- **Keyboard focus:** a 2px gold outline, 2px out.
- **Charts:** gold for the main series, cream or gray for the rest, hairline gridlines, mono labels.
- **Printed or white-background pieces:** no app equivalent exists. Ask Shane before inventing a light version.
- **Porchlight** is a separate business. Share the style, but don't put the Afterglo name or wordmark in it unless Shane says so.

## 12. Where our own material disagrees

- **`BRAND.md` in the website repo is older than the app's look.** It lists surface `#0F0F11`, text `#F2F2F4` and muted `#9A9AA2`. To match the app, use `#0C0C0E`, `#F5EFE2` and white 58 to 70%. The gold is the same. Updating `BRAND.md` still needs Shane's OK.
- `BRAND.md` says `#F0C04A` for small gold text. The app uses plain `#D4A43A`, which reads fine (7.9:1 on a card).
- Code names like `GlassPanel`, `GlowDot`, `PulsingDot` and `goldGlow` are leftovers. Nothing is glass, glowing or pulsing now. The comments at the top of `ag_theme.dart` and `glass.dart` describe that older look too; ignore them.
- Small slips in the app **not** to copy: the Presets title is centered (others are at the left), Community filter chips have squarer corners than other chips, and some padding is off the 4px grid.

## 13. Check before calling it done

- [ ] Background is `#0C0C0E`, cards are `#16161A` with a hairline, no shadows or blur
- [ ] One solid gold button per group; gold text and borders only for selected or key things
- [ ] Text on gold is `#171007`
- [ ] Titles in Outfit, reading and pressing in Inter, numbers in JetBrains Mono, caps labels in Chakra Petch
- [ ] Sentence case everywhere else
- [ ] All targets 44px or larger, text contrast 4.5:1 or better
- [ ] Empty, loading, error, disabled, selected and long-text states all designed
- [ ] Nothing bounces, pulses or loops unless it is live
- [ ] Screenshots taken of every state and compared side by side with the app
