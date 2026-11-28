import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

// Dev: VITE_API_URL=http://localhost:5000   Prod (served by the same Express server): leave empty
const API = API_URL;
const ENDPOINT = `${API}/api/video-bg-remover`;

const MAX_MB = 200;
const ACCEPT = "video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.mov,.webm,.mkv";
const EXT_OK = /\.(mp4|m4v|mov|webm|mkv)$/i;

const PRESETS = [
  { id: "fast", label: "Fast", hint: "Quickest" },
  { id: "balanced", label: "Balanced", hint: "Recommended" },
  { id: "quality", label: "High quality", hint: "Cleanest edges" },
];

const PREVIEW_BGS = [
  { id: "checker", label: "Transparent" },
  { id: "dark", label: "Black" },
  { id: "light", label: "White" },
  { id: "theme", label: "Theme" },
];

const STEPS = ["Upload", "Remove background", "Save"];

const fmtBytes = (b = 0) =>
  b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`;

const fmtTime = (s) => {
  if (!Number.isFinite(s) || s < 0) return "--:--";
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const validateFile = (f) => {
  if (!f) return "No file selected";
  if (!EXT_OK.test(f.name) && !f.type.startsWith("video/")) return "Unsupported file. Use MP4, MOV, WebM or MKV.";
  if (f.size === 0) return "This file is empty";
  if (f.size > MAX_MB * 1024 * 1024) return `File is too large. Max size is ${MAX_MB} MB.`;
  return null;
};

const sendCleanup = (id, action = "cleanup") =>
  fetch(`${ENDPOINT}/${id}/${action}`, { method: "POST", keepalive: true }).catch(() => {});

export default function VideoBgRemover({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [file, setFile] = useState(null);
  const [inputUrl, setInputUrl] = useState(null);
  const [srcInfo, setSrcInfo] = useState(null);
  const [preset, setPreset] = useState("balanced");
  const [dragOver, setDragOver] = useState(false);

  const [jobId, setJobId] = useState(null);
  const [status, setStatus] = useState("idle"); // idle|uploading|processing|done|error
  const [uploadPct, setUploadPct] = useState(0);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [eta, setEta] = useState(null);

  const [result, setResult] = useState(null); // { previewSrc, downloadUrl, name, sizeBytes }
  const [previewBg, setPreviewBg] = useState("checker");
  const [save, setSave] = useState({ phase: "idle", pct: 0, name: "" });

  const inputRef = useRef(null);
  const xhrRef = useRef(null);
  const jobIdRef = useRef(null);
  const startedAtRef = useRef(0);
  const etaBaseRef = useRef(null);

  const busy = status === "uploading" || status === "processing";
  const canPick = typeof window !== "undefined" && "showSaveFilePicker" in window;
  const step = status === "done" ? 2 : busy ? 1 : 0;

  // ---------- lifecycle ----------
  useEffect(() => {
    return () => {
      if (inputUrl) URL.revokeObjectURL(inputUrl);
    };
  }, [inputUrl]);

  useEffect(() => {
    if (!busy) return;
    const handler = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [busy]);

  // free server files when the tab is closed / component is removed
  useEffect(() => {
    const onHide = () => {
      if (jobIdRef.current) navigator.sendBeacon?.(`${ENDPOINT}/${jobIdRef.current}/cleanup`);
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      xhrRef.current?.abort();
      if (jobIdRef.current) sendCleanup(jobIdRef.current);
    };
  }, []);

  // elapsed timer
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);

  // Esc closes, page behind does not scroll
  useEffect(() => {
    if (!model) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !busy) setModel(false);
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [model, busy]);

  // poll job status
  useEffect(() => {
    if (!jobId || status !== "processing") return;
    let cancelled = false;
    let finished = false;
    let fails = 0;
    let timer;

    const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

    const tick = async () => {
      try {
        const res = await fetch(`${ENDPOINT}/${jobId}`, { cache: "no-store" });
        if (res.status === 404) throw fatal("This job has expired. Please process the video again.");
        if (!res.ok) throw new Error("Status check failed");
        const j = await res.json();
        if (cancelled) return;
        fails = 0;

        setProgress(j.progress ?? 0);
        setMessage(j.message || "");
        if (j.meta) setMeta(j.meta);

        // ETA from the speed since the model started working
        if (j.progress >= 8) {
          if (!etaBaseRef.current) etaBaseRef.current = { t: Date.now(), p: j.progress };
          const b = etaBaseRef.current;
          if (j.progress > b.p + 2 && j.progress < 96) {
            const perPct = (Date.now() - b.t) / (j.progress - b.p);
            setEta(Math.round((perPct * (96 - j.progress)) / 1000));
          }
        }

        if (j.status === "done") {
          finished = true;
          const base = `${ENDPOINT}/${jobId}`;
          setResult({
            previewSrc: `${base}/preview`,
            downloadUrl: `${base}/download`,
            name: j.outputName || "output-no-bg.webm",
            sizeBytes: j.sizeBytes || 0,
          });
          setSave({ phase: "idle", pct: 0, name: "" });
          setEta(null);
          setStatus("done");
        } else if (j.status === "error") {
          finished = true;
          throw fatal(j.message || "Processing failed");
        }
      } catch (err) {
        if (cancelled) return;
        if (err.fatal || ++fails >= 4) {
          finished = true;
          setError(err.fatal ? err.message : "Lost connection to the server.");
          setStatus("error");
          setEta(null);
        }
      }
      if (!cancelled && !finished) timer = setTimeout(tick, 1000);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [jobId, status]);

  // ---------- file handling ----------
  const pickFile = () => inputRef.current?.click();

  const selectFile = (f) => {
    if (busy) return;
    const problem = validateFile(f);
    if (problem) return setError(problem);
    if (jobIdRef.current) sendCleanup(jobIdRef.current);
    jobIdRef.current = null;
    setError(null);
    setFile(f);
    setInputUrl(URL.createObjectURL(f));
    setSrcInfo(null);
    setJobId(null);
    setResult(null);
    setMeta(null);
    setProgress(0);
    setUploadPct(0);
    setMessage("");
    setEta(null);
    setElapsed(0);
    setStatus("idle");
    setSave({ phase: "idle", pct: 0, name: "" });
  };

  const onFileChange = (e) => {
    selectFile(e.target.files?.[0]);
    e.target.value = "";
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    selectFile(e.dataTransfer.files?.[0]);
  };

  // ---------- processing ----------
  const startProcessing = () => {
    if (!file) return setError("Please choose a video first");
    setError(null);
    setStatus("uploading");
    setUploadPct(0);
    setProgress(0);
    setMeta(null);
    setEta(null);
    setElapsed(0);
    setMessage("Uploading video");
    etaBaseRef.current = null;
    startedAtRef.current = Date.now();

    const fd = new FormData();
    fd.append("video", file);
    fd.append("preset", preset);

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open("POST", ENDPOINT);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setUploadPct(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      xhrRef.current = null;
      let body = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-json */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.jobId) {
        jobIdRef.current = body.jobId;
        setJobId(body.jobId);
        setMessage("Queued");
        setStatus("processing");
      } else {
        setError(body.error || `Upload failed (${xhr.status})`);
        setStatus("error");
      }
    };
    xhr.onerror = () => {
      xhrRef.current = null;
      setError("Cannot reach the server. Make sure it is running.");
      setStatus("error");
    };
    xhr.send(fd);
  };

  const cancelJob = () => {
    if (xhrRef.current) {
      xhrRef.current.abort();
      xhrRef.current = null;
    }
    if (jobIdRef.current) sendCleanup(jobIdRef.current, "cancel");
    jobIdRef.current = null;
    setJobId(null);
    setProgress(0);
    setUploadPct(0);
    setMessage("");
    setEta(null);
    setStatus("idle");
  };

  const reset = () => {
    if (jobIdRef.current) sendCleanup(jobIdRef.current);
    jobIdRef.current = null;
    setFile(null);
    setInputUrl(null);
    setSrcInfo(null);
    setResult(null);
    setJobId(null);
    setMeta(null);
    setStatus("idle");
    setProgress(0);
    setUploadPct(0);
    setMessage("");
    setError(null);
    setEta(null);
    setSave({ phase: "idle", pct: 0, name: "" });
  };

  // ---------- save to disk (opens the OS "Save as" window) ----------
  const saveResult = async () => {
    if (!result || save.phase === "saving") return;
    setError(null);

    let handle = null;
    if (canPick) {
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: result.name,
          types: [{ description: "WebM video with transparency", accept: { "video/webm": [".webm"] } }],
        });
      } catch (err) {
        if (err?.name === "AbortError") return; // user closed the dialog
        handle = null; // blocked context -> fall back to a normal download
      }
    }

    if (!handle) {
      const a = document.createElement("a");
      a.href = result.downloadUrl;
      a.download = result.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setSave({ phase: "saved", pct: 100, name: result.name, browser: true });
      return;
    }

    setSave({ phase: "saving", pct: 0, name: handle.name });
    let writable;
    try {
      const res = await fetch(result.downloadUrl);
      if (!res.ok || !res.body) throw new Error("The result is no longer on the server. Please process the video again.");
      writable = await handle.createWritable();
      const total = Number(res.headers.get("Content-Length")) || result.sizeBytes || 0;
      const reader = res.body.getReader();
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value);
        got += value.byteLength;
        if (total) setSave((s) => ({ ...s, pct: Math.min(99, Math.round((got / total) * 100)) }));
      }
      await writable.close();
      setSave({ phase: "saved", pct: 100, name: handle.name });
    } catch (err) {
      try {
        await writable?.abort();
      } catch {
        /* ignore */
      }
      setSave({ phase: "idle", pct: 0, name: "" });
      setError(err.message || "Saving failed");
    }
  };

  // ---------- render ----------
  const pct = status === "uploading" ? uploadPct : progress;
  const stageText =
    status === "uploading"
      ? `Uploading · ${fmtBytes((file?.size || 0) * (uploadPct / 100))} of ${fmtBytes(file?.size || 0)}`
      : message || "Working";

  return (
    <section className="model-container">
      {/* Launcher card — unchanged */}
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-play-circle-fill"></i>
          <div>
            <h3>Video Background Remover</h3>
          </div>
        </div>
        <small>Remove the background of any video with AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-label="Video Background Remover" aria-modal="true">
          <ToolHeader icon="bi-play-circle-fill" onClose={() => setModel(false)} busy={busy} />

          <div className="model-body">
            <ol className="stepper" aria-label="Progress">
              {STEPS.map((label, i) => (
                <li key={label} className={`step ${i < step ? "done" : i === step ? "active" : ""}`}>
                  <span className="step-dot">
                    {i < step ? <i className="bi bi-check-lg"></i> : i + 1}
                  </span>
                  <span className="step-label">{label}</span>
                </li>
              ))}
            </ol>

            {error && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>{error}</span>
                <button className="alert-close" onClick={() => setError(null)} aria-label="Dismiss">
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            )}

            <input ref={inputRef} type="file" accept={ACCEPT} onChange={onFileChange} hidden />

            <div className="workspace">
              {/* ---------- SOURCE ---------- */}
              <div className="panel">
                <div className="panel-head">
                  <span>
                    <i className="bi bi-film"></i> Source video
                  </span>
                  {file && (
                    <div className="panel-actions">
                      <button className="link-btn" onClick={pickFile} disabled={busy}>
                        Change
                      </button>
                      <button className="link-btn" onClick={reset} disabled={busy}>
                        Remove
                      </button>
                    </div>
                  )}
                </div>

                <div className="panel-body">
                  {!file ? (
                    <div
                      className={`dropzone ${dragOver ? "over" : ""}`}
                      onClick={pickFile}
                      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pickFile())}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={onDrop}
                      role="button"
                      tabIndex={0}
                    >
                      <i className="bi bi-upload"></i>
                      <strong>Drop a video here or click to browse</strong>
                      <span>MP4, MOV, WebM or MKV · up to {MAX_MB} MB</span>
                    </div>
                  ) : (
                    <>
                      <div className="stage bg-dark">
                        <video
                          src={inputUrl}
                          controls
                          muted
                          playsInline
                          preload="metadata"
                          onLoadedMetadata={(e) =>
                            setSrcInfo({
                              duration: e.currentTarget.duration,
                              w: e.currentTarget.videoWidth,
                              h: e.currentTarget.videoHeight,
                            })
                          }
                        />
                      </div>
                      <p className="file-name" title={file.name}>
                        {file.name}
                      </p>
                      <div className="chips">
                        <span className="chip">{fmtBytes(file.size)}</span>
                        {srcInfo?.duration > 0 && <span className="chip">{fmtTime(srcInfo.duration)}</span>}
                        {srcInfo?.w > 0 && (
                          <span className="chip">
                            {srcInfo.w}×{srcInfo.h}
                          </span>
                        )}
                      </div>

                      {status !== "done" && (
                        <>
                          <div className="field-label">Quality</div>
                          <div className="segmented" role="radiogroup" aria-label="Quality">
                            {PRESETS.map((p) => (
                              <label key={p.id} className={preset === p.id ? "on" : ""}>
                                <input
                                  type="radio"
                                  name="vbg-preset"
                                  value={p.id}
                                  checked={preset === p.id}
                                  onChange={() => setPreset(p.id)}
                                  disabled={busy}
                                />
                                <b>{p.label}</b>
                                <small>{p.hint}</small>
                              </label>
                            ))}
                          </div>

                          <button className="primary-btn wide" onClick={startProcessing} disabled={busy}>
                            <i className="bi bi-magic"></i>
                            {busy ? "Processing..." : status === "error" ? "Try again" : "Remove Background"}
                          </button>
                        </>
                      )}
                      <small className="muted">Already-background-removed videos are not supported.</small>
                    </>
                  )}
                </div>
              </div>

              {/* ---------- RESULT ---------- */}
              <div className="panel">
                <div className="panel-head">
                  <span>
                    <i className="bi bi-stars"></i> Result
                  </span>
                  {status === "done" && (
                    <span className="done-badge">
                      <i className="bi bi-check-circle-fill"></i> Ready
                    </span>
                  )}
                </div>

                <div className="panel-body">
                  {busy && (
                    <div className="progress-card">
                      <div className="progress-top">
                        <span className="spinner" aria-hidden="true"></span>
                        <span className="progress-title">{stageText}</span>
                        <strong className="progress-pct">{pct}%</strong>
                      </div>
                      <div className="progress-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="chips">
                        <span className="chip">
                          <i className="bi bi-clock"></i> {fmtTime(elapsed)}
                        </span>
                        {status === "processing" && eta !== null && (
                          <span className="chip">
                            <i className="bi bi-hourglass-split"></i> ~{fmtTime(eta)} left
                          </span>
                        )}
                        {meta && (
                          <span className="chip">
                            {meta.width}×{meta.height} · {meta.fps} fps
                          </span>
                        )}
                      </div>
                      <button className="ghost-btn" onClick={cancelJob}>
                        <i className="bi bi-x-circle"></i> Cancel
                      </button>
                    </div>
                  )}

                  {!busy && status !== "done" && (
                    <div className="empty-state">
                      <i className="bi bi-stars"></i>
                      <strong>Your transparent video appears here</strong>
                      <span>
                        {file ? "Choose a quality and press Remove Background." : "Add a video to get started."}
                      </span>
                    </div>
                  )}

                  {status === "done" && result && (
                    <div className="download">
                      <div className={`stage bg-${previewBg}`}>
                        <video src={result.previewSrc} controls autoPlay muted loop playsInline preload="auto" />
                      </div>

                      <div className="bg-switch" role="group" aria-label="Preview background">
                        {PREVIEW_BGS.map((b) => (
                          <button
                            key={b.id}
                            className={previewBg === b.id ? "on" : ""}
                            onClick={() => setPreviewBg(b.id)}
                          >
                            {b.label}
                          </button>
                        ))}
                      </div>

                      <p className="file-name" title={result.name}>
                        {result.name}
                      </p>
                      <div className="chips">
                        <span className="chip">.webm</span>
                        <span className="chip">{fmtBytes(result.sizeBytes)}</span>
                        {meta && (
                          <span className="chip">
                            {meta.width}×{meta.height}
                          </span>
                        )}
                        <span className="chip">Alpha preserved</span>
                      </div>

                      {save.phase === "saving" ? (
                        <div className="progress-card">
                          <div className="progress-top">
                            <span className="spinner" aria-hidden="true"></span>
                            <span className="progress-title">Saving {save.name}</span>
                            <strong className="progress-pct">{save.pct}%</strong>
                          </div>
                          <div className="progress-bar">
                            <div className="progress-fill" style={{ width: `${save.pct}%` }} />
                          </div>
                        </div>
                      ) : (
                        <div className="btn-row">
                          <button className="primary-btn" onClick={saveResult}>
                            <i className={`bi ${canPick ? "bi-folder-check" : "bi-box-arrow-in-down"}`}></i>
                            {canPick ? "Save to folder…" : "Download"}
                          </button>
                          <button className="ghost-btn" onClick={reset}>
                            <i className="bi bi-arrow-clockwise"></i> Try another video
                          </button>
                        </div>
                      )}

                      {save.phase === "saved" && (
                        <p className="saved-note">
                          <i className="bi bi-check-circle-fill"></i>
                          {save.browser
                            ? " Download started — check your browser's downloads."
                            : ` Saved as ${save.name}`}
                        </p>
                      )}
                      <small className="muted">
                        Transparency plays in Chrome, Edge and Firefox. The file is removed from the server automatically.
                      </small>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}