import { Router } from "express";
import multer from "multer";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";
import crypto from "crypto";
import { pathToFileURL } from "url";

const router = Router();

// ============================================================
// CONFIG  (all overridable from .env — nothing is stored, no cloud, no database)
// ============================================================
const IS_PROD = process.env.NODE_ENV === "production";
const MAX_MB = Number(process.env.DOC_MAX_MB || 100);
const MAX_FILES = Number(process.env.DOC_MAX_FILES || 10);
const CONCURRENCY = Math.max(1, Number(process.env.DOC_CONCURRENCY || 2));
const MAX_QUEUE = Number(process.env.DOC_MAX_QUEUE || 30);
const JOB_TTL_MS = Number(process.env.JOB_TTL_MIN || 15) * 60_000; // files vanish this long after the last view
const CONVERT_TIMEOUT_MS = Number(process.env.DOC_TIMEOUT_MIN || 5) * 60_000;
const RATE_PER_MIN = Number(process.env.DOC_RATE_PER_MIN || 60);
const TEXT_LIMIT = Number(process.env.DOC_TEXT_LIMIT || 400_000); // characters sent to the text viewer
const OCR_MAX_PAGES = Number(process.env.OCR_MAX_PAGES || 30);
const OCR_DEFAULT_LANG = process.env.OCR_LANGS || "eng";
const GOTENBERG_URL = (process.env.GOTENBERG_URL || "").replace(/\/+$/, ""); // optional, self-hosted, PDF only

const debug = (...a) => {
  if (!IS_PROD) console.log(...a);
};

// ============================================================
// FORMAT RULES  (what can be converted into what)
// ============================================================
const OUTPUTS = [
  { ext: "pdf", label: "PDF", icon: "bi-file-earmark-pdf", mime: "application/pdf" },
  { ext: "docx", label: "Word (.docx)", icon: "bi-file-earmark-word", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { ext: "doc", label: "Word 97-2003 (.doc)", icon: "bi-file-earmark-word", mime: "application/msword" },
  { ext: "odt", label: "OpenDocument Text", icon: "bi-file-earmark-text", mime: "application/vnd.oasis.opendocument.text" },
  { ext: "rtf", label: "Rich Text", icon: "bi-file-earmark-richtext", mime: "application/rtf" },
  { ext: "txt", label: "Plain Text", icon: "bi-file-earmark-text", mime: "text/plain; charset=utf-8" },
  { ext: "html", label: "HTML", icon: "bi-filetype-html", mime: "text/html; charset=utf-8" },
  { ext: "epub", label: "eBook (.epub)", icon: "bi-book", mime: "application/epub+zip" },
  { ext: "xlsx", label: "Excel (.xlsx)", icon: "bi-file-earmark-excel", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  { ext: "xls", label: "Excel 97-2003 (.xls)", icon: "bi-file-earmark-excel", mime: "application/vnd.ms-excel" },
  { ext: "ods", label: "OpenDocument Sheet", icon: "bi-file-earmark-spreadsheet", mime: "application/vnd.oasis.opendocument.spreadsheet" },
  { ext: "csv", label: "CSV", icon: "bi-filetype-csv", mime: "text/csv; charset=utf-8", note: "First sheet only" },
  { ext: "pptx", label: "PowerPoint (.pptx)", icon: "bi-file-earmark-ppt", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  { ext: "ppt", label: "PowerPoint 97-2003 (.ppt)", icon: "bi-file-earmark-ppt", mime: "application/vnd.ms-powerpoint" },
  { ext: "odp", label: "OpenDocument Slides", icon: "bi-file-earmark-slides", mime: "application/vnd.oasis.opendocument.presentation" },
  { ext: "png", label: "PNG image", icon: "bi-file-earmark-image", mime: "image/png", note: "First page only" },
  { ext: "jpg", label: "JPG image", icon: "bi-file-earmark-image", mime: "image/jpeg", note: "First page only" },
];
const OUT_BY_EXT = Object.fromEntries(OUTPUTS.map((o) => [o.ext, o]));

// input extension -> kind of document
const INPUT = {
  doc: "writer", docx: "writer", odt: "writer", rtf: "writer",
  html: "html", htm: "html",
  txt: "text", md: "text",
  xls: "calc", xlsx: "calc", ods: "calc",
  csv: "csv",
  ppt: "impress", pptx: "impress", odp: "impress",
  pdf: "pdf",
  png: "image", jpg: "image", jpeg: "image",
};

const WRITER_OUT = ["pdf", "docx", "doc", "odt", "rtf", "txt", "html", "epub", "png", "jpg"];
const CALC_OUT = ["pdf", "xlsx", "xls", "ods", "csv", "html", "png", "jpg"];
const MATRIX = {
  writer: WRITER_OUT,
  html: WRITER_OUT,
  text: WRITER_OUT,
  calc: CALC_OUT,
  csv: CALC_OUT,
  impress: ["pdf", "pptx", "ppt", "odp", "png", "jpg"],
  pdf: ["docx", "odt", "rtf", "txt", "html", "png", "jpg"],
  image: ["pdf", "png", "jpg"],
};
const PDF_TO_WRITER = new Set(["docx", "doc", "odt", "rtf", "html", "epub"]);
// PDF -> Word/ODT/RTF/HTML: "text" rebuilds an editable document from the PDF's real text (keeps every language correct);
// "layout" uses LibreOffice's PDF import (keeps the look, but text becomes frames and complex scripts can break).
const PDF_WORD_MODE = process.env.PDF_WORD_MODE === "layout" ? "layout" : "text";

// ============================================================
// Tool detection (once, at startup) — tells you exactly what is missing
// ============================================================
const caps = {
  engine: "none", // libreoffice | gotenberg | none
  soffice: null,
  pdftotext: false,
  pdftoppm: false,
  pdfunite: false,
  ocr: false,
  ocrLangs: [],
};

const popplerBin = (n) =>
  process.env.POPPLER_PATH
    ? path.join(process.env.POPPLER_PATH, process.platform === "win32" ? `${n}.exe` : n)
    : n;

const TESSERACT =
  process.env.TESSERACT_PATH ||
  (process.platform === "win32" ? "C:\\Program Files\\Tesseract-OCR\\tesseract.exe" : "tesseract");

function killTree(child) {
  if (!child || child.pid == null || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
      "error",
      () => {}
    );
    return;
  }
  const send = (sig) => {
    try {
      process.kill(-child.pid, sig); // whole process group (soffice spawns soffice.bin)
    } catch {
      try {
        child.kill(sig);
      } catch {
        /* already gone */
      }
    }
  };
  send("SIGTERM");
  setTimeout(() => send("SIGKILL"), 5000).unref();
}

function quickExec(cmd, args, timeoutMs = 25_000) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let timer;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ out, ...r });
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      return finish({ ok: false, enoent: true, code: -1 });
    }
    timer = setTimeout(() => {
      killTree(child);
      finish({ ok: false, enoent: false, code: -1 });
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => finish({ ok: false, enoent: e.code === "ENOENT", code: -1 }));
    child.on("close", (code) => finish({ ok: code === 0, enoent: false, code }));
  });
}

