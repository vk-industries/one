// Merge video / audio / PDF / DOCX (services/merger.py does the format work).
import { Router } from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { JobStore, mountJobRoutes } from "../src/lib/jobs.js";
import { createUpload, adopt, discard, safeExt } from "../src/lib/uploads.js";
import { mediaQueue } from "../src/lib/queues.js";
import { pythonBin, script } from "../src/lib/python.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";

const router = Router();
const store = new JobStore({ name: "merger", ttlMs: 20 * 60_000 });
const EXTS = [".mp4", ".webm", ".mkv", ".mov", ".avi", ".mp3", ".wav", ".aac", ".ogg", ".flac", ".m4a", ".pdf", ".docx", ".doc"];
const upload = createUpload({ maxFiles: 30, accept: { mimes: [/^video\//, /^audio\//, /^application\/pdf$/, /officedocument\.wordprocessingml/], exts: EXTS } });

function runPython(args, { onLine, timeoutMs = 20 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(pythonBin(), [script("merger.py"), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", buf = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new HttpError(504, "Merging took too long and was stopped.")); }, timeoutMs);
    p.stdout.on("data", (d) => {
      out += d;
      if (onLine) { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } }
    });
    p.stderr.on("data", (d) => (err = (err + d).slice(-1500)));
    p.on("error", (e) => { clearTimeout(t); reject(new HttpError(503, e.code === "ENOENT" ? "Python is not installed on this server." : e.message)); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) return resolve(out);
      reject(new HttpError(422, /No module named 'docx'|pip install python-docx/.test(err) ? "Merging Word files is not available on this server." : (err.trim().split("\n").pop() || "These files could not be merged.").slice(0, 200)));
    });
  });
}

router.post("/probe", upload.array("files", 30), asyncHandler(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, "Please choose files to merge.");
  try {
    // probe works on extensions, so give the random-named uploads their real extension via symlinks in a scratch dir
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "probe-"));
    try {
      const paths = [];
      for (const [i, f] of req.files.entries()) {
        const p = path.join(dir, `${i}${safeExt(f.originalname, ".bin")}`);
        await fs.symlink(f.path, p);
        paths.push(p);
      }
      const out = await runPython(["probe", ...paths], { timeoutMs: 60_000 });
      let data; try { data = JSON.parse(out); } catch { data = { raw: out }; }
      res.json(data);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  } finally {
    await discard(req.files); // probing never keeps the files
  }
}));

router.post("/merge", upload.array("files", 30), asyncHandler(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, "Please choose files to merge.");
  let order = [];
  try { order = JSON.parse(req.body.order || "[]"); } catch { throw new HttpError(400, "Invalid file order."); }
  const mode = ["auto", "copy", "reencode"].includes(req.body.mode) ? req.body.mode : "auto";
  const ordered = Array.isArray(order) && order.length ? order.map((i) => req.files[i]).filter(Boolean) : req.files;
  if (!ordered.length) throw new HttpError(400, "Nothing to merge.");

  const job = store.create();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "merge-"));
  job.workDir = workDir;
  const paths = [];
  for (const [i, f] of ordered.entries()) paths.push(await adopt(f, path.join(workDir, `${String(i).padStart(2, "0")}${safeExt(f.originalname, ".bin")}`)));
  res.status(202).json({ jobId: job.id });

  mediaQueue.run(async () => {
    store.patch(job.id, { status: "processing", message: "Analyzing…", progress: 8 });
    await runPython(["merge", ...paths, "--output", path.join(workDir, "output"), "--mode", mode], {
      onLine: (line) => { const m = line.match(/^PROGRESS\s+(\d+)\s+(.*)$/); if (m) store.patch(job.id, { progress: Number(m[1]), message: m[2] }); },
    });
    const outFile = (await fs.readdir(workDir)).find((f) => f.startsWith("output.") && !f.includes("tmp"));
    if (!outFile) throw new Error("Merge produced no output.");
    await Promise.all(paths.map((p) => fs.rm(p, { force: true })));
    store.done(job.id, { file: path.join(workDir, outFile), name: `vk-industries-merger${path.extname(outFile)}`, workDir });
  }, { onPosition: (n) => store.patch(job.id, { message: `${n} ahead of you…`, progress: 3 }) }).catch((e) => store.fail(job.id, e, workDir));
}));

mountJobRoutes(router, store);
export default router;
