import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";
import crypto from "crypto";

// ---------------------------------------------------------------
// Config (all optional, set in backend .env)
//   YTDLP_PATH          yt-dlp binary (default: yt-dlp on PATH)
//   FFMPEG_LOCATION     folder that contains ffmpeg (needed on Windows if not on PATH)
//   YTDLP_COOKIES       path to cookies.txt (private/login-only Instagram, Facebook...)
//   YTDLP_COOKIES_BROWSER  e.g. "chrome" or "firefox" (alternative to cookies.txt)
//   VLD_MAX_JOBS        parallel downloads allowed (default 3)
//   VLD_TTL_MIN         minutes a finished file is kept (default 15)
// ---------------------------------------------------------------
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const FFMPEG = process.env.FFMPEG_LOCATION || "";
const COOKIES = process.env.YTDLP_COOKIES || "";
const COOKIES_BROWSER = process.env.YTDLP_COOKIES_BROWSER || "";
const MAX_JOBS = Number(process.env.VLD_MAX_JOBS || 3);
const JOB_TTL_MS = Number(process.env.VLD_TTL_MIN || 15) * 60_000;
const INFO_TTL_MS = 10 * 60_000;
const INFO_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

const VIDEO_EXTS = ["mp4", "webm", "mkv"];
const MIME = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
};

const jobs = new Map();
const infoCache = new Map();

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------
function validateUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, "Paste a video link");
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new HttpError(400, "That is not a valid link");
  }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, "Only http/https links are allowed");
  const h = u.hostname.toLowerCase();
  const privateHost =
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "[::1]" ||
    /^(127|10|0)\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  if (privateHost) throw new HttpError(400, "Local/private addresses are not allowed");
  return u.toString();
}

function cleanError(stderr) {
  const lines = String(stderr || "").split(/\r?\n/).filter((l) => l.includes("ERROR:"));
  const last = lines[lines.length - 1];
  if (!last) return "Could not process this link";
  return last.replace(/^.*ERROR:\s*(\[[^\]]+\]\s*)?/, "").slice(0, 300);
}

function baseArgs() {
  const a = ["--ignore-config", "--no-playlist", "--no-warnings"];
  if (COOKIES) a.push("--cookies", COOKIES);
  else if (COOKIES_BROWSER) a.push("--cookies-from-browser", COOKIES_BROWSER);
  if (FFMPEG) a.push("--ffmpeg-location", FFMPEG);
  return a;
}

function runCapture(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proc = spawn(YTDLP, args, { windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    proc.on("error", (e) => {
      clearTimeout(timer);
      reject(
        new HttpError(500, e.code === "ENOENT" ? "yt-dlp is not installed on the server" : e.message)
      );
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new HttpError(400, cleanError(err)));
      resolve(out);
    });
  });
}

// ---------------------------------------------------------------
// Link info (preview + quality list with file sizes) — ONE yt-dlp call, cached
// ---------------------------------------------------------------
const sizeOf = (f, duration) =>
  f.filesize || f.filesize_approx || (f.tbr && duration ? Math.round((f.tbr * 1000 * duration) / 8) : null);

function buildFormats(info) {
  const all = info.formats || [];
  const duration = info.duration;
  const hasV = (f) => f.vcodec && f.vcodec !== "none";
  const hasA = (f) => f.acodec && f.acodec !== "none";

  const audioOnly = all.filter((f) => !hasV(f) && hasA(f));
  const bestAudio = audioOnly.sort((a, b) => (sizeOf(b, duration) || 0) - (sizeOf(a, duration) || 0))[0];
  const audioSize = bestAudio ? sizeOf(bestAudio, duration) : null;

  const byHeight = new Map();
  for (const f of all.filter((x) => hasV(x) && x.height)) {
    const prev = byHeight.get(f.height);
    if (!prev || (sizeOf(f, duration) || 0) > (sizeOf(prev, duration) || 0)) byHeight.set(f.height, f);
  }

  const list = [...byHeight.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([h, f]) => {
      const v = sizeOf(f, duration);
      const total = v ? v + (hasA(f) ? 0 : audioSize || 0) : null;
      return { id: String(h), label: `${h}p`, size: total };
    });

  if (!list.length) {
    list.push({ id: "best", label: "Best available", size: info.filesize || info.filesize_approx || null });
  }
  if (audioOnly.length || list.length) {
    list.push({ id: "audio", label: "Audio only (MP3)", size: audioSize });
  }
  return list;
}

export async function analyze(rawUrl) {
  const url = validateUrl(rawUrl);
  const hit = infoCache.get(url);
  if (hit && hit.exp > Date.now()) return hit.data;

  const out = await runCapture([...baseArgs(), "-J", "--", url], INFO_TIMEOUT_MS);
  let info;
  try {
    info = JSON.parse(out);
  } catch {
    throw new HttpError(502, "Could not read video details");
  }
  if (info.entries?.length) info = info.entries[0];

  const thumbs = info.thumbnails || [];
  const data = {
    url,
    title: info.title || "Video",
    thumbnail: info.thumbnail || thumbs[thumbs.length - 1]?.url || null,
    duration: info.duration || null,
    uploader: info.uploader || info.channel || null,
    site: info.extractor_key || null,
    formats: buildFormats(info),
  };
  infoCache.set(url, { data, exp: Date.now() + INFO_TTL_MS });
  return data;
}