async function findSoffice() {
  const cands = [
    process.env.SOFFICE_PATH,
    ...(process.platform === "win32"
      ? [
          "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
          "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
        ]
      : process.platform === "darwin"
      ? ["/Applications/LibreOffice.app/Contents/MacOS/soffice"]
      : []),
    "soffice",
    "libreoffice",
  ].filter(Boolean);
  for (const c of cands) {
    if (path.isAbsolute(c)) {
      try {
        await fs.access(c);
        return c;
      } catch {
        continue;
      }
    }
    if ((await quickExec(c, ["--version"])).ok) return c;
  }
  return null;
}

const capsReady = (async () => {
  caps.soffice = await findSoffice();
  caps.pdftotext = !(await quickExec(popplerBin("pdftotext"), ["-v"])).enoent;
  caps.pdftoppm = !(await quickExec(popplerBin("pdftoppm"), ["-v"])).enoent;
  caps.pdfunite = !(await quickExec(popplerBin("pdfunite"), ["-v"])).enoent;
  const t = await quickExec(TESSERACT, ["--list-langs"]);
  if (!t.enoent && t.ok) {
    caps.ocr = true;
    caps.ocrLangs = t.out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("List of") && s !== "osd");
    if (!caps.ocrLangs.length) caps.ocr = false;
  }
  caps.engine = caps.soffice ? "libreoffice" : GOTENBERG_URL ? "gotenberg" : "none";

  console.log(`[DOC] engine: ${caps.engine}${caps.soffice ? ` (${caps.soffice})` : ""}`);
  if (caps.engine === "none")
    console.warn("[DOC] WARNING LibreOffice not found -> install it or set SOFFICE_PATH (office conversions disabled)");
  if (caps.engine === "gotenberg") console.log(`[DOC] Gotenberg ${GOTENBERG_URL}: office -> PDF only`);
  if (!caps.pdftotext) console.warn("[DOC] poppler (pdftotext) not found -> set POPPLER_PATH; PDF text falls back to LibreOffice");
  console.log(
    `[DOC] pdf text: ${caps.pdftotext} | pdf->image: ${caps.pdftoppm} | merge: ${caps.pdfunite} | OCR: ${
      caps.ocr ? caps.ocrLangs.join(",") : "off (install tesseract to enable)"
    }`
  );
})();

function targetsFor(ext) {
  const cat = INPUT[ext];
  if (!cat) return [];
  const norm = ext === "jpeg" ? "jpg" : ext;
  let list = MATRIX[cat].filter((t) => t !== norm);
  if (caps.engine === "gotenberg") {
    // Gotenberg only produces PDF from office files; PDF/image targets come from poppler
    if (["writer", "html", "text", "calc", "csv", "impress"].includes(cat)) list = list.filter((t) => t === "pdf");
    else if (cat === "pdf") list = list.filter((t) => (t === "txt" && caps.pdftotext) || (["png", "jpg"].includes(t) && caps.pdftoppm));
    else list = [];
  } else if (caps.engine === "none") {
    if (cat === "pdf") list = list.filter((t) => (t === "txt" && caps.pdftotext) || (["png", "jpg"].includes(t) && caps.pdftoppm));
    else list = [];
  }
  return list;
}

