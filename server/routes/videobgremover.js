import { Router } from "express";
import multer from "multer";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

// ============================================================
// CONFIG  (all overridable from .env)
// ============================================================
const IS_PROD = process.env.NODE_ENV === "production";
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 200);
const JOB_TTL_MS = Number(process.env.JOB_TTL_MIN || 15) * 60_000; // retention after done/error
const JOB_TIMEOUT_MS = Number(process.env.VBG_JOB_TIMEOUT_MIN || 60) * 60_000;
const MAX_CONCURRENT = Math.max(1, Number(process.env.VBG_CONCURRENCY || 1));
const MAX_QUEUE = Math.max(0, Number(process.env.VBG_MAX_QUEUE || 8));
const MAX_DIM = Number(process.env.VBG_MAX_DIM || 1280); // longest output side (0 = original)

const PRESETS = new Set(["fast", "balanced", "quality"]);
const ALLOWED_EXT = new Set(["mp4", "m4v", "mov", "webm", "mkv"]);
const MIME_EXT = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PY_SCRIPT = path.join(__dirname, "..", "services", "videobgremover.py");
const debug = (...a) => {
  if (!IS_PROD) console.log(...a);
};

// ============================================================
// Python interpreter (PYTHON_BIN env > project .venv > system)
// ============================================================
const pythonReady = (async () => {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const venvPython =
    process.platform === "win32"
      ? path.join(__dirname, "..", ".venv", "Scripts", "python.exe")
      : path.join(__dirname, "..", ".venv", "bin", "python");
  try {
    await fs.access(venvPython);
    return venvPython;
  } catch {
    return process.platform === "win32" ? "python" : "python3";
  }
})();

function quickExec(cmd, args) {
  return new Promise((resolve) => {
    let err = "";
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, err: e.message });
    }
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => resolve({ ok: false, err: e.message }));
    child.on("close", (code) => resolve({ ok: code === 0, err: err.trim().split("\n").pop() }));
  });
}

// Startup self-check: tells you immediately what is missing on this machine
(async () => {
  const py = await pythonReady;
  console.log(`[VBG] python: ${py}`);
  const ff = await quickExec("ffmpeg", ["-version"]);
  console.log(ff.ok ? "[VBG] ffmpeg: OK" : `[VBG] WARNING ffmpeg not found (${ff.err})`);
  const deps = await quickExec(py, ["-c", "import rembg, PIL, numpy"]);
  console.log(
    deps.ok
      ? "[VBG] python deps: OK"
      : `[VBG] WARNING python deps missing -> pip install "rembg[cpu]" pillow numpy (${deps.err})`
  );
})();

// ============================================================
// Upload handling  (streams to disk, never holds the video in RAM)
// ============================================================
function decodeName(name = "video") {
  // busboy hands over UTF-8 names as latin1; repair when that is the case
  const fixed = Buffer.from(name, "latin1").toString("utf8");
  return fixed.includes("�") ? name : fixed;
}

function extOf(file) {
  const e = path.extname(file.originalname || "").slice(1).toLowerCase();
  if (ALLOWED_EXT.has(e)) return e;
  return MIME_EXT[file.mimetype] || null;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      fs.mkdtemp(path.join(os.tmpdir(), "vbg-job-")).then(
        (dir) => {
          req.workDir = dir;
          cb(null, dir);
        },
        (e) => cb(e)
      );
    },
    filename: (_req, file, cb) => cb(null, `input.${extOf(file) || "mp4"}`),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1, fields: 4 },
  fileFilter: (_req, file, cb) => {
    const mimeOk =
      file.mimetype.startsWith("video/") ||
      file.mimetype === "application/octet-stream" ||
      file.mimetype === "";
    if (mimeOk && extOf(file)) return cb(null, true);
    const err = new Error("Unsupported video format. Use MP4, MOV, WebM or MKV.");
    err.status = 415;
    cb(err);
  },
});

const receive = (req, res, next) =>
  upload.single("video")(req, res, async (err) => {
    if (err) {
      if (req.workDir) await rmDir(req.workDir);
      return next(err);
    }
    next();
  });

// ============================================================
// Job store, queue and lifecycle
// ============================================================
// id -> { id, status, progress, message, queuePosition, meta, preset, inputPath, workDir,
//         outputPath, outputName, sizeBytes, child, cancelled, expiresAt }
const jobs = new Map();
const queue = [];
let active = 0;

const rmDir = (dir) =>
  dir
    ? fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
    : Promise.resolve();

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    }).on("error", () => {});
    return;
  }
  child.kill("SIGTERM");
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 5000).unref();
}

