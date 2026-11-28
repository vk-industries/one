# UX / UI audit – what was confusing and what changed

## Confusing or broken in the original, and the fix

| # | Problem users would hit | Fix |
|---|---|---|
| 1 | Header links (`/model`, `/tools`, `/about`, `/contact`) went to pages that did not exist (blank/404). Search box navigated to a non-existent `/search`. | Real routes for everything; legacy URLs redirect; header search replaced by a working command palette (Ctrl/⌘ K, `/`, tap Search). |
| 2 | Landing page forced a ~4.5 s counter (100 → 2) before any content. | Removed. Instant content; a tiny boot screen shows before JS loads. |
| 3 | Home advertised 50 tools, ~34 of which did not exist (e.g. "Crypto Predictor", "3D Asset Generator"). Misleading for users and a risk for AdSense ("misrepresentative content"). | Only the 16 real tools are shown. |
| 4 | Tool names were cryptic ("Studio", "Merger", "Glass Studio", "MiniCPM Studio"). | Plain-language names + one-line descriptions (see `src/data/tools.js`). |
| 5 | All 16 tools were mounted on one page; opening a tool left no URL, so Back left the site and links could not be shared. | One page and URL per tool, lazy-loaded; Back button closes/leaves naturally. |
| 6 | Error messages were styled green (looked like success). | Errors red, warnings amber, success green; also mirrored as toasts. |
| 7 | Blanket stencil font (Black Ops One) on every element with letter-spacing: hard to read. | Stencil kept for the logo/hero only; Plus Jakarta Sans for UI. |
| 8 | Scrollbar was a 2 px black line; footer newsletter and Donate buttons did nothing (Donate only logged to console). | Themed scrollbars; newsletter/contact work (endpoint or mail fallback); Support button links to a real destination. |
| 9 | Floating button was draggable with an invisible handle and "Read aloud" read the whole page including menus. | Single quick-actions menu (Install, Share, Read aloud = page content only, Support, Back to top). |
| 10 | If the API URL was missing, tools called `undefined/api/...` or got the website HTML back and failed with cryptic JSON errors. | One central API setting; missing/unreachable server produces a clear "Server not connected / can't reach the server" notice and a live status indicator. |
| 11 | ~17 MB of media loaded on every visit (4.9 MB video ×3 in the header/footer/sidebar, 1.4 MB logo at 32 px, 2.3 MB background, 8.6 MB unused mp3). | ~0.5 MB: small logo variants, WebP background, 228 KB video loaded only on the Community page, mp3 removed. Tools code-split (calculator/docs/pdf libraries load only when opened). Bootstrap CSS/JS (≈300 KB) removed. |
| 12 | Heavy background doodle behind tool windows made controls hard to read. | Washed out to a whisper. |
| 13 | No installability, offline page, update prompt, dark mode or keyboard access. | PWA, offline shell, "update ready" toast, system/light/dark theme, skip link, focus rings, aria-live toasts, reduced-motion support. |
| 14 | No privacy policy, terms, contact, consent: all prerequisites for ads. | Added (Community, Privacy, Terms, cookie banner, ads.txt). |

## Layout model

| Screen | Navigation |
|---|---|
| Desktop ≥ 1100 px | Left sidebar (nav, categories, favourites, install card) + top bar with search |
| Tablet 720–1099 px | Icon rail + top bar |
| Mobile < 720 px | Top app bar + bottom tab bar (Home · Tools · Search · Community), app-icon grid, full-screen tool windows, safe-area aware |

## Notifications (src/lib/notify.jsx)

Toasts for: server unreachable, server busy/starting (502/503/504), 5xx, 429 rate limit, 413 file too large, API returning a web page (not connected), offline/back online, unexpected runtime errors and unhandled promise rejections (throttled, deduplicated), React crashes (per-tool boundary), new version available, new deploy chunk error, install success, favourites, form validation/sent/failed, cookie choices. Messages already shown inside tools (errors / "done") are mirrored as toasts automatically.

## Things to verify with the server / owner

- Image Background Remover says "First run downloads ~900MB model" – confirm this is true for the hosted server; if the model is server-side, this text will scare visitors.
- Video Downloader from Link: downloading from third-party sites can violate their terms and AdSense policy. It is marked ad-free (no ads on its page); consider removing it from the public site.
- Privacy Policy promises file deletion after processing: confirm the server's retention behaviour. Have the legal text reviewed before launch.
- "Open source" claims need a public repository link (`VITE_GITHUB_URL`).
