# ONE.AI API

Stateless processing server for the ONE.AI web tools (background removal, video/image compression, document conversion, ZIP, QR, merging, trimming, translation …).

**Privacy by design:** no database, no cloud storage, no accounts. Uploaded files exist only in a private scratch folder while a job runs, are deleted when the user closes the tool (or after 15 minutes), and the whole folder is wiped on every start and shutdown. Logs contain no file names, links or IP addresses.

```
Browser (Vercel) ──HTTPS──► Render web service (Docker) ──► Node/Express ──► ffmpeg · LibreOffice · Python AI worker
                                                              └─ private scratch dir (RAM-like, wiped)   no DB · no S3
```
More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

```bash
node -v            # 22+
npm install
cp .env.example .env
npm run dev        # http://localhost:5000   (client dev server proxies /api here)
npm run smoke      # in a 2nd terminal: end-to-end test of every tool
```

Heavy tools need system programs. Without them the matching tool answers with a clear message and the rest keep working.

| Tool | Needs |
|---|---|
| Media optimizer, studio, trimmer, merger, video BG | `ffmpeg` |
| Documents | LibreOffice (`soffice`), optionally `pdftoppm`/`pdftotext` (poppler), `tesseract` |
| ZIP/TAR/7z | `7z` for non-ZIP formats |
| Background remover, SVG, merger, downloader | Python 3.12 + `pip install -r requirements.txt` (use a venv at `.venv/` or set `PYTHON_BIN`) |

Easiest: `docker build -t one-ai-api . && docker run -p 5000:10000 -e CLIENT_ORIGIN=http://localhost:5173 one-ai-api`.

## Deploy to Render

1. Push this folder to GitHub (the `server/` folder, or the repo root if it only contains the server).
2. Render dashboard → **New → Blueprint** → select the repo. `render.yaml` creates a Docker web service with health check `/api/health`.
3. When asked, set **CLIENT_ORIGIN** to your Vercel site, e.g. `https://one-ai.vercel.app,https://www.your-domain.com` (exact origins, no trailing slash). Optional: `CLIENT_ORIGIN_REGEX` for Vercel preview URLs.
4. First build takes ~10–15 min (downloads LibreOffice and the AI models into the image). Later deploys are cached.
5. Open `https://<service>.onrender.com/api/health` → `{"ok":true}`.
6. In **Vercel → Environment Variables** set `VITE_API_URL=https://<service>.onrender.com` and redeploy the client.
7. Verify from your laptop: `BASE=https://<service>.onrender.com ORIGIN=https://your-site npm run smoke`.

### Choosing a plan

| Plan | RAM | What works |
|---|---|---|
| `starter` | 512 MB | Documents, ZIP, QR, merger, optimizer, translator, trimmer. Set `DISABLED_TOOLS=image-bg-remover,video-bg-remover,minicpm-studio` (AI models do not fit). |
| `standard` (default) | 2 GB | Everything above + background removal (`isnet-general-use`). Recommended. |
| `pro` | 4 GB | Add `REMBG_MODEL=birefnet-general-lite` for sharper cut-outs (add the model to `REMBG_MODELS` in the Dockerfile). |

Free instances sleep after 15 min of inactivity and take ~1 min to wake, which hurts the "instant" feel; use a paid instance for production.

### Things to know

- **Video link downloader:** YouTube and some sites block cloud IP ranges ("sign in to confirm you're not a bot"). Many other sources work. yt-dlp is always rebuilt at its newest version on each deploy; redeploy now and then.
- **Trackable / AR QR codes** live in memory and the scratch folder for at most `LINKQR_MAX_HOURS` (default 24) and vanish on restart. That is the price of "no database". Plain QR codes (the common case) are generated in the browser and never touch the server. Set `LINKQR_MODE=off` to disable the temporary ones completely.
- **AI Assistant tool** needs your own OpenAI-compatible endpoint (`MINICPM_URL`); otherwise it reports "not connected".
- Run a **single instance**: jobs live in memory, so horizontal scaling would split a user's polling across machines.
- Redeploys restart the service; jobs in flight at that moment are lost (users see an error and retry).

## HTTP contract (unchanged for the current website)

Job tools: `POST /api/<tool>` → `202 {jobId}` → `GET /api/<tool>/:jobId` → `GET …/download` → `POST …/cleanup`.
New: `GET /api/<tool>/:jobId?since=<v>&wait=20` is a **long-poll**: it answers the moment progress changes, so the UI can show live progress with a fraction of the requests.
Platform: `GET /api/health` (fast, for the status light), `GET /api/status` (queues, memory, AI engine state).

## Configuration

Everything is optional except `CLIENT_ORIGIN` in production. See [.env.example](.env.example) for every variable with comments; the per-tool limits of the document, ZIP, trimmer, video and downloader modules (`DOC_*`, `ZIP_*`, `TRIM_*`, `VBG_*`, `VLD_*`) are documented at the top of their route files.

## Project layout

```
server.js            entry: boot, health, graceful shutdown (SIGTERM → drain → wipe)
src/                 platform layer: config, app factory, middleware, jobs, uploads, queues, python worker
routes/              one module per tool (the HTTP API)
services/            Python/Node workers (rembg_worker.py keeps the AI model in memory)
scripts/             smoke.mjs (end-to-end test) · prune-lock.mjs
Dockerfile · render.yaml · requirements.txt · .env.example
```