async function dropJob(job) {
  job.cancelled = true;
  const qi = queue.indexOf(job.id);
  if (qi >= 0) queue.splice(qi, 1);
  killTree(job.child);
  jobs.delete(job.id);
  await rmDir(job.workDir);
  refreshQueue();
}

function refreshQueue() {
  queue.forEach((id, i) => {
    const j = jobs.get(id);
    if (!j) return;
    j.queuePosition = i + 1;
    j.message = `Waiting in queue — position ${i + 1}`;
  });
}

function pump() {
  while (active < MAX_CONCURRENT && queue.length) {
    const id = queue.shift();
    const job = jobs.get(id);
    if (!job || job.cancelled) continue;
    active++;
    runJob(job)
      .catch(async (err) => {
        if (job.cancelled) return rmDir(job.workDir);
        await failJob(job, err);
      })
      .finally(() => {
        active--;
        pump();
      });
  }
  refreshQueue();
}

async function failJob(job, err) {
  console.error(`[JOB ${job.id.slice(0, 8)}] FAILED: ${err.message}`);
  job.status = "error";
  job.message = err.message;
  job.progress = 0;
  job.child = null;
  job.outputPath = null;
  job.expiresAt = Date.now() + JOB_TTL_MS;
  await rmDir(job.workDir); // free the disk immediately; the error text stays for the client
}

function friendlyError(lines, code) {
  const fatal = [...lines].reverse().find((l) => l.startsWith("FATAL:"));
  if (fatal) return fatal.replace(/^FATAL:\s*/, "").slice(0, 400);
  if (code === 3) return 'Server setup incomplete: run pip install "rembg[cpu]" pillow numpy';
  if (code === 4) return "FFmpeg is not installed on the server.";
  return `Processing failed (exit code ${code})`;
}

function handleLine(job, line) {
  if (!line) return;
  if (line.startsWith("PROGRESS ")) {
    const m = line.match(/^PROGRESS\s+(\d+)\s*(.*)$/);
    if (m) {
      job.progress = Math.max(job.progress, Number(m[1]));
      job.message = m[2] || job.message;
    }
  } else if (line.startsWith("META ")) {
    try {
      job.meta = JSON.parse(line.slice(5));
    } catch {
      /* ignore malformed meta */
    }
  } else {
    debug(`[PY ${job.id.slice(0, 8)}]`, line);
  }
}

async function runJob(job) {
  job.status = "processing";
  job.queuePosition = 0;
  job.progress = Math.max(job.progress, 1);
  job.message = "Starting";

  const py = await pythonReady;
  const outPath = path.join(job.workDir, "output.webm");

  await new Promise((resolve, reject) => {
    const child = spawn(
      py,
      [
        PY_SCRIPT,
        job.inputPath,
        outPath,
        "--preset",
        job.preset,
        "--max-dim",
        String(MAX_DIM),
        "--tmp",
        job.workDir,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" },
      }
    );
    job.child = child;

    const timer = setTimeout(() => {
      job.timedOut = true;
      killTree(child);
    }, JOB_TIMEOUT_MS);

    let outBuf = "";
    const errLines = [];

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      outBuf += d;
      let i;
      while ((i = outBuf.indexOf("\n")) >= 0) {
        handleLine(job, outBuf.slice(0, i).trim());
        outBuf = outBuf.slice(i + 1);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => {
      for (const l of d.split(/\r?\n/)) {
        if (!l.trim()) continue;
        errLines.push(l.trim());
        if (errLines.length > 30) errLines.shift();
        debug(`[PY ERR ${job.id.slice(0, 8)}]`, l.trim());
      }
    });

    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Python (${py}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      job.child = null;
      if (job.cancelled) return reject(new Error("Cancelled"));
      if (job.timedOut) return reject(new Error("Processing timed out"));
      if (code === 0) return resolve();
      reject(new Error(friendlyError(errLines, code)));
    });
  });

  const stat = await fs.stat(outPath).catch(() => null);
  if (!stat || stat.size === 0) throw new Error("Output video is empty");
  await fs.rm(job.inputPath, { force: true }).catch(() => {}); // original no longer needed

  job.status = "done";
  job.progress = 100;
  job.message = "Ready";
  job.outputPath = outPath;
  job.sizeBytes = stat.size;
  job.expiresAt = Date.now() + JOB_TTL_MS;

  console.log(
    `[JOB ${job.id.slice(0, 8)}] done: ${job.outputName} (${(stat.size / 1048576).toFixed(2)} MB)`
  );
}

