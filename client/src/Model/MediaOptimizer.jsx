import React, { useMemo, useState } from "react";
import "../Styles/Model.css";
import {
  ToolHeader, Dropzone, BeforeAfter, Steps, Alert, ProgressCard, Segmented, Range, Stat, Tip, FileRow,
  useBatch, formatBytes, kindOf, KIND_ICON,
} from "./kit";
import { notify } from "../lib/notify";

const BASE = "/api/media-optimizer";
const FORMATS = { image: ["webp", "jpeg", "png", "avif"], video: ["mp4", "webm", "mkv"], audio: ["mp3", "ogg", "wav"] };
const PRESETS = [
  { id: "balanced", icon: "bi-stars", name: "Balanced", hint: "Great quality, much smaller", quality: 75 },
  { id: "web", icon: "bi-globe2", name: "Web ready", hint: "Fast pages, WebP & MP4", quality: 65 },
  { id: "chat", icon: "bi-chat-dots", name: "WhatsApp / chat", hint: "Small enough to send anywhere", quality: 50, maxMB: 1 },
  { id: "tiny", icon: "bi-lightning-charge", name: "Smallest file", hint: "Maximum compression", quality: 35 },
  { id: "best", icon: "bi-gem", name: "Best quality", hint: "Light compression", quality: 92 },
];
const ACCEPT = "image/*,video/*,audio/*,.heic,.mkv,.mov,.flac,.m4a,.aac,.opus";

