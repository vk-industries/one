import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import { config } from "../config.js";
import { HttpError } from "./http.js";
import { uploadDir } from "./workdir.js";

/**
 * Multer with sane guard rails: size/file-count limits, type filter, random file names on disk
 * (the user's file name is never used as a path), inside the private work dir.
 *   accept: { mimes: [/^image\//], exts: [".png"] }  -> allowed if EITHER matches (browsers lie about types)
 */
export function createUpload({ maxMb = config.maxUploadMb, maxFiles = 1, accept } = {}) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadDir()),
      filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxMb * 1024 * 1024, files: maxFiles, fields: 60, fieldSize: 512 * 1024, parts: maxFiles + 80 },
    fileFilter(_req, file, cb) {
      if (!accept) return cb(null, true);
      const ext = path.extname(file.originalname || "").toLowerCase();
      const okMime = (accept.mimes || []).some((m) => (m instanceof RegExp ? m.test(file.mimetype) : m === file.mimetype));
      const okExt = (accept.exts || []).includes(ext);
      cb(okMime || okExt ? null : new HttpError(415, `This file type is not supported (${ext || file.mimetype || "unknown"}).`), okMime || okExt);
    },
  });
}

/** Move an upload into a job directory (rename = instant, no copy, no RAM). */
export async function adopt(file, dest) {
  try {
    await fs.rename(file.path, dest);
  } catch (e) {
    if (e.code !== "EXDEV") throw e;
    await fs.copyFile(file.path, dest);
    await fs.rm(file.path, { force: true });
  }
  file.path = dest;
  file.adopted = true; // now owned by a job directory; the safety net must not touch it
  return dest;
}

export const discard = (files) =>
  Promise.all([].concat(files || []).filter((f) => f && !f.adopted).map((f) => fs.rm(f.path, { force: true }).catch(() => {})));

/** Final safety net: if a handler bailed out before adopting/removing, delete leftovers when the response ends. */
export function cleanupUploadsOnClose(req, res, next) {
  res.on("close", () => {
    const all = [req.file, ...(Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat())].filter(Boolean);
    discard(all);
  });
  next();
}

/** Extension we can trust for a stored copy (never the raw user string). */
export const safeExt = (originalname, fallback = "") => {
  const e = path.extname(originalname || "").toLowerCase();
  return /^\.[a-z0-9]{1,6}$/.test(e) ? e : fallback;
};