// ---------------------------------------------------------------
// Download jobs
// ---------------------------------------------------------------
function selector(quality, format) {
  if (quality === "audio") return "ba/b";
  if (quality === "best") return "bv*+ba/b";
  const h = Number(quality);
  const pref =
    format === "webm"
      ? `bv*[height<=${h}][ext=webm]+ba[ext=webm]/`
      : format === "mp4"
      ? `bv*[height<=${h}][ext=mp4]+ba[ext=m4a]/`
      : "";
  return `${pref}bv*[height<=${h}]+ba/b[height<=${h}]/b`;
}

const safeName = (s) =>
  String(s || "video")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "video";

export function startJob(rawUrl, quality, format) {
  const url = validateUrl(rawUrl);
  if (!/^(audio|best|\d{2,4})$/.test(String(quality))) throw new HttpError(400, "Invalid quality");
  if (quality !== "audio" && !VIDEO_EXTS.includes(format)) throw new HttpError(400, "Invalid format");

  const active = [...jobs.values()].filter((j) => j.status === "processing").length;
  if (active >= MAX_JOBS) throw new HttpError(429, "Server is busy, try again in a moment");

  const id = crypto.randomUUID();
  jobs.set(id, { status: "processing", progress: 0, message: "Starting…" });
  runJob(id, url, String(quality), format).catch((e) => fail(id, e.message));
  return id;
}

function fail(id, message) {
  const job = jobs.get(id);
  if (!job || job.status === "done") return;
  job.status = "error";
  job.message = message;
  if (job.workDir) fs.rm(job.workDir, { recursive: true, force: true }).catch(() => {});
}

async function runJob(id, url, quality, format) {
  const job = jobs.get(id);
  const audio = quality === "audio";
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "vld-"));
  job.workDir = workDir;
  if (job.cancelled) return fs.rm(workDir, { recursive: true, force: true }).catch(() => {});

  const args = [
    ...baseArgs(),
    "--newline",
    "--no-mtime",
    "--concurrent-fragments", "8",
    "--retries", "3",
    "--fragment-retries", "3",
    "-f", selector(quality, format),
    "-o", path.join(workDir, "output.%(ext)s"),
  ];
  if (audio) args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  else args.push("--merge-output-format", format === "mp4" ? "mp4/mkv" : format === "webm" ? "webm/mkv" : "mkv");
  args.push("--", url);

  const proc = spawn(YTDLP, args, { windowsHide: true });
  job.proc = proc;
  const timer = setTimeout(() => proc.kill("SIGKILL"), DOWNLOAD_TIMEOUT_MS);

  let streams = audio ? 1 : 2;
  let phase = 0;
  let last = 0;
  let stderr = "";
  let buf = "";

  const onLine = (line) => {
    const f = line.match(/Downloading \d+ format\(s\):\s*(\S+)/);
    if (f) streams = f[1].split("+").length;

    const m = line.match(/\[download\]\s+([\d.]+)%/);
    if (m) {
      const p = parseFloat(m[1]);
      if (p < last - 30) phase++;
      last = p;
      const overall = Math.min(99, Math.round(((phase + p / 100) / streams) * 100));
      job.progress = Math.max(job.progress, overall);
      job.message = `Downloading… ${job.progress}%`;
    } else if (/^\[(Merger|ExtractAudio|VideoRemuxer)\]/.test(line)) {
      job.progress = 99;
      job.message = "Finalizing…";
    }
  };

  proc.stdout.on("data", (d) => {
    buf += d;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    lines.forEach(onLine);
  });
  proc.stderr.on("data", (d) => (stderr += d));

  await new Promise((resolve) => {
    proc.on("error", (e) => {
      clearTimeout(timer);
      fail(id, e.code === "ENOENT" ? "yt-dlp is not installed on the server" : e.message);
      resolve();
    });
    proc.on("close", async (code) => {
      clearTimeout(timer);
      if (job.cancelled || job.status === "error") return resolve();
      if (code !== 0) {
        fail(id, cleanError(stderr));
        return resolve();
      }
      try {
        const files = await fs.readdir(workDir);
        const file = files.find((f) => f.startsWith("output.") && !/\.(part|ytdl|temp)$/.test(f));
        if (!file) throw new Error("No output file produced");
        const outputPath = path.join(workDir, file);
        const { size } = await fs.stat(outputPath);
        if (!size) throw new Error("Output file is empty");

        const ext = path.extname(file).slice(1).toLowerCase();
        const title = infoCache.get(url)?.data.title;
        job.outputPath = outputPath;
        job.ext = ext;
        job.size = size;
        job.name = `${safeName(title)}.${ext}`;
        job.mime = MIME[ext] || "application/octet-stream";
        job.expiresAt = Date.now() + JOB_TTL_MS;
        job.progress = 100;
        job.message = "Ready";
        job.status = "done";
        console.log(`[JOB ${id}] DONE ${(size / 1048576).toFixed(1)} MB`);
      } catch (e) {
        fail(id, e.message);
      }
      resolve();
    });
  });
}

export const getJob = (id) => jobs.get(id);

export async function cleanupJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  job.cancelled = true;
  job.proc?.kill("SIGKILL");
  jobs.delete(id);
  if (job.workDir) await fs.rm(job.workDir, { recursive: true, force: true }).catch(() => {});
}

export async function shutdown() {
  await Promise.all([...jobs.keys()].map(cleanupJob));
}

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs) if (job.expiresAt && job.expiresAt < now) cleanupJob(id);
  for (const [url, v] of infoCache) if (v.exp < now) infoCache.delete(url);
}, 60_000).unref();