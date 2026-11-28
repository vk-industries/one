import express from "express";
import fs from "node:fs";
import path from "node:path";
import { config, ROOT } from "./config.js";
import { securityHeaders } from "./middleware/security.js";
import { requestLog } from "./middleware/requestLog.js";
import { corsMiddleware } from "./middleware/cors.js";
import { rateLimit } from "./middleware/rateLimit.js";
import { notFound, errorHandler } from "./middleware/errors.js";
import { toolGate } from "./middleware/toolGate.js";
import { allQueues } from "./lib/queues.js";

import imageBgRemoverRouter, { imageBgStatus } from "../routes/imagebgremover.js";
import videoBgRemoverRouter from "../routes/videobgremover.js";
import translatorRouter from "../routes/translator.js";
import videoLinkDownloadRouter from "../routes/videolinkdownload.js";
import colorPickerRouter from "../routes/colorpicker.js";
import documentFormatterRouter from "../routes/documentformatter.js";
import videoAudioTrimmerRouter from "../routes/videoaudiotrimmer.js";
import zipConverterRouter from "../routes/zipconverter.js";
import mediaOptimizerRouter from "../routes/mediaoptimizer.js";
import imageSvgRouter from "../routes/imagesvg.js";
import linkQrRouter from "../routes/linkqr.js";
import mergerRouter from "../routes/merger.js";
import creativeStudioRouter from "../routes/creative-studio.js";
import miniCPMStudioRouter from "../routes/minicpmstudio.js";

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
export const state = { draining: false, startedAt: Date.now() };

export function createApp() {
  const app = express();
  app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");

  app.use(securityHeaders);
  app.use(requestLog);
  app.use(corsMiddleware);
  app.use(express.json({ limit: "1mb" }));

  // ── health (cheap, before rate limits, used by Render's health check and the website's status light) ──
  app.get("/", (_req, res) => res.json({ name: "one-ai-api", version: pkg.version, ok: true }));
  app.get("/api/health", (_req, res) => {
    if (state.draining) return res.status(503).json({ ok: false, draining: true });
    res.set("Cache-Control", "no-store").json({ ok: true, version: pkg.version, uptime: Math.round(process.uptime()) });
  });
  app.get("/api/status", (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      ok: true, version: pkg.version, uptime: Math.round(process.uptime()),
      memoryMb: Math.round(mem.rss / 1048576),
      ai: imageBgStatus(),
      queues: allQueues.map((q) => q.stats),
      disabledTools: config.disabledTools,
    });
  });

  // ── abuse protection ──
  const isHealth = (req) => req.path === "/health" || req.path === "/status";
  app.use("/api", rateLimit({ max: config.rateGlobalPerMin, skip: isHealth }));
  // uploads are the expensive requests → tighter bucket
  app.use("/api", rateLimit({
    max: config.rateUploadsPerMin,
    message: "You're uploading a lot of files. Please wait a minute and try again.",
    skip: (req) => req.method !== "POST" || !(req.get("content-type") || "").startsWith("multipart/form-data"),
  }));

  // ── tools ──
  const mount = (id, router) => app.use(`/api/${id}`, toolGate(id), router);
  mount("video-bg-remover", videoBgRemoverRouter);
  mount("video-link-download", videoLinkDownloadRouter);
  mount("translator", translatorRouter);
  mount("colorpicker", colorPickerRouter);
  mount("document-formatter", documentFormatterRouter);
  mount("image-bg-remover", imageBgRemoverRouter);
  mount("video-audio-trimmer", videoAudioTrimmerRouter);
  mount("zip-converter", zipConverterRouter);
  mount("media-optimizer", mediaOptimizerRouter);
  mount("image-svg", imageSvgRouter);
  mount("link-to-qr", linkQrRouter);
  mount("merger", mergerRouter);
  mount("creative-studio", creativeStudioRouter);
  mount("minicpm-studio", miniCPMStudioRouter);

  app.use("/api", notFound);

  // Optional: serve the built React app from this same server (single-service deployment).
  if (config.clientDist) {
    const dist = path.resolve(ROOT, config.clientDist);
    if (fs.existsSync(path.join(dist, "index.html"))) {
      app.use(express.static(dist, { maxAge: config.isProd ? "1h" : 0, index: false }));
      app.use((req, res, next) => (req.method === "GET" ? res.sendFile(path.join(dist, "index.html")) : next()));
    }
  }

  app.use(errorHandler);
  return app;
}
