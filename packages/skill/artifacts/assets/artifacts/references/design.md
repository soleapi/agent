# Designing an artifact page

Read this before writing a new page or restyling one. An edit of an existing page keeps its look; apply these rules only to what the edit touches.

The user judges the page in its first second, the way they would judge work from a good product studio. Pages written by models tend to look alike: a hero, a row of bordered stat tiles, a small default chart, grey labels on a pale ground, purple gradients, emoji icons. Avoid that default. A good page takes one idea from its subject, shows the real thing large, commits to its colour and type, and then gets every detail right. Polish beats boldness: a plain, exact page beats a loud, sloppy one. The user's own words on style or brand, and their project's design system, come before everything here.

## Plan first, in six lines

Start `<style>` with this comment, filled in, and follow it:

```css
/* VOICE  work | everyday | occasion
   IDEA   the real object from this subject's world the page behaves like
   PICTURE the one large graphic and what it shows
   COLOUR ground, ink, one leading colour, one support, one accent
   TYPE   display stack + text stack, weights
   LAYOUT the first screen at 1280px, at 700px, at 390px */
```

What did the user ask for? If it is a working thing (a dashboard, tracker, form, board, timer, game, calculator), that thing is the picture: it opens at the top under a modest title, complete and in use. No hero, slogan, or marketing intro in front of it. A report or analysis opens with its finding as the title.

## Voice

- **Work** (dashboards, reports, comparisons, technical diagrams, money): the standard is the graphics desk of a serious financial newspaper. Real chart forms, fine rules, exact alignment, one colour leading the marks, dense and ordered. The first screen carries the finding as its title, the key figures with their change, and the main chart with its axis.
- **Everyday** (learning, habits, travel, hobbies): the idea shows in colour fields, type, and one stylised drawing; the working parts stay clear.
- **Occasion** (landing pages, invitations, games, children, art): a designed poster, loud or quiet as the subject is. A landing page is complete: navigation, every section written out, a closing call to action, a footer.

Match the mood: calm, formal, or tender subjects want few hues and air; only games, children, and parties want many bright colours.

## Colour

- If the subject has colours of its own (food, plants, sea, a sport, a craft, a place), use them, pushed to a clear, particular shade.
- Otherwise use one of the house palettes at the end. Do not invent a blue-violet gradient.
- One colour dominates, one supports, one sharp accent marks what matters. Neutrals lean toward the dominant hue. Use colour in large flat fields, not in glows and gradients.
- Text is plainly dark on light or light on dark. Nothing sits on a pattern, image, or translucent glass.
- Support light and dark: define every colour once with `light-dark()`, and give `body` an explicit background. The dark theme is the same idea at night, not an inverted page. The page follows the user's appearance, which can change while it is open; charts and canvases take their colours from `data-theme` on `<html>` and redraw when it changes.

## Type

Pages are offline: web fonts cannot load. Use system stacks and get character from size, weight, and spacing contrast.

- Sans: `system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`
- Serif: `"Iowan Old Style", "Palatino Linotype", "Songti SC", "Noto Serif CJK SC", Georgia, serif`
- Mono, only for code and tabular data: `ui-monospace, "SF Mono", Menlo, Consolas, monospace`

Use four sizes. Titles of tools and dashboards are 28 to 44px; only one result number or a poster name goes above 64px. Titles: line-height 1.1, weight 600 to 700, letter-spacing -0.02em for Latin, 0 for CJK. Body 15 to 16px, line-height 1.55 (1.7 for Chinese and Japanese), at most about 70 Latin characters or 40 CJK characters a line. Nothing below 12px. Labels in sentence case, never tracked capitals.

## Layout

- The first screen is one balanced composition: columns end at about the same depth, related things sit close, nothing important is below 800px.
- The page must work at three widths: about 390px (phone), the side panel beside the conversation (often 500 to 700px), and 1280px. The canvas shows it whole at its board width, 1280px unless set, and the user can switch to the panel's width. Keep two columns where they fit above 600px; stack below. No sideways scroll at any width.
- The canvas shows a scrolling page whole. Viewport units resolve to the board's width and height there, so a first screen of `min-height: 100vh` (Tailwind `min-h-screen`) or full-screen sections of `height: 100vh` keep their size while the board grows below them. A one-screen tool that fills the window with `html,body{height:100%}` keeps the board's height and scrolls inside it.
- Avoid the reflex layouts: the half-and-half title/picture split, three identical cards in a row, everything centred. Prefer a modest title across the top with the picture full width beneath it, or a dense grid of panels that share edges and baselines.
- Group by space and alignment first. When panels are needed, use one style: a flat tinted surface or a 1px rule, small radius (4 to 8px), no shadow or a barely visible one.
- Content sits in at most 1240px; colour bands run full width.

## The picture

It takes 35 to 55% of the first screen and fills its box. In a tool it is the live result, changing as controls move. With data it is the chart in the form that tells this story:

