// Image background remover — rembg in a persistent, pre-loaded Python worker (see src/lib/pyworker.js).
import { Router } from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
import { JobStore, mountJobRoutes } from "../src/lib/jobs.js";
import { createUpload, adopt, safeExt } from "../src/lib/uploads.js";
import { mlQueue } from "../src/lib/queues.js";
import { PyWorker } from "../src/lib/pyworker.js";
import { script } from "../src/lib/python.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";
import { logger } from "../src/lib/logger.js";

const log = logger("img-bg");
const router = Router();
const store = new JobStore({ name: "img-bg" });
const upload = createUpload({ maxMb: config.rembg.maxMb, accept: { mimes: [/^image\/(png|jpe?g|webp|bmp)$/], exts: [".png", ".jpg", ".jpeg", ".webp", ".bmp"] } });

const worker = new PyWorker({
  name: "rembg",
  script: script("rembg_worker.py"),
  env: { REMBG_MODEL: config.rembg.model, REMBG_MAX_DIM: String(config.rembg.maxDim) },
});
export const imageBgStatus = () => ({ ...worker.state, model: config.rembg.model });
export const preloadImageBgRemover = () => worker.start().catch((e) => log.warn("AI engine not available yet", { reason: e.message }));
export const shutdownImageBgRemover = () => worker.stop();

// Rolling average of inference time → a believable live progress bar even though inference is one step.
let avgMs = 4000;

router.post("/", upload.single("image"), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please choose an image.");
  const job = store.create();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "img-"));
  job.workDir = workDir;
  const input = await adopt(req.file, path.join(workDir, `input${safeExt(req.file.originalname, ".png")}`));
  const output = path.join(workDir, "output.png");
  const outName = `${path.parse(req.file.originalname || "image").name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "image"}-no-bg.png`;
  res.status(202).json({ jobId: job.id });

  (async () => {
    store.patch(job.id, { message: "Waiting for a free slot…", progress: 5 });
    await mlQueue.run(async () => {
      store.patch(job.id, { status: "processing", message: "Removing background…", progress: 20 });
      const t0 = Date.now();
      const ticker = setInterval(() => store.patch(job.id, { progress: Math.min(92, 20 + ((Date.now() - t0) / avgMs) * 70) }), 300);
      try {
        await worker.request({ input, output }, config.rembg.timeoutMs);
      } finally {
        clearInterval(ticker);
      }
      avgMs = Math.round(avgMs * 0.7 + (Date.now() - t0) * 0.3);
    }, { onPosition: (n) => store.patch(job.id, { message: n === 1 ? "You're next…" : `${n - 1} ahead of you…`, progress: 5 }) });

    const stat = await fs.stat(output).catch(() => null);
    if (!stat?.size) throw new Error("The result was empty.");
    await fs.rm(input, { force: true }); // the original is no longer needed → keep nothing we don't have to
    store.done(job.id, { file: output, name: outName, workDir, mime: "image/png" });
    log.info("done", { kb: Math.round(stat.size / 1024), ms: Date.now() - (job.createdAt || 0) });
  })().catch((err) => store.fail(job.id, err, workDir));
}));

mountJobRoutes(router, store, { preview: true });
export default router;
