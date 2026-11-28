import { API_URL } from "../config/env";
import React, { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { QRCodeSVG } from "qrcode.react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

const API = API_URL;
const EP = `${API}/api/link-to-qr`;
const MIND_SRC = "https://cdn.jsdelivr.net/npm/mind-ar@1.2.2/dist/mindar-image.prod.js";
const MAX_MB = 200;
const HIST_KEY = "linkqr:history:v1";

/* ───────────── logging (browser console) ───────────── */
const log = {
  info: (m, ...a) => console.log(`%c[LinkToQr]%c ℹ ${m}`, "color:#10b981;font-weight:700", "", ...a),
  ok: (m, ...a) => console.log(`%c[LinkToQr]%c ✔ ${m}`, "color:#10b981;font-weight:700", "color:#059669", ...a),
  warn: (m, ...a) => console.warn(`[LinkToQr] ⚠ ${m}`, ...a),
  err: (m, ...a) => console.error(`[LinkToQr] ✖ ${m}`, ...a),
};

/* ───────────── content types ───────────── */
const TYPES = [
  { id: "url", label: "Link", icon: "bi-link-45deg" },
  { id: "text", label: "Text", icon: "bi-fonts" },
  { id: "wifi", label: "Wi-Fi", icon: "bi-wifi" },
  { id: "contact", label: "Contact", icon: "bi-person-vcard" },
  { id: "email", label: "Email", icon: "bi-envelope" },
  { id: "phone", label: "Phone", icon: "bi-telephone" },
  { id: "sms", label: "SMS", icon: "bi-chat-dots" },
  { id: "whatsapp", label: "WhatsApp", icon: "bi-whatsapp" },
];
const EC = [
  { id: "L", label: "Low", sub: "7% · least dense" },
  { id: "M", label: "Medium", sub: "15%" },
  { id: "Q", label: "Quartile", sub: "25%" },
  { id: "H", label: "High", sub: "30% · best w/ logo" },
];
const BYTE_CAP = { L: 2953, M: 2331, Q: 1663, H: 1273 };

const INIT = {
  url: "", text: "", ssid: "", wpass: "", wsec: "WPA", whidden: false,
  cname: "", corg: "", ctitle: "", cphone: "", cemail: "", cweb: "", caddr: "",
  eto: "", esub: "", ebody: "", phone: "", smsTo: "", smsMsg: "", waTo: "", waMsg: "",
};

const wifiEsc = (s) => String(s).replace(/([\\;,:"])/g, "\\$1");
const vEsc = (s) => String(s).replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
const digits = (s) => String(s).replace(/[^\d+]/g, "");

function normalizeUrl(raw) {
  const s = raw.trim();
  if (!s) return { value: "" };
  const u = (() => {
    try { return new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); } catch { return null; }
  })();
  if (!u || !["http:", "https:"].includes(u.protocol) || !u.hostname.includes(".") && u.hostname !== "localhost")
    return { value: "", error: "Enter a valid link, e.g. https://example.com" };
  return { value: u.href, warn: u.protocol === "http:" ? "Link is not HTTPS — some phones show a warning." : null };
}

function buildPayload(type, f) {
  switch (type) {
    case "url": return normalizeUrl(f.url);
    case "text": return { value: f.text };
    case "wifi":
      if (!f.ssid.trim()) return { value: "" };
      if (f.wsec !== "nopass" && !f.wpass) return { value: "", error: "Enter the Wi-Fi password (or choose “No password”)" };
      return { value: `WIFI:T:${f.wsec};S:${wifiEsc(f.ssid)};${f.wsec === "nopass" ? "" : `P:${wifiEsc(f.wpass)};`}${f.whidden ? "H:true;" : ""};` };
    case "contact":
      if (!f.cname.trim() && !f.cphone.trim() && !f.cemail.trim()) return { value: "" };
      return {
        value: ["BEGIN:VCARD", "VERSION:3.0", `FN:${vEsc(f.cname)}`, f.corg && `ORG:${vEsc(f.corg)}`, f.ctitle && `TITLE:${vEsc(f.ctitle)}`,
          f.cphone && `TEL:${digits(f.cphone)}`, f.cemail && `EMAIL:${f.cemail.trim()}`, f.cweb && `URL:${f.cweb.trim()}`,
          f.caddr && `ADR:;;${vEsc(f.caddr)};;;;`, "END:VCARD"].filter(Boolean).join("\n"),
      };
    case "email": {
      if (!f.eto.trim()) return { value: "" };
      if (!/^\S+@\S+\.\S+$/.test(f.eto.trim())) return { value: "", error: "Enter a valid email address" };
      const q = [f.esub && `subject=${encodeURIComponent(f.esub)}`, f.ebody && `body=${encodeURIComponent(f.ebody)}`].filter(Boolean).join("&");
      return { value: `mailto:${f.eto.trim()}${q ? `?${q}` : ""}` };
    }
    case "phone": return { value: digits(f.phone) ? `tel:${digits(f.phone)}` : "" };
    case "sms": return { value: digits(f.smsTo) ? `SMSTO:${digits(f.smsTo)}:${f.smsMsg}` : "" };
    case "whatsapp": return { value: digits(f.waTo) ? `https://wa.me/${digits(f.waTo).replace("+", "")}${f.waMsg ? `?text=${encodeURIComponent(f.waMsg)}` : ""}` : "" };
    default: return { value: "" };
  }
}

/* ───────────── scannability engine ───────────── */
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

function scanReport({ fg, bg, bytes, level, logo, margin }) {
  let s = 100;
  const tips = [];
  const cr = contrast(fg, bg);
  if (lum(fg) > lum(bg)) { s -= 25; tips.push("Inverted colours (light on dark) fail on many scanners."); }
  if (cr < 3) { s -= 50; tips.push("Contrast is too low — darken the code or lighten the background."); }
  else if (cr < 4.5) { s -= 20; tips.push("Contrast is on the low side."); }
  if (bytes > 900) { s -= 30; tips.push("Very dense code — shorten the content."); }
  else if (bytes > 600) { s -= 20; tips.push("Dense code — a shorter link scans faster."); }
  else if (bytes > 300) s -= 10;
  if (logo) s -= 8;
  if (!margin) { s -= 15; tips.push("Quiet zone is off — turn on margin for reliable scans."); }
  s = Math.max(0, Math.min(100, Math.round(s)));
  return { score: s, tips, label: s >= 85 ? "Excellent" : s >= 65 ? "Good" : s >= 40 ? "Risky" : "Poor", cls: s >= 65 ? "" : s >= 40 ? "warn" : "bad" };
}

/* ───────────── browser helpers ───────────── */
const readDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("Image could not be read")); i.src = src; });
let mindPromise;
const loadMind = () =>
  (mindPromise ||= new Promise((res, rej) => {
    if (window.MINDAR?.IMAGE?.Compiler) return res();
    const s = document.createElement("script");
    s.src = MIND_SRC;
    s.onload = () => (window.MINDAR?.IMAGE?.Compiler ? res() : rej(new Error("AR compiler loaded but unavailable")));
    s.onerror = () => { mindPromise = null; rej(new Error("Couldn't load the AR compiler (check your internet connection)")); };
    document.head.appendChild(s);
  }));

