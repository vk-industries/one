// server/routes/linkqr.js
// Link-to-QR backend: direct links, dynamic (trackable/editable) links and AR (image -> video) experiences.
// Media is normalised by server/services/linkqr.py (Pillow + ffmpeg). If Python is missing the route
// still works and logs a warning, so nothing breaks on a bare machine.
import { Router } from "express";
import multer from "multer";
import crypto from "crypto";
import path from "path";
import fs from "fs/promises";
import os from "os";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { config } from "../src/config.js";
import { pythonBin } from "../src/lib/python.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

// ───────────────────────────── config ─────────────────────────────
const PYTHON = pythonBin();
const PY_SCRIPT = path.resolve(__dirname, "../services/linkqr.py");
// Ephemeral by design: lives in the private work dir, which is wiped on every start. No database, no disk persistence.
const STORE = path.join(os.tmpdir(), "linkqr");
const MODE = config.linkQr.mode;
const MAX_HOURS = config.linkQr.maxHours;
const MAX_MB = config.maxUploadMb;
const BASE = () => config.publicBaseUrl;
const ID_RE = /^[0-9a-f-]{36}$/;
const MEDIA = { "video.mp4": "video/mp4", "target.mind": "application/octet-stream", "trigger.jpg": "image/jpeg" };

// ───────────────────────────── logging ─────────────────────────────
const log = {
  info: (m, ...a) => console.log(`[LINK2QR] ℹ  ${m}`, ...a),
  ok: (m, ...a) => console.log(`[LINK2QR] ✔  ${m}`, ...a),
  warn: (m, ...a) => console.warn(`[LINK2QR] ⚠  ${m}`, ...a),
  err: (m, ...a) => console.error(`[LINK2QR] ✖  ${m}`, ...a),
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ───────────────────────────── python bridge ─────────────────────────────
function runPy(args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const p = spawn(PYTHON, [PY_SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      resolve({ ok: false, unavailable: true, error: "python timed out" });
    }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      err += d;
      String(d).split("\n").filter(Boolean).forEach((l) => console.log(l)); // already prefixed [linkqr.py]
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, unavailable: true, error: e.code === "ENOENT" ? `"${PYTHON}" not found` : e.message });
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out.trim().split("\n").pop()));
      } catch {
        resolve({ ok: false, unavailable: true, error: err.trim().split("\n").pop() || `python exit ${code}` });
      }
    });
  });
}

let caps = { python: null, pillow: null, ffmpeg: false };
async function detectCaps() {
  const r = await runPy(["check"], 15_000);
  caps = r.ok ? { python: r.python, pillow: r.pillow, ffmpeg: r.ffmpeg && r.ffprobe } : { python: null, pillow: null, ffmpeg: false };
  if (!r.ok) log.warn(`Python worker unavailable (${r.error}) — media will be stored as uploaded, no validation/transcoding`);
  else {
    log.ok(`Python ${r.python} ready · Pillow ${r.pillow || "MISSING (pip install Pillow)"} · ffmpeg ${caps.ffmpeg ? "yes" : "MISSING"}`);
  }
}

// ───────────────────────────── store (survives restarts) ─────────────────────────────
const db = new Map();
const saveTimers = new Map();
const dirOf = (id) => path.join(STORE, id);

async function persist(rec) {
  const f = path.join(dirOf(rec.id), "meta.json");
  await fs.writeFile(f + ".tmp", JSON.stringify(rec));
  await fs.rename(f + ".tmp", f);
}
function persistSoon(rec) {
  clearTimeout(saveTimers.get(rec.id));
  saveTimers.set(rec.id, setTimeout(() => persist(rec).catch((e) => log.err("persist", e.message)), 1500));
}
async function remove(id) {
  db.delete(id);
  await fs.rm(dirOf(id), { recursive: true, force: true }).catch(() => {});
}
async function sweep() {
  const now = Date.now();
  let gone = 0;
  for (const rec of [...db.values()]) {
    if (rec.expiresAt && rec.expiresAt < now) {
      await remove(rec.id);
      gone++;
    }
  }
  if (gone) log.info(`Sweeper removed ${gone} expired record(s)`);
}
await fs.mkdir(STORE, { recursive: true });
detectCaps();
setInterval(sweep, 5 * 60_000).unref();
sweep();

