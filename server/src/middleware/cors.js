import cors from "cors";
import { config } from "../config.js";

const regex = config.originRegex ? new RegExp(config.originRegex) : null;

export const isAllowedOrigin = (origin) => !origin || config.origins.includes(origin) || (regex ? regex.test(origin) : false);

export const corsMiddleware = cors({
  origin(origin, cb) {
    cb(null, isAllowedOrigin(origin)); // no Origin = curl / same-origin / uptime checks
  },
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  exposedHeaders: ["Content-Length", "Content-Disposition", "Content-Range", "Accept-Ranges", "Retry-After", "RateLimit-Remaining"],
  maxAge: 86400, // browsers cache the preflight for a day → one fewer round trip on every upload
  optionsSuccessStatus: 204,
});