async function compileTarget(file, onPct, signal) {
  await loadMind();
  if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
  // downscale (faster compile, same tracking) — keeps aspect ratio
  const raw = await loadImg(URL.createObjectURL(file));
  const k = Math.min(1, 1024 / Math.max(raw.width, raw.height));
  const cv = document.createElement("canvas");
  cv.width = Math.round(raw.width * k); cv.height = Math.round(raw.height * k);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(raw, 0, 0, cv.width, cv.height);
  const img = await loadImg(cv.toDataURL("image/jpeg", 0.92));
  const c = new window.MINDAR.IMAGE.Compiler();
  await c.compileImageTargets([img], (p) => onPct(Math.min(100, Math.round(p))));
  const buf = await c.exportData();
  return new Blob([buf], { type: "application/octet-stream" });
}

function postForm(url, fd, onPct, signal) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.responseType = "json";
    x.upload.onprogress = (e) => e.lengthComputable && onPct((e.loaded / e.total) * 100);
    x.onload = () => (x.status >= 200 && x.status < 300 ? res(x.response) : rej(new Error(x.response?.error || `Server error (${x.status})`)));
    x.onerror = () => rej(new Error("Can't reach the server — is it running?"));
    x.onabort = () => rej(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    signal?.addEventListener("abort", () => x.abort());
    x.send(fd);
  });
}