// ============================================================
// Upload handling  (streams to disk, never holds a document in RAM)
// ============================================================
const rmDir = (dir) =>
  dir ? fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) : Promise.resolve();

function decodeName(name = "document") {
  const fixed = Buffer.from(name, "latin1").toString("utf8"); // busboy hands UTF-8 names over as latin1
  return fixed.includes("\uFFFD") ? name : fixed;
}
const extOf = (name = "") => path.extname(name).slice(1).toLowerCase();

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      fs.mkdtemp(path.join(os.tmpdir(), "docfmt-job-")).then(
        (dir) => {
          req.workDir = dir;
          cb(null, dir);
        },
        (e) => cb(e)
      );
    },
    filename: (_req, file, cb) => cb(null, `input.${extOf(file.originalname)}`),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1, fields: 6 },
  fileFilter: (_req, file, cb) => {
    if (INPUT[extOf(file.originalname)]) return cb(null, true);
    const err = new Error(`Unsupported file type ".${extOf(file.originalname) || "?"}"`);
    err.status = 415;
    cb(err);
  },
});

// Check the real content matches the extension (rejects renamed / disguised files)
async function sniffOk(filePath, ext) {
  const fh = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(1024);
    const { bytesRead } = await fh.read(buf, 0, 1024, 0);
    if (!bytesRead) return false;
    const head = buf.subarray(0, bytesRead);
    const zip = head[0] === 0x50 && head[1] === 0x4b;
    const ole = bytesRead >= 4 && head.readUInt32BE(0) === 0xd0cf11e0;
    const rtf = head.subarray(0, 5).toString("latin1") === "{\\rtf";
    const textual = !head.includes(0);
    switch (ext) {
      case "pdf":
        return head.includes("%PDF-");
      case "png":
        return head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG";
      case "jpg":
      case "jpeg":
        return head[0] === 0xff && head[1] === 0xd8;
      case "docx": case "xlsx": case "pptx": case "odt": case "ods": case "odp": case "epub":
        return zip;
      case "ppt":
        return ole;
      case "doc":
        return ole || zip || rtf || textual;
      case "xls":
        return ole || zip || textual;
      case "rtf":
        return rtf;
      default:
        return textual; // txt, md, csv, html, htm
    }
  } finally {
    await fh.close();
  }
}

const receive = (req, res, next) =>
  upload.single("file")(req, res, async (err) => {
    if (err) {
      await rmDir(req.workDir);
      return next(err);
    }
    if (req.file) {
      let ok = false;
      try {
        ok = await sniffOk(req.file.path, extOf(req.file.originalname));
      } catch {
        ok = false;
      }
      if (!ok) {
        await rmDir(req.workDir);
        const e = new Error("The file content does not match its extension, or the file is empty or damaged.");
        e.status = 415;
        return next(e);
      }
    }
    next();
  });

// tiny per-IP limiter for uploads
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= RATE_PER_MIN) {
    res.set("Retry-After", "30");
    return res.status(429).json({ error: "Too many requests. Please wait a moment." });
  }
  arr.push(now);
  hits.set(req.ip, arr);
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of hits) if (!arr.some((t) => now - t < 60_000)) hits.delete(ip);
}, 60_000).unref();

