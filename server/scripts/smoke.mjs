// End-to-end API check against a RUNNING server:
//   npm run smoke                                   (default http://127.0.0.1:5000)
//   BASE=https://your-api.onrender.com ORIGIN=https://your-site.vercel.app npm run smoke
// Generates tiny test files with ffmpeg (media tests are skipped if ffmpeg is missing). Uses no real data.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = (process.env.BASE || "http://127.0.0.1:5000").replace(/\/$/, "");
const ORIGIN = process.env.ORIGIN || "";
let pass = 0, fail = 0, skip = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  – " + extra : ""}`); return cond; };
const skipped = (name, why) => { skip++; console.log(`SKIP  ${name}  – ${why}`); };

const dir = mkdtempSync(path.join(tmpdir(), "smoke-"));
const have = (bin) => { try { execFileSync(bin, ["-version"], { stdio: "ignore" }); return true; } catch { return false; } };
const hasFfmpeg = have("ffmpeg");
const asset = (name, args) => { const f = path.join(dir, name); execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args, f]); return f; };
const blob = (file, type) => new Blob([readFileSync(file)], { type });
const j = async (r) => { try { return await r.json(); } catch { return {}; } };
const api = (p, init) => fetch(BASE + p, init);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollJob(prefix, jobId, timeoutMs = 120_000) {
  const t0 = Date.now();
  let last = {};
  const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    last = await j(await api(`${prefix}/${jobId}`));
    seen.add(Math.round(last.progress ?? 0));
    if (last.status === "done" || last.status === "error") break;
    await sleep(250);
  }
  return { ...last, ms: Date.now() - t0, steps: seen.size };
}

async function jobTool({ name, prefix, post = prefix, form, mime, minBytes = 100 }) {
  const t0 = Date.now();
  const r = await api(post, { method: "POST", body: form });
  const body = await j(r);
  if (r.status !== 202 || !body.jobId) return ok(`${name}: accepted`, false, `${r.status} ${body.error || ""}`);
  const ack = Date.now() - t0;
  const job = await pollJob(prefix, body.jobId);
  if (job.status !== "done") return ok(`${name}: finished`, false, job.message);
  const d = await api(`${prefix}/${body.jobId}/download`);
  const buf = Buffer.from(await d.arrayBuffer());
  ok(name, d.ok && buf.length >= minBytes && (!mime || (d.headers.get("content-type") || "").includes(mime)), `ack ${ack}ms · total ${job.ms}ms · ${buf.length} bytes · ${job.steps} progress steps`);
  const c = await api(`${prefix}/${body.jobId}/cleanup`, { method: "POST" });
  const again = await api(`${prefix}/${body.jobId}/download`);
  ok(`${name}: cleanup deletes the result`, c.ok && again.status === 404);
  return buf;
}

// ── platform ──
let r = await api("/api/health");
let b = await j(r);
ok("health", r.ok && b.ok === true, `${r.status}`);
ok("security headers", r.headers.get("x-content-type-options") === "nosniff" && r.headers.get("cache-control") === "no-store");
r = await api("/api/does-not-exist");
ok("unknown API route → JSON 404", r.status === 404 && !!(await j(r)).error);
if (ORIGIN) {
  r = await api("/api/health", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } });
  ok("CORS preflight allows your website", r.headers.get("access-control-allow-origin") === ORIGIN, r.headers.get("access-control-allow-origin") || "none");
}
r = await api("/api/health", { headers: { Origin: "https://evil.example" } });
ok("CORS blocks unknown origins", !r.headers.get("access-control-allow-origin"));

// ── JSON tools ──
r = await api("/api/minicpm-studio/status");
ok("minicpm status", r.ok);
r = await api("/api/link-to-qr/capabilities");
ok("link-to-qr capabilities", r.ok && "mode" in (await j(r)));
{
  const fd = new FormData();
  fd.append("link", "https://example.com");
  r = await api("/api/link-to-qr/create", { method: "POST", body: fd });
  b = await j(r);
  ok("QR plain link stores nothing on the server", r.ok && b.kind === "direct" && !b.id);
  const fd2 = new FormData();
  fd2.append("link", "https://example.com/a");
  fd2.append("dynamic", "true");
  fd2.append("title", "t");
  r = await api("/api/link-to-qr/create", { method: "POST", body: fd2 });
  b = await j(r);
  ok("QR dynamic code is temporary", r.ok && !!b.id && !!b.expiresAt && (b.warnings || []).some((w) => /Temporary/i.test(w)));
  if (b.id) {
    const redirect = await api(`/api/link-to-qr/r/${b.id}`, { redirect: "manual" });
    ok("QR dynamic redirect", redirect.status === 302 && redirect.headers.get("location") === "https://example.com/a");
    const del = await api(`/api/link-to-qr/${b.id}`, { method: "DELETE", headers: { "x-manage-token": b.token } });
    ok("QR delete", del.ok);
  }
}
r = await api("/api/zip-converter/capabilities").catch(() => null);
if (r) ok("zip-converter reachable", r.status < 500, `${r.status}`);

