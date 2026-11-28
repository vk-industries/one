import { config } from "../config.js";
import { logger } from "../lib/logger.js";

const log = logger("error");

export const notFound = (_req, res) => res.status(404).json({ error: "Not found" });

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  const explicit = !!(err.status || err.statusCode); // errors we raised on purpose carry a status and a user-safe message
  let status = err.status || err.statusCode || 500;
  let message = err.message || "Server error";

  if (err.code === "LIMIT_FILE_SIZE") { status = 413; message = "This file is larger than this tool allows. Try a smaller file or compress it first."; }
  else if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_PART_COUNT") { status = 400; message = "Unexpected or too many files in this upload."; }
  else if (err.type === "entity.too.large") { status = 413; message = "The request is too large."; }
  else if (err.type === "entity.parse.failed" || err instanceof SyntaxError) { status = 400; message = "The request body is not valid JSON."; }
  else if (err.code === "ECONNRESET" || err.code === "ECONNABORTED" || err.message === "aborted") { return; } // client went away

  if (status >= 500) {
    log.error("unhandled", { path: req.path.replace(/[0-9a-f-]{36}/gi, ":id"), name: err.name, msg: String(err.message).slice(0, 200) });
    if (config.isProd && !explicit) message = "Something went wrong on the server. Please try again.";
  }
  if (err.retryAfter) res.setHeader("Retry-After", String(err.retryAfter));
  if (res.headersSent) return res.end();
  res.status(status).json({ error: message });
}
