# Architecture

## 1. Principles

1. **Stateless and private.** No database, no object storage, no accounts. Every byte a user uploads lives in one scratch directory (`WORK_DIR`) for the minimum time needed. The directory is wiped at boot and at shutdown; a sweeper removes anything older than `WORK_MAX_AGE_MIN` as a last resort.
2. **Fast first byte, honest progress.** Requests are acknowledged in milliseconds (`202 {jobId}`), the work happens in the background and progress is reported live.
3. **Never fall over.** Every heavy resource sits behind a bounded queue; when it is full the user gets a polite "busy, try again" instead of an out-of-memory crash.
4. **Fail visibly and kindly.** Every error becomes a short, safe sentence (no stack traces, no server paths) that the website shows as a notification.

## 2. Topology

```mermaid
flowchart LR
  U[Browser / installed app] -->|HTTPS, CORS allow-list| R[Render edge proxy]
  R --> N[Node 22 + Express 5<br/>single instance]
  subgraph Container
    N --> M[middleware:<br/>security headers · CORS · rate limits · request log]
    M --> T[14 tool routers]
    T --> Q{{bounded queues<br/>media · ml · light}}
    Q --> F[ffmpeg / sharp]
    Q --> P[Python AI worker<br/>model kept in RAM]
    Q --> L[LibreOffice / poppler / tesseract / 7z]
    T --> W[(scratch dir<br/>/tmp/one-ai)]
    F & P & L --> W
  end
  W -. wiped on boot, TTL, cleanup, shutdown .-> X[(nothing persisted)]
```

## 3. Request lifecycle (job tools)

```
POST /api/media-optimizer  (multipart)
  ├─ multer streams the upload to scratch/uploads (size + type limits, random file name)
  ├─ file is renamed (not copied) into the job directory
  ├─ 202 {jobId}                                         ← milliseconds
  └─ queue.run(...)                                       ← "3 ahead of you…" while waiting
        ffmpeg -progress → store.patch({progress})       ← live updates
GET  /:jobId[?since=v&wait=20]   status / long-poll
GET  /:jobId/download            streamed file, Range supported, Cache-Control: no-store
POST /:jobId/cleanup             deletes the job directory immediately (called when the tool window closes)
TTL (JOB_TTL_MIN)                deletes it anyway if the user never comes back
```

## 4. Latency design

| Source of delay | Before | Now |
|---|---|---|
| Image background removal loaded Python + a 900 MB model **per request** (10–30 s) | per request | one persistent worker, model pre-loaded at boot and baked into the Docker image; ≈1 s per image |
| Default model needing 2–3 GB RAM | birefnet-general | `isnet-general-use` (170 MB), configurable |
| Uploads copied through RAM then to disk again | 2× I/O | streamed to disk, then `rename` |
| Video compression `-preset fast`, crf mapping that inflated files | slow, big output | `veryfast`, corrected quality→CRF curve, `+faststart` |
| Progress bars guessed | none / jumpy | real ffmpeg progress; rolling-average estimate for AI |
| Polling every 1.5 s | 1 request / 1.5 s / job | optional long-poll (`?since&wait`) answers on change |
| CORS preflight on every upload | each time | cached 24 h (`Access-Control-Max-Age`) |
| Cold start downloads | model fetched on first use | baked into the image; server listens immediately and warms up in the background |
| Burst of users | OOM crash | bounded queues with queue position |

## 5. Privacy and security model

- **Storage:** scratch dir only. `TMPDIR` is pointed at it before any module loads, so even third-party temp files land there. Boot purge + shutdown wipe + TTL + sweeper.
- **Logs:** JSON lines with method, anonymised path (`/:id`), status and duration. No query strings, file names, pasted links or IPs.
- **Headers:** `Cache-Control: no-store` on all API responses and downloads, `nosniff`, `Referrer-Policy: no-referrer`, HSTS in production, `X-Robots-Tag: noindex`.
- **CORS:** explicit allow-list (`CLIENT_ORIGIN`, optional regex). Preflight cached.
- **Abuse:** per-visitor sliding-window rate limits (general and uploads), upload size/count/type limits, bounded queues and job counts, request timeouts, SSRF guard in the link downloader, validated values for anything that reaches an ffmpeg filter, safe file naming, generic 500 messages in production.
- **Process:** runs as an unprivileged user under `tini`, graceful SIGTERM handling (drain → stop workers → wipe).
- **Dynamic/AR QR codes:** the only feature that needs state; kept in RAM + scratch for ≤ `LINKQR_MAX_HOURS`, switchable off.

## 6. Scaling and limits

One instance by design (job state in memory). Capacity is tuned with `FFMPEG_CONCURRENCY`, `ML_CONCURRENCY`, `MAX_QUEUE` and the plan size. If you outgrow one instance, move job state to a shared store *and* use sticky routing; that deliberately conflicts with the "no database" rule, so it is not built in.

## 7. Failure modes

| Situation | User sees |
|---|---|
| AI engine not installed / crashed | "The AI engine stopped unexpectedly…" (worker auto-restarts on next request) |
| Queue full | 503 "The server is busy right now…" with `Retry-After` |
| Rate limited | 429 with `Retry-After` |
| File too big / wrong type | 413 / 415 with a plain sentence |
| Render restarts mid-job | job lost → error + retry (nothing was stored) |
| Tool disabled via `DISABLED_TOOLS` | 503 `tool_disabled` |
