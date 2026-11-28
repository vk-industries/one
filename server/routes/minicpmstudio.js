// Multimodal AI assistant. The model is far too large for a Render web service, so this route talks to an
// OpenAI-compatible endpoint that YOU provide (vLLM on a GPU box, or any compatible API) via MINICPM_URL.
// Without it the tool answers with a clear "not configured" message instead of hanging.
import { Router } from "express";
import fs from "node:fs/promises";
import { config } from "../src/config.js";
import { createUpload, discard } from "../src/lib/uploads.js";
import { HttpError, asyncHandler } from "../src/lib/http.js";

const router = Router();
const upload = createUpload({
  maxMb: 40, maxFiles: 3,
  accept: { mimes: [/^image\//, /^video\//, /^audio\//], exts: [".m4a", ".mkv", ".mov", ".flac", ".opus"] },
});
const dataUrl = async (file, fallbackMime) => `data:${file.mimetype || fallbackMime};base64,${(await fs.readFile(file.path)).toString("base64")}`;

router.get("/status", (_req, res) => res.json({ configured: !!config.minicpm.url }));

router.post("/analyze", upload.fields([{ name: "image", maxCount: 1 }, { name: "video", maxCount: 1 }, { name: "audio", maxCount: 1 }]), asyncHandler(async (req, res) => {
  const files = Object.values(req.files || {}).flat();
  try {
    if (!config.minicpm.url) throw new HttpError(503, "The AI assistant is not connected on this server yet.", { code: "not_configured" });
    const prompt = String(req.body.prompt || "Describe this content.").slice(0, 4000);
    const content = [{ type: "text", text: prompt }];
    if (req.files?.image?.[0]) content.push({ type: "image_url", image_url: { url: await dataUrl(req.files.image[0], "image/jpeg") } });
    if (req.files?.video?.[0]) content.push({ type: "video_url", video_url: { url: await dataUrl(req.files.video[0], "video/mp4") } });
    // Audio input formats differ between servers; see the MiniCPM-o/vLLM docs for the exact field your deployment expects.

    const body = { model: config.minicpm.model, messages: [{ role: "user", content }], max_tokens: 1024, temperature: 0.7 };
    if (req.body.speech === "true") body.extra_body = { use_tts_template: true, enable_thinking: false };
    const headers = { "Content-Type": "application/json", ...(config.minicpm.key ? { Authorization: `Bearer ${config.minicpm.key}` } : {}) };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120_000);
    let r;
    try {
      r = await fetch(`${config.minicpm.url.replace(/\/$/, "")}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
    } catch (e) {
      throw new HttpError(504, e.name === "AbortError" ? "The AI assistant took too long to answer." : "The AI assistant is not reachable right now.");
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) throw new HttpError(502, `The AI assistant returned an error (${r.status}).`);
    const data = await r.json();
    res.json({ reply: data.choices?.[0]?.message?.content || "" });
  } finally {
    await discard(files);
  }
}));

export default router;