// ============================================================
// Process helpers
// ============================================================
function run(cmd, args, { job, timeout = CONVERT_TIMEOUT_MS, cwd, maxOut = 200_000 } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
        env: { ...process.env, HOME: process.env.HOME || os.tmpdir() },
      });
    } catch (e) {
      return reject(new Error(`Could not start ${path.basename(cmd)}: ${e.message}`));
    }
    if (job) job.child = child;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeout);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      if (stdout.length < maxOut) stdout += d;
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < 20_000) stderr += d;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${path.basename(cmd)} (${e.code || e.message})`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (job) job.child = null;
      if (job?.cancelled) return reject(new Error("Cancelled"));
      if (timedOut) return reject(new Error("Conversion timed out"));
      resolve({ code, stdout, stderr });
    });
  });
}

// LibreOffice instances must not share a profile -> one persistent profile per slot (fast after the first run)
const slotFree = Array.from({ length: CONCURRENCY }, (_, i) => i);
const slotWaiters = [];
const acquireSlot = () =>
  new Promise((res) => (slotFree.length ? res(slotFree.pop()) : slotWaiters.push(res)));
function releaseSlot(i) {
  const w = slotWaiters.shift();
  if (w) w(i);
  else slotFree.push(i);
}
const profileDir = (slot) => path.join(os.tmpdir(), `docfmt-lo-${process.pid}-${slot}`);

async function runLibreOffice(job, slot, inputPath, outDir, convertTo, infilter) {
  await fs.mkdir(outDir, { recursive: true });
  const args = [
    `-env:UserInstallation=${pathToFileURL(profileDir(slot)).href}`,
    "--headless",
    "--invisible",
    "--nologo",
    "--nodefault",
    "--norestore",
    "--nolockcheck",
  ];
  if (infilter) args.push(`--infilter=${infilter}`);
  args.push("--convert-to", convertTo, "--outdir", outDir, inputPath);
  const r = await run(caps.soffice, args, { job });
  debug(`[LO ${job.id.slice(0, 8)}]`, (r.stdout || "").trim().split("\n").pop(), r.stderr.trim().split("\n").pop() || "");
  return r;
}

const loInfilter = (srcExt, cat, tgt) => {
  if (cat === "pdf") return PDF_TO_WRITER.has(tgt) || tgt === "txt" ? "writer_pdf_import" : null;
  if (cat === "html") return "HTML (StarWriter)"; // lets Writer export to docx/odt/... (not just Writer/Web)
  if (cat === "text") return "Text (encoded):UTF8";
  if (cat === "csv") return "Text - txt - csv (StarCalc):44,34,76,1"; // UTF-8 so every language survives
  return null;
};
const loTarget = (tgt, cat) => {
  if (tgt === "txt") return "txt:Text (encoded):UTF8";
  if (tgt === "csv") return "csv:Text - txt - csv (StarCalc):44,34,76,1";
  if (tgt === "html") return cat === "calc" || cat === "csv" ? "html:HTML (StarCalc)" : "html:XHTML Writer File:UTF8";
  return tgt;
};

const MIME_BY_IMG = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp" };

// LibreOffice writes pictures next to an .html file; fold them into the file so it opens anywhere
async function inlineHtmlAssets(htmlPath, dir) {
  let html = await fs.readFile(htmlPath, "utf8");
  const seen = new Map();
  const matches = [...html.matchAll(/\ssrc=(["'])([^"']+)\1/gi)];
  for (const m of matches) {
    const rel = m[2];
    if (/^(data:|https?:|\/\/)/i.test(rel) || seen.has(rel)) continue;
    const abs = path.resolve(dir, decodeURIComponent(rel));
    if (!abs.startsWith(path.resolve(dir) + path.sep)) continue;
    const mime = MIME_BY_IMG[extOf(abs)];
    if (!mime) continue;
    try {
      seen.set(rel, `data:${mime};base64,${(await fs.readFile(abs)).toString("base64")}`);
    } catch {
      /* missing asset: leave as is */
    }
  }
  for (const [rel, data] of seen) html = html.split(`"${rel}"`).join(`"${data}"`).split(`'${rel}'`).join(`'${data}'`);
  await fs.writeFile(htmlPath, html);
}

async function convertGotenberg(job, inputPath, outPath) {
  const form = new FormData();
  form.append("files", new Blob([await fs.readFile(inputPath)]), path.basename(inputPath));
  const res = await fetch(`${GOTENBERG_URL}/forms/libreoffice/convert`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(CONVERT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Gotenberg error ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  await fs.writeFile(outPath, Buffer.from(await res.arrayBuffer()));
}

// ============================================================
// Conversion
// ============================================================
async function convertFile(job) {
  const { srcExt, ext: tgt, inputPath, workDir } = job;
  const cat = INPUT[srcExt];
  const outPath = path.join(workDir, `output.${tgt}`);

  // fast paths for PDF input (poppler is much faster and more exact than LibreOffice)
  if (cat === "pdf" && tgt === "txt" && caps.pdftotext) {
    await run(popplerBin("pdftotext"), ["-layout", "-enc", "UTF-8", inputPath, outPath], { job });
    return outPath;
  }
  if (cat === "pdf" && (tgt === "png" || tgt === "jpg") && caps.pdftoppm) {
    const base = path.join(workDir, "page");
    await run(popplerBin("pdftoppm"), ["-f", "1", "-l", "1", "-r", "150", "-singlefile", tgt === "png" ? "-png" : "-jpeg", inputPath, base], { job });
    await fs.rename(`${base}.${tgt}`, outPath);
    return outPath;
  }

  if (caps.engine === "gotenberg") {
    await convertGotenberg(job, inputPath, outPath);
    return outPath;
  }
  if (caps.engine !== "libreoffice") throw new Error("LibreOffice is not installed on the server.");

  let loInput = inputPath;
  let loCat = cat;
  if (cat === "pdf" && PDF_TO_WRITER.has(tgt) && PDF_WORD_MODE === "text" && caps.pdftotext) {
    const reflow = path.join(workDir, "reflow.txt");
    await run(popplerBin("pdftotext"), ["-enc", "UTF-8", inputPath, reflow], { job });
    const txt = (await readUtf8(reflow).catch(() => "")).replace(/\f/g, "\n");
    if (txt.trim().length >= 10) {
      await fs.writeFile(reflow, txt);
      loInput = reflow; // real text found -> build the document from it
      loCat = "text";
    } // otherwise it is a scan: fall back to the layout import below (keeps the page images)
  }

  const outDir = path.join(workDir, "lo-out");
  const slot = await acquireSlot();
  try {
    if (job.cancelled) throw new Error("Cancelled");
    await runLibreOffice(job, slot, loInput, outDir, loTarget(tgt, loCat), loInfilter(srcExt, loCat, tgt));
  } finally {
    releaseSlot(slot);
  }
  const files = await fs.readdir(outDir).catch(() => []);
  const produced =
    files.find((f) => f === `${path.parse(loInput).name}.${tgt}`) || files.find((f) => f.toLowerCase().endsWith(`.${tgt}`));
  if (!produced) throw new Error("This file could not be converted. It may be password-protected, damaged or unsupported.");
  await fs.rename(path.join(outDir, produced), outPath);
  if (tgt === "html") await inlineHtmlAssets(outPath, outDir).catch(() => {});
  return outPath;
}

function pdfNoteFor(tgt) {
  return PDF_WORD_MODE === "text" && PDF_TO_WRITER.has(tgt) ? "Rebuilds editable text; layout is simplified" : null;
}

// PDF version of any result, used by the viewer for formats browsers cannot show (.odt, .xls, .ppt …)
function ensurePdf(job) {
  if (job.ext === "pdf") return Promise.resolve(job.outputPath);
  if (job.ext === "png" || job.ext === "jpg") return Promise.reject(Object.assign(new Error("No PDF preview for images"), { status: 404 }));
  if (job.ext === "epub") return Promise.reject(Object.assign(new Error("EPUB files cannot be previewed here. Download it to read."), { status: 415 }));
  if (!job.pdfPromise) {
    job.pdfPromise = (async () => {
      const dir = path.join(job.workDir, "pv");
      if (caps.engine === "gotenberg") {
        const out = path.join(dir, "output.pdf");
        await fs.mkdir(dir, { recursive: true });
        await convertGotenberg(job, job.outputPath, out);
        return out;
      }
      if (caps.engine !== "libreoffice") throw new Error("Preview needs LibreOffice on the server.");
      const slot = await acquireSlot();
      try {
        await runLibreOffice(job, slot, job.outputPath, dir, "pdf", INPUT[job.ext] === "csv" ? loInfilter(job.ext, "csv", "pdf") : null);
      } finally {
        releaseSlot(slot);
      }
      return path.join(dir, "output.pdf");
    })().catch((e) => {
      job.pdfPromise = null;
      throw e;
    });
  }
  return job.pdfPromise;
}

// ============================================================
// Text extraction (viewer "Text" tab)  +  optional OCR
// ============================================================
function htmlToText(html) {
  const ents = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6]|table|section)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ents[n.toLowerCase()] ?? m)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readUtf8(p) {
  const st = await fs.stat(p);
  if (st.size > 30 * 1024 * 1024) throw new Error("File is too large for the text view");
  return (await fs.readFile(p, "utf8")).replace(/^\uFEFF/, "");
}

async function pdfText(job, pdfPath) {
  if (caps.pdftotext) {
    const out = path.join(job.workDir, `pdftext-${crypto.randomBytes(3).toString("hex")}.txt`);
    await run(popplerBin("pdftotext"), ["-layout", "-enc", "UTF-8", pdfPath, out], { job });
    return (await readUtf8(out).catch(() => "")).replace(/\f/g, "\n\n");
  }
  if (caps.engine === "libreoffice") return viaLibreOffice(job, pdfPath, "txt:Text (encoded):UTF8", "txt", "writer_pdf_import");
  throw new Error("PDF text needs poppler (pdftotext) on the server.");
}

async function viaLibreOffice(job, filePath, spec, outExt, infilter = null) {
  if (caps.engine !== "libreoffice") throw new Error("Text view of this format needs LibreOffice on the server.");
  const dir = path.join(job.workDir, `tx-${crypto.randomBytes(3).toString("hex")}`);
  const slot = await acquireSlot();
  try {
    await runLibreOffice(job, slot, filePath, dir, spec, infilter);
  } finally {
    releaseSlot(slot);
  }
  const f = (await fs.readdir(dir).catch(() => [])).find((n) => n.toLowerCase().endsWith(`.${outExt}`));
  if (!f) throw new Error("Could not read the text of this file.");
  return readUtf8(path.join(dir, f));
}

async function ocrFile(job, lang) {
  if (!caps.ocr) throw new Error("OCR is not installed on the server (install Tesseract).");
  const dir = path.join(job.workDir, `ocr-${crypto.randomBytes(3).toString("hex")}`);
  await fs.mkdir(dir, { recursive: true });
  let pages = [];
  if (job.ext === "pdf") {
    if (!caps.pdftoppm) throw new Error("OCR of PDFs needs poppler (pdftoppm) on the server.");
    await run(popplerBin("pdftoppm"), ["-r", "200", "-png", "-f", "1", "-l", String(OCR_MAX_PAGES), job.outputPath, path.join(dir, "p")], { job });
    pages = (await fs.readdir(dir)).filter((f) => f.endsWith(".png")).sort();
  } else if (job.ext === "png" || job.ext === "jpg") {
    pages = [job.outputPath];
  } else {
    throw new Error("OCR is only available for PDF and image results.");
  }
  const parts = [];
  for (let i = 0; i < pages.length; i++) {
    const file = path.isAbsolute(pages[i]) ? pages[i] : path.join(dir, pages[i]);
    const r = await run(TESSERACT, [file, "stdout", "-l", lang], { job, timeout: 180_000, maxOut: 2_000_000 });
    if (r.code !== 0) throw new Error(`OCR failed: ${r.stderr.trim().split("\n").pop() || r.code}`);
    parts.push(pages.length > 1 ? `── Page ${i + 1} ──\n${r.stdout.trim()}` : r.stdout.trim());
  }
  return parts.join("\n\n");
}

const safeLang = (q) => {
  const wanted = String(q || "").trim();
  if (/^[A-Za-z_]{2,12}(\+[A-Za-z_]{2,12}){0,3}$/.test(wanted) && wanted.split("+").every((l) => caps.ocrLangs.includes(l))) return wanted;
  return caps.ocrLangs.includes(OCR_DEFAULT_LANG.split("+")[0]) ? OCR_DEFAULT_LANG : caps.ocrLangs[0] || "eng";
};

async function extractText(job, { ocr, lang }) {
  const ext = job.ext;
  let text = "";
  let method = "direct";
  let needsOcr = false;

  if (ocr) {
    text = await ocrFile(job, lang);
    method = "ocr";
  } else if (["txt", "md", "csv"].includes(ext)) {
    text = await readUtf8(job.outputPath);
  } else if (ext === "html") {
    text = htmlToText(await readUtf8(job.outputPath));
  } else if (ext === "pdf") {
    text = await pdfText(job, job.outputPath);
    method = "pdf text layer";
    needsOcr = text.trim().length < 10;
  } else if (ext === "png" || ext === "jpg") {
    needsOcr = true;
  } else if (ext === "epub") {
    throw Object.assign(new Error("Text view is not available for EPUB files. Download it to read."), { status: 415 });
  } else if (["docx", "doc", "odt", "rtf"].includes(ext)) {
    text = await viaLibreOffice(job, job.outputPath, "txt:Text (encoded):UTF8", "txt");
  } else if (["xlsx", "xls", "ods"].includes(ext)) {
    text = await viaLibreOffice(job, job.outputPath, "csv:Text - txt - csv (StarCalc):44,34,76,1", "csv");
    method = "first sheet";
  } else if (["pptx", "ppt", "odp"].includes(ext)) {
    text = await pdfText(job, await ensurePdf(job));
  }

  text = text.replace(/\r\n/g, "\n");
  const truncated = text.length > TEXT_LIMIT;
  if (truncated) text = text.slice(0, TEXT_LIMIT);
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { text, chars: text.length, words, truncated, method, needsOcr: needsOcr && caps.ocr, ocrAvailable: caps.ocr };
}

// ============================================================
// Job store, queue and lifecycle
// ============================================================
const jobs = new Map();
const queue = [];
let active = 0;

async function dropJob(job) {
  job.cancelled = true;
  const qi = queue.indexOf(job.id);
  if (qi >= 0) queue.splice(qi, 1);
  killTree(job.child);
  jobs.delete(job.id);
  await rmDir(job.workDir);
  refreshQueue();
}

function refreshQueue() {
  queue.forEach((id, i) => {
    const j = jobs.get(id);
    if (!j) return;
    j.queuePosition = i + 1;
    j.message = `Waiting in queue — position ${i + 1}`;
  });
}

function pump() {
  while (active < CONCURRENCY && queue.length) {
    const job = jobs.get(queue.shift());
    if (!job || job.cancelled) continue;
    active++;
    runJob(job)
      .catch(async (err) => {
        if (job.cancelled) return rmDir(job.workDir);
        console.error(`[DOC ${job.id.slice(0, 8)}] FAILED: ${err.message}`);
        job.status = "error";
        job.message = err.message;
        job.progress = 0;
        job.expiresAt = Date.now() + JOB_TTL_MS;
        await rmDir(job.workDir);
      })
      .finally(() => {
        active--;
        pump();
      });
  }
  refreshQueue();
}

async function runJob(job) {
  job.status = "processing";
  job.queuePosition = 0;
  job.progress = 12;
  job.message = "Converting";
  const creep = setInterval(() => {
    if (job.progress < 90) job.progress += Math.max(1, (90 - job.progress) * 0.1);
  }, 600);
  try {
    const outPath = await convertFile(job);
    const st = await fs.stat(outPath).catch(() => null);
    if (!st || st.size === 0) throw new Error("The converted file is empty.");
    await fs.rm(job.inputPath, { force: true }).catch(() => {});
    job.outputPath = outPath;
    job.sizeBytes = st.size;
    job.mime = OUT_BY_EXT[job.ext].mime;
    job.status = "done";
    job.progress = 100;
    job.message = "Ready";
    job.expiresAt = Date.now() + JOB_TTL_MS;
    console.log(`[DOC ${job.id.slice(0, 8)}] ${job.srcExt} -> ${job.ext} (${(st.size / 1048576).toFixed(2)} MB)`);
  } finally {
    clearInterval(creep);
  }
}

async function sweepStaleDirs(maxAgeMs) {
  const live = new Set([...jobs.values()].map((j) => j.workDir));
  let names = [];
  try {
    names = await fs.readdir(os.tmpdir());
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith("docfmt-job-") && !n.startsWith("docfmt-lo-")) continue;
    const p = path.join(os.tmpdir(), n);
    if (live.has(p) || n.startsWith(`docfmt-lo-${process.pid}-`)) continue;
    try {
      if (Date.now() - (await fs.stat(p)).mtimeMs > maxAgeMs) await rmDir(p);
    } catch {
      /* ignore */
    }
  }
}
sweepStaleDirs(10 * 60_000);
setInterval(() => sweepStaleDirs(60 * 60_000), 30 * 60_000).unref();
setInterval(() => {
  const now = Date.now();
  for (const job of [...jobs.values()]) if (job.expiresAt && job.expiresAt < now) dropJob(job);
}, 30_000).unref();

export async function shutdownDocumentFormatter() {
  for (const job of [...jobs.values()]) await dropJob(job);
  for (let i = 0; i < CONCURRENCY; i++) await rmDir(profileDir(i));
}

// ============================================================
// ROUTES
// ============================================================
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
router.param("jobId", (req, res, next, id) => {
  if (!UUID_RE.test(id)) return res.status(400).json({ error: "Invalid job id" });
  req.job = jobs.get(id) || null;
  next();
});

const view = (j) => ({
  status: j.status,
  progress: Math.round(j.progress),
  message: j.message,
  queuePosition: j.queuePosition || 0,
  outputName: j.outputName || null,
  ext: j.ext,
  srcExt: j.srcExt || null,
  sizeBytes: j.sizeBytes || 0,
});

const touch = (j) => (j.expiresAt = Date.now() + JOB_TTL_MS);

// GET /formats — everything the UI needs to build itself
router.get("/formats", async (_req, res) => {
  await capsReady;
  res.set("Cache-Control", "no-store").json({
    formats: OUTPUTS.map(({ ext, label, icon, note }) => ({ ext, label, icon, note: note || null })),
    inputFormats: Object.keys(INPUT),
    matrix: Object.fromEntries(Object.keys(INPUT).map((e) => [e, targetsFor(e)])),
    pdfNotes: Object.fromEntries(MATRIX.pdf.map((t) => [t, pdfNoteFor(t)]).filter(([, n]) => n)),
    limits: { maxMb: MAX_MB, maxFiles: MAX_FILES, ttlMin: Math.round(JOB_TTL_MS / 60_000) },
    capabilities: {
      engine: caps.engine,
      pdfText: caps.pdftotext,
      merge: caps.pdfunite,
      ocr: caps.ocr,
      ocrLangs: caps.ocrLangs,
      ocrDefault: safeLang(""),
    },
  });
});

// POST /convert — multipart: file, targetFormat
router.post("/convert", rateLimit, receive, async (req, res) => {
  await capsReady;
  if (!req.file) {
    await rmDir(req.workDir);
    return res.status(400).json({ error: "No file uploaded" });
  }
  const original = decodeName(req.file.originalname);
  const srcExt = extOf(original);
  const target = String(req.body?.targetFormat || "").toLowerCase();
  const allowed = targetsFor(srcExt);

  const refuse = async (code, msg) => {
    await rmDir(req.workDir);
    return res.status(code).json({ error: msg });
  };
  if (!allowed.length)
    return refuse(503, caps.engine === "none" ? "The server has no converter installed (LibreOffice is missing)." : `".${srcExt}" cannot be converted here.`);
  if (!allowed.includes(target)) return refuse(400, `Cannot convert .${srcExt} to .${target || "?"}`);
  if (queue.length >= MAX_QUEUE) return refuse(503, "The server is busy. Please try again in a few minutes.");

  const base = path.parse(original).name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 100) || "document";
  const id = crypto.randomUUID();
  const job = {
    id,
    status: "queued",
    progress: 4,
    message: "Queued",
    queuePosition: 0,
    srcExt,
    ext: target,
    inputPath: req.file.path,
    workDir: req.workDir,
    outputPath: null,
    outputName: `${base}.${target}`,
    sizeBytes: 0,
    mime: null,
    child: null,
    cancelled: false,
    textCache: new Map(),
    pdfPromise: null,
    expiresAt: Date.now() + CONVERT_TIMEOUT_MS * 2 + JOB_TTL_MS, // safety net while queued / running
  };
  jobs.set(id, job);
  queue.push(id);
  console.log(`[DOC ${id.slice(0, 8)}] ${original} (${(req.file.size / 1048576).toFixed(1)} MB) ${srcExt} -> ${target}`);
  res.status(202).json({ jobId: id });
  pump();
});

// POST /merge — { jobIds: [...] } finished PDF jobs -> one PDF
router.post("/merge", async (req, res) => {
  await capsReady;
  const ids = Array.isArray(req.body?.jobIds) ? req.body.jobIds : [];
  if (!caps.pdfunite) return res.status(503).json({ error: "Merging needs poppler (pdfunite) on the server." });
  if (ids.length < 2 || ids.length > MAX_FILES || !ids.every((i) => UUID_RE.test(i)))
    return res.status(400).json({ error: "Choose at least two finished PDF files to merge." });
  const parts = ids.map((i) => jobs.get(i));
  if (parts.some((j) => !j || j.status !== "done" || j.ext !== "pdf"))
    return res.status(400).json({ error: "Every file must be a finished PDF (it may have expired)." });

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "docfmt-job-"));
  const outPath = path.join(workDir, "output.pdf");
  try {
    const r = await run(popplerBin("pdfunite"), [...parts.map((j) => j.outputPath), outPath], { timeout: 120_000 });
    const st = await fs.stat(outPath).catch(() => null);
    if (r.code !== 0 || !st || !st.size) throw new Error(r.stderr.trim().split("\n").pop() || "Merge failed");
    parts.forEach(touch);
    const id = crypto.randomUUID();
    jobs.set(id, {
      id, status: "done", progress: 100, message: "Ready", queuePosition: 0, srcExt: "pdf", ext: "pdf",
      workDir, outputPath: outPath, outputName: "merged.pdf", sizeBytes: st.size, mime: OUT_BY_EXT.pdf.mime,
      child: null, cancelled: false, textCache: new Map(), pdfPromise: null, expiresAt: Date.now() + JOB_TTL_MS,
    });
    res.status(201).json({ jobId: id, ...view(jobs.get(id)) });
  } catch (e) {
    await rmDir(workDir);
    res.status(500).json({ error: e.message });
  }
});

// GET /:jobId — poll status
router.get("/:jobId", (req, res) => {
  if (!req.job) return res.status(404).json({ error: "Job not found or expired" });
  res.set("Cache-Control", "no-store").json(view(req.job));
});

function serveFile(req, res, filePath, mime, name, attachment) {
  touch(req.job);
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  if (!attachment && /html/.test(mime)) res.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  if (attachment) res.attachment(name);
  else res.setHeader("Content-Disposition", "inline");
  res.type(mime);
  res.sendFile(filePath, { dotfiles: "allow", acceptRanges: true }, (err) => {
    if (err && !res.headersSent) res.status(err.status || 500).end();
    else if (err && err.code !== "ECONNABORTED") debug("[SEND]", err.message);
  });
}
const ready = (req, res) => {
  if (!req.job || req.job.status !== "done" || !req.job.outputPath) {
    res.status(404).json({ error: "Result not ready or expired" });
    return false;
  }
  return true;
};

router.get("/:jobId/preview", (req, res) => ready(req, res) && serveFile(req, res, req.job.outputPath, req.job.mime, req.job.outputName, false));
router.get("/:jobId/download", (req, res) => ready(req, res) && serveFile(req, res, req.job.outputPath, req.job.mime, req.job.outputName, true));

// GET /:jobId/pdf — PDF rendering of the result (viewer fallback for .odt/.xls/.ppt/…)
router.get("/:jobId/pdf", async (req, res) => {
  if (!ready(req, res)) return;
  try {
    const p = await ensurePdf(req.job);
    serveFile(req, res, p, "application/pdf", req.job.outputName.replace(/\.[^.]+$/, ".pdf"), false);
  } catch (e) {
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message });
  }
});

// GET /:jobId/text?ocr=1&lang=eng — readable text of the result
router.get("/:jobId/text", async (req, res) => {
  if (!ready(req, res)) return;
  await capsReady;
  const job = req.job;
  const ocr = req.query.ocr === "1";
  const lang = ocr ? safeLang(req.query.lang) : "";
  const key = ocr ? `ocr:${lang}` : "text";
  try {
    if (!job.textCache.has(key)) {
      job.textCache.set(
        key,
        extractText(job, { ocr, lang }).catch((e) => {
          job.textCache.delete(key);
          throw e;
        })
      );
    }
    touch(job);
    res.set("Cache-Control", "no-store").json(await job.textCache.get(key));
  } catch (e) {
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message });
  }
});

// POST /:jobId/cancel and /:jobId/cleanup — stop work and delete files
const drop = async (req, res) => {
  if (req.job) await dropJob(req.job);
  res.json({ ok: true });
};
router.post("/:jobId/cancel", drop);
router.post("/:jobId/cleanup", drop);

export default router;