import { Router } from "express";
import multer from "multer";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";
import crypto from "crypto";

// ---------------------------------------------------------------------------
// Video & Audio Trimmer — production-ready, no external/paid services.
//
//   upload once  ->  session (file stays on disk, streamed, never held in RAM)
//   analysis     ->  waveform + silence map in ONE decode pass
//   scenes       ->  scene-cut detection on keyframes only (fast)
//   keyframes    ->  tells the UI exactly where a lossless cut will land
//   trim         ->  AUTO mode: lossless copy when the cut is keyframe-exact,
//                    otherwise re-encode only that clip (hardware encoder if present)
//                    multi-clip, merge, fades, loudness normalise, mute, format change
//
// Optional env (backend .env):
//   FFMPEG_LOCATION    folder with ffmpeg + ffprobe (if not on PATH)
//   TRIM_MAX_MB=500    TRIM_TTL_MIN=30    TRIM_WORKERS=2    TRIM_MAX_SESSIONS=20
//   TRIM_HWACCEL=auto|off|nvenc|qsv|videotoolbox|amf     TRIM_SILENCE_DB=-38
// ---------------------------------------------------------------------------
const FF_DIR = process.env.FFMPEG_LOCATION || "";
const bin = (n) => (FF_DIR ? path.join(FF_DIR, n) : n);
const FFMPEG = bin("ffmpeg");
const FFPROBE = bin("ffprobe");
const MAX_MB = Number(process.env.TRIM_MAX_MB || 500);
const TTL_MS = Number(process.env.TRIM_TTL_MIN || 30) * 60_000;
const WORKERS = Math.max(1, Number(process.env.TRIM_WORKERS || Math.min(2, Math.floor(os.cpus().length / 2)) || 1));
const MAX_SESSIONS = Number(process.env.TRIM_MAX_SESSIONS || 20);
const HWACCEL = (process.env.TRIM_HWACCEL || "auto").toLowerCase();
const SILENCE_DB = Number(process.env.TRIM_SILENCE_DB || -38);

const EXTS = new Set(
  "mp4 m4v mov mkv webm avi flv wmv ts mts m2ts 3gp mpg mpeg ogv mp3 m4a aac wav flac ogg oga opus wma aiff aif amr".split(" ")
);
const MIME = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm", ogv: "video/ogg",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg",
};
const VIDEO_OUT = new Set(["mp4", "webm", "mkv", "mov", "m4v", "ogv"]);
const AUDIO_OUT = new Set(["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac"]);
const FORMATS = new Set(["same", "mp4", "webm", "mkv", "mp3", "m4a", "wav", "ogg"]);
const AUDIO_ENC = {
  mp3: ["-c:a", "libmp3lame", "-q:a", "2"],
  m4a: ["-c:a", "aac", "-b:a", "192k"],
  aac: ["-c:a", "aac", "-b:a", "192k"],
  wav: ["-c:a", "pcm_s16le"],
  ogg: ["-c:a", "libvorbis", "-q:a", "5"],
  opus: ["-c:a", "libopus", "-b:a", "128k"],
  flac: ["-c:a", "flac"],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    const status = err.status || 500;
    if (status >= 500) console.error("[TRIM]", err.message);
    res.status(status).json({ error: err.message || "Something went wrong" });
  });

const UUID = /^[0-9a-f-]{36}$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (s) =>
  String(s || "media").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "media";

// ---------------- process helpers ----------------
function run(cmd, args, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(new HttpError(500, e.code === "ENOENT" ? "ffmpeg is not installed on the server" : e.message));
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new HttpError(422, err.trim().split("\n").pop() || `exit ${code}`));
    });
  });
}

// ---------------- sessions / jobs ----------------
const sessions = new Map(); // id -> session
const jobIndex = new Map(); // jobId -> sessionId

const touch = (s) => (s.expires = Date.now() + TTL_MS);

