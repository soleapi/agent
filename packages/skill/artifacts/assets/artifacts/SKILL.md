---
name: artifacts
description: 'Make a web page, website, interactive tool, dashboard, UI mock-up, SVG graphic, or Markdown document on the canvas (画布) beside the conversation, kept in a versioned local library (Artifacts) for the user to view and revise. The artifact_* tools stay hidden until this skill loads: load it first whenever the user mentions the canvas, 画布, or Artifacts, or asks for something to look at or use rather than text in the reply, before asking the user anything about its design.'
---

# Artifacts

`artifact_create`, `artifact_edit`, `artifact_read`, `artifact_list`, `artifact_check`, and `artifact_comments` become available on the next step; if one is missing later, load `artifacts` again.

## When to make one

Make an artifact when the user will look at or use the result: a page, tool, game, dashboard, chart, mock-up, diagram, or a long document to keep. Answer in the reply instead for short explanations, code the user will paste into their own project, and anything under about 20 lines.

## Design

Before writing a new page, or restyling one, read `references/design.md` with the file-read tool and follow it; do this once per conversation. Edits that do not change the look skip it. Do not ask the user to pick a visual style before the first version: choose one by those rules and let them react to the page.

## Boards

- Boards are shown on a design canvas beside the conversation. A page or a Markdown document is shown as one full-length board at its width: the whole page is visible, not only its first screen. An SVG keeps its size.
- For a single page, omit `boards` and include an `index.html`, an `.svg`, or an `.md` file; it is shown 1280 wide, for a desktop. For a phone-only design, give one board with `width` 390 and `height` 844.
- Add variants the user compares as extra boards, which appear beside the first: a phone and a desktop layout, light and dark themes, or alternative designs. Give each board an `id`, a `name`, its `kind`, its `entry` file, and a `width` and `height` that match the device (390x844 for a phone, 1280x800 for a desktop). `height` is the first screen; the page grows below it.
- On the canvas, viewport units such as `vh`, `vw`, `dvh`, and `vmin`, and `window.innerWidth` and `window.innerHeight`, resolve to the board's `width` and `height`, not the grown board: a hero of `min-height: 100vh` or Tailwind's `min-h-screen` is one first screen tall, and five sections of `height: 100vh` make a board five screens tall. A one-screen app whose height follows `html,body{height:100%}` stays at the board's `height` and scrolls inside it.
- The user can also show one board filling the panel, at the panel's width, so pages must also read well narrow.
- On the canvas the user first selects boards, as in a design tool, and uses a page after double-clicking its board; with one board filling the panel, pages take input at once. While the user uses a page, the canvas takes wheel, pinch, and the keys V, H, C, Space, Esc, +, -, ?, and Shift+0/1/2 that the page leaves unhandled, to pan and zoom. A page that uses one of them itself, such as a zoomable map or a keyboard game, calls `preventDefault()` on the event; text fields keep their keys, and an element that scrolls keeps the wheel until it reaches its end.
- Boards can share files. Put shared CSS or JavaScript in its own file and load it from each board's HTML by relative path.
- The library shows the top of the first board, scaled to the card's width, as the artifact's thumbnail, so put the most representative board first and its key content at its top. A page in the thumbnail runs without saved data, its `localStorage` writes are discarded, and `window.dsh.ask` rejects, so its first screen should show meaningful content without them.
- The user can edit files; their edits become new versions, so always start from the newest one. The user can also move boards on the canvas, and resize them to view a page at another size, such as 1024 or 768 wide, without making a version: `artifact_read` shows each board's position and size as the user sees them, which ones the user placed, and which ones the user resized. In `artifact_edit`, a board you list keeps its current `width`, `height`, `x`, and `y`, including those the user set, for each one you omit, so give a position or size only when you mean to change it, not when you only rename a board; a new board without `x` goes to the right of the other boards.

## Writing pages

- Write complete, working files. Every file is UTF-8 text; images are inline SVG or `data:` URIs.
- Pages run in an offline sandbox: requests to other sites, including CDNs, are blocked. Never load a script, stylesheet, font, or image from a URL. Write plain HTML, CSS, and JavaScript, and use only the bundled libraries and fonts below.
- Split larger pages into ES modules: `<script type="module" src="app.js">` and `import ... from './lib/x.js'` work between the artifact's own files. `fetch` of a relative path reads the artifact's own files, such as a JSON data file.
- To remember data between visits, use `localStorage`; DSH keeps it on this computer for this artifact. `sessionStorage` lasts only while the page is open. IndexedDB and cookies do not work.
- `alert`, `confirm`, `prompt`, downloads, and popups are blocked. Build dialogs into the page. Ordinary links to `http` and `https` sites open in the user's browser after they confirm.
- A page that needs the model, such as a writing helper or a quiz generator, can call `await window.dsh.ask(prompt)`, which resolves with the answer text or rejects with the reason. The user approves each page's requests, and the feature may be turned off, so handle a rejection in the page.
- Pages must read well at the board's width, in both light and dark color schemes. Pages follow the user's light or dark appearance: `prefers-color-scheme` and `light-dark()` match it, and `<html>` carries `data-theme="light"` or `data-theme="dark"`, which changes while the page stays open. Script that picks colors itself, such as a canvas or a chart, reads `document.documentElement.dataset.theme` and redraws when a `MutationObserver` sees it change.

