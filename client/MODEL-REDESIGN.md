# ONE.AI – tool windows ("models") redesign

**Install:** unzip this archive INTO your `client/src/` folder (it replaces `Model/`, `Styles/Model.css` and `lib/server.js`).
No server changes. No new npm packages. Nothing else in the app has to change.

## What changed

| Area | Before | Now |
|---|---|---|
| Window | edge-to-edge, no hierarchy, "One.v1.26" subtitle, green neon cards | App-style sheet: sticky header (icon tile, plain-language name, one-line purpose, server status, help, theme switch, Close + Esc), centered 1160 px content column, 3-step progress bar |
| Themes | forced light | Full **light + dark**, follows the website theme; every colour comes from tokens (`--m-*` → `--bg/--surface/--line/--text/--brand`) |
| Doodle background | large, 20 %-of-screen tiles at full strength | Same **20 % tiles** (min 150 px on phones) but a whisper-level texture (blend-multiply in light, screen-inverted in dark) so it never fights the controls |
| Errors / feedback | green "errors", raw messages | red/amber/green/blue alerts, live progress with real percentages, queue position, friendly validation |
| Mobile | cramped, some overflow | Audited at 360 and 390 px: no horizontal overflow in any tool, thumb-sized controls, safe-area aware |
| Accessibility | partial | dialog roles, keyboard (Esc, `?`, Enter/Space on drop zones, arrow keys on the compare slider), visible focus rings, reduced-motion support, labelled controls |

### Features added
* **Every tool:** shared header with help popover (how it works + shortcuts), theme switch, "stop and close?" guard while a job runs, scroll-lock, server-offline pill, drag-drop **and paste (Ctrl/⌘ V)** where files are accepted.
* **Image Background Remover:** auto-start, batch queue (10 images), before/after slider, background styling (transparent, 8 colours, custom colour, 6 gradients, blurred original, your own picture), crop-to-subject + padding, canvas presets (1:1, 4:5, 16:9), PNG/JPG/WebP export with quality, copy to clipboard, share (mobile), download all. Result is fetched to the browser and deleted from the server at once.
* **Image → SVG:** batch, compare / preview (transparent, white, black) / code views, minify, path count and size stats, PNG export at 1×/2×/4×, copy SVG, copy CSS background.
* **Media Optimizer:** 5 presets (balanced, web, chat, smallest, best), quality slider, per-type output formats, image size limit (KB/MB), batch of 12, before/after slider and players, savings summary, re-compress with new settings, download all.
* **Creative Studio:** live WYSIWYG preview (filters, aspect-ratio framing, caption with colour/size), collage with live grid and reordering, audio fades with player.
* **Merger, Glassmorphism, AI Assistant, Video Downloader, Calculator:** rebuilt on the same kit (see source).
* **Document Converter, ZIP, QR, Translator, Colour Picker, Trimmer, Video BG:** keep their proven logic, with the new shell, tokens, steps and controls.

## The kit (`src/Model/kit/`)
`ToolHeader` · `Dropzone` · `BeforeAfter` · `Steps` · `useJob` (upload → live progress → result, long-poll with automatic fallback) · `useBatch` (queue of files) · `runJob` / `fetchBlob` / `saveBlob` · `composeImage` (canvas) · UI bits: `Alert`, `ProgressCard`, `Range`, `Segmented`, `Switch`, `Stat`, `Tip`, `CopyButton`, `FileRow`.

**Add a new tool:** copy a small tool (e.g. `MediaOptimizer.jsx`), keep the `defaultOpen/onClose` props and the `model-launcher mw` wrapper, use `<ToolHeader icon="bi-…" />`, then register it in `src/data/tools.js` and `src/data/toolLoaders.js`.

## Styling rules (`Styles/Model.css`)
* Everything is scoped under `.mw` (the window root) so website CSS and tool CSS cannot leak into each other.
* Change the look in one place: the `--m-*` block at the top (brand colours, radius, doodle opacity `--m-doodle-opacity`, column width `--m-col`).
* The doodle tile size is `background-size: max(20%, 150px) auto` in `.mw::before`.

## Also included
`lib/server.js`: the health check now releases its connection immediately (it used to leave one request open).

## Tested
Real browser (Chromium) against the real API (ffmpeg, LibreOffice): every tool's main flow in light and dark, overflow audit at 360/390 px for all 16 tools. The AI background model and vector tracer were stand-ins in the test rig, so confirm those two on your deployed server.
