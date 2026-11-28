// Compress / convert images (sharp), video and audio (ffmpeg). Tuned for speed: x264 "veryfast",
// faststart, live progress from ffmpeg itself.
import { Router } from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { config } from "../src/config.js";
import { JobStore, mountJobRoutes } from "../src/lib/jobs.js";
import { createUpload, adopt, safeExt } from "../src/lib/uploads.js";
import { mediaQueue, lightQueue } from "../src/lib/queues.js";
import { runFfmpeg, probe } from "../src/lib/ffmpeg.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";

const router = Router();
const store = new JobStore({ name: "optimizer" });
const upload = createUpload({ accept: { mimes: [/^image\//, /^video\//, /^audio\//], exts: [".heic", ".mkv", ".mov", ".flac", ".m4a", ".aac", ".opus"] } });

sharp.cache(false); // don't keep user pixels cached in RAM
sharp.concurrency(Math.max(1, Math.min(2, os.cpus().length)));

const clampQ = (v, d = 80) => Math.max(1, Math.min(100, Number.isFinite(v) ? v : d));
const IMG_FORMATS = new Set(["jpeg", "png", "webp", "avif"]);

function encoder(pipeline, format, q) {
  if (format === "webp") return pipeline.webp({ quality: q, effort: 4 });
  if (format === "avif") return pipeline.avif({ quality: q, effort: 2 }); // effort 2: ~4x faster than default, similar size
  if (format === "png") return pipeline.png({ compressionLevel: 9, palette: q < 90, quality: q, effort: 4 });
  return pipeline.jpeg({ quality: q, mozjpeg: true });
}

async function optimizeImage(input, output, { quality, format, targetSize }) {
  const base = () => sharp(input, { failOn: "none", limitInputPixels: 120e6 }).rotate(); // honour EXIF orientation
  let q = quality;
  let buf = await encoder(base(), format, q).toBuffer();
  if (targetSize && buf.length > targetSize && format !== "png") {
    // binary-search the highest quality that fits the requested size
    let lo = 1, hi = q - 1, best = null;
    for (let i = 0; i < 7 && lo <= hi; i++) {
      const mid = (lo + hi) >> 1;
      const probeBuf = await encoder(base(), format, mid).toBuffer();
      if (probeBuf.length <= targetSize) { best = { buf: probeBuf, q: mid }; lo = mid + 1; } else hi = mid - 1;
    }
    if (best) { buf = best.buf; q = best.q; } else buf = await encoder(base(), format, 1).toBuffer();
  }
  await fs.writeFile(output, buf);
  return { size: buf.length };
}

async function optimizeVideo(input, output, { quality, format }, onProgress) {
  const info = await probe(input).catch(() => ({ duration: 0, hasAudio: true }));
  const crf = Math.round(36 - ((quality - 1) * 18) / 99); // quality 100 → crf 18 (near transparent), 1 → crf 36 (tiny)
  const vf = "scale=trunc(iw/2)*2:trunc(ih/2)*2"; // x264/vp9 need even dimensions
  const args = ["-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf];
  if (format === "webm") args.push("-c:v", "libvpx-vp9", "-crf", String(crf + 4), "-b:v", "0", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-c:a", "libopus", "-b:a", "96k");
  else args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", ...(format === "mp4" ? ["-movflags", "+faststart"] : []));
  args.push(output);
  await runFfmpeg(args, { durationSec: info.duration, onProgress });
}

async function optimizeAudio(input, output, { quality, format }) {
  const codec = format === "wav" ? ["-c:a", "pcm_s16le"] : format === "ogg" ? ["-c:a", "libvorbis", "-q:a", String(Math.round(quality / 12))] : ["-c:a", "libmp3lame", "-b:a", `${Math.max(64, Math.round(quality * 2.4))}k`];
  await runFfmpeg(["-i", input, "-vn", ...codec, output]);
}

router.post("/", upload.single("file"), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please choose a file.");
  const kind = req.file.mimetype.split("/")[0];
  const ext = safeExt(req.file.originalname);
  const isImage = kind === "image" || [".heic"].includes(ext);
  const isVideo = kind === "video" || [".mkv", ".mov"].includes(ext);
  const isAudio = kind === "audio" || [".flac", ".m4a", ".aac", ".opus"].includes(ext);
  if (!isImage && !isVideo && !isAudio) throw new HttpError(415, "Only images, video and audio are supported.");

  const quality = clampQ(parseInt(req.body.quality, 10));
  const requested = String(req.body.targetFormat || "").toLowerCase();
  const targetSize = Number(req.body.targetSize) > 0 ? Number(req.body.targetSize) : 0;
  const format = isImage ? (IMG_FORMATS.has(requested) ? requested : "jpeg")
    : isVideo ? (["mp4", "webm", "mkv"].includes(requested) ? requested : "mp4")
    : (["mp3", "wav", "ogg"].includes(requested) ? requested : "mp3");

  const job = store.create();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "opt-"));
  job.workDir = workDir;
  const input = await adopt(req.file, path.join(workDir, `input${ext || ".bin"}`));
  const outExt = format === "jpeg" ? "jpg" : format;
  const output = path.join(workDir, `output.${outExt}`);
  const baseName = path.parse(req.file.originalname || "file").name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "file";
  const inSize = req.file.size;
  res.status(202).json({ jobId: job.id });

  const queue = isImage ? lightQueue : mediaQueue;
  queue.run(async () => {
    store.patch(job.id, { status: "processing", message: isImage ? "Optimizing image…" : isVideo ? "Encoding video…" : "Encoding audio…", progress: 10 });
    if (isImage) await optimizeImage(input, output, { quality, format, targetSize });
    else if (isVideo) await optimizeVideo(input, output, { quality, format }, (f) => store.patch(job.id, { progress: 10 + f * 85, message: `Encoding video… ${Math.round(f * 100)}%` }));
    else await optimizeAudio(input, output, { quality, format });
    const stat = await fs.stat(output);
    if (!stat.size) throw new Error("The result was empty.");
    await fs.rm(input, { force: true });
    store.done(job.id, { file: output, name: `${baseName}-optimized.${outExt}`, workDir, extra: { inBytes: inSize, outBytes: stat.size } });
  }, { onPosition: (n) => store.patch(job.id, { message: `${n} ahead of you…`, progress: 3 }) }).catch((e) => store.fail(job.id, e, workDir));
}));

mountJobRoutes(router, store, { expose: (j) => (j.status === "done" ? { inBytes: j.inBytes, outBytes: j.outBytes } : {}) });
export default router;