## Libraries

These libraries are bundled with DSH and load without the network. Import them by name in module scripts and in the files those scripts import; no other package can be imported by name.

- `react`, `react/jsx-runtime`, `react-dom`, and `react-dom/client`: react 19.3.1 and react-dom 19.3.1.
- `d3`: d3 7.9.0, as in `import * as d3 from 'd3'`.
- `chart.js/auto`: chart.js 4.6.2 with every chart type registered, as in `import Chart from 'chart.js/auto'`. `chart.js` gives the same named exports.
- `three`: three 0.187.0, as in `import * as THREE from 'three'`. Its add-ons, such as `three/addons/controls/OrbitControls.js`, are not bundled.
- Tailwind CSS: @tailwindcss/browser 4.3.5. Put `<script src="tailwindcss"></script>` in the page's `<head>`, and its utility classes style the page. Add theme values in `<style type="text/tailwindcss">`.

Write React components in `.jsx` files, or `.tsx` files with TypeScript types, and load the entry with `<script type="module" src="App.jsx">`. DSH compiles them with React's automatic runtime, so JSX needs no `import React`; types are removed, not checked. Do not use `<script type="text/babel">`. A minimal React board:

`index.html`:

```html
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <script src="tailwindcss"></script>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="App.jsx"></script>
</body>
</html>
```

`App.jsx`:

```jsx
import { useState } from 'react'
import { createRoot } from 'react-dom/client'

function App() {
  const [count, setCount] = useState(0)
  return (
    <button className="m-4 rounded bg-blue-600 px-4 py-2 text-white" onClick={() => setCount(count + 1)}>
      Clicked {count} times
    </button>
  )
}

createRoot(document.getElementById('root')).render(<App />)
```

`artifact_check` reports JSX syntax errors with their file, line, and column, and imports of packages that are not bundled.

DSH also bundles these fonts, which work offline by family name alone in CSS, an inline style, or script, such as `font-family: "Archivo", system-ui, "PingFang SC", sans-serif`; write no `<link>`, `@import`, or `url()` for them. Each covers Latin and Latin Extended letters in upright styles, so keep the system Chinese and Japanese faces after it in the stack. A canvas, such as a Chart.js chart, draws in a bundled family only after it loads: `await document.fonts.load('600 14px "Inter"')` before the first draw.

- `"Inter"`: @fontsource-variable/inter 5.3.1, weights 100 to 900, for text and interfaces.
- `"Inter Tight"`: @fontsource-variable/inter-tight 5.3.1, weights 100 to 900, Inter spaced tighter for display.
- `"Archivo"`: @fontsource-variable/archivo 5.3.1, weights 100 to 900 and widths 62% to 125%: set the width with `font-stretch: 125%` or `font-variation-settings: "wdth" 125`.
- `"Libre Franklin"`: @fontsource-variable/libre-franklin 5.3.1, weights 100 to 900.
- `"JetBrains Mono"`: @fontsource-variable/jetbrains-mono 5.3.1, weights 100 to 800, for code and columns of figures.

## Changing an artifact

- Call `artifact_edit` with the `base_version` from the last result. If it reports a version conflict, call `artifact_read` and redo the change on the newest version: the user may have changed it.
- Prefer `edits` with an `old_text` copied exactly from the file. Use `write` to replace a file only when most of it changes.
- Give `note` one short line on what changed; the user sees it with the new version.
- After creating or changing an artifact, say in one or two sentences what it shows or what changed. The user sees only its latest state, without version numbers, so do not mention them. Do not paste its code into the reply.
- Call `artifact_check` after the user has viewed a version, or when they say it does not work, to read the script errors, JSX syntax errors, imports of packages that are not bundled, missing files, and blocked requests its pages reported.
- When the user mentions comments, call `artifact_comments` to read the open ones with the element each points at. Make the changes, then call it again with `resolve` set to the ids you addressed.