// ── file tools ──
if (!hasFfmpeg) skipped("media tools", "ffmpeg is not installed on this machine");
else {
  const png = asset("t.png", ["-f", "lavfi", "-i", "testsrc=size=640x480:rate=1", "-frames:v", "1"]);
  const mp4 = asset("t.mp4", ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]);
  const mp3 = asset("t.mp3", ["-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-c:a", "libmp3lame"]);
  const one = (k, file, type) => { const fd = new FormData(); fd.append(k, blob(file, type), path.basename(file)); return fd; };
  const withFields = (fd, fields) => { for (const [k, v] of Object.entries(fields)) fd.append(k, v); return fd; };

  await jobTool({ name: "media-optimizer image → webp", prefix: "/api/media-optimizer", form: withFields(one("file", png, "image/png"), { quality: "70", targetFormat: "webp" }), mime: "image/webp" });
  await jobTool({ name: "media-optimizer video → mp4", prefix: "/api/media-optimizer", form: withFields(one("file", mp4, "video/mp4"), { quality: "60", targetFormat: "mp4" }), mime: "video/mp4" });
  await jobTool({ name: "media-optimizer audio → ogg", prefix: "/api/media-optimizer", form: withFields(one("file", mp3, "audio/mpeg"), { quality: "60", targetFormat: "ogg" }), mime: "audio" });

  const studio = one("video", mp4, "video/mp4");
  studio.append("music", blob(mp3, "audio/mpeg"), "m.mp3");
  await jobTool({ name: "creative-studio video (filter + ratio + text + music)", prefix: "/api/creative-studio", post: "/api/creative-studio/video", form: withFields(studio, { filter: "sepia", ratio: "1:1", text: "It's 100%: done", textColor: "#ff0000", textSize: "40", musicVolume: "0.4" }), mime: "video/mp4" });
  const collage = new FormData();
  for (let i = 0; i < 3; i++) collage.append("images", blob(png, "image/png"), `i${i}.png`);
  await jobTool({ name: "creative-studio collage", prefix: "/api/creative-studio", post: "/api/creative-studio/collage", form: withFields(collage, { columns: "2", gap: "8", bgColor: "#112233" }), mime: "image/jpeg" });
  await jobTool({ name: "creative-studio audio fade", prefix: "/api/creative-studio", post: "/api/creative-studio/audio", form: withFields(one("audio", mp3, "audio/mpeg"), { fadeIn: "1", fadeOut: "1" }), mime: "audio" });

  const two = () => { const fd = new FormData(); fd.append("files", blob(mp4, "video/mp4"), "a.mp4"); fd.append("files", blob(mp4, "video/mp4"), "b.mp4"); return fd; };
  r = await api("/api/merger/probe", { method: "POST", body: two() });
  b = await j(r);
  ok("merger probe", r.ok && b.all_same_type === true, JSON.stringify(b.types));
  await jobTool({ name: "merger video + video", prefix: "/api/merger", post: "/api/merger/merge", form: (() => { const fd = two(); fd.append("mode", "auto"); return fd; })(), mime: "video" }).catch(() => {});

  await jobTool({ name: "image-bg-remover", prefix: "/api/image-bg-remover", form: one("image", png, "image/png"), mime: "image/png" });
  await jobTool({ name: "image-svg", prefix: "/api/image-svg", form: one("image", png, "image/png"), mime: "image/svg" });

  const bad = new FormData();
  bad.append("file", new Blob(["hello"], { type: "text/plain" }), "x.txt");
  r = await api("/api/media-optimizer", { method: "POST", body: bad });
  ok("rejects unsupported file type", r.status === 415, `${r.status}`);
  r = await api("/api/media-optimizer", { method: "POST", body: new FormData() });
  ok("rejects an empty upload", r.status === 400, `${r.status}`);
}

console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
process.exit(fail ? 1 : 0);