// ───────────────────────────── helpers ─────────────────────────────
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jsStr = (s) => JSON.stringify(String(s)).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");

function cleanLink(raw) {
  const s = String(raw || "").trim();
  if (!s) throw new HttpError(400, "Destination link is required");
  if (s.length > 2048) throw new HttpError(400, "Link is too long (max 2048 characters)");
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
  } catch {
    throw new HttpError(400, "That doesn't look like a valid link");
  }
  if (!["http:", "https:"].includes(u.protocol)) throw new HttpError(400, "Only http(s) links are allowed");
  return u.href;
}

const tokenOk = (rec, t) => {
  const a = Buffer.from(String(t || ""));
  const b = Buffer.from(rec.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const alive = (rec) => rec && (!rec.expiresAt || rec.expiresAt > Date.now());

function getRec(req, { auth = false } = {}) {
  const id = req.params.id;
  const rec = ID_RE.test(id) ? db.get(id) : null;
  if (!rec) throw new HttpError(404, "QR code not found");
  if (auth && !tokenOk(rec, req.get("x-manage-token") || req.query.token)) throw new HttpError(403, "Invalid manage token");
  return rec;
}
const publicView = (rec) => ({
  id: rec.id, kind: rec.kind, link: rec.link, title: rec.title, scans: rec.scans, lastScan: rec.lastScan,
  createdAt: rec.createdAt, expiresAt: rec.expiresAt, autoRedirect: rec.autoRedirect, quality: rec.quality,
  expired: !alive(rec),
});

// tiny in-memory rate limiter (per IP)
const hits = new Map();
const limiter = (max, windowMs) => (req, _res, next) => {
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    log.warn(`rate limit hit on ${req.method} ${req.baseUrl}`);
    return next(new HttpError(429, "Too many requests — wait a minute and try again"));
  }
  arr.push(now);
  hits.set(req.ip, arr);
  next();
};
setInterval(() => hits.clear(), 10 * 60_000).unref();

const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 3 },
  fileFilter(_req, file, cb) {
    const ok =
      (file.fieldname === "triggerImage" && file.mimetype.startsWith("image/")) ||
      (file.fieldname === "video" && file.mimetype.startsWith("video/")) ||
      (file.fieldname === "target" && /\.mind$/i.test(file.originalname));
    cb(ok ? null : new HttpError(400, `Invalid file for "${file.fieldname}" (${file.mimetype})`), ok);
  },
});
const fields = upload.fields([
  { name: "triggerImage", maxCount: 1 },
  { name: "video", maxCount: 1 },
  { name: "target", maxCount: 1 },
]);

// ───────────────────────────── routes ─────────────────────────────
router.get("/capabilities", (_req, res) => res.json({ ...caps, baseUrl: BASE(), maxMb: MAX_MB, mode: MODE, maxHours: MAX_HOURS }));

