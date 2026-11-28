import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useCallback } from "react";
import "../Styles/Model.css";
import { ToolHeader, Steps, Alert, ProgressCard, Tip } from "./kit";
import { notify } from "../lib/notify";

// Empty string = same origin (production served by the Express server)
const BASE = `${API_URL}/api/video-link-download`;

const VIDEO_EXTS = [
  ["mp4", "MP4 (most compatible)"],
  ["webm", "WebM"],
  ["mkv", "MKV (any quality)"],
];

const fmtSize = (b) =>
  !b ? "size unknown" : b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`;

const fmtTime = (s) => {
  if (!s) return "";
  s = Math.round(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

const isUrl = (v) => {
  try {
    return /^https?:$/.test(new URL(v).protocol);
  } catch {
    return false;
  }
};

async function api(path, opts) {
  const res = await fetch(`${BASE}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const jsonPost = (body, signal) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  signal,
});

export default function VideoLinkDownload({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState(null); // { url,title,thumbnail,duration,uploader,site,formats }
  const [quality, setQuality] = useState("");
  const [ext, setExt] = useState("mp4");
  const [jobId, setJobId] = useState(null);
  const [status, setStatus] = useState("idle"); // idle|listing|processing|done|error
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null); // { name,size,ext }
  const [save, setSave] = useState({ busy: false, pct: 0, done: false });
  const abortRef = useRef(null);

  const busy = status === "listing" || status === "processing";
  const canPickFolder = typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
  const isAudio = result?.ext === "mp3";

  // 1) Paste / enter link -> preview + quality list in one request
  const fetchInfo = useCallback(
    async (raw) => {
      const link = (raw ?? url).trim();
      if (!isUrl(link)) {
        setError("Paste a valid video link starting with http:// or https://");
        return;
      }
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      setError(null);
      setInfo(null);
      setResult(null);
      setJobId(null);
      setSave({ busy: false, pct: 0, done: false });
      setStatus("listing");
      try {
        const data = await api("/info", jsonPost({ url: link }, ac.signal));
        setInfo(data);
        setQuality(data.formats[0].id);
        setExt(data.formats[0].id === "audio" ? "mp3" : "mp4");
        setStatus("idle");
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(err.message);
        setStatus("error");
      }
    },
    [url]
  );

  const onQuality = (q) => {
    setQuality(q);
    setExt((e) => (q === "audio" ? "mp3" : e === "mp3" ? "mp4" : e));
  };

  // 2) Start download job
  const startDownload = async () => {
    if (!info || !quality) return;
    setError(null);
    setStatus("processing");
    setProgress(0);
    setMessage("Starting…");
    setResult(null);
    try {
      const data = await api("", jsonPost({ url: info.url, quality, format: ext }));
      setJobId(data.jobId);
    } catch (err) {
      setError(err.message);
      setStatus("error");
    }
  };

  // 3) Poll job (sequential timeouts, no overlapping requests)
  useEffect(() => {
    if (!jobId || status !== "processing") return;
    let cancelled = false;
    let timer;
    const tick = async () => {
      try {
        const j = await api(`/${jobId}`);
        if (cancelled) return;
        setProgress(j.progress ?? 0);
        setMessage(j.message || "");
        if (j.status === "done") {
          setResult({ name: j.name, size: j.size, ext: j.ext });
          setStatus("done");
          return;
        }
        if (j.status === "error") throw new Error(j.message || "Download failed");
        timer = setTimeout(tick, 700);
      } catch (err) {
        if (cancelled) return;
        setError(err.message);
        setStatus("error");
      }
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [jobId, status]);

  // 4a) Save straight into a folder the user picks (Chrome/Edge, https or localhost)
  const saveToFolder = async () => {
    setError(null);
    let writable;
    try {
      const dir = await window.showDirectoryPicker({ mode: "readwrite" });
      setSave({ busy: true, pct: 0, done: false });
      const res = await fetch(`${BASE}/${jobId}/download`);
      if (!res.ok || !res.body) throw new Error("Could not read the file from the server");
      const total = Number(res.headers.get("Content-Length")) || result.size || 0;
      const handle = await dir.getFileHandle(result.name, { create: true });
      writable = await handle.createWritable();
      const reader = res.body.getReader();
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value);
        got += value.length;
        if (total) setSave({ busy: true, pct: Math.min(100, Math.round((got / total) * 100)), done: false });
      }
      await writable.close();
      setSave({ busy: false, pct: 100, done: true });
    } catch (err) {
      await writable?.abort().catch(() => {});
      setSave({ busy: false, pct: 0, done: false });
      if (err.name !== "AbortError") setError(err.message); // AbortError = user closed the picker
    }
  };

  const reset = () => {
    abortRef.current?.abort();
    if (jobId) fetch(`${BASE}/${jobId}/cleanup`, { method: "POST" }).catch(() => {});
    setUrl("");
    setInfo(null);
    setQuality("");
    setJobId(null);
    setStatus("idle");
    setProgress(0);
    setMessage("");
    setError(null);
    setResult(null);
    setSave({ busy: false, pct: 0, done: false });
  };

  const pasteFromClipboard = async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!isUrl(t)) return notify.warning("The clipboard doesn't contain a link.");
      setUrl(t);
      fetchInfo(t);
    } catch { notify.info("Your browser blocked clipboard access. Paste the link into the box with Ctrl+V."); }
  };
  const step = status === "done" ? 2 : info ? 1 : 0;

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-play-circle-fill"></i><div><h3>Video Downloader</h3></div></div>
        <small>Save a video you have the right to download.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Video Downloader">
          <ToolHeader icon="bi-cloud-arrow-down-fill" onClose={() => setModel(false)} busy={busy} busyHint="A download is still being prepared." />

          <div className="model-body">
            <Steps steps={["Paste link", "Choose quality", "Save"]} current={step} />
            {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

            <div className="card-k">
              <label className="field-label" htmlFor="vld-url">Video link</label>
              <div className="row vld-row" style={{ flexWrap: "nowrap" }}>
                <input
                  id="vld-url" type="url" inputMode="url" autoComplete="off" placeholder="https://…  (YouTube, Instagram, Facebook, TikTok, X and more)"
                  value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy}
                  onPaste={(e) => { const text = e.clipboardData.getData("text").trim(); if (isUrl(text) && !busy) { setUrl(text); fetchInfo(text); } }}
                  onKeyDown={(e) => e.key === "Enter" && !busy && fetchInfo()}
                  style={{ flex: 1, minHeight: 50 }}
                />
                <button type="button" className="ghost-btn" onClick={pasteFromClipboard} disabled={busy} title="Paste from clipboard"><i className="bi bi-clipboard" /><span className="app-hide-sm"> Paste</span></button>
                <button type="button" className="primary-btn" onClick={() => fetchInfo()} disabled={busy || !url.trim()}>{status === "listing" ? <span className="spinner" /> : <i className="bi bi-search" />}<span className="app-hide-sm"> {status === "listing" ? "Checking…" : "Get video"}</span></button>
              </div>
              <Tip icon="bi-shield-exclamation">Only download videos you own or have permission to save, and respect the website's terms. Some sites block downloads from servers.</Tip>
            </div>

            {info && status !== "done" && (
              <div className="k-hero split" style={{ marginTop: 20 }}>
                <div className="card-k">
                  <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
                    {info.thumbnail && <img src={info.thumbnail} alt="" referrerPolicy="no-referrer" style={{ width: 190, maxWidth: "42%", borderRadius: 12, objectFit: "cover", border: "1px solid var(--m-line)" }} />}
                    <div className="grow">
                      <strong style={{ display: "block", fontSize: "1.02rem", lineHeight: 1.35 }}>{info.title}</strong>
                      <div className="chips" style={{ marginTop: 8 }}>
                        {info.site && <span className="chip"><i className="bi bi-globe2" />{info.site}</span>}
                        {info.uploader && <span className="chip"><i className="bi bi-person" />{info.uploader}</span>}
                        {info.duration > 0 && <span className="chip"><i className="bi bi-clock" />{fmtTime(info.duration)}</span>}
                      </div>
                    </div>
                  </div>
                  {status === "processing" && <ProgressCard title="Preparing your file…" percent={progress} message={message} />}
                </div>

                <aside className="k-aside panel">
                  <div className="panel-head"><span><i className="bi bi-sliders2" />Download options</span></div>
                  <div className="panel-body">
                    <div>
                      <label className="field-label" htmlFor="vld-q">Quality and file size</label>
                      <select id="vld-q" value={quality} onChange={(e) => onQuality(e.target.value)} disabled={status === "processing"}>
                        {info.formats.map((f) => <option key={f.id} value={f.id}>{f.label} — {f.size ? `about ${fmtSize(f.size)}` : "size unknown"}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="vld-f">File format</label>
                      <select id="vld-f" value={ext} onChange={(e) => setExt(e.target.value)} disabled={status === "processing" || quality === "audio"}>
                        {quality === "audio" ? <option value="mp3">MP3 (audio only)</option> : VIDEO_EXTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </div>
                    <button type="button" className="primary-btn lg wide" onClick={startDownload} disabled={status === "processing"}><i className="bi bi-download" /> {status === "processing" ? "Preparing…" : quality === "audio" ? "Download audio" : "Download video"}</button>
                  </div>
                </aside>
              </div>
            )}

            {status === "done" && result && (
              <div className="result-preview" style={{ marginTop: 20 }}>
                <span className="done-badge"><i className="bi bi-check-circle-fill" />Ready to save</span>
                {isAudio ? <audio src={`${BASE}/${jobId}/preview`} controls /> : <video src={`${BASE}/${jobId}/preview`} controls playsInline preload="metadata" />}
                <div className="row between"><strong style={{ wordBreak: "break-all" }}>{result.name}</strong><span className="chip">{fmtSize(result.size)}</span></div>
                <div className="btn-row">
                  {canPickFolder && (
                    <button type="button" className="primary-btn" onClick={saveToFolder} disabled={save.busy}><i className="bi bi-folder-check" /> {save.busy ? `Saving… ${save.pct}%` : save.done ? "Saved · save again" : "Save to folder"}</button>
                  )}
                  <a className={canPickFolder ? "ghost-btn" : "primary-btn"} href={`${BASE}/${jobId}/download`} download={result.name}><i className="bi bi-box-arrow-in-down" /> {canPickFolder ? "Quick download" : "Download"}</a>
                  <button type="button" className="ghost-btn" onClick={reset}><i className="bi bi-arrow-clockwise" /> Another link</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