- growth over time: one solid area or line reaching the right edge, the latest value labelled at its end;
- categories: horizontal bars sorted by value, labels on the left, values at the bar ends;
- before and after: dumbbells or slopes, the change as a large figure;
- parts of a whole: a single stacked bar or a unit grid, not a pie with many slices;
- a process or system: one route through distinct stations;
- a schedule: a list with large hanging times.

Charts: the heading states the finding; direct labels instead of legends; one series in the accent and the rest muted; few gridlines; a real axis with round tick values. Draw at real pixel size with a `ResizeObserver`, so text stays 12 to 14px at every width.

## Icons and drawings

- Never use emoji as icons or decoration.
- Use inline SVG icons drawn on one 24px grid with one stroke width (1.5 or 2px), `stroke="currentColor"`, round joins, or no icon at all. Keep them few: an icon must help someone scan, not decorate.
- Drawings: a few confident shapes, one light direction, flat shadows, two-stop gradients only between neighbouring hues. Repeat a defined shape with `<use>` and vary it, rather than drawing many unrelated shapes.

## Substance

A striking page that says less than a plain one loses. Cover everything asked, at an expert's depth: derived figures, real units and terms of the field, a detail in the data the user has not noticed.

- Write believable, complete sample content: real-looking names, prices, dates, rows. Say once, in one small line, that it is sample data. No "Lorem ipsum", "your text here", or empty boxes.
- Sample data is fixed, not regenerated with `Math.random()` on each render; numbers that change on reload look broken and cannot be checked. Sums, percentages, weekdays, and plurals must be correct.
- Tools open mid-use with example entries, and have what a regular user expects: edit, undo or reset, empty and error states, sensible units.
- Controls: 40 to 44px targets, visible hover, focus, and pressed states; inputs 16px with a visible edge, wide enough for their longest value.
- One purposeful motion at most, tied to the user's action; the page is complete at rest, and motion stops under `prefers-reduced-motion`.

## Leave out

These mark a page as machine-made:

- purple, violet, or blue-to-cyan gradients; gradient text; glassmorphism and backdrop blur; glows; big soft shadows;
- emoji icons; decorative blobs, orbs, and aurora backgrounds;
- tracked-capital or monospace "eyebrow" labels, a small line above the headline, numbered 01/02/03 sections, dot-separated meta lines;
- a coloured or italic word inside the headline; accent bars on the edge of cards;
- a row of identical stat tiles as the whole first screen; everything centred;
- greetings and filler copy ("Welcome back!", "Here's what's happening"), slogans, em-dash asides, a theme switch the user did not ask for.

## Build it not to break

You cannot see the page, so prevent the usual slips:

- `*{box-sizing:border-box;min-width:0}`; grid tracks `minmax(0,1fr)`; flex rows wrap; long words and paths use `overflow-wrap:anywhere`; big figures use `clamp()`.
- Every table, code block, and wide diagram sits in its own `overflow-x:auto` wrapper.
- Numbers, times, and prices get `white-space:nowrap` and `font-variant-numeric:tabular-nums` in columns.
- Reserve room for chart labels; text in SVG gets `paint-order:stroke` with the background colour so it stays readable over marks.
- Wrap the script in a block, declare before use, and keep fixed text in the HTML, so one script error does not blank the page.
- Values from data are text: set them with `textContent` or escape them before they join an HTML string.

Starting CSS, kept to what the page needs:

```css
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#111315);--ink:light-dark(#16181a,#eceef0);--muted:light-dark(#5d646b,#9aa1a8);--rule:light-dark(#e3e6e8,#2a2e32)}
*{box-sizing:border-box;min-width:0}
html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;overflow-x:clip}
.wrap{max-width:1240px;margin:0 auto;padding:clamp(16px,4vw,48px)}
.fig{position:relative;min-height:300px}.fig>svg,.fig>canvas{position:absolute;inset:0;width:100%;height:100%}
.scroll{overflow-x:auto}
```

## House palettes

For subjects with no colours of their own (business, finance, software, data, office work), use the first palette that can carry the content:

- **Ledger:** white ground, ink `#121212`, red `#d4252a` for the lead series, slate `#2f6b86` support, panels `#eef2f4`; dark ground `#101619`. Serif title, sans text. Rules between panels, one shared baseline.
- **Datasheet:** white ground, ink `#0d0f14`, cobalt `#1d4ed8` title strip and lead marks, pale `#eef2ff` zones, amber `#d97706` accent used once; dark ground `#0a0d18`. Sans title at weight 700. Dense grid of exact panels.
- **Field notes:** warm white `#fbfaf7`, ink `#1f1d1a`, forest `#2f6b4f` lead, ochre `#c58b2b` accent, panels `#f1efe9`; dark ground `#151512`. For calm everyday tools.

## Write it once

Keep the planning short: what was asked, the idea, the picture, and where each thing sits at the three widths. Then write the file once, deriving numbers from data and positions from measured sizes. After the user views it, call `artifact_check` and fix any errors it reports.
