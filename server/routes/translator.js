import { Router } from "express";
import crypto from "crypto";

// ---------------------------------------------------------------------------
// Free, key-less translation pipeline.
//   Engine 1  Google "gtx" web endpoint  (own client: dictionary, alternatives,
//             transliteration, spell-fix, examples, definitions, confidence)
//   Engine 2  google-translate-api-x     (optional, only if installed)
//   Engine 3  MyMemory                   (free, optional MYMEMORY_EMAIL = more quota)
// Smart chunking + parallel workers + retries + host failover + LRU cache.
// ---------------------------------------------------------------------------
let gta = null;
try {
  gta = await import("google-translate-api-x");
} catch {
  /* optional */
}

const router = Router();

const CODES = new Set(
  (
    "auto af sq am ar hy as ay az bm eu be bn bho bs bg ca ceb ny zh-CN zh-TW co hr cs da dv doi nl en eo et ee tl fi fr fy " +
    "gl ka de el gn gu ht ha haw iw hi hmn hu is ig ilo id ga it ja jw kn kk km rw gom ko kri ku ckb ky lo la lv ln lt lg " +
    "lb mk mai mg ms ml mt mi mr mni-Mtei lus mn my ne no or om ps fa pl pt pa qu ro ru sm sa gd nso sr st sn sd si sk sl " +
    "so es su sw sv tg ta tt te th ti ts tr tk ak uk ur ug uz vi cy xh yi yo zu"
  ).split(" ")
);
const ALIAS = { he: "iw", zh: "zh-CN", jv: "jw", fil: "tl", nb: "no" };
const normLang = (c) => {
  const v = ALIAS[c] || c;
  return CODES.has(v) ? v : null;
};

const MAX_CHARS = Number(process.env.TR_MAX_CHARS || 30000);
const CHUNK_ENC = 3000; // max URL-encoded size of one upstream request
const CONCURRENCY = 4;
const CACHE_MAX = 800;
const CACHE_TTL = 60 * 60_000;
const RATE_PER_MIN = Number(process.env.TR_RATE_PER_MIN || 240);
const HOSTS = ["translate.googleapis.com", "translate.google.com"];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// ---------------- tiny helpers ----------------
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");
const encLen = (s) => encodeURIComponent(s).length;
const byteLen = (s) => Buffer.byteLength(s, "utf8");
const stripTags = (s) => String(s).replace(/<[^>]+>/g, "").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const cache = new Map();
const cget = (k) => {
  const h = cache.get(k);
  if (!h) return null;
  if (h.exp < Date.now()) return cache.delete(k), null;
  cache.delete(k);
  cache.set(k, h); // refresh LRU position
  return h.v;
};
const cset = (k, v) => {
  cache.set(k, { v, exp: Date.now() + CACHE_TTL });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
};

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  let e = hits.get(req.ip);
  if (!e || e.reset < now) hits.set(req.ip, (e = { n: 0, reset: now + 60_000 }));
  if (++e.n > RATE_PER_MIN) return res.status(429).json({ error: "Too many requests, slow down a little" });
  next();
}
setInterval(() => {
  const n = Date.now();
  for (const [k, v] of hits) if (v.reset < n) hits.delete(k);
}, 60_000).unref();

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    const status = err.status || 500;
    if (status >= 500) console.error("[TRANSLATOR]", err.message);
    res.status(status).json({ error: err.message || "Translation failed" });
  });

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    })
  );
  return out;
}

// ---------------- smart splitter ----------------
// Keeps paragraphs, then sentences, then words; packs pieces up to `limit`.
function splitText(text, limit = CHUNK_ENC, measure = encLen) {
  const pieces = [];
  for (const part of text.split(/(\n+)/)) {
    if (measure(part) <= limit) {
      pieces.push(part);
      continue;
    }
    for (const s of part.split(/(?<=[.!?…।॥。！？؟])\s+/)) {
      if (measure(s) <= limit) {
        pieces.push(s + " ");
        continue;
      }
      let cur = "";
      for (const w of s.split(/(\s+)/)) {
        if (cur && measure(cur + w) > limit) pieces.push(cur), (cur = "");
        if (measure(w) > limit) {
          for (const ch of w) {
            if (measure(cur + ch) > limit) pieces.push(cur), (cur = "");
            cur += ch;
          }
        } else cur += w;
      }
      if (cur) pieces.push(cur);
    }
  }
  const chunks = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && measure(cur + p) > limit) chunks.push(cur), (cur = "");
    cur += p;
  }
  if (cur) chunks.push(cur);
  return chunks.filter((c) => c.trim());
}

// ---------------- Engine 1: Google gtx ----------------
async function getJson(buildUrl, headers = {}) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(buildUrl(i), {
        headers: { "User-Agent": UA, Accept: "application/json", ...headers },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) return await r.json();
      last = new Error(`HTTP ${r.status}`);
      last.status = r.status;
    } catch (e) {
      last = e;
    }
    if (last.status === 400) break;
    await sleep(250 * 2 ** i);
  }
  throw last;
}

function parseGtx(d, rich) {
  const segs = Array.isArray(d?.[0]) ? d[0] : [];
  let text = "";
  const tt = [];
  const ts = [];
  for (const s of segs) {
    if (!Array.isArray(s)) continue;
    if (s[0] != null) text += s[0];
    else {
      if (s[2]) tt.push(s[2]);
      if (s[3]) ts.push(s[3]);
    }
  }
  if (!text) throw new Error("empty response");

  const out = {
    text,
    src: typeof d[2] === "string" ? d[2] : null,
    confidence: typeof d[6] === "number" ? d[6] : null,
    tt: tt.join(" "),
    ts: ts.join(" "),
  };

  if (rich) {
    const arr = (x) => (Array.isArray(x) ? x : []);
    out.dictionary = arr(d[1])
      .slice(0, 6)
      .map((e) => ({
        pos: e?.[0],
        entries: arr(e?.[2])
          .slice(0, 8)
          .map((x) => ({ word: x?.[0], reverse: arr(x?.[1]).slice(0, 5) }))
          .filter((x) => x.word),
      }))
      .filter((e) => e.pos && e.entries.length);
    out.alternatives = arr(d[5]?.[0]?.[2])
      .map((a) => a?.[0])
      .filter((a) => typeof a === "string" && a !== text)
      .slice(0, 6);
    const corr = d[7]?.[1] ?? d[7]?.[0];
    if (typeof corr === "string") out.correction = stripTags(corr);
    out.definitions = arr(d[12])
      .slice(0, 4)
      .map((p) => ({ pos: p?.[0], items: arr(p?.[1]).slice(0, 3).map((x) => x?.[0]).filter(Boolean) }))
      .filter((p) => p.pos && p.items.length);
    out.examples = arr(d[13]?.[0])
      .slice(0, 4)
      .map((x) => stripTags(x?.[0] || ""))
      .filter(Boolean);
  }
  return out;
}

async function viaGtx(chunk, from, to, rich) {
  const dts = ["t", "rm", ...(rich ? ["bd", "at", "ex", "md", "qca"] : [])];
  const build = (i) => {
    const qs = new URLSearchParams({ client: "gtx", sl: from, tl: to, hl: "en", ie: "UTF-8", oe: "UTF-8", dj: "0" });
    dts.forEach((d) => qs.append("dt", d));
    qs.set("q", chunk);
    return `https://${HOSTS[i % HOSTS.length]}/translate_a/single?${qs}`;
  };
  return parseGtx(await getJson(build), rich);
}

// ---------------- Engine 2: google-translate-api-x (optional) ----------------
async function viaPackage(chunk, from, to) {
  const fn = gta?.translate || gta?.default;
  if (!fn) throw new Error("package not installed");
  const r = await fn(chunk, { from, to, autoCorrect: false });
  if (!r?.text) throw new Error("empty response");
  return { text: r.text, src: r.from?.language?.iso || null, tt: "", ts: "" };
}

// ---------------- Engine 3: MyMemory ----------------
const MM = { iw: "he", jw: "jv", tl: "fil" };
async function viaMyMemory(chunk, from, to) {
  const mm = (c) => MM[c] || c;
  const pair = `${from === "auto" ? "Autodetect" : mm(from)}|${mm(to)}`;
  const parts = await pool(splitText(chunk, 450, byteLen), 3, async (p) => {
    const qs = new URLSearchParams({ q: p, langpair: pair });
    if (process.env.MYMEMORY_EMAIL) qs.set("de", process.env.MYMEMORY_EMAIL);
    const d = await getJson(() => `https://api.mymemory.translated.net/get?${qs}`);
    if (Number(d?.responseStatus) !== 200 || !d?.responseData?.translatedText) {
      throw new Error(d?.responseDetails || "MyMemory failed");
    }
    return d.responseData.translatedText;
  });
  return { text: parts.join(" "), src: null, tt: "", ts: "" };
}

// ---------------- Orchestrator ----------------
async function translateText(text, from, to, rich = false) {
  const key = `${rich ? 1 : 0}|${from}|${to}|${sha(text)}`;
  const hit = cget(key);
  if (hit) return { ...hit, cached: true };

  const chunks = splitText(text);
  if (!chunks.length) throw new HttpError(400, "Text required");
  const richOne = rich && chunks.length === 1 && text.length <= 500;

  const outs = await pool(chunks, CONCURRENCY, async (c) => {
    try {
      return { ...(await viaGtx(c, from, to, richOne)), engine: "google" };
    } catch {
      try {
        return { ...(await viaPackage(c, from, to)), engine: "google-alt" };
      } catch {
        try {
          return { ...(await viaMyMemory(c, from, to)), engine: "mymemory" };
        } catch {
          throw new HttpError(502, "Translation service is busy, please try again in a moment");
        }
      }
    }
  });

  // re-join chunks keeping the original whitespace/newlines between them
  let translated = "";
  outs.forEach((o, i) => {
    translated += o.text.replace(/\s+$/, "") + (i < outs.length - 1 ? chunks[i].match(/\s*$/)[0] : "");
  });

  const first = outs[0];
  const result = {
    translatedText: translated.trim(),
    detectedSource: first.src || (from !== "auto" ? from : null),
    confidence: first.confidence,
    translit: {
      target: outs.map((o) => o.tt).filter(Boolean).join(" "),
      source: outs.map((o) => o.ts).filter(Boolean).join(" "),
    },
    engine: outs.find((o) => o.engine !== "google")?.engine || "google",
  };

  if (richOne) {
    const same = first.correction && first.correction.toLowerCase() === text.trim().toLowerCase();
    result.correction = first.correction && !same ? first.correction : null;
    result.alternatives = first.alternatives || [];
    result.dictionary = first.dictionary || [];
    result.definitions = first.definitions || [];
    result.examples = first.examples || [];
  }

  cset(key, result);
  return result;
}

// ---------------- Routes ----------------
router.use(rateLimit);

function readInput(body) {
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) throw new HttpError(400, "Text required");
  if (text.length > MAX_CHARS) throw new HttpError(413, `Text too long (max ${MAX_CHARS.toLocaleString()} characters)`);
  const from = normLang(body.from || "auto");
  if (!from) throw new HttpError(400, "Unsupported source language");
  return { text, from };
}

// POST /api/translator/translate  { text, from, to }
router.post(
  "/translate",
  wrap(async (req, res) => {
    const { text, from } = readInput(req.body);
    const to = normLang(req.body.to);
    if (!to || to === "auto") throw new HttpError(400, "Target language required");
    res.json(await translateText(text, from, to, true));
  })
);

// POST /api/translator/batch  { text, from, targets: ["fr","hi",...] }  (max 8)
router.post(
  "/batch",
  wrap(async (req, res) => {
    const { text, from } = readInput(req.body);
    const targets = [...new Set((req.body.targets || []).map(normLang).filter((c) => c && c !== "auto"))].slice(0, 8);
    if (!targets.length) throw new HttpError(400, "Choose at least one target language");
    const results = await pool(targets, 3, async (to) => {
      try {
        const r = await translateText(text, from, to, false);
        return { to, translatedText: r.translatedText, translit: r.translit.target, detectedSource: r.detectedSource };
      } catch (e) {
        return { to, error: e.message };
      }
    });
    res.json({ results });
  })
);

// GET /api/translator/speak?text=...&to=ml   -> audio/mpeg (fallback when browser has no voice)
router.get(
  "/speak",
  wrap(async (req, res) => {
    const text = String(req.query.text || "").trim().slice(0, 200);
    const to = normLang(String(req.query.to || ""));
    if (!text || !to || to === "auto") throw new HttpError(400, "Text and language required");
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(to)}&q=${encodeURIComponent(text)}`;
    const r = await fetch(url, {
      headers: { "User-Agent": UA, Referer: "https://translate.google.com/" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new HttpError(502, "Voice service unavailable");
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=86400" });
    res.send(Buffer.from(await r.arrayBuffer()));
  })
);

// POST /api/translator/handwriting  { strokes:[{x:[],y:[],t:[]}], language, width, height }
const HW_LANG = { auto: "en", "zh-CN": "zh_CN", "zh-TW": "zh_TW" };
router.post(
  "/handwriting",
  wrap(async (req, res) => {
    const { strokes, language = "en", width = 600, height = 240 } = req.body || {};
    const ok =
      Array.isArray(strokes) &&
      strokes.length > 0 &&
      strokes.length <= 200 &&
      strokes.every(
        (s) =>
          Array.isArray(s?.x) &&
          s.x.length > 0 &&
          s.x.length <= 2000 &&
          s.x.length === s.y?.length &&
          s.x.length === s.t?.length &&
          [...s.x, ...s.y, ...s.t].every(Number.isFinite)
      );
    if (!ok) throw new HttpError(400, "Strokes required");

    const lang = normLang(language) || "en";
    const payload = {
      app_version: 0.4,
      api_level: "537.36",
      device: "Chrome",
      input_type: 0,
      options: "enable_pre_space",
      requests: [
        {
          writing_guide: { writing_area_width: Number(width) || 600, writing_area_height: Number(height) || 240 },
          pre_context: "",
          max_num_results: 8,
          max_completions: 0,
          language: HW_LANG[lang] || lang,
          ink: strokes.map((s) => [s.x, s.y, s.t]),
        },
      ],
    };
    const r = await fetch("https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new HttpError(502, "Handwriting service unavailable");
    const data = await r.json();
    if (data?.[0] !== "SUCCESS") throw new HttpError(502, "Could not read the handwriting");
    res.json({ candidates: data?.[1]?.[0]?.[1] || [] });
  })
);

export default router;