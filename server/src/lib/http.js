import path from "node:path";
import { workRoot } from "./workdir.js";

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Message that is safe to show to a user: no server paths, no stack traces, bounded length. */
export function safeMessage(err, fallback = "Processing failed. Please try again.") {
  if (err instanceof HttpError) return err.message;
  let m = String(err?.message || "").trim();
  if (!m) return fallback;
  const root = workRoot();
  if (root) m = m.split(root).join("");
  m = m.replace(/(\/[\w.@-]+){2,}/g, "…").split("\n").filter(Boolean).slice(-2).join(" ").trim();
  return m.slice(0, 300) || fallback;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Safe download name: ASCII fallback + RFC 5987 UTF-8 name. */
export function contentDisposition(name, type = "attachment") {
  const base = path.basename(String(name || "download")).replace(/[\r\n"\\]/g, "_");
  const ascii = base.replace(/[^\x20-\x7e]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

export const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif",
  ".svg": "image/svg+xml", ".gif": "image/gif", ".mp4": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".aac": "audio/aac",
  ".flac": "audio/flac", ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".zip": "application/zip", ".json": "application/json", ".txt": "text/plain; charset=utf-8",
};
export const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
