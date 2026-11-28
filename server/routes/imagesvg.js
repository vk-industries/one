import { Router } from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { JobStore, mountJobRoutes } from "../src/lib/jobs.js";
import { createUpload, adopt, safeExt } from "../src/lib/uploads.js";
import { lightQueue } from "../src/lib/queues.js";
import { pythonBin, script } from "../src/lib/python.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";

const router = Router();
const store = new JobStore({ name: "svg" });
const upload = createUpload({ maxMb: 25, accept: { mimes: [/^image\/(png|jpe?g|webp|bmp|gif)$/], exts: [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"] } });

function runTracer(input, output, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const p = spawn(pythonBin(), [script("imagesvg.py"), input, output], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new HttpError(504, "Conversion took too long and was stopped.")); }, timeoutMs);
    p.stderr.on("data", (d) => (err = (err + d).slice(-800)));
    p.on("error", (e) => { clearTimeout(t); reject(new HttpError(503, e.code === "ENOENT" ? "Python is not installed on this server." : e.message)); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) return resolve();
      reject(new HttpError(422, /No module named/.test(err) ? "The vector engine is not installed on this server." : "Could not convert this image."));
    });
  });
}

router.post("/", upload.single("image"), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please choose an image.");
  const job = store.create();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "svg-"));
  job.workDir = workDir;
  const input = await adopt(req.file, path.join(workDir, `input${safeExt(req.file.originalname, ".png")}`));
  const output = path.join(workDir, "output.svg");
  res.status(202).json({ jobId: job.id });

  lightQueue.run(async () => {
    store.patch(job.id, { status: "processing", message: "Tracing shapes…", progress: 25 });
    await runTracer(input, output);
    const stat = await fs.stat(output).catch(() => null);
    if (!stat?.size) throw new Error("The SVG was empty.");
    await fs.rm(input, { force: true });
    store.done(job.id, { file: output, name: "output.svg", workDir, mime: "image/svg+xml" });
  }, { onPosition: (n) => store.patch(job.id, { message: `${n} ahead of you…`, progress: 5 }) }).catch((e) => store.fail(job.id, e, workDir));
}));

mountJobRoutes(router, store, { preview: true });
export default router;