router.post("/create", limiter(20, 60_000), fields, async (req, res, next) => {
  const t0 = Date.now();
  const tmpFiles = Object.values(req.files || {}).flat();
  let dir = null;
  try {
    const link = cleanLink(req.body.link);
    const f = req.files || {};
    const img = f.triggerImage?.[0];
    const vid = f.video?.[0];
    const tgt = f.target?.[0];
    const dynamic = req.body.dynamic === "true";
    const isAR = !!(img && vid);
    const warnings = [];

    if ((img && !vid) || (!img && vid)) warnings.push("AR needs BOTH a trigger image and a video — the single file was ignored.");
    if (isAR && !tgt) throw new HttpError(400, "AR target (.mind) is missing — the browser must compile the trigger image first");

    const title = String(req.body.title || "").trim().slice(0, 80);
    const askedHours = Math.max(0, Number(req.body.expiryDays) || 0) * 24;
    const lifeHours = Math.min(MAX_HOURS, askedHours || MAX_HOURS); // "never" is not offered: codes are temporary
    const autoRedirect = req.body.autoRedirect === "true";

    // Condition 1: plain link → no server state at all
    if (!isAR && !dynamic) {
      log.ok(`direct link (${Date.now() - t0}ms)`);
      return res.json({ kind: "direct", landingUrl: link, warnings });
    }

    if (MODE === "off") throw new HttpError(503, "Trackable and AR QR codes need storage, which is switched off on this server. Plain QR codes still work.");
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString("hex");
    dir = dirOf(id);
    await fs.mkdir(dir, { recursive: true });
    const rec = {
      id, token, link, title, kind: isAR ? "ar" : "dynamic", scans: 0, lastScan: null, autoRedirect,
      createdAt: Date.now(), expiresAt: Date.now() + lifeHours * 3600e3, quality: null,
    };
    let videoInfo = null;

    if (isAR) {
      log.info(`AR create ${id.slice(0, 8)} · image ${(img.size / 1e3).toFixed(0)}KB · video ${(vid.size / 1e6).toFixed(1)}MB`);
      if (tgt.size < 64) throw new HttpError(400, "AR target file looks empty — recompile the trigger image");
      const [ri, rv] = await Promise.all([
        runPy(["image", img.path, path.join(dir, "trigger.jpg")], 60_000),
        runPy(["video", vid.path, path.join(dir, "video.mp4")], 10 * 60_000),
      ]);
      if (ri.fatal) throw new HttpError(400, ri.error);
      if (rv.fatal) throw new HttpError(400, rv.error);
      if (!ri.ok) {
        warnings.push("Trigger image was stored as uploaded (Python/Pillow unavailable).");
        log.warn(`image fallback: ${ri.error}`);
        await fs.copyFile(img.path, path.join(dir, "trigger.jpg"));
      } else {
        rec.quality = { score: ri.score, rating: ri.rating, tips: ri.tips };
        if (ri.score < 35) warnings.push(`Trigger image tracks poorly (${ri.rating}, ${ri.score}/100) — expect unreliable AR.`);
      }
      if (!rv.ok) {
        warnings.push("Video was stored as uploaded — it may not play on every phone (ffmpeg unavailable).");
        log.warn(`video fallback: ${rv.error}`);
        await fs.copyFile(vid.path, path.join(dir, "video.mp4"));
      } else {
        videoInfo = { action: rv.action, duration: rv.duration, mb: +(rv.bytes / 1e6).toFixed(1) };
        warnings.push(...(rv.warnings || []));
      }
      await fs.copyFile(tgt.path, path.join(dir, "target.mind"));
    }

    await persist(rec);
    db.set(id, rec);

    const landingUrl = `${BASE()}${req.baseUrl}/${isAR ? "ar" : "r"}/${id}`;
    if (/localhost|127\.0\.0\.1/.test(landingUrl)) warnings.push("PUBLIC_BASE_URL is localhost — phones can't open this QR. Set it to your public HTTPS domain.");
    else if (isAR && !landingUrl.startsWith("https://")) warnings.push("AR needs HTTPS — mobile browsers block the camera on plain http.");

    warnings.push(`Temporary code: it works for ${lifeHours >= 24 ? `${Math.round(lifeHours / 24)} day(s)` : `${lifeHours} hour(s)`} or until the server restarts. Nothing is stored permanently.`);
    log.ok(`${rec.kind.toUpperCase()} created ${id.slice(0, 8)} (${Date.now() - t0}ms)`);
    res.json({ kind: rec.kind, id, token, landingUrl, expiresAt: rec.expiresAt, quality: rec.quality, video: videoInfo, warnings, ms: Date.now() - t0 });
  } catch (err) {
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    log.err(`create failed: ${err.message}`);
    next(err);
  } finally {
    tmpFiles.forEach((x) => fs.rm(x.path, { force: true }).catch(() => {}));
  }
});