export default function MediaOptimizer({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [error, setError] = useState(null);
  const [preset, setPreset] = useState("balanced");
  const [quality, setQuality] = useState(75);
  const [fmt, setFmt] = useState({ image: "webp", video: "mp4", audio: "mp3" });
  const [limitOn, setLimitOn] = useState(false);
  const [limitVal, setLimitVal] = useState(1);
  const [limitUnit, setLimitUnit] = useState("MB");
  const [open, setOpen] = useState(null);

  const settingsKey = JSON.stringify({ quality, fmt, limitOn, limitVal, limitUnit });
  const batch = useBatch(BASE, {
    max: 12,
    buildForm: (file) => {
      const kind = kindOf(file);
      const fd = new FormData();
      fd.append("file", file);
      fd.append("quality", String(quality));
      fd.append("targetFormat", fmt[kind] || "");
      if (limitOn && kind === "image" && limitVal > 0) fd.append("targetSize", String(Math.round(limitVal * (limitUnit === "MB" ? 1048576 : 1024))));
      return fd;
    },
  });
  const { items } = batch;
  const done = items.filter((i) => i.status === "done");
  const totals = useMemo(() => {
    const a = done.reduce((s, i) => s + (i.meta?.inBytes || i.file.size), 0);
    const b = done.reduce((s, i) => s + (i.meta?.outBytes || 0), 0);
    return { a, b, saved: a ? Math.round((1 - b / a) * 100) : 0 };
  }, [done]);
  const step = items.length === 0 ? 0 : batch.pending ? 1 : 2;
  const stale = done.length > 0;

  const choosePreset = (p) => { setPreset(p.id); setQuality(p.quality); if (p.maxMB) { setLimitOn(true); setLimitVal(p.maxMB); setLimitUnit("MB"); } else setLimitOn(false); };
  const onFiles = (files) => {
    setError(null);
    const bad = files.filter((f) => !["image", "video", "audio"].includes(kindOf(f)));
    if (bad.length) setError(`“${bad[0].name}” is not an image, video or audio file.`);
    const good = files.filter((f) => ["image", "video", "audio"].includes(kindOf(f)));
    const { added, skipped } = batch.add(good);
    if (skipped) notify.info(`Added ${added.length} files (limit 12 at a time).`);
  };
  const rerunAll = () => { done.forEach((i) => batch.requeue(i.id)); setOpen(null); notify.info("Re-compressing with your new settings…"); };
  const downloadAll = () => done.forEach((it, i) => setTimeout(() => { const a = document.createElement("a"); a.href = it.downloadUrl; a.download = ""; document.body.appendChild(a); a.click(); a.remove(); }, i * 500));

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-sliders"></i><div><h3>Media Optimizer</h3></div></div>
        <small>Compress and convert images, video and audio.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Media Optimizer">
          <ToolHeader icon="bi-sliders" onClose={() => setModel(false)} busy={batch.processing} busyHint="Files are still being compressed." />
          <div className="model-body">
            <Steps steps={["Add files", "Compress", "Download"]} current={step} />
            {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

            <div className="k-hero split">
              <div className="stack-lg">
                {items.length === 0 ? (
                  <>
                    <Dropzone accept={ACCEPT} multiple maxMB={200} onFiles={onFiles} onReject={setError} icon="bi-file-earmark-zip" title="Drop images, videos or audio" hint="Up to 12 files · 200 MB each. Compression starts automatically with the preset on the right." kinds={["JPG · PNG · WebP · AVIF", "MP4 · MOV · MKV · WebM", "MP3 · WAV · FLAC · M4A"]} cta="Choose files" />
                    <div className="k-features">
                      <div className="k-feature"><i className="bi bi-speedometer2" /><b>Fast</b><p>Videos are encoded with speed-tuned settings and show live progress.</p></div>
                      <div className="k-feature"><i className="bi bi-bullseye" /><b>Target a file size</b><p>Need an image under 1 MB? Set a limit and the quality adapts.</p></div>
                      <div className="k-feature"><i className="bi bi-arrow-left-right" /><b>Convert formats</b><p>Switch to WebP, AVIF, MP4, WebM, MP3 or OGG while compressing.</p></div>
                    </div>
                  </>
                ) : (
                  <>
                    {done.length > 0 && (
                      <div className="card-k">
                        <div className="k-stats">
                          <Stat label="Before" value={formatBytes(totals.a)} />
                          <Stat label="After" value={formatBytes(totals.b)} />
                          <Stat label={totals.saved >= 0 ? "Saved" : "Larger by"} value={`${Math.abs(totals.saved)}%`} tone={totals.saved >= 0 ? "good" : "bad"} />
                          <Stat label="Files" value={`${done.length}/${items.length}`} />
                        </div>
                      </div>
                    )}
                    <ul className="file-list">
                      {items.map((it) => {
                        const kind = kindOf(it.file);
                        const inB = it.meta?.inBytes || it.file.size, outB = it.meta?.outBytes;
                        const saved = outB ? Math.round((1 - outB / inB) * 100) : null;
                        return (
                          <React.Fragment key={it.id}>
                            <FileRow
                              file={it.file}
                              meta={it.status === "done" ? `${formatBytes(inB)} → ${formatBytes(outB)} · ${saved >= 0 ? `${saved}% smaller` : `${Math.abs(saved)}% larger – try a lower quality`}` : it.status === "error" ? it.error : it.status === "processing" ? it.message : `${kind.toUpperCase()} · ${formatBytes(it.file.size)} · waiting`}
                              actions={
                                <>
                                  {it.status === "done" && <button type="button" className="icon-btn" aria-label="Preview" title="Preview" onClick={() => setOpen(open === it.id ? null : it.id)}><i className={`bi ${open === it.id ? "bi-chevron-up" : "bi-eye"}`} /></button>}
                                  {it.status === "done" && <a className="download-btn sm" href={it.downloadUrl} download><i className="bi bi-download" /> Save</a>}
                                  {it.status === "error" && <button type="button" className="ghost-btn sm" onClick={() => batch.retry(it.id)}>Retry</button>}
                                  <button type="button" className="icon-btn" aria-label={`Remove ${it.file.name}`} title="Remove" onClick={() => batch.remove(it.id)}><i className="bi bi-x-lg" /></button>
                                </>
                              }
                            />
                            {it.status === "processing" && <li style={{ listStyle: "none" }}><ProgressCard title={`Optimizing ${it.file.name}`} percent={it.progress} message={it.message} /></li>}
                            {open === it.id && it.status === "done" && (
                              <li style={{ listStyle: "none" }} className="card-k">
                                {kind === "image" && <BeforeAfter before={it.url} after={it.downloadUrl} beforeLabel="Original" afterLabel="Optimized" alt={it.file.name} />}
                                {kind === "video" && <video controls src={it.downloadUrl} style={{ width: "100%", maxHeight: "50vh", borderRadius: 12, background: "#000" }} />}
                                {kind === "audio" && <audio controls src={it.downloadUrl} style={{ width: "100%" }} />}
                              </li>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </ul>
                    {items.length < 12 && <Dropzone compact multiple accept={ACCEPT} maxMB={200} onFiles={onFiles} onReject={setError} icon="bi-plus-lg" title="Add more files" hint="Drop here or click" />}
                  </>
                )}
              </div>

              <aside className="k-aside stack">
                <div className="panel">
                  <div className="panel-head"><span><i className="bi bi-sliders2" />Compression</span></div>
                  <div className="panel-body">
                    <div className="k-presets">
                      {PRESETS.map((p) => (
                        <button key={p.id} type="button" className={`k-preset${preset === p.id ? " on" : ""}`} onClick={() => choosePreset(p)} aria-pressed={preset === p.id}>
                          <b><i className={`bi ${p.icon}`} />{p.name}</b><small>{p.hint}</small>
                        </button>
                      ))}
                    </div>
                    <Range label="Quality" value={quality} min={10} max={100} onChange={(v) => { setQuality(v); setPreset("custom"); }} format={(v) => `${v}%`} hint="Lower = smaller file. 60–80% is usually indistinguishable." />
                    <div className="stack">
                      <span className="field-label" style={{ marginBottom: 0 }}>Output formats</span>
                      {Object.entries(FORMATS).map(([k, list]) => (
                        <div key={k} className="row"><span style={{ width: 84, display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: ".9rem" }}><i className={`bi ${{ image: "bi-image", video: "bi-camera-video", audio: "bi-music-note-beamed" }[k]}`} style={{ color: "var(--m-brand-text)" }} />{k[0].toUpperCase() + k.slice(1)}</span>
                          <select aria-label={`${k} output format`} value={fmt[k]} onChange={(e) => setFmt((f) => ({ ...f, [k]: e.target.value }))} style={{ flex: 1 }}>{list.map((f) => <option key={f} value={f}>{f.toUpperCase()}</option>)}</select>
                        </div>
                      ))}
                    </div>
                    <div className="stack">
                      <label className="zc-check"><input type="checkbox" checked={limitOn} onChange={(e) => setLimitOn(e.target.checked)} /> <span>Limit image file size</span></label>
                      {limitOn && <div className="row"><input type="number" min="1" step="1" aria-label="Maximum size" value={limitVal} onChange={(e) => setLimitVal(Math.max(0, Number(e.target.value)))} style={{ width: 110 }} /><select aria-label="Unit" value={limitUnit} onChange={(e) => setLimitUnit(e.target.value)} style={{ width: 90 }}><option>KB</option><option>MB</option></select><small>Applies to JPG, WebP and AVIF</small></div>}
                    </div>
                    {stale && <button type="button" className="primary-btn wide" onClick={rerunAll}><i className="bi bi-arrow-repeat" /> Re-compress with these settings</button>}
                  </div>
                </div>
                {done.length > 0 && (
                  <div className="card-k">
                    {done.length > 1 && <button type="button" className="primary-btn lg wide" onClick={downloadAll}><i className="bi bi-download" /> Download all ({done.length})</button>}
                    <button type="button" className="ghost-btn danger-btn" onClick={() => { batch.clear(); setOpen(null); }}><i className="bi bi-trash3" /> Clear everything</button>
                  </div>
                )}
                <Tip>Your settings apply to every file. Change them any time and press “Re-compress”.</Tip>
              </aside>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
