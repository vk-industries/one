import { Router } from "express";
import { analyze, startJob, getJob, cleanupJob } from "../services/videolinkdownload.js";

export { shutdown as shutdownVideoLinkDownload } from "../services/videolinkdownload.js";

const router = Router();
const UUID = /^[0-9a-f-]{36}$/i;

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    const status = err.status || 500;
    if (status >= 500) console.error("[VLD]", err.message);
    res.status(status).json({ error: err.message || "Server error" });
  });

// Attach job to request for every /:jobId route
router.param("jobId", (req, res, next, id) => {
  const job = UUID.test(id) ? getJob(id) : null;
  if (!job) return res.status(404).json({ error: "Job not found or expired" });
  req.job = job;
  next();
});

// POST /api/video-link-download/info   { url }
// -> { url, title, thumbnail, duration, uploader, site, formats:[{id,label,size}] }
router.post(
  "/info",
  wrap(async (req, res) => {
    res.json(await analyze(req.body?.url));
  })
);

// POST /api/video-link-download   { url, quality, format }  -> 202 { jobId }
router.post(
  "/",
  wrap(async (req, res) => {
    const { url, quality, format } = req.body || {};
    const jobId = startJob(url, quality, format);
    res.status(202).json({ jobId });
  })
);

// GET /:jobId  — poll
router.get("/:jobId", (req, res) => {
  const { status, progress, message, name, size, ext } = req.job;
  res.set("Cache-Control", "no-store").json({ status, progress, message, name, size, ext });
});

function sendResult(req, res, disposition) {
  const job = req.job;
  if (job.status !== "done" || !job.outputPath) {
    return res.status(404).json({ error: "Result not ready or expired" });
  }
  const ascii = job.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  const headers = {
    "Content-Type": job.mime,
    "Cache-Control": "no-store",
    "Content-Disposition":
      disposition === "inline"
        ? "inline"
        : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(job.name)}`,
  };
  // sendFile handles Range requests (seekable preview, resumable download)
  res.sendFile(job.outputPath, { headers }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "File missing" });
  });
}

router.get("/:jobId/preview", (req, res) => sendResult(req, res, "inline"));
router.get("/:jobId/download", (req, res) => sendResult(req, res, "attachment"));

router.post(
  "/:jobId/cleanup",
  wrap(async (req, res) => {
    await cleanupJob(req.params.jobId);
    res.json({ ok: true });
  })
);

export default router;