// Dynamic redirect (counts a scan)
router.get("/r/:id", (req, res) => {
  const rec = ID_RE.test(req.params.id) ? db.get(req.params.id) : null;
  if (!rec) return res.status(404).send(statusPage("QR code not found", "This QR code doesn't exist or was deleted."));
  if (!alive(rec)) return res.status(410).send(statusPage("QR code expired", "The owner set this QR code to expire."));
  if (rec.kind === "ar") return res.redirect(`${req.baseUrl}/ar/${rec.id}`);
  rec.scans++;
  rec.lastScan = Date.now();
  persistSoon(rec);
  log.info(`scan ${rec.id.slice(0, 8)} (#${rec.scans})`);
  res.set("Cache-Control", "no-store").redirect(302, rec.link);
});

router.get("/media/:id/:file", (req, res) => {
  const rec = ID_RE.test(req.params.id) ? db.get(req.params.id) : null;
  const type = MEDIA[req.params.file];
  if (!rec || !alive(rec) || !type) return res.status(404).send("Not found");
  res.sendFile(req.params.file, { root: dirOf(rec.id), headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600" } }, (e) => {
    if (e && !res.headersSent) res.status(404).send("Not found");
  });
});

router.get("/stats/:id", (req, res, next) => {
  try {
    res.json(publicView(getRec(req, { auth: true })));
  } catch (e) {
    next(e);
  }
});

router.post("/update/:id", limiter(30, 60_000), async (req, res, next) => {
  try {
    const rec = getRec(req, { auth: true });
    if (req.body.link !== undefined) rec.link = cleanLink(req.body.link);
    if (req.body.title !== undefined) rec.title = String(req.body.title).trim().slice(0, 80);
    await persist(rec);
    log.ok(`updated ${rec.id.slice(0, 8)}`);
    res.json(publicView(rec));
  } catch (e) {
    log.err(`update failed: ${e.message}`);
    next(e);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    const rec = getRec(req, { auth: true });
    await remove(rec.id);
    log.ok(`deleted ${rec.id.slice(0, 8)}`);
    res.json({ ok: true });
  } catch (e) {
    log.err(`delete failed: ${e.message}`);
    next(e);
  }
});

// ───────────────────────────── AR landing page ─────────────────────────────
function statusPage(title, msg) {
  return `<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0b1220;color:#fff;text-align:center;padding:24px">
<div><h2 style="margin:0 0 8px">${esc(title)}</h2><p style="opacity:.7;margin:0">${esc(msg)}</p></div></body>`;
}

