// Tiny structured logger. Production = one JSON line per event (Render's log search loves it).
// Privacy rule: never log file names, file contents, IP addresses or URLs a user pasted.
import { config } from "../config.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const min = LEVELS[config.logLevel] ?? LEVELS.info;

function emit(level, scope, msg, meta) {
  if (LEVELS[level] < min) return;
  if (config.isProd) {
    const line = { t: new Date().toISOString(), level, scope, msg, ...(meta || {}) };
    (level === "error" ? console.error : console.log)(JSON.stringify(line));
  } else {
    const tag = `${level.toUpperCase().padEnd(5)} [${scope}]`;
    (level === "error" ? console.error : console.log)(tag, msg, meta && Object.keys(meta).length ? meta : "");
  }
}

export const logger = (scope) => ({
  debug: (m, x) => emit("debug", scope, m, x),
  info: (m, x) => emit("info", scope, m, x),
  warn: (m, x) => emit("warn", scope, m, x),
  error: (m, x) => emit("error", scope, m, x),
});
export const log = logger("server");
