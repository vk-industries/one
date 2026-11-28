# ONE.AI – client

Free online tools for every file (background remover, video/image compressor, document converter, QR codes, translator, trimmer, calculator and more) as an installable web app. React 19 + Vite 8 + React Router 7.

## Quick start

```bash
nvm use            # Node 22 (see .nvmrc)
npm install
npm run dev        # http://localhost:5173
```

The dev server proxies `/api/*` to your local Node server (default `http://127.0.0.1:5000`, change `VITE_DEV_PROXY_TARGET` in `.env.development.local`). No CORS setup is needed in development.

| Script | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm run build` | Production build **+ prerender + sitemap + service-worker stamp** (what Vercel runs) |
| `npm run build:app` | Plain `vite build` only |
| `npm run preview` | Serve `dist/` locally (http://localhost:4173) |
| `npm run check:env` | Shows which production settings are still missing |
| `npm run lint` | oxlint |

## Environment variables

Templates: `.env.example` (documented), `.env.development`, `.env.production`. Real overrides go in `.env.local` / `.env.*.local` (git-ignored) or in **Vercel → Settings → Environment Variables** (these win over files). Everything prefixed `VITE_` is public in the browser, so **never put secrets in it**. `src/config/env.js` is the only place that reads them.

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Production server URL, no trailing slash. Empty in dev (proxy). |
| `VITE_SITE_URL` | Your final domain. Used for canonical URLs, sitemap, social cards. |
| `VITE_CONTACT_EMAIL` / `VITE_CONTACT_FORM_ENDPOINT` | Where the Community contact form delivers (endpoint = Formspree-style JSON POST; otherwise opens the visitor's mail app). |
| `VITE_NEWSLETTER_ENDPOINT`, `VITE_*_URL` | Newsletter + social/GitHub/donate links. Empty ones are hidden. |
| `VITE_ENABLE_ADS`, `VITE_ADSENSE_CLIENT`, `VITE_ADSENSE_SLOT_INLINE`, `VITE_ADSENSE_SLOT_FOOTER` | Google AdSense. Ads stay off until all are set. |
| `VITE_CONSENT_MODE` | `custom` (built-in banner) · `google` (use AdSense's certified consent message) · `off` |
| `VITE_GA_ID` | Optional GA4, loaded only after consent. |
| `VITE_ERROR_ENDPOINT` | Optional URL receiving anonymous error reports (beacon). |

## Project layout

```
src/
  pages/        home · tools · tool (one per tool) · community · privacy · terms · notfound
  components/   Sidebar, TopBar, BottomNav, CommandPalette, InstallDialog, ToolTile, AdSlot, …
  Layout/       MainLayout – desktop sidebar → tablet rail → mobile tab bar
  Model/        the 16 tools (lazy-loaded, unchanged logic)
  data/         tools.js (single source of truth: names, SEO text, keywords) · site.js · toolLoaders.js
  lib/          notify (toasts + global error/offline/API handling) · seo · pwa · theme · consent · ads · server
  config/env.js validated env access
  Styles/       app.css (design system) · Model.css (tool windows)
scripts/        postbuild.mjs (prerender/sitemap) · check-env.mjs
public/         manifest, service worker, offline page, robots, ads.txt, icons
```

**Add a tool:** create `src/Model/X.jsx` (accept `{ defaultOpen, onClose }` like the others), add an entry to `src/data/tools.js` and a loader in `src/data/toolLoaders.js`. It then gets its own page, search entry, sitemap URL and SEO text automatically.

## Deploy to Vercel (hosting day)

1. Push this folder to GitHub. If the repo root contains `client/` and `server/`, set **Root Directory = `client`** in Vercel.
2. Framework preset is auto-detected (Vite). `vercel.json` already sets build command, output, redirects, SPA fallback, security headers and caching. Node 22 is pinned in `package.json`.
3. Add Environment Variables (Production): `VITE_SITE_URL`, `VITE_CONTACT_EMAIL`, and later `VITE_API_URL`. Run `npm run check:env` locally to see what's missing.
4. Deploy, then attach your domain (Settings → Domains) and update `VITE_SITE_URL` to it → redeploy so the sitemap/canonicals use the real domain.
5. After launch: submit `https://your-domain/sitemap.xml` in **Google Search Console**; open the site on a phone and tap **Install**.

### When `server.zip` arrives (checklist for the backend)

- Host it over **HTTPS** (Render/Railway/Fly/VPS) and put the URL in `VITE_API_URL`, then redeploy.
- **CORS:** allow your site origin(s), methods `GET, POST, DELETE, OPTIONS`, headers the tools send, and `Access-Control-Expose-Headers: Content-Disposition` so downloads keep file names.
- Add `GET /api/health` returning 200 (powers the green "Server online" indicator; any HTTP answer already counts as reachable).
- Set body-size limits to match the tool messages (images 20 MB, video/documents per tool) and make sure the host's proxy allows them.
- Keep the `/cleanup` endpoints: the tools call them when a window closes, and the Privacy Policy promises deletion.
- Free hosts sleep; the app shows a "server busy / starting up" notice instead of failing silently.

## Monetisation & reach (what is built, what you must do)

Built in: per-page titles/descriptions/keywords, Open Graph cards, JSON-LD (WebApplication, SoftwareApplication, HowTo, FAQ, Breadcrumb), prerendered HTML for every route, sitemap + robots, fast lazy loading, Privacy/Terms/About/Contact pages, consent banner, `ads.txt` template, AdSense component that never appears inside tool windows and reserves space (no layout shift).

You must do: buy/attach a domain → apply at adsense.google.com → after approval fill the AdSense variables, replace `public/ads.txt`, set `VITE_ENABLE_ADS=true` → redeploy. Approval depends on real content and traffic; the redesign gives each tool a page with original how-to text and FAQ, which is what reviewers look for.

## PWA / "download and use"

`public/site.webmanifest` + `public/sw.js` make the site installable on Chrome/Edge/Android (native prompt), iOS (guided "Add to Home Screen" dialog) and desktop Safari. Install buttons: top bar, sidebar card, home hero, footer, quick-actions menu and Ctrl/⌘ K. Long-pressing the installed icon offers shortcuts to popular tools. The service worker only runs in production builds.
