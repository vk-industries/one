import { Router } from "express";
import multer from "multer";
import sharp from "sharp";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";

// ---------------------------------------------------------------------------
// Fallback extractor. The browser extracts palettes locally (instant, no upload);
// this route is used only for files the browser cannot decode (HEIC, MKV, AVI…).
// No paid API: colour names are generated in the browser.
//   FFMPEG_LOCATION  folder that contains ffmpeg + ffprobe (optional if on PATH)
// ---------------------------------------------------------------------------
const FF_DIR = process.env.FFMPEG_LOCATION || "";
const bin = (n) => (FF_DIR ? path.join(FF_DIR, n) : n);
const MAX_MB = Number(process.env.CP_MAX_MB || 50);
const FRAMES = 10;
const FW = 96;
const FH = 54;

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    if (/^(image|video)\//.test(file.mimetype)) return cb(null, true);
    cb(Object.assign(new Error("Upload an image or a video"), { status: 400 }));
  },
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------- colour math ----------------
const LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const lab = (r, g, b) => {
  const R = LIN[Math.round(r)], G = LIN[Math.round(g)], B = LIN[Math.round(b)];
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const fy = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const fz = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hex2 = (v) => Math.round(v).toString(16).padStart(2, "0");

// 5-bit histogram + Lab-distance clustering: fast, perceptually distinct palette
function makeHist() {
  const c = new Uint32Array(32768);
  const sr = new Float64Array(32768);
  const sg = new Float64Array(32768);
  const sb = new Float64Array(32768);
  let total = 0;
  return {
    add(d) {
      for (let i = 0; i + 3 < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        c[k]++; sr[k] += r; sg[k] += g; sb[k] += b; total++;
      }
    },
    palette(n) {
      if (!total) return [];
      const bins = [];
      for (let k = 0; k < 32768; k++) {
        if (c[k]) bins.push({ k, n: c[k], lab: lab(sr[k] / c[k], sg[k] / c[k], sb[k] / c[k]) });
      }
      bins.sort((a, b) => b.n - a.n);
      const th = n > 16 ? 9 : 14;
      const picks = [];
      for (const b of bins) {
        if (picks.length >= n || (picks.length && b.n < total * 0.0001)) break;
        if (picks.every((p) => dE(p.lab, b.lab) >= th)) picks.push({ lab: b.lab, w: 0, r: 0, g: 0, b: 0 });
      }
      for (const b of bins) {
        let best = picks[0], bd = Infinity;
        for (const p of picks) {
          const d = dE(p.lab, b.lab);
          if (d < bd) (bd = d), (best = p);
        }
        best.w += b.n; best.r += sr[b.k]; best.g += sg[b.k]; best.b += sb[b.k];
      }
      return picks
        .filter((p) => p.w)
        .map((p) => {
          const r = p.r / p.w, g = p.g / p.w, b = p.b / p.w;
          return {
            hex: `#${hex2(r)}${hex2(g)}${hex2(b)}`,
            rgb: { r: Math.round(r), g: Math.round(g), b: Math.round(b) },
            percentage: Math.round((p.w / total) * 1000) / 10,
          };
        })
        .sort((a, b) => b.percentage - a.percentage);
    },
  };
}

// ---------------- image ----------------
async function imageHist(buffer) {
  const { data } = await sharp(buffer, { failOn: "none" })
    .rotate()
    .resize(160, 160, { fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const h = makeHist();
  h.add(data);
  return h;
}

// ---------------- video (parallel fast-seek, raw frames from stdout, no PNG files) ----------------
function run(cmd, args, { timeout = 20000, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = [];
    const timer = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.stdout.on("data", (d) => out.push(d));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(new HttpError(500, e.code === "ENOENT" ? "ffmpeg is not installed on the server" : e.message));
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      code === 0 ? resolve(binary ? buf : buf.toString()) : reject(new HttpError(422, "Could not read this video"));
    });
  });
}

async function videoHist(buffer, ext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cp-"));
  try {
    const file = path.join(dir, `in.${ext.replace(/[^a-z0-9]/gi, "") || "mp4"}`);
    await fs.writeFile(file, buffer);

    let dur = 0;
    try {
      dur = parseFloat(
        await run(bin("ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { timeout: 8000 })
      );
    } catch {
      /* fall back to first frame only */
    }
    const times = dur > 0.5 ? Array.from({ length: FRAMES }, (_, i) => ((i + 0.5) / FRAMES) * dur) : [0];

    const frames = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < times.length) {
          const t = times[next++];
          try {
            const raw = await run(
              bin("ffmpeg"),
              ["-v", "error", "-ss", t.toFixed(2), "-i", file, "-frames:v", "1", "-vf", `scale=${FW}:${FH}`, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
              { binary: true }
            );
            if (raw.length >= FW * FH * 4) frames.push(raw);
          } catch (e) {
            if (e.status === 500) throw e; // ffmpeg missing
          }
        }
      })
    );
    if (!frames.length) throw new HttpError(422, "Could not read frames from this video");
    const h = makeHist();
    frames.forEach((f) => h.add(f));
    return h;
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------- route ----------------
// POST /api/colorpicker/extract?count=12   multipart "file"
router.post("/extract", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) throw new HttpError(400, "No file uploaded");
    const count = Math.min(32, Math.max(3, Number(req.query.count) || 12));
    const isVideo = req.file.mimetype.startsWith("video/");
    const ext = (req.file.originalname.split(".").pop() || "mp4").toLowerCase();

    let hist;
    try {
      hist = isVideo ? await videoHist(req.file.buffer, ext) : await imageHist(req.file.buffer);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(422, "This file could not be decoded");
    }
    const colors = hist.palette(count);
    if (!colors.length) throw new HttpError(422, "No visible colours found");
    res.json({ colors, count: colors.length, source: isVideo ? "video" : "image" });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error("[COLORPICKER]", err.message);
    res.status(status).json({ error: err.message || "Extraction failed" });
  }
});

export default router;