async function destroySession(id) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  for (const [jid] of s.jobs) jobIndex.delete(jid);
  s.jobs.forEach((j) => ((j.cancelled = true), j.procs.forEach((p) => p.kill("SIGKILL"))));
  s.procs.forEach((p) => p.kill("SIGKILL"));
  await fs.rm(s.dir, { recursive: true, force: true }).catch(() => {});
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) destroySession(id);
}, 60_000).unref();

async function shutdown() {
  await Promise.all([...sessions.keys()].map(destroySession));
}

function getSession(id) {
  const s = UUID.test(id) ? sessions.get(id) : null;
  if (!s) throw new HttpError(404, "Session expired — please upload the file again");
  touch(s);
  return s;
}

// simple worker pool so parallel users cannot melt the CPU
let active = 0;
const waiting = [];
const acquire = () =>
  new Promise((res) => {
    const go = () => (active++, res());
    active < WORKERS ? go() : waiting.push(go);
  });
const release = () => {
  active--;
  waiting.shift()?.();
};

// ---------------- probe ----------------
async function probe(file) {
  let data;
  try {
    data = JSON.parse(await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]));
  } catch (e) {
    if (e.status === 500) throw e;
    throw new HttpError(422, "This file is not a readable audio or video file");
  }
  const streams = data.streams || [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const duration = parseFloat(data.format?.duration) || Math.max(0, ...streams.map((s) => parseFloat(s.duration) || 0));
  if (!(duration > 0) || (!v && !a)) throw new HttpError(422, "No playable audio or video found in this file");

  let [w, h] = [v?.width, v?.height];
  const rot = Math.abs(Number(v?.tags?.rotate ?? v?.side_data_list?.find((x) => x.rotation != null)?.rotation ?? 0));
  if (rot === 90 || rot === 270) [w, h] = [h, w];
  const [n, d] = String(v?.r_frame_rate || "0/1").split("/").map(Number);
  return {
    duration,
    hasVideo: !!v,
    hasAudio: !!a,
    width: w,
    height: h,
    fps: d ? Math.round((n / d) * 100) / 100 : 0,
    vcodec: v?.codec_name,
    acodec: a?.codec_name,
    format: data.format?.format_name || "",
    bitrate: Number(data.format?.bit_rate) || 0,
  };
}

// "same as source" container + whether it needs re-encoding to be usable
function sameContainer(info, ext) {
  const f = info.format;
  if (f.includes("matroska") || f.includes("webm")) return { ext: ext === "webm" ? "webm" : "mkv", foreign: false };
  if (f.includes("mp4") || f.includes("mov")) return { ext: info.hasVideo ? (ext === "mov" ? "mov" : "mp4") : "m4a", foreign: false };
  if (f === "mp3") return { ext: "mp3", foreign: false };
  if (f === "wav") return { ext: "wav", foreign: false };
  if (f === "flac") return { ext: "flac", foreign: false };
  if (f === "ogg") return { ext: ext === "opus" ? "opus" : info.hasVideo ? "ogv" : "ogg", foreign: false };
  if (f === "aac") return { ext: "aac", foreign: false };
  return { ext: info.hasVideo ? "mp4" : "m4a", foreign: true }; // avi, flv, asf, mpegts, amr…
}

