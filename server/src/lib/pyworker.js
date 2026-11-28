import { spawn } from "node:child_process";
import readline from "node:readline";
import { HttpError } from "./http.js";
import { logger } from "./logger.js";
import { pythonBin } from "./python.js";

/**
 * A long-lived Python process that keeps an AI model in memory.
 * Spawning Python per request costs 5–30 s just to import libraries and load the model; with a warm
 * worker the same request costs ~1 s. Protocol: one JSON object per line over stdin/stdout.
 *   → {"id":1,"input":"...","output":"..."}       ← {"id":1,"ok":true}  or {"id":1,"ok":false,"error":"..."}
 * The worker announces {"event":"ready"} when its model is loaded. It is restarted automatically if it dies.
 */
export class PyWorker {
  constructor({ name, script, args = [], env = {}, startupTimeoutMs = 5 * 60_000 }) {
    this.name = name;
    this.script = script;
    this.args = args;
    this.env = env;
    this.startupTimeoutMs = startupTimeoutMs;
    this.log = logger(name);
    this.proc = null;
    this.ready = false;
    this.pending = new Map();
    this.seq = 0;
    this.starting = null;
    this.failures = 0;
    this.lastError = "";
    this.stopped = false;
  }

  get state() {
    return { ready: this.ready, starting: !!this.starting && !this.ready, failures: this.failures, lastError: this.lastError || undefined };
  }

  start() {
    if (this.stopped) return Promise.reject(new HttpError(503, "Server is shutting down."));
    if (this.starting) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      const bin = pythonBin();
      const p = spawn(bin, [this.script, ...this.args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONUNBUFFERED: "1", ...this.env } });
      this.proc = p;
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        this.failures++;
        this.lastError = err.message;
        this.starting = null;
        reject(err);
      };
      const timer = setTimeout(() => { p.kill("SIGKILL"); fail(new HttpError(503, "The AI engine took too long to start.")); }, this.startupTimeoutMs);

      readline.createInterface({ input: p.stdout }).on("line", (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.event === "ready") {
          clearTimeout(timer);
          this.ready = true;
          this.failures = 0;
          this.lastError = "";
          settled = true;
          this.log.info("worker ready", { model: msg.model });
          return resolve();
        }
        if (msg.event === "fatal") return fail(new HttpError(503, msg.error || "AI engine failed to start."));
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        clearTimeout(waiter.timer);
        msg.ok ? waiter.resolve(msg) : waiter.reject(new HttpError(422, msg.error || "Could not process this file."));
      });
      readline.createInterface({ input: p.stderr }).on("line", (l) => { if (l.trim()) this.log.debug(l.slice(0, 300)); });
      p.on("error", (e) => fail(new HttpError(503, e.code === "ENOENT" ? "Python is not installed on this server." : e.message)));
      p.on("exit", (code) => {
        clearTimeout(timer);
        this.ready = false;
        this.proc = null;
        this.starting = null;
        const err = new HttpError(503, "The AI engine stopped unexpectedly. Please try again.");
        for (const [id, w] of this.pending) { clearTimeout(w.timer); w.reject(err); this.pending.delete(id); }
        if (!settled) fail(new HttpError(503, `AI engine exited during startup (code ${code}). Is the Python environment installed?`));
        else if (!this.stopped) this.log.warn("worker exited", { code });
      });
    });
    // a failed start must not become an unhandled rejection when nobody awaits it (preload)
    this.starting.catch(() => {});
    return this.starting;
  }

  async request(payload, timeoutMs = 120_000) {
    if (!this.ready) await this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.log.warn("request timed out; restarting worker");
        this.proc?.kill("SIGKILL"); // a stuck inference would block the queue forever
        reject(new HttpError(504, "Processing took too long and was stopped."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, ...payload }) + "\n", (e) => {
        if (e) { clearTimeout(timer); this.pending.delete(id); reject(new HttpError(503, "The AI engine is not reachable.")); }
      });
    });
  }

  async stop() {
    this.stopped = true;
    if (this.proc) { try { this.proc.stdin.end(); } catch { /* ignore */ } setTimeout(() => this.proc?.kill("SIGKILL"), 1500).unref(); }
  }
}
