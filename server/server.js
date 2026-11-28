import "./src/bootstrap.js"; // must be first: env + private work dir are prepared before any route loads
import { createApp, state } from "./src/app.js";
import { config, checkConfig } from "./src/config.js";
import { log } from "./src/lib/logger.js";
import { startSweeper, wipeWorkdir, workRoot } from "./src/lib/workdir.js";
import { clearAllJobs } from "./src/lib/jobs.js";
import { preloadImageBgRemover, shutdownImageBgRemover } from "./routes/imagebgremover.js";
import { shutdownVideoBgRemover } from "./routes/videobgremover.js";
import { shutdownVideoLinkDownload } from "./routes/videolinkdownload.js";

for (const p of checkConfig()) {
  log[p.fatal ? "error" : "warn"](p.msg);
  if (p.fatal) process.exit(1);
}

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  log.info(`ONE.AI API listening`, { env: config.nodeEnv, host: config.host, port: config.port, workDir: workRoot() });
  // Load the AI model in the background: the port is already open (Render's health check passes),
  // and by the time the first visitor uploads a photo the model is warm.
  if (config.rembg.preload && !config.disabledTools.includes("image-bg-remover")) preloadImageBgRemover();
});

// Long uploads on slow phones must not be cut off; keep-alive must outlive the platform's proxy to avoid 502s.
server.requestTimeout = config.requestTimeoutMs;
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;

const stopSweeper = startSweeper({
  maxAgeMs: config.workMaxAgeMin * 60_000,
  onSweep: (n) => log.info("swept stale files", { removed: n }),
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  state.draining = true;
  log.info("shutting down", { signal });
  setTimeout(() => process.exit(1), 25_000).unref(); // Render allows ~30 s after SIGTERM
  stopSweeper();
  server.close(); // stop taking new connections, let in-flight downloads finish
  await Promise.allSettled([shutdownImageBgRemover(), shutdownVideoBgRemover(), shutdownVideoLinkDownload()]);
  await clearAllJobs().catch(() => {});
  await wipeWorkdir().catch(() => {}); // leave nothing behind
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log.error("unhandledRejection", { msg: String(e?.message || e).slice(0, 300) }));
process.on("uncaughtException", (e) => { log.error("uncaughtException", { msg: String(e?.message || e).slice(0, 300) }); shutdown("uncaughtException"); });