// ---- sweep: expired jobs + leftovers from a crashed run ----
async function sweepStaleDirs(maxAgeMs) {
  const live = new Set([...jobs.values()].map((j) => j.workDir));
  let names = [];
  try {
    names = await fs.readdir(os.tmpdir());
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith("vbg-job-")) continue;
    const p = path.join(os.tmpdir(), n);
    if (live.has(p)) continue;
    try {
      const st = await fs.stat(p);
      if (Date.now() - st.mtimeMs > maxAgeMs) await rmDir(p);
    } catch {
      /* ignore */
    }
  }
}
sweepStaleDirs(0); // boot: nothing is live yet
setInterval(() => sweepStaleDirs(60 * 60_000), 30 * 60_000).unref();

setInterval(() => {
  const now = Date.now();
  for (const job of [...jobs.values()]) {
    if (job.expiresAt && job.expiresAt < now) {
      console.log(`[TTL] cleaned job ${job.id.slice(0, 8)}`);
      dropJob(job);
    }
  }
}, 30_000).unref();

export async function shutdownVideoBgRemover() {
  for (const job of [...jobs.values()]) await dropJob(job);
}

// ============================================================
// ROUTES
// ============================================================
router.param("jobId", (req, res, next, id) => {
  if (!UUID_RE.test(id)) return res.status(400).json({ error: "Invalid job id" });
  req.job = jobs.get(id) || null;
  next();
});

const view = (j) => ({
  status: j.status,
  progress: j.progress,
  message: j.message,
  queuePosition: j.queuePosition || 0,
  meta: j.meta || null,
  outputName: j.outputName || null,
  sizeBytes: j.sizeBytes || 0,
});

// POST /  — upload + start
router.post("/", receive, async (req, res) => {
  if (!req.file) {
    await rmDir(req.workDir);
    return res.status(400).json({ error: "No video uploaded" });
  }
  if (queue.length >= MAX_QUEUE) {
    await rmDir(req.workDir);
    return res.status(503).json({ error: "The server is busy. Please try again in a few minutes." });
  }

  const preset = PRESETS.has(req.body?.preset) ? req.body.preset : "balanced";
  const id = crypto.randomUUID();
  const original = decodeName(req.file.originalname);
  const base = path.parse(original).name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 100);

  const job = {
    id,
    status: "queued",
    progress: 0,
    message: "Queued",
    queuePosition: 0,
    meta: null,
    preset,
    inputPath: req.file.path,
    workDir: req.workDir,
    outputPath: null,
    outputName: `${base || "video"}-no-bg.webm`,
    sizeBytes: 0,
    child: null,
    cancelled: false,
    expiresAt: Date.now() + JOB_TIMEOUT_MS + JOB_TTL_MS, // safety net while queued/running
  };
  jobs.set(id, job);
  queue.push(id);

  console.log(
    `[JOB ${id.slice(0, 8)}] ${original} (${(req.file.size / 1048576).toFixed(1)} MB) preset=${preset}`
  );
  res.status(202).json({ jobId: id });
  pump();
});

// GET /:jobId — poll status
router.get("/:jobId", (req, res) => {
  if (!req.job) return res.status(404).json({ error: "Job not found or expired" });
  res.set("Cache-Control", "no-store").json(view(req.job));
});

function serveResult(req, res, attachment) {
  const job = req.job;
  if (!job || job.status !== "done" || !job.outputPath) {
    return res.status(404).json({ error: "Result not ready or expired" });
  }
  job.expiresAt = Date.now() + JOB_TTL_MS; // keep alive while the user is watching / saving
  res.set("Cache-Control", "private, no-store");
  if (attachment) res.attachment(job.outputName);
  else res.setHeader("Content-Disposition", "inline");
  res.type("video/webm");
  res.sendFile(job.outputPath, { dotfiles: "allow", acceptRanges: true }, (err) => {
    if (err && !res.headersSent) res.status(err.status || 500).end();
    else if (err && err.code !== "ECONNABORTED") debug("[SEND]", err.message);
  });
}

// GET /:jobId/preview — inline, range requests (for <video>)
router.get("/:jobId/preview", (req, res) => serveResult(req, res, false));

// GET /:jobId/download — attachment (Save As / fetch stream)
router.get("/:jobId/download", (req, res) => serveResult(req, res, true));

// POST /:jobId/cancel  and  POST /:jobId/cleanup — stop work and delete files
const drop = async (req, res) => {
  if (req.job) await dropJob(req.job);
  res.json({ ok: true });
};
router.post("/:jobId/cancel", drop);
router.post("/:jobId/cleanup", drop);

export default router;