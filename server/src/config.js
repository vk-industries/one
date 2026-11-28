// Single, validated source of truth for configuration. Nothing else reads process.env
// directly except the legacy route modules (their settings are documented in .env.example).
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const str = (k, d = "") => (env[k] === undefined || env[k] === "" ? d : String(env[k]).trim());
const num = (k, d, { min = -Infinity, max = Infinity } = {}) => {
  const raw = str(k, "");
  if (raw === "") return d;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const bool = (k, d = false) => {
  const raw = str(k, "").toLowerCase();
  return raw === "" ? d : ["1", "true", "yes", "on"].includes(raw);
};
const list = (k, d = "") => str(k, d).split(",").map((s) => s.trim()).filter(Boolean);

const nodeEnv = str("NODE_ENV", "development");
const isProd = nodeEnv === "production";
const cpus = Math.max(1, os.cpus().length);

const trustRaw = str("TRUST_PROXY", isProd ? "1" : "false");
const trustProxy = /^\d+$/.test(trustRaw) ? Number(trustRaw) : trustRaw === "true" ? true : trustRaw === "false" ? false : trustRaw;

export const config = Object.freeze({
  nodeEnv,
  isProd,
  port: num("PORT", 5000, { min: 1, max: 65535 }), // Render injects PORT (10000)
  host: str("HOST", isProd ? "0.0.0.0" : "127.0.0.1"),
  trustProxy,
  logLevel: str("LOG_LEVEL", isProd ? "info" : "debug"),

  // ── CORS ────────────────────────────────────────────────────────────────
  origins: list("CLIENT_ORIGIN", isProd ? "" : "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173").map((s) => s.replace(/\/$/, "")),
  originRegex: str("CLIENT_ORIGIN_REGEX", ""), // e.g. ^https://one-ai(-[a-z0-9-]+)?\.vercel\.app$ for Vercel previews
  clientDist: str("CLIENT_DIST", ""),

  // ── limits ──────────────────────────────────────────────────────────────
  maxUploadMb: num("MAX_UPLOAD_MB", 200, { min: 1, max: 2048 }),
  requestTimeoutMs: num("REQUEST_TIMEOUT_MS", 30 * 60_000, { min: 10_000 }),
  rateGlobalPerMin: num("RATE_LIMIT_PER_MIN", 900, { min: 10 }), // polling is chatty, keep generous
  rateUploadsPerMin: num("RATE_LIMIT_UPLOADS_PER_MIN", 40, { min: 1 }),

  // ── private work area (RAM-disk like semantics: wiped on boot, swept while running) ──
  workDir: str("WORK_DIR", ""),
  workMaxAgeMin: num("WORK_MAX_AGE_MIN", 180, { min: 5 }),
  jobTtlMin: num("JOB_TTL_MIN", 15, { min: 1 }), // how long a finished result stays downloadable

  // ── concurrency (protects RAM/CPU on small Render plans) ─────────────────
  ffmpegConcurrency: num("FFMPEG_CONCURRENCY", Math.min(2, Math.max(1, cpus - 1)), { min: 1, max: 8 }),
  mlConcurrency: num("ML_CONCURRENCY", 1, { min: 1, max: 4 }),
  maxQueue: num("MAX_QUEUE", 12, { min: 1 }),

  // ── tools ───────────────────────────────────────────────────────────────
  // comma list of route ids to switch off, e.g. DISABLED_TOOLS=video-bg-remover,minicpm-studio
  disabledTools: list("DISABLED_TOOLS"),
  publicBaseUrl: (str("PUBLIC_BASE_URL") || str("RENDER_EXTERNAL_URL") || `http://localhost:${num("PORT", 5000)}`).replace(/\/$/, ""),

  rembg: {
    model: str("REMBG_MODEL", "isnet-general-use"), // birefnet-general-lite / birefnet-general need ≥2 GB RAM
    preload: bool("REMBG_PRELOAD", true), // load the model at boot so the first user is fast
    maxDim: num("REMBG_MAX_DIM", 4096, { min: 512 }),
    maxMb: num("IMG_MAX_MB", 20, { min: 1, max: 100 }),
    timeoutMs: num("REMBG_TIMEOUT_SEC", 120, { min: 10 }) * 1000,
  },
  linkQr: {
    // "ephemeral": dynamic/AR QR codes live in RAM + the work dir and expire (nothing is kept long-term)
    // "off":       only plain QR codes (which never touch the server) are available
    mode: str("LINKQR_MODE", "ephemeral") === "off" ? "off" : "ephemeral",
    maxHours: num("LINKQR_MAX_HOURS", 24, { min: 1, max: 24 * 30 }),
  },
  minicpm: { url: str("MINICPM_URL"), key: str("MINICPM_KEY"), model: str("MINICPM_MODEL", "openbmb/MiniCPM-o-4_5") },
});

/** Returns human-readable configuration problems (logged at boot, never fatal unless `fatal`). */
export function checkConfig() {
  const problems = [];
  if (config.isProd && !config.origins.length && !config.originRegex && !config.clientDist) {
    problems.push({ fatal: false, msg: "CLIENT_ORIGIN is empty: browsers on your website will be blocked by CORS. Set it to your Vercel URL(s)." });
  }
  if (config.isProd && /localhost|127\.0\.0\.1/.test(config.publicBaseUrl)) {
    problems.push({ fatal: false, msg: "PUBLIC_BASE_URL resolves to localhost: dynamic/AR QR links would be unusable. Render sets RENDER_EXTERNAL_URL automatically." });
  }
  if (config.originRegex) {
    try { new RegExp(config.originRegex); } catch { problems.push({ fatal: true, msg: "CLIENT_ORIGIN_REGEX is not a valid regular expression." }); }
  }
  return problems;
}