// ---------------- analysis: waveform + silences in one pass ----------------
function analyzeAudio(s) {
  return new Promise((resolve) => {
    const empty = { peaks: [], silences: [], duration: s.info.duration };
    if (!s.info.hasAudio) return resolve(empty);
    const RATE = 4000, BUCKETS = 1200, WIN = RATE / 20;
    const spb = Math.max(1, Math.ceil((s.info.duration * RATE) / BUCKETS));
    const peaks = new Float32Array(BUCKETS);
    const runs = [];
    let n = 0, left = null, runStart = null, sumSq = 0, wc = 0;

    const p = spawn(FFMPEG, ["-v", "error", "-i", s.file, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"], { windowsHide: true });
    s.procs.add(p);
    const timer = setTimeout(() => p.kill("SIGKILL"), 10 * 60_000);

    p.stdout.on("data", (chunk) => {
      const buf = left ? Buffer.concat([left, chunk]) : chunk;
      const len = buf.length & ~1;
      left = len < buf.length ? buf.subarray(len) : null;
      for (let i = 0; i < len; i += 2) {
        const v = buf.readInt16LE(i);
        const a = v < 0 ? -v : v;
        const b = Math.min(BUCKETS - 1, (n / spb) | 0);
        if (a > peaks[b]) peaks[b] = a;
        sumSq += v * v;
        n++;
        if (++wc === WIN) {
          const rms = Math.sqrt(sumSq / WIN);
          const db = rms > 0 ? 20 * Math.log10(rms / 32768) : -120;
          const t = (n - WIN) / RATE;
          if (db < SILENCE_DB) {
            if (runStart === null) runStart = t;
          } else if (runStart !== null) {
            runs.push([runStart, t]);
            runStart = null;
          }
          sumSq = 0;
          wc = 0;
        }
      }
    });
    p.on("error", () => (clearTimeout(timer), resolve(empty)));
    p.on("close", () => {
      clearTimeout(timer);
      s.procs.delete(p);
      if (runStart !== null) runs.push([runStart, n / RATE]);
      let max = 0;
      for (const v of peaks) if (v > max) max = v;
      resolve({
        duration: s.info.duration,
        peaks: Array.from(peaks, (v) => (max ? Math.round((v / max) * 100) : 0)),
        silences: runs.filter(([a, b]) => b - a >= 0.5).map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]),
      });
    });
  });
}

// ---------------- scenes (keyframes only = fast) ----------------
function detectScenes(s) {
  return new Promise((resolve) => {
    if (!s.info.hasVideo) return resolve([]);
    const p = spawn(
      FFMPEG,
      ["-hide_banner", "-skip_frame", "nokey", "-i", s.file, "-an", "-sn", "-vf", "scale=160:-2,select='gt(scene,0.3)',showinfo", "-f", "null", "-"],
      { windowsHide: true }
    );
    s.procs.add(p);
    const timer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    const times = [];
    let tail = "";
    p.stderr.on("data", (d) => {
      const text = tail + d.toString();
      const lastNl = text.lastIndexOf("\n");
      tail = lastNl >= 0 ? text.slice(lastNl + 1) : text;
      for (const m of text.slice(0, lastNl + 1).matchAll(/pts_time:([\d.]+)/g)) times.push(Math.round(parseFloat(m[1]) * 100) / 100);
    });
    const done = () => (clearTimeout(timer), s.procs.delete(p), resolve([...new Set(times)].filter((t) => t > 0.5).sort((a, b) => a - b).slice(0, 100)));
    p.on("error", done);
    p.on("close", done);
  });
}

// ---------------- keyframes ----------------
async function keyframesAround(s, t) {
  if (!s.info.hasVideo) return { prev: t, next: t };
  const a = Math.max(0, t - 30);
  const out = await run(
    FFPROBE,
    ["-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey", "-show_entries", "frame=pts_time,pkt_pts_time", "-read_intervals", `${a.toFixed(3)}%${(t + 30).toFixed(3)}`, "-of", "json", s.file],
    { timeout: 25000 }
  );
  const times = (JSON.parse(out).frames || [])
    .map((f) => parseFloat(f.pts_time ?? f.pkt_pts_time))
    .filter(Number.isFinite)
    .sort((x, y) => x - y);
  const prev = [...times].reverse().find((x) => x <= t + 0.0005);
  const next = times.find((x) => x > t + 0.0005);
  return { prev: prev ?? (a === 0 ? 0 : null), next: next ?? null };
}