router.get("/ar/:id", (req, res) => {
  const rec = ID_RE.test(req.params.id) ? db.get(req.params.id) : null;
  if (!rec || rec.kind !== "ar") return res.status(404).send(statusPage("AR experience not found", "This QR code doesn't exist or was deleted."));
  if (!alive(rec)) return res.status(410).send(statusPage("AR experience expired", "The owner set this QR code to expire."));

  rec.scans++;
  rec.lastScan = Date.now();
  persistSoon(rec);
  log.info(`AR open ${rec.id.slice(0, 8)} (#${rec.scans})`);

  const M = `${req.baseUrl}/media/${rec.id}`;
  res.set("Cache-Control", "no-store").send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(rec.title || "AR Experience")}</title>
<script src="https://aframe.io/releases/1.5.0/aframe.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/mind-ar@1.2.2/dist/mindar-image-aframe.prod.js"></script>
<style>
  html,body{margin:0;height:100%;background:#000;font-family:system-ui,sans-serif;color:#fff;overflow:hidden}
  .card{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(5,10,20,.92);padding:24px;text-align:center}
  .card>div{max-width:340px}
  .card img{width:140px;max-height:140px;object-fit:cover;border-radius:12px;border:2px solid #10b981;margin:12px 0}
  h2{margin:0 0 4px;font-size:1.25rem} p{margin:6px 0;opacity:.75;font-size:.92rem}
  button,.lnk{background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:0;border-radius:12px;padding:13px 22px;font-size:1rem;font-weight:700;cursor:pointer;text-decoration:none;display:inline-block}
  .lnk.ghost{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.25);font-weight:600}
  button:disabled{opacity:.6}
  #hud{position:fixed;left:0;right:0;bottom:calc(24px + env(safe-area-inset-bottom));z-index:40;display:none;flex-direction:column;align-items:center;gap:10px;pointer-events:none}
  #hud>*{pointer-events:auto}
  #status{background:rgba(0,0,0,.8);border:1px solid rgba(255,255,255,.2);padding:10px 20px;border-radius:24px;font-size:.92rem}
  #err{color:#fca5a5}
</style></head>
<body>
<a-scene id="scene"
  mindar-image="imageTargetSrc: ${M}/target.mind; autoStart: false; uiLoading: no; uiScanning: no; uiError: no; filterMinCF: 0.0001; filterBeta: 1000;"
  color-space="sRGB" renderer="colorManagement: true; alpha: true"
  vr-mode-ui="enabled: false" device-orientation-permission-ui="enabled: false">
  <a-assets timeout="30000">
    <video id="vid" src="${M}/video.mp4" preload="auto" ${rec.autoRedirect ? "" : "loop"} playsinline webkit-playsinline crossorigin="anonymous"></video>
  </a-assets>
  <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>
  <a-entity mindar-image-target="targetIndex: 0">
    <a-video id="plane" src="#vid" position="0 0 0" width="1" height="0.5625"></a-video>
  </a-entity>
</a-scene>

<div class="card" id="start"><div>
  <h2>${esc(rec.title || "AR Experience")}</h2>
  <p>Point your camera at this image to bring it to life</p>
  <img src="${M}/trigger.jpg" alt="">
  <p id="err"></p>
  <button id="go">Start camera</button>
  <p><a class="lnk ghost" href="${esc(rec.link)}">Skip — open link</a></p>
</div></div>

<div id="hud">
  <div id="status">Looking for the image…</div>
  <a class="lnk" id="dest" href="${esc(rec.link)}" style="display:none">Go to link →</a>
</div>

<script>
  const LINK = ${jsStr(rec.link)};
  const $ = (id) => document.getElementById(id);
  const scene = $("scene"), vid = $("vid"), status = $("status");
  vid.addEventListener("loadedmetadata", () => $("plane").setAttribute("height", vid.videoHeight / vid.videoWidth));
  ${rec.autoRedirect ? 'vid.addEventListener("ended", () => { location.href = LINK; });' : ""}

  $("go").onclick = async () => {
    const b = $("go"); b.disabled = true; b.textContent = "Starting…"; $("err").textContent = "";
    try {
      vid.play().then(() => vid.pause()).catch(() => {}); // unlock playback with this tap
      if (!scene.hasLoaded) await new Promise((r) => scene.addEventListener("loaded", r, { once: true }));
      await scene.systems["mindar-image-system"].start();
      $("start").style.display = "none"; $("hud").style.display = "flex";
    } catch (e) {
      b.disabled = false; b.textContent = "Try again";
      $("err").textContent = e && e.name === "NotAllowedError"
        ? "Camera permission was denied. Allow camera access and try again."
        : location.protocol !== "https:" && location.hostname !== "localhost"
          ? "Camera needs a secure (HTTPS) connection."
          : "Couldn't start AR: " + (e && e.message || e);
    }
  };
  scene.addEventListener("arError", () => { $("start").style.display = "grid"; $("go").disabled = false; $("go").textContent = "Try again"; $("err").textContent = "Camera or AR target failed to load."; });
  scene.addEventListener("targetFound", () => { status.textContent = "Found it!"; $("dest").style.display = "inline-block"; vid.play().catch(() => { status.textContent = "Tap the screen to play"; }); });
  scene.addEventListener("targetLost", () => { status.textContent = "Looking for the image…"; vid.pause(); });
  document.body.addEventListener("click", () => { if (vid.paused && status.textContent === "Tap the screen to play") vid.play(); });
</script>
</body></html>`);
});

export default router;