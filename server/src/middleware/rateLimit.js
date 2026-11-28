import { HttpError } from "../lib/http.js";

/** Sliding-window limiter, in memory (single instance). Keyed by client IP – never stored anywhere else. */
export function rateLimit({ windowMs = 60_000, max, message = "Too many requests. Please wait a moment and try again.", skip, key }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) {
      const fresh = arr.filter((t) => t > cutoff);
      fresh.length ? hits.set(k, fresh) : hits.delete(k);
    }
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    if (skip?.(req)) return next();
    const k = key ? key(req) : clientKey(req);
    const now = Date.now();
    const arr = (hits.get(k) || []).filter((t) => t > now - windowMs);
    if (arr.length >= max) {
      const retry = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retry));
      return next(new HttpError(429, message, { retryAfter: retry }));
    }
    arr.push(now);
    hits.set(k, arr);
    res.setHeader("RateLimit-Remaining", String(Math.max(0, max - arr.length)));
    next();
  };
}

// Render sits behind Cloudflare/its own proxy: prefer the connecting-client header, fall back to Express' req.ip.
export const clientKey = (req) => req.get("cf-connecting-ip") || req.ip || "unknown";