// ---------------- encoder selection (hardware if it really works) ----------------
const SW_ENC = { name: "libx264", args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21"] };
let encPromise;
const videoEncoder = () =>
  (encPromise ??= (async () => {
    if (HWACCEL === "off") return SW_ENC;
    const list = await run(FFMPEG, ["-hide_banner", "-encoders"]).catch(() => "");
    const cands = [
      ["h264_nvenc", ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "23", "-b:v", "0"]],
      ["h264_qsv", ["-c:v", "h264_qsv", "-global_quality", "23"]],
      ["h264_videotoolbox", ["-c:v", "h264_videotoolbox", "-q:v", "60"]],
      ["h264_amf", ["-c:v", "h264_amf", "-quality", "speed", "-qp_i", "23", "-qp_p", "23"]],
    ].filter(([n]) => list.includes(n) && (HWACCEL === "auto" || n.includes(HWACCEL)));
    for (const [name, args] of cands) {
      try {
        await run(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10:duration=0.3", "-pix_fmt", "yuv420p", ...args, "-f", "null", "-"], { timeout: 8000 });
        console.log(`[TRIM] hardware encoder in use: ${name}`);
        return { name, args };
      } catch {
        /* GPU not usable, try next */
      }
    }
    return SW_ENC;
  })());

// ---------------- trim planning + execution ----------------
const fmtT = (n) => n.toFixed(3);

function encodeArgs(info, outExt, o, enc, dur) {
  const a = [];
  const vf = [], af = [];
  const audioOut = AUDIO_OUT.has(outExt);
  if (info.hasVideo && !audioOut) {
    a.push("-map", "0:v:0");
    if (outExt === "webm") a.push("-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-cpu-used", "4", "-deadline", "good");
    else a.push(...enc.args, "-pix_fmt", "yuv420p");
    if (o.fadeIn > 0) vf.push(`fade=t=in:st=0:d=${o.fadeIn}`);
    if (o.fadeOut > 0) vf.push(`fade=t=out:st=${Math.max(0, dur - o.fadeOut).toFixed(3)}:d=${o.fadeOut}`);
    if (vf.length) a.push("-vf", vf.join(","));
  } else a.push("-vn");

  if (info.hasAudio && !o.mute) {
    a.push("-map", "0:a:0");
    a.push(...(outExt === "webm" ? ["-c:a", "libopus", "-b:a", "128k"] : AUDIO_ENC[outExt] || ["-c:a", "aac", "-b:a", "192k"]));
    if (o.normalize) af.push("loudnorm=I=-16:TP=-1.5:LRA=11");
    if (o.fadeIn > 0) af.push(`afade=t=in:st=0:d=${o.fadeIn}`);
    if (o.fadeOut > 0) af.push(`afade=t=out:st=${Math.max(0, dur - o.fadeOut).toFixed(3)}:d=${o.fadeOut}`);
    if (af.length) a.push("-af", af.join(","));
  } else a.push("-an");
  a.push("-sn", "-dn", "-map_metadata", "0");
  return a;
}

function copyArgs(info, outExt, o) {
  const a = [];
  if (info.hasVideo && !AUDIO_OUT.has(outExt)) a.push("-map", "0:v:0");
  if (info.hasAudio && !o.mute) a.push("-map", "0:a:0");
  a.push("-c", "copy", "-sn", "-dn", "-map_metadata", "0", "-avoid_negative_ts", "make_zero");
  return a;
}

function runFfmpeg(job, args, onTime) {
  return new Promise((resolve, reject) => {
    if (job.cancelled) return reject(new HttpError(499, "Cancelled"));
    const p = spawn(FFMPEG, ["-y", "-hide_banner", "-v", "error", "-progress", "pipe:1", "-nostats", ...args], { windowsHide: true });
    job.procs.add(p);
    let err = "";
    p.stdout.on("data", (d) => {
      const m = [...d.toString().matchAll(/out_time_(?:us|ms)=(\d+)/g)].pop();
      if (m) onTime(Number(m[1]) / 1e6);
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new HttpError(500, e.code === "ENOENT" ? "ffmpeg is not installed on the server" : e.message)));
    p.on("close", (code) => {
      job.procs.delete(p);
      code === 0 ? resolve() : reject(new HttpError(422, err.trim().split("\n").slice(-2).join(" ") || `ffmpeg exited ${code}`));
    });
  });
}

function parseOptions(body, s) {
  const num = (v, max) => Math.min(max, Math.max(0, Number(v) || 0));
  const o = {
    mode: ["auto", "fast", "precise"].includes(body.mode) ? body.mode : "auto",
    format: FORMATS.has(body.format) ? body.format : "same",
    merge: !!body.merge,
    mute: !!body.mute,
    normalize: !!body.normalize,
    fadeIn: num(body.fadeIn, 5),
    fadeOut: num(body.fadeOut, 5),
  };
  const raw = Array.isArray(body.clips) ? body.clips : [];
  if (!raw.length || raw.length > 50) throw new HttpError(400, "Add between 1 and 50 clips");
  o.clips = raw
    .map((c) => ({ start: Math.max(0, Number(c.start)), end: Math.min(s.info.duration, Number(c.end)) }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end - c.start >= 0.05);
  if (!o.clips.length) throw new HttpError(400, "Invalid time range");
  if (!s.info.hasVideo && VIDEO_OUT.has(o.format)) throw new HttpError(400, "This file has no video — choose an audio format");
  if (!s.info.hasAudio && AUDIO_OUT.has(o.format)) throw new HttpError(400, "This file has no audio track");
  if (o.mute && (!s.info.hasVideo || AUDIO_OUT.has(o.format))) o.mute = false;
  return o;
}

async function processJob(s, job, o) {
  await acquire();
  try {
    if (job.cancelled) return;
    const info = s.info;
    const same = sameContainer(info, s.ext);
    const outExt = o.format === "same" ? same.ext : o.format;
    const extracting = info.hasVideo && AUDIO_OUT.has(outExt);
    const filters = o.fadeIn > 0 || o.fadeOut > 0 || o.normalize;
    const mustEncode = o.mode === "precise" || filters || extracting || (o.format !== "same" && outExt !== same.ext) || same.foreign;
    const enc = await videoEncoder();

    // decide per clip: lossless copy or re-encode
    job.message = "Analysing cut points…";
    const plan = [];
    for (const c of o.clips) {
      if (mustEncode) plan.push({ copy: false, why: o.mode === "precise" ? "frame-accurate re-encode" : "re-encoded (format/effects)" });
      else if (o.mode === "fast" || !info.hasVideo) plan.push({ copy: true, why: "lossless copy" });
      else {
        const kf = await keyframesAround(s, c.start).catch(() => ({ prev: null }));
        const exact = c.start < 0.05 || (kf.prev != null && c.start - kf.prev <= 0.04);
        plan.push(exact ? { copy: true, why: "lossless copy (keyframe-exact)" } : { copy: false, why: "re-encoded for an exact start" });
      }
    }
    if (o.merge && plan.some((p) => !p.copy)) plan.forEach((p) => p.copy && ((p.copy = false), (p.why = "re-encoded to match merged clips")));

    const outDir = path.join(s.dir, `out-${job.id}`);
    await fs.mkdir(outDir, { recursive: true });
    const total = o.clips.reduce((a, c) => a + (c.end - c.start), 0);
    let doneDur = 0;
    const parts = [];

    for (let i = 0; i < o.clips.length; i++) {
      const c = o.clips[i];
      const dur = c.end - c.start;
      const part = path.join(outDir, o.merge ? `p${i}.${outExt}` : `clip${i + 1}.${outExt}`);
      const tail = outExt === "mp4" || outExt === "m4a" || outExt === "mov" ? ["-movflags", "+faststart"] : [];
      job.message = o.clips.length > 1 ? `Clip ${i + 1} of ${o.clips.length}…` : "Trimming…";
      const onTime = (t) => (job.progress = Math.min(97, Math.round(((doneDur + Math.min(t, dur)) / total) * 100)));

      const attempt = (copy) =>
        runFfmpeg(job, ["-ss", fmtT(c.start), "-i", s.file, "-t", fmtT(dur), ...(copy ? copyArgs(info, outExt, o) : encodeArgs(info, outExt, o, enc, dur)), ...tail, part], onTime);
      try {
        await attempt(plan[i].copy);
      } catch (e) {
        if (!plan[i].copy || e.status === 499 || o.merge) throw e;
        plan[i] = { copy: false, why: "copy not possible → re-encoded" }; // safe automatic fallback
        await attempt(false);
      }
      parts.push(part);
      doneDur += dur;
      job.notes.push(`${o.clips.length > 1 ? `Clip ${i + 1}` : "Clip"} · ${plan[i].why} · ${dur.toFixed(1)} s`);
    }

    const base = safeName(s.base);
    const results = [];
    if (o.merge && parts.length > 1) {
      job.message = "Merging clips…";
      const list = path.join(outDir, "list.txt");
      await fs.writeFile(list, parts.map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"));
      const merged = path.join(outDir, `merged.${outExt}`);
      const tail = outExt === "mp4" || outExt === "m4a" || outExt === "mov" ? ["-movflags", "+faststart"] : [];
      await runFfmpeg(job, ["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", ...tail, merged], () => {});
      results.push({ path: merged, name: `${base}-trimmed.${outExt}`, duration: total });
    } else if (parts.length === 1 || o.merge) {
      results.push({ path: parts[0], name: `${base}-trimmed.${outExt}`, duration: total });
    } else {
      parts.forEach((p, i) => results.push({ path: p, name: `${base}-clip${i + 1}.${outExt}`, duration: o.clips[i].end - o.clips[i].start }));
    }

    for (const r of results) {
      const st = await fs.stat(r.path).catch(() => null);
      if (!st || !st.size) throw new HttpError(422, "The output file came out empty — try Precise mode");
      r.size = st.size;
      r.ext = outExt;
      r.mime = MIME[outExt] || "application/octet-stream";
    }
    job.outputs = results;
    job.progress = 100;
    job.message = "Ready";
    job.status = "done";
    console.log(`[TRIM ${job.id}] done · ${results.length} file(s) · encoder ${enc.name}`);
  } catch (e) {
    if (!job.cancelled) {
      job.status = "error";
      job.message = e.message || "Trim failed";
      console.error(`[TRIM ${job.id}] FAILED:`, e.message);
    }
  } finally {
    release();
  }
}

// ---------------- upload ----------------
const storage = multer.diskStorage({
  destination: async (req, _file, cb) => {
    try {
      req.sdir = await fs.mkdtemp(path.join(os.tmpdir(), "trim-"));
      cb(null, req.sdir);
    } catch (e) {
      cb(e);
    }
  },
  filename: (_req, file, cb) => {
    const ext = (path.extname(file.originalname).slice(1) || "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) || "bin";
    cb(null, `input.${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname).slice(1).toLowerCase();
    if (EXTS.has(ext) || /^(video|audio)\//.test(file.mimetype)) return cb(null, true);
    cb(new HttpError(400, "Please choose a video or audio file"));
  },
});

const router = Router();

// POST /api/video-audio-trimmer/upload  (multipart "file") -> session + media info

router.post("/upload", (req, res) => {
  if (sessions.size >= MAX_SESSIONS) return res.status(429).json({ error: "The server is busy, please try again in a few minutes" });
  upload.single("file")(req, res, async (err) => {
    const fail = async (status, message) => {
      if (req.sdir) await fs.rm(req.sdir, { recursive: true, force: true }).catch(() => {});
      res.status(status).json({ error: message });
    };
    if (err) return fail(err.code === "LIMIT_FILE_SIZE" ? 413 : err.status || 400, err.code === "LIMIT_FILE_SIZE" ? `File too large (max ${MAX_MB} MB)` : err.message);
    if (!req.file) return fail(400, "No file uploaded");
    try {
      const info = await probe(req.file.path);
      const id = crypto.randomUUID();
      const ext = path.extname(req.file.path).slice(1);
      const s = {
        id, dir: req.sdir, file: req.file.path, ext, info,
        name: req.file.originalname, base: path.parse(req.file.originalname).name, size: req.file.size,
        jobs: new Map(), procs: new Set(), scenes: null, expires: 0,
      };
      touch(s);
      sessions.set(id, s);
      s.analysis = analyzeAudio(s).catch(() => ({ peaks: [], silences: [], duration: info.duration }));
      res.status(201).json({ id, name: s.name, size: s.size, ...info, sameExt: sameContainer(info, ext).ext });
    } catch (e) {
      fail(e.status || 500, e.message);
    }
  });
});

// GET /:id/analysis -> { peaks[0..100], silences[[s,e]], duration }
router.get("/:id/analysis", wrap(async (req, res) => {
  const s = getSession(req.params.id);
  const result = await Promise.race([s.analysis, sleep(120000).then(() => ({ peaks: [], silences: [], duration: s.info.duration }))]);
  res.json(result);
}));

// GET /:id/scenes -> { scenes:[t…] }
router.get("/:id/scenes", wrap(async (req, res) => {
  const s = getSession(req.params.id);
  s.scenes ??= detectScenes(s);
  res.json({ scenes: await s.scenes });
}));

// GET /:id/keyframes?t=12.4 -> { prev, next, exact }
router.get("/:id/keyframes", wrap(async (req, res) => {
  const s = getSession(req.params.id);
  const t = Number(req.query.t);
  if (!Number.isFinite(t) || t < 0) throw new HttpError(400, "Invalid time");
  const kf = await keyframesAround(s, t);
  res.json({ ...kf, exact: t < 0.05 || (kf.prev != null && t - kf.prev <= 0.04) });
}));

// POST /:id/trim  { clips:[{start,end}], mode, format, merge, mute, normalize, fadeIn, fadeOut } -> 202 { jobId }
router.post("/:id/trim", wrap(async (req, res) => {
  const s = getSession(req.params.id);
  const o = parseOptions(req.body || {}, s);
  const job = {
    id: crypto.randomUUID(), status: "processing", progress: 0, message: "Queued", notes: [], outputs: [],
    procs: new Set(), cancelled: false, startedAt: Date.now(),
  };
  s.jobs.set(job.id, job);
  jobIndex.set(job.id, s.id);
  processJob(s, job, o);
  res.status(202).json({ jobId: job.id });
}));

function getJob(jobId) {
  const sid = UUID.test(jobId) ? jobIndex.get(jobId) : null;
  const s = sid && sessions.get(sid);
  const job = s?.jobs.get(jobId);
  if (!job) throw new HttpError(404, "Job not found or expired");
  touch(s);
  return job;
}

// GET /job/:jobId -> status
router.get("/job/:jobId", wrap(async (req, res) => {
  const j = getJob(req.params.jobId);
  const elapsed = (Date.now() - j.startedAt) / 1000;
  res.set("Cache-Control", "no-store").json({
    status: j.status, progress: j.progress, message: j.message, notes: j.notes,
    etaSec: j.progress > 5 && j.status === "processing" ? Math.round((elapsed / j.progress) * (100 - j.progress)) : null,
    outputs: j.outputs.map((o) => ({ name: o.name, size: o.size, ext: o.ext, mime: o.mime, duration: o.duration })),
  });
}));

function sendOutput(req, res, disposition) {
  const j = getJob(req.params.jobId);
  const o = j.status === "done" ? j.outputs[Number(req.params.n)] : null;
  if (!o) throw new HttpError(404, "Result not ready or expired");
  const ascii = o.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  res.sendFile(o.path, {
    headers: {
      "Content-Type": o.mime,
      "Cache-Control": "no-store",
      "Content-Disposition": disposition === "inline" ? "inline" : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(o.name)}`,
    },
  }, (e) => e && !res.headersSent && res.status(404).json({ error: "File missing" }));
}
router.get("/job/:jobId/:n/preview", wrap(async (req, res) => sendOutput(req, res, "inline")));
router.get("/job/:jobId/:n/download", wrap(async (req, res) => sendOutput(req, res, "attachment")));

// POST /:id/cleanup  (also sent via sendBeacon when the tab closes)
router.post("/:id/cleanup", wrap(async (req, res) => {
  if (UUID.test(req.params.id)) await destroySession(req.params.id);
  res.json({ ok: true });
}));

export { shutdown as shutdownVideoAudioTrimmer };
export default router;