async function api(path, { method = "GET", token, body } = {}) {
  const r = await fetch(`${EP}${path}`, {
    method,
    headers: { ...(token ? { "x-manage-token": token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Server error (${r.status})`), { status: r.status });
  return j;
}

async function svgToPng(svg, px) {
  const xml = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = await loadImg(url);
    const cv = document.createElement("canvas");
    cv.width = cv.height = px;
    const ctx = cv.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, px, px);
    return await new Promise((r, j) => cv.toBlob((b) => (b ? r(b) : j(new Error("PNG export failed"))), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
const saveBlob = (blob, name) => { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

const loadHist = () => { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch { return []; } };
const saveHist = (h) => { try { localStorage.setItem(HIST_KEY, JSON.stringify(h.slice(0, 20))); } catch { /* storage full/blocked */ } };

/* ───────────── small UI pieces ───────────── */
function Switch({ checked, onChange, disabled, children }) {
  return (
    <label className="tr-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="tr-track" />
      {children}
    </label>
  );
}

function Drop({ icon, title, sub, accept, file, onFile, kind, disabled }) {
  const ref = useRef(null);
  const [over, setOver] = useState(false);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  const pick = (f) => f && onFile(f);
  return (
    <div
      className={`dropzone compact lq-dz ${file ? "has" : ""} ${over ? "over" : ""}`}
      role="button" tabIndex={0}
      onClick={() => !disabled && ref.current.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !disabled && ref.current.click()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); !disabled && pick(e.dataTransfer.files?.[0]); }}
    >
      {file && kind === "image" && <img className="lq-thumb" src={preview} alt="" />}
      {file && kind === "video" && <video className="lq-thumb" src={preview} muted playsInline />}
      {!file && <i className={`bi ${icon}`} />}
      <strong>{file ? file.name : title}</strong>
      <span>{file ? `${(file.size / 1e6).toFixed(1)} MB — click to replace` : sub}</span>
      {file && !disabled && (
        <button type="button" className="link-btn lq-x" title="Remove" onClick={(e) => { e.stopPropagation(); onFile(null); }}>
          <i className="bi bi-x-circle" />
        </button>
      )}
      <input ref={ref} type="file" accept={accept} hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
    </div>
  );
}

/* ───────────── main component ───────────── */
export default function LinkToQr({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [type, setType] = useState("url");
  const [f, setF] = useState(INIT);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  // style
  const [fg, setFg] = useState("#000000");
  const [bg, setBg] = useState("#ffffff");
  const [level, setLevel] = useState("M");
  const [margin, setMargin] = useState(true);
  const [size, setSize] = useState(240);
  const [logo, setLogo] = useState(null); // data URL

  // smart link / AR
  const [dynamic, setDynamic] = useState(false);
  const [title, setTitle] = useState("");
  const [expiry, setExpiry] = useState("0");
  const [autoRedirect, setAutoRedirect] = useState(false);
  const [triggerImage, setTriggerImage] = useState(null);
  const [videoFile, setVideoFile] = useState(null);

  // run state
  const [status, setStatus] = useState("idle"); // idle | busy | ready | error
  const [stage, setStage] = useState(0); // 0 compile, 1 upload, 2 server
  const [pct, setPct] = useState(0);
  const [srv, setSrv] = useState(null);
  const [srvKey, setSrvKey] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [hist, setHist] = useState(loadHist);
  const [edit, setEdit] = useState({ id: null, val: "" });
  const [caps, setCaps] = useState(null);
  const [view, setView] = useState(null); // a saved trackable code being re-displayed

  const qrRef = useRef(null);
  const abortRef = useRef(null);
  const busy = status === "busy";

  const isAR = !!(triggerImage && videoFile);
  const needsServer = type === "url" && (dynamic || isAR);
  const payload = useMemo(() => buildPayload(type, f), [type, f]);
  const key = JSON.stringify([payload.value, dynamic, title, expiry, autoRedirect, triggerImage?.name, triggerImage?.size, videoFile?.name, videoFile?.size]);
  const fresh = srv && srvKey === key;
  const serverMode = needsServer || !!view;
  const value = view ? view.landingUrl : needsServer ? (fresh ? srv.landingUrl : "") : payload.value;
  const bytes = useMemo(() => new TextEncoder().encode(value).length, [value]);
  const effLevel = logo && level !== "H" ? "H" : level; // logos need max error correction
  const tooBig = bytes > BYTE_CAP[effLevel];
  const report = useMemo(() => scanReport({ fg, bg, bytes, level: effLevel, logo: !!logo, margin }), [fg, bg, bytes, effLevel, logo, margin]);
  const canRender = !!value && !tooBig;

  useEffect(() => setView(null), [key]); // editing anything leaves "viewing saved code" mode

  /* flash messages auto-clear */
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 4000); return () => clearTimeout(t); }, [notice]);

  const patchHist = useCallback((id, patch) => setHist((h) => { const n = h.map((x) => (x.id === id ? { ...x, ...patch } : x)); saveHist(n); return n; }), []);

  /* refresh capabilities + stats when opened */
  useEffect(() => {
    if (!model) return;
    api("/capabilities").then(setCaps).catch(() => setCaps(null));
    loadHist().forEach((h) => api(`/stats/${h.id}`, { token: h.token }).then((s) => patchHist(h.id, { scans: s.scans, expired: s.expired, link: s.link })).catch((e) => e.status === 404 && patchHist(h.id, { gone: true })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  /* keyboard: Esc closes, Ctrl/Cmd+Enter generates */
  useEffect(() => {
    if (!model) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !busy) setModel(false);
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && needsServer && !busy) handleGenerate();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, busy, needsServer, key]);

  const pickFile = (kind, setter) => (file) => {
    if (!file) return setter(null);
    if (!file.type.startsWith(`${kind}/`)) return setError(`That file isn't a ${kind}.`);
    if (file.size > MAX_MB * 1024 * 1024) return setError(`File is too large (max ${MAX_MB} MB).`);
    setError(null);
    setter(file);
  };

  const onLogo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return setError("Logo must be an image.");
    if (file.size > 2 * 1024 * 1024) return setError("Logo is too large (max 2 MB).");
    setError(null);
    setLogo(await readDataUrl(file));
    log.info("logo added — error correction raised to H");
  };

  /* ───── generate (server-backed modes only; plain QR is live) ───── */
  const handleGenerate = async () => {
    if (busy) return;
    if (payload.error || !payload.value) { setError(payload.error || "Destination link is compulsory!"); return; }
    if ((triggerImage && !videoFile) || (!triggerImage && videoFile)) { setError("AR needs BOTH a trigger image and a video — add the missing one or remove the other."); return; }

    setError(null); setWarnings([]); setStatus("busy"); setStage(isAR ? 0 : 1); setPct(0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const t0 = performance.now();
    try {
      const fd = new FormData();
      fd.append("link", payload.value);
      fd.append("dynamic", String(dynamic));
      fd.append("title", title);
      fd.append("expiryDays", expiry);
      fd.append("autoRedirect", String(autoRedirect));
      if (isAR) {
        log.info("compiling AR target in browser…");
        const mind = await compileTarget(triggerImage, setPct, ctrl.signal);
        log.ok(`AR target compiled (${(mind.size / 1e3).toFixed(0)} KB) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
        fd.append("triggerImage", triggerImage);
        fd.append("video", videoFile);
        fd.append("target", mind, "target.mind");
        setStage(1); setPct(0);
      }
      const data = await postForm(`${EP}/create`, fd, (p) => { setPct(p); if (p >= 100) setStage(2); }, ctrl.signal);
      setSrv(data); setSrvKey(key); setWarnings(data.warnings || []);
      if (data.id) {
        const item = { id: data.id, token: data.token, kind: data.kind, title: title || payload.value, link: payload.value, landingUrl: data.landingUrl, scans: 0, createdAt: Date.now() };
        setHist((h) => { const n = [item, ...h]; saveHist(n); return n; });
      }
      (data.warnings || []).forEach((w) => log.warn(w));
      log.ok(`QR ready (${data.kind}) in ${((performance.now() - t0) / 1000).toFixed(1)}s`, data);
      setStatus("ready");
      setNotice(data.kind === "ar" ? "AR QR created — scan it to try it." : "Trackable QR created.");
    } catch (err) {
      if (err.name === "AbortError") { log.warn("cancelled by user"); setStatus("idle"); setNotice("Cancelled."); }
      else { log.err(err.message, err); setError(err.message); setStatus("error"); }
    } finally { abortRef.current = null; }
  };

  /* ───── exports ───── */
  const guard = async (label, fn) => {
    try { await fn(); setNotice(label); log.ok(label); }
    catch (e) { log.err(e.message); setError(e.message); }
  };
  const svgEl = () => { const s = qrRef.current?.querySelector("svg"); if (!s) throw new Error("Nothing to export yet"); return s; };
  const dlSvg = () => guard("SVG downloaded", async () => saveBlob(new Blob([new XMLSerializer().serializeToString(svgEl())], { type: "image/svg+xml" }), "vk-industries-qr-code.svg"));
  const dlPng = () => guard("PNG downloaded (1600 px)", async () => saveBlob(await svgToPng(svgEl(), 1600), "vk-industries-qr-code.png"));
  const copyPng = () => guard("QR image copied", async () => {
    if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error("Your browser can't copy images — use Download PNG.");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": await svgToPng(svgEl(), 800) })]);
  });
  const copyText = () => guard("Content copied", async () => navigator.clipboard.writeText(value));

  const reset = () => {
    setF(INIT); setView(null); setSrv(null); setSrvKey(""); setTriggerImage(null); setVideoFile(null); setTitle("");
    setDynamic(false); setAutoRedirect(false); setStatus("idle"); setError(null); setWarnings([]); setLogo(null);
  };

  /* ───── managing saved trackable codes ───── */
  const refresh = (h) => guard("Stats refreshed", async () => { const s = await api(`/stats/${h.id}`, { token: h.token }); patchHist(h.id, { scans: s.scans, expired: s.expired, link: s.link }); });
  const saveEdit = (h) => guard("Destination updated — the printed QR now goes to the new link", async () => {
    const n = normalizeUrl(edit.val);
    if (!n.value) throw new Error(n.error || "Enter a link");
    await api(`/update/${h.id}`, { method: "POST", token: h.token, body: { link: n.value } });
    patchHist(h.id, { link: n.value }); setEdit({ id: null, val: "" });
  });
  const del = (h) => guard("QR deleted", async () => {
    if (!window.confirm("Delete this QR? Printed copies will stop working.")) return;
    try { await api(`/${h.id}`, { method: "DELETE", token: h.token }); } catch (e) { if (e.status !== 404) throw e; }
    setHist((x) => { const n = x.filter((i) => i.id !== h.id); saveHist(n); return n; });
    if (srv?.id === h.id) { setSrv(null); setStatus("idle"); }
  });
  const show = (h) => { setView(h); setError(null); };

  const steps = isAR ? ["Compile AR", "Upload", "Process"] : ["Upload", "Save"];
  const stepIdx = isAR ? stage : Math.min(stage, 1);

  /* ───────────── render ───────────── */
  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-qr-code"></i>
          <div><h3>Link to QR</h3></div>
        </div>
        <small>QR codes for links, Wi-Fi, contacts &amp; more — with tracking and AR video.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Link to QR">
          <ToolHeader icon="bi-qr-code" onClose={() => setModel(false)} busy={busy} />

          <div className="model-body lq-body">
            {error && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i><span>{error}</span>
                <button className="alert-close" onClick={() => setError(null)} aria-label="Dismiss"><i className="bi bi-x-lg"></i></button>
              </div>
            )}
            {notice && !error && (
              <div className="alert-error alert-ok" role="status">
                <i className="bi bi-check-circle-fill"></i><span>{notice}</span>
              </div>
            )}
            {warnings.map((w) => (
              <div className="alert-error alert-warn" key={w} role="status"><i className="bi bi-info-circle-fill"></i><span>{w}</span></div>
            ))}

            <div className="workspace lq-grid">
              {/* ───────── left: inputs ───────── */}
              <div className="lq-col">
                <div className="panel">
                  <div className="panel-head"><span><i className="bi bi-grid"></i>Content</span></div>
                  <div className="panel-body" style={{ minHeight: 0 }}>
                    <div className="segmented lq-seg4">
                      {TYPES.map((t) => (
                        <label key={t.id} className={type === t.id ? "on" : ""}>
                          <input type="radio" name="lq-type" checked={type === t.id} disabled={busy} onChange={() => { setType(t.id); setError(null); }} />
                          <b><i className={`bi ${t.icon}`}></i>{t.label}</b>
                        </label>
                      ))}
                    </div>

                    <div className="file-upload">
                      {type === "url" && (<>
                        <div className="field-label">Destination Link (Compulsory)</div>
                        <input type="url" placeholder="https://example.com" value={f.url} onChange={set("url")} disabled={busy} autoFocus />
                      </>)}
                      {type === "text" && <textarea placeholder="Any text, up to ~1,000 characters" value={f.text} onChange={set("text")} maxLength={2000} />}
                      {type === "wifi" && (<>
                        <input placeholder="Network name (SSID)" value={f.ssid} onChange={set("ssid")} />
                        <div className="lq-two">
                          <input placeholder="Password" value={f.wpass} onChange={set("wpass")} disabled={f.wsec === "nopass"} />
                          <select value={f.wsec} onChange={set("wsec")}>
                            <option value="WPA">WPA / WPA2 / WPA3</option><option value="WEP">WEP</option><option value="nopass">No password</option>
                          </select>
                        </div>
                      </>)}
                      {type === "contact" && (<>
                        <div className="lq-two">
                          <input placeholder="Full name" value={f.cname} onChange={set("cname")} />
                          <input placeholder="Company" value={f.corg} onChange={set("corg")} />
                          <input placeholder="Job title" value={f.ctitle} onChange={set("ctitle")} />
                          <input type="tel" placeholder="Phone" value={f.cphone} onChange={set("cphone")} />
                          <input type="email" placeholder="Email" value={f.cemail} onChange={set("cemail")} />
                          <input placeholder="Website" value={f.cweb} onChange={set("cweb")} />
                        </div>
                        <input placeholder="Address" value={f.caddr} onChange={set("caddr")} />
                      </>)}
                      {type === "email" && (<>
                        <input type="email" placeholder="To: name@example.com" value={f.eto} onChange={set("eto")} />
                        <input placeholder="Subject (optional)" value={f.esub} onChange={set("esub")} />
                        <textarea placeholder="Message (optional)" value={f.ebody} onChange={set("ebody")} />
                      </>)}
                      {type === "phone" && <input type="tel" placeholder="+91 98765 43210" value={f.phone} onChange={set("phone")} />}
                      {type === "sms" && (<>
                        <input type="tel" placeholder="Phone number" value={f.smsTo} onChange={set("smsTo")} />
                        <textarea placeholder="Pre-filled message (optional)" value={f.smsMsg} onChange={set("smsMsg")} />
                      </>)}
                      {type === "whatsapp" && (<>
                        <input type="tel" placeholder="Number with country code, e.g. +919876543210" value={f.waTo} onChange={set("waTo")} />
                        <textarea placeholder="Pre-filled message (optional)" value={f.waMsg} onChange={set("waMsg")} />
                      </>)}
                    </div>
                    {payload.error && <small className="muted" style={{ color: "#b45309" }}><i className="bi bi-exclamation-circle"></i> {payload.error}</small>}
                    {payload.warn && <small className="muted"><i className="bi bi-info-circle"></i> {payload.warn}</small>}
                  </div>
                </div>

                {type === "url" && (
                  <div className="panel">
                    <div className="panel-head"><span><i className="bi bi-stars"></i>Smart link &amp; AR (optional)</span></div>
                    <div className="panel-body" style={{ minHeight: 0 }}>
                      <Switch checked={dynamic || isAR} disabled={busy || isAR} onChange={setDynamic}>Trackable &amp; editable (scan counter, change link later)</Switch>
                      {(dynamic || isAR) && (
                        <div className="file-upload">
                          <input placeholder="Name this QR (shown on the AR page & your list)" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
                          <select value={expiry} onChange={(e) => setExpiry(e.target.value)} disabled={busy} aria-label="Expiry">
                            <option value="0">Never expires</option><option value="1">Expires in 1 day</option><option value="7">Expires in 7 days</option>
                            <option value="30">Expires in 30 days</option><option value="90">Expires in 90 days</option><option value="365">Expires in 1 year</option>
                          </select>
                        </div>
                      )}

                      <div className="field-label">AR Trigger Image</div>
                      <Drop icon="bi-image" kind="image" accept="image/*" file={triggerImage} onFile={pickFile("image", setTriggerImage)} disabled={busy}
                        title="Upload image to trigger video" sub="Scanned via camera to reveal the video & link" />
                      <div className="field-label">Video File</div>
                      <Drop icon="bi-camera-video" kind="video" accept="video/*" file={videoFile} onFile={pickFile("video", setVideoFile)} disabled={busy}
                        title="Upload video to play" sub="Any format — auto-converted to phone-safe MP4" />
                      {isAR && (
                        <Switch checked={autoRedirect} onChange={setAutoRedirect} disabled={busy}>Open the link automatically when the video ends</Switch>
                      )}
                      {(triggerImage || videoFile) && !isAR && <small className="muted"><i className="bi bi-info-circle"></i> AR needs both an image and a video.</small>}
                    </div>
                  </div>
                )}

                <div className="panel">
                  <div className="panel-head"><span><i className="bi bi-palette"></i>Style</span></div>
                  <div className="panel-body" style={{ minHeight: 0 }}>
                    <div className="lq-row">
                      <label>Code <input type="color" value={fg} onChange={(e) => setFg(e.target.value)} /></label>
                      <label>Background <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} /></label>
                      <button type="button" className="link-btn lq-swap" onClick={() => { setFg(bg); setBg(fg); }}><i className="bi bi-arrow-left-right"></i> Swap</button>
                    </div>
                    <div className="field-label">Error correction</div>
                    <div className="segmented lq-seg4">
                      {EC.map((l) => (
                        <label key={l.id} className={effLevel === l.id ? "on" : ""}>
                          <input type="radio" name="lq-ec" checked={effLevel === l.id} disabled={!!logo && l.id !== "H"} onChange={() => setLevel(l.id)} />
                          <b>{l.label}</b><small>{l.sub}</small>
                        </label>
                      ))}
                    </div>
                    <div className="lq-row">
                      <label style={{ flex: 1 }}>Size <input type="range" min="160" max="360" step="10" value={size} onChange={(e) => setSize(+e.target.value)} /><span className="muted">{size}px</span></label>
                    </div>
                    <div className="lq-row">
                      <Switch checked={margin} onChange={setMargin}>Quiet-zone margin</Switch>
                      {logo ? (
                        <button type="button" className="ghost-btn" onClick={() => setLogo(null)}><i className="bi bi-x-circle"></i> Remove logo</button>
                      ) : (
                        <label className="ghost-btn" style={{ cursor: "pointer" }}>
                          <i className="bi bi-patch-plus"></i> Add centre logo
                          <input type="file" accept="image/*" hidden onChange={onLogo} />
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* ───────── right: live preview ───────── */}
              <div className="lq-col lq-sticky">
                {busy && (
                  <div className="progress-card" aria-live="polite">
                    <ol className="stepper" style={{ margin: 0 }}>
                      {steps.map((s, i) => (
                        <li key={s} className={`step ${i < stepIdx ? "done" : i === stepIdx ? "active" : ""}`}>
                          <span className="step-dot">{i < stepIdx ? <i className="bi bi-check"></i> : i + 1}</span>{s}
                        </li>
                      ))}
                    </ol>
                    <div className="progress-top">
                      <div className="spinner" />
                      <div className="progress-title">
                        {stage === 0 ? "Compiling AR target in your browser…" : stage === 1 ? "Uploading…" : "Optimising video & image on the server…"}
                      </div>
                      <div className="progress-pct">{stage === 2 ? "" : `${Math.round(pct)}%`}</div>
                    </div>
                    <div className="progress-bar"><div className="progress-fill" style={{ width: `${stage === 2 ? 100 : pct}%` }} /></div>
                    <button className="ghost-btn" onClick={() => abortRef.current?.abort()}><i className="bi bi-x-circle"></i> Cancel</button>
                  </div>
                )}

                <div className="result-preview">
                  {canRender ? (
                    <>
                      <p className="done-badge">
                        <i className="bi bi-check-circle-fill"></i>
                        {serverMode ? " QR Code Successfully Generated" : " Live preview — ready to download"}
                      </p>
                      <div ref={qrRef} className="lq-stage" style={{ background: bg }}>
                        <QRCodeSVG
                          value={value} size={size} level={effLevel} fgColor={fg} bgColor={bg} includeMargin={margin}
                          imageSettings={logo ? { src: logo, height: Math.round(size * 0.2), width: Math.round(size * 0.2), excavate: true } : undefined}
                        />
                      </div>
                      <div className="chips">
                        <span className={`chip ${report.cls}`}><i className="bi bi-bullseye"></i>Scan score {report.score} · {report.label}</span>
                        <span className="chip"><i className="bi bi-hdd"></i>{bytes} bytes</span>
                        {srv?.kind && needsServer && !view && <span className="chip"><i className="bi bi-lightning-charge"></i>{srv.kind === "ar" ? "AR" : "Dynamic"}</span>}
                        {!view && srv?.quality && <span className={`chip ${srv.quality.score < 35 ? "bad" : srv.quality.score < 55 ? "warn" : ""}`}><i className="bi bi-eye"></i>AR tracking {srv.quality.rating} ({srv.quality.score})</span>}
                        {!view && srv?.video && <span className="chip"><i className="bi bi-film"></i>{srv.video.action === "remux" ? "Video ready" : "Video converted"} · {srv.video.duration}s</span>}
                      </div>
                      {report.tips.map((t) => <small key={t} className="muted"><i className="bi bi-lightbulb"></i> {t}</small>)}
                      {!view && srv?.quality?.tips?.map((t) => <small key={t} className="muted"><i className="bi bi-eye"></i> {t}</small>)}
                      <small className="muted lq-payload">{serverMode ? "Target" : "Content"}: {value}</small>
                      <div className="btn-row">
                        <button className="download-btn" onClick={dlSvg}><i className="bi bi-box-arrow-in-down"></i> SVG</button>
                        <button className="download-btn" onClick={dlPng}><i className="bi bi-file-earmark-image"></i> PNG</button>
                        <button className="download-btn" onClick={copyPng}><i className="bi bi-clipboard"></i> Copy</button>
                        <button className="download-btn" onClick={copyText}><i className="bi bi-link-45deg"></i> Copy text</button>
                      </div>
                      {serverMode && (
                        <div className="btn-row">
                          <button className="ghost-btn" onClick={reset}>Create Another</button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="lq-empty">
                      <i className="bi bi-qr-code"></i>
                      {tooBig
                        ? `Too much data for a QR at this error-correction level (${bytes}/${BYTE_CAP[effLevel]} bytes). Shorten it or lower the level.`
                        : needsServer
                          ? payload.value ? "Press Generate to create your trackable / AR QR." : "Enter a destination link to begin."
                          : "Your QR appears here instantly as you type."}
                    </div>
                  )}

                  {needsServer && !fresh && !view && (
                    <div className="btn-row">
                      <button className="primary-btn wide" onClick={handleGenerate} disabled={busy || !payload.value}>
                        <i className="bi bi-qr-code"></i>{busy ? "Generating…" : isAR ? "Generate AR QR" : "Generate QR"}
                      </button>
                    </div>
                  )}
                  {!serverMode && canRender && (
                    <div className="btn-row"><button className="ghost-btn" onClick={reset}>Clear</button></div>
                  )}
                </div>

                {hist.length > 0 && (
                  <div className="panel">
                    <div className="panel-head"><span><i className="bi bi-bar-chart-line"></i>My trackable codes</span></div>
                    <div className="panel-body" style={{ minHeight: 0 }}>
                      {hist.map((h) => (
                        <div className="lq-item" key={h.id}>
                          <div className="lq-item-top">
                            <i className={`bi ${h.kind === "ar" ? "bi-badge-ar" : "bi-link-45deg"}`} style={{ color: "var(--color3)" }}></i>
                            <strong title={h.title}>{h.title}</strong>
                            <span className="lq-scans">{h.gone ? "deleted" : h.expired ? "expired" : `${h.scans ?? 0} scans`}</span>
                          </div>
                          <small className="muted" style={{ wordBreak: "break-all" }}>→ {h.link}</small>
                          {edit.id === h.id ? (
                            <div className="file-upload">
                              <input value={edit.val} onChange={(e) => setEdit({ id: h.id, val: e.target.value })} placeholder="New destination link" autoFocus />
                              <div className="btn-row">
                                <button className="link-btn" onClick={() => saveEdit(h)}>Save</button>
                                <button className="link-btn" onClick={() => setEdit({ id: null, val: "" })}>Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <div className="panel-actions">
                              {!h.gone && <button className="link-btn" onClick={() => show(h)}>Show QR</button>}
                              {!h.gone && <button className="link-btn" onClick={() => refresh(h)}>Refresh</button>}
                              {!h.gone && <button className="link-btn" onClick={() => setEdit({ id: h.id, val: h.link })}>Edit link</button>}
                              <button className="link-btn" onClick={() => del(h)}>Delete</button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}