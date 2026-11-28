// Video filters/ratio/text/music, photo collage, audio fades. All via ffmpeg with live progress.
import { Router } from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JobStore, mountJobRoutes } from "../src/lib/jobs.js";
import { createUpload, adopt, safeExt } from "../src/lib/uploads.js";
import { mediaQueue } from "../src/lib/queues.js";
import { runFfmpeg, probe } from "../src/lib/ffmpeg.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";

const router = Router();
const store = new JobStore({ name: "studio" });
const accept = { video: { mimes: [/^video\//], exts: [".mkv", ".mov"] }, audio: { mimes: [/^audio\//, /^video\/(mp4|webm)$/], exts: [".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus"] }, image: { mimes: [/^image\//], exts: [] } };

const videoUpload = createUpload({ maxFiles: 2, accept: { mimes: [...accept.video.mimes, ...accept.audio.mimes], exts: [...accept.video.exts, ...accept.audio.exts] } });
const collageUpload = createUpload({ maxMb: 25, maxFiles: 9, accept: accept.image });
const audioUpload = createUpload({ maxMb: 100, accept: accept.audio });

const HEX = /^#?([0-9a-f]{6})$/i;
// Values end up inside an ffmpeg filter string → only ever pass validated tokens, never raw user text.
const hex = (v, d) => `0x${(HEX.exec(String(v || "").trim())?.[1] || d).toLowerCase()}`;
const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// drawtext syntax: escape \ ' : % and strip control characters
const drawtextEscape = (s) => String(s).replace(/[\u0000-\u001f]/g, " ").replace(/[\\':%]/g, (c) => `\\${c}`).slice(0, 140);
const FONT = process.env.FONT_FILE ? `fontfile='${process.env.FONT_FILE.replace(/'/g, "")}':` : "";

const RATIOS = { "1:1": "crop='min(iw,ih)':'min(iw,ih)',scale=1080:1080", "9:16": "crop='ih*9/16':ih,scale=1080:1920", "16:9": "crop=iw:'iw*9/16',scale=1920:1080", "4:5": "crop='ih*4/5':ih,scale=1080:1350" };
const FILTERS = {
  grayscale: "hue=s=0", sepia: "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131:0",
  vintage: "curves=vintage", warm: "colorbalance=rs=.3:gs=.1:bs=-.2", cool: "colorbalance=rs=-.2:gs=.1:bs=.3",
  blur: "gblur=sigma=8", sharpen: "unsharp=5:5:1.0:5:5:0.0", vignette: "vignette=PI/4",
};

async function startJob(req, res, { prefix, label, run, outName }) {
  const job = store.create();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  job.workDir = workDir;
  const ctx = { job, workDir, set: (p) => store.patch(job.id, p) };
  return { job, workDir, ctx, respond: () => res.status(202).json({ jobId: job.id }), finish: (task) => {
    mediaQueue.run(async () => {
      store.patch(job.id, { status: "processing", message: label, progress: 5 });
      const file = await task(ctx);
      const stat = await fs.stat(file);
      if (!stat.size) throw new Error("The result was empty.");
      store.done(job.id, { file, name: outName, workDir });
    }, { onPosition: (n) => store.patch(job.id, { message: `${n} ahead of you…`, progress: 2 }) }).catch((e) => store.fail(job.id, e, workDir));
  } };
}

router.post("/video", videoUpload.fields([{ name: "video", maxCount: 1 }, { name: "music", maxCount: 1 }]), asyncHandler(async (req, res) => {
  const video = req.files?.video?.[0];
  if (!video) throw new HttpError(400, "Please choose a video.");
  const music = req.files?.music?.[0];
  const { job, workDir, finish, respond } = await startJob(req, res, { prefix: "cs", label: "Rendering video…", outName: "studio-video.mp4" });
  const vPath = await adopt(video, path.join(workDir, `input${safeExt(video.originalname, ".mp4")}`));
  const mPath = music ? await adopt(music, path.join(workDir, `music${safeExt(music.originalname, ".mp3")}`)) : null;
  const out = path.join(workDir, "output.mp4");
  const { filter, ratio, text, textColor, textSize, musicVolume } = req.body;
  respond();

  finish(async () => {
    const info = await probe(vPath);
    if (!info.hasVideo) throw new HttpError(422, "That file has no video track.");
    const vf = [];
    if (RATIOS[ratio]) vf.push(RATIOS[ratio]);
    if (FILTERS[filter]) vf.push(FILTERS[filter]);
    if (text && String(text).trim()) {
      vf.push(`drawtext=${FONT}text='${drawtextEscape(text)}':fontsize=${num(textSize, 48, 12, 200)}:fontcolor=${hex(textColor, "ffffff")}:x=(w-text_w)/2:y=h-th-80:box=1:boxcolor=black@0.5:boxborderw=10`);
    }
    vf.push("scale=trunc(iw/2)*2:trunc(ih/2)*2", "format=yuv420p");
    const args = ["-i", vPath];
    if (mPath) {
      const vol = num(musicVolume, 0.3, 0, 2);
      args.push("-i", mPath, "-filter_complex", info.hasAudio
        ? `[0:a]volume=1.0[a0];[1:a]volume=${vol}[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=0[aout]`
        : `[1:a]volume=${vol},atrim=0:${info.duration || 3600}[aout]`, "-map", "0:v:0", "-map", "[aout]");
    } else args.push("-map", "0:v:0", "-map", "0:a:0?");
    args.push("-vf", vf.join(","), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-shortest", out);
    await runFfmpeg(args, { durationSec: info.duration, onProgress: (f) => store.patch(job.id, { progress: 5 + f * 92, message: `Rendering video… ${Math.round(f * 100)}%` }) });
    await fs.rm(vPath, { force: true });
    return out;
  });
}));

router.post("/collage", collageUpload.array("images", 9), asyncHandler(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, "Please choose at least one image.");
  const { job, workDir, finish, respond } = await startJob(req, res, { prefix: "collage", label: "Building collage…", outName: "collage.jpg" });
  const paths = [];
  for (let i = 0; i < req.files.length; i++) paths.push(await adopt(req.files[i], path.join(workDir, `img${i}${safeExt(req.files[i].originalname, ".jpg")}`)));
  const cols = Math.max(1, Math.min(5, parseInt(req.body.columns, 10) || 2));
  const gap = num(req.body.gap, 10, 0, 80);
  const bg = hex(req.body.bgColor, "000000");
  const out = path.join(workDir, "output.jpg");
  respond();

  finish(async () => {
    const n = paths.length, W = 400, H = 300;
    const scale = paths.map((_, i) => `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${bg},setsar=1[v${i}]`);
    const layout = paths.map((_, i) => `${(i % cols) * (W + gap)}_${Math.floor(i / cols) * (H + gap)}`).join("|");
    const filter = n === 1 ? `${scale[0]};[v0]null[out]` : `${scale.join(";")};${paths.map((_, i) => `[v${i}]`).join("")}xstack=inputs=${n}:layout=${layout}:fill=${bg}[out]`;
    await runFfmpeg([...paths.flatMap((p) => ["-i", p]), "-filter_complex", filter, "-map", "[out]", "-frames:v", "1", "-q:v", "2", out]);
    await Promise.all(paths.map((p) => fs.rm(p, { force: true })));
    return out;
  });
}));

router.post("/audio", audioUpload.single("audio"), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please choose an audio file.");
  const { job, workDir, finish, respond } = await startJob(req, res, { prefix: "audio", label: "Processing audio…", outName: "studio-audio.mp3" });
  const inPath = await adopt(req.file, path.join(workDir, `input${safeExt(req.file.originalname, ".mp3")}`));
  const out = path.join(workDir, "output.mp3");
  const fadeIn = num(req.body.fadeIn, 0, 0, 60), fadeOut = num(req.body.fadeOut, 0, 0, 60);
  respond();

  finish(async () => {
    const info = await probe(inPath);
    const filters = [];
    if (fadeIn > 0) filters.push(`afade=t=in:st=0:d=${fadeIn}`);
    if (fadeOut > 0) filters.push(`afade=t=out:st=${Math.max(0, info.duration - fadeOut).toFixed(2)}:d=${Math.min(fadeOut, info.duration || fadeOut)}`);
    await runFfmpeg(["-i", inPath, "-vn", ...(filters.length ? ["-af", filters.join(",")] : []), "-c:a", "libmp3lame", "-b:a", "192k", out], { durationSec: info.duration, onProgress: (f) => store.patch(job.id, { progress: 5 + f * 92 }) });
    await fs.rm(inPath, { force: true });
    return out;
  });
}));

mountJobRoutes(router, store);
export default router;
