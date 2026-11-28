import { logger } from "../lib/logger.js";

const log = logger("http");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** One line per request: method, anonymised path, status, time. No query strings, no IPs, no file names. */
export function requestLog(req, res, next) {
  const t = process.hrtime.bigint();
  res.on("finish", () => {
    if (req.path === "/api/health" || req.path === "/") return;
    const ms = Number((process.hrtime.bigint() - t) / 1_000_000n);
    const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
    // polling GETs are the bulk of the traffic; keep them at debug unless they are slow or failing
    const quiet = req.method === "GET" && res.statusCode < 400 && ms < 1000;
    log[quiet ? "debug" : level](`${req.method} ${req.originalUrl.split("?")[0].replace(UUID, ":id")}`, { status: res.statusCode, ms });
  });
  next();
}
