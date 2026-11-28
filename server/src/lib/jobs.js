// In-memory job registry + the polling/download endpoints every "upload → process → download" tool shares.
// Results live ONLY as files inside the private work dir and are deleted when the user closes the tool
// (POST /:id/cleanup) or after a short TTL – whichever comes first. There is no database.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { config } from "../config.js";
import { HttpError, UUID_RE, contentDisposition, mimeFor, safeMessage } from "./http.js";
import { logger } from "./logger.js";

const log = logger("jobs");

export class JobStore {
  constructor({ name, ttlMs = config.jobTtlMin * 60_000, max = 300 }) {
    this.name = name;
    this.ttlMs = ttlMs;
    this.max = max;
    this.jobs = new Map();
    this.waiters = new Map(); // jobId -> Set<resolve>, for long-polling
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref();
    JobStore.all.add(this);
  }
  static all = new Set();

  create(extra = {}) {
    if (this.jobs.size >= this.max) this.sweep(true);
    if (this.jobs.size >= this.max) throw new HttpError(503, "Too many jobs are running. Please try again shortly.", { retryAfter: 30 });
    const id = crypto.randomUUID();
    const job = { id, v: 0, status: "queued", progress: 0, message: "Queued", createdAt: Date.now(), expiresAt: Date.now() + 60 * 60_000, ...extra };
    this.jobs.set(id, job);
    return job;
  }
  get(id) { return this.jobs.get(id); }
  patch(id, patch) {
    const j = this.jobs.get(id);
    if (!j) return null;
    if (patch.progress !== undefined) patch.progress = Math.max(j.progress || 0, Math.min(100, Math.round(patch.progress)));
    Object.assign(j, patch);
    j.v++;
    const w = this.waiters.get(id);
    if (w) { this.waiters.delete(id); w.forEach((fn) => fn()); }
    return j;
  }
  /** Resolves as soon as the job changes (or after timeoutMs) – lets clients get live updates without hammering the API. */
  waitChange(id, since, timeoutMs) {
    const j = this.jobs.get(id);
    if (!j || j.v !== since) return Promise.resolve();
    return new Promise((resolve) => {
      const set = this.waiters.get(id) || new Set();
      const fn = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(() => { set.delete(fn); resolve(); }, timeoutMs);
      set.add(fn);
      this.waiters.set(id, set);
    });
  }
  done(id, { file, name, workDir, mime, extra = {} }) {
    return this.patch(id, { status: "done", progress: 100, message: "Ready", outputPath: file, outputName: name, mime: mime || mimeFor(file), workDir, expiresAt: Date.now() + this.ttlMs, ...extra });
  }
  fail(id, err, workDir) {
    log.warn(`${this.name} job failed`, { id: id.slice(0, 8), reason: safeMessage(err).slice(0, 120) });
    return this.patch(id, { status: "error", message: safeMessage(err), workDir: workDir || this.get(id)?.workDir, expiresAt: Date.now() + 5 * 60_000 });
  }
  async remove(id) {
    const j = this.jobs.get(id);
    this.jobs.delete(id);
    if (j?.workDir) await fs.rm(j.workDir, { recursive: true, force: true }).catch(() => {});
  }
  sweep(force = false) {
    const now = Date.now();
    for (const [id, j] of this.jobs) if (j.expiresAt < now || (force && j.status !== "processing")) this.remove(id);
  }
  async clear() {
    clearInterval(this.timer);
    await Promise.all([...this.jobs.keys()].map((id) => this.remove(id)));
  }
}

export async function clearAllJobs() {
  await Promise.all([...JobStore.all].map((s) => s.clear()));
}

/**
 * Mounts the standard endpoints (the contract the React client already uses):
 *   GET  /:jobId            -> { status, progress, message }
 *   GET  /:jobId/download   -> the file (Range supported)
 *   GET  /:jobId/preview    -> same file, inline        (when preview: true)
 *   POST /:jobId/cleanup    -> deletes the job's files now
 */
export function mountJobRoutes(router, store, { preview = false, expose = () => ({}) } = {}) {
  router.param("jobId", (req, res, next, id) => {
    const job = UUID_RE.test(id) ? store.get(id) : null;
    if (!job) return res.status(404).json({ error: "This result was not found or has expired." });
    req.job = job;
    next();
  });

  // Plain GET = classic polling (what the current website does).
  // GET ?since=<v>&wait=20 = long-poll: the answer arrives the moment progress changes (live updates, far fewer requests).
  router.get("/:jobId", async (req, res) => {
    let j = req.job;
    const wait = Math.min(25, Math.max(0, Number(req.query.wait) || 0));
    if (wait > 0 && j.status !== "done" && j.status !== "error" && String(j.v) === String(req.query.since)) {
      await store.waitChange(j.id, j.v, wait * 1000);
      j = store.get(j.id) || j;
    }
    res.set("Cache-Control", "no-store").json({ status: j.status, progress: j.progress, message: j.message, v: j.v, ...expose(j) });
  });

  const send = (disposition) => (req, res) => {
    const j = req.job;
    if (j.status !== "done" || !j.outputPath) return res.status(404).json({ error: "The result is not ready yet." });
    res.sendFile(j.outputPath, { headers: { "Content-Type": j.mime, "Content-Disposition": contentDisposition(j.outputName, disposition), "Cache-Control": "no-store" } }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: "The file is no longer available." });
    });
  };
  router.get("/:jobId/download", send("attachment"));
  if (preview) router.get("/:jobId/preview", send("inline"));

  router.post("/:jobId/cleanup", async (req, res) => {
    await store.remove(req.job.id);
    res.json({ ok: true });
  });
}
