import React, { useEffect, useMemo, useRef, useState } from "react";
import "../Styles/Model.css";
import { ToolHeader, Dropzone, Steps, Alert, ProgressCard, Segmented, Stat, Tip, FileRow, useJob, formatBytes, kindOf, apiUrl } from "./kit";
import { notify } from "../lib/notify";

const BASE = "/api/merger";
const ACCEPT = "video/*,audio/*,application/pdf,.pdf,.docx,.doc,.mkv,.mov,.m4a,.flac,.aac";
const MODES = [
  { value: "auto", label: "Smart", hint: "Fast when possible, safe otherwise" },
  { value: "copy", label: "Fast copy", hint: "No re-encoding · needs matching files" },
  { value: "reencode", label: "Compatible", hint: "Re-encode · slower, always works" },
];
const NOUN = { video: "video", audio: "audio", pdf: "PDF", doc: "Word document", file: "file" };

export default function Merger({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [files, setFiles] = useState([]);
  const [probe, setProbe] = useState(null);
  const [mode, setMode] = useState("auto");
  const [error, setError] = useState(null);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const job = useJob(BASE, { startPath: "/merge" });
  const probeRun = useRef(0);

  const kinds = useMemo(() => files.map((f) => (kindOf(f) === "doc" ? "doc" : kindOf(f))), [files]);
  const sameKind = kinds.length > 0 && kinds.every((k) => k === kinds[0]);
  const kind = sameKind ? kinds[0] : null;
  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  const canMerge = files.length >= 2 && sameKind && ["video", "audio", "pdf", "doc"].includes(kind) && !job.busy;
  const step = job.status === "done" ? 2 : files.length ? 1 : 0;

  // ask the server what it sees (codecs, resolution) – optional, never blocks
  useEffect(() => {
    setProbe(null);
    if (files.length < 2 || !sameKind) return undefined;
    const my = ++probeRun.current;
    const t = setTimeout(async () => {
      try {
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const r = await fetch(apiUrl(`${BASE}/probe`), { method: "POST", body: fd, silent: true });
        const d = await r.json();
        if (probeRun.current === my && r.ok) setProbe(d);
      } catch { /* probe is optional */ }
    }, 500);
    return () => clearTimeout(t);
  }, [files, sameKind]);

  const addFiles = (list) => { setError(null); job.reset(); setFiles((a) => [...a, ...list].slice(0, 30)); };
  const move = (i, d) => setFiles((a) => { const j = i + d; if (j < 0 || j >= a.length) return a; const n = [...a]; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const drop = (to) => { if (drag === null || drag === to) return; setFiles((a) => { const n = [...a]; const [m] = n.splice(drag, 1); n.splice(to, 0, m); return n; }); setDrag(null); setOver(null); };
  const start = () => {
    if (files.length < 2) return setError("Add at least two files to merge.");
    if (!sameKind) return setError("All files must be the same type, for example only videos or only PDFs.");
    setError(null);
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    fd.append("mode", mode);
    job.start(fd);
  };
  const reset = () => { job.reset(); setFiles([]); setProbe(null); setError(null); };
  const ext = { video: "mp4", audio: "mp3", pdf: "pdf", doc: "docx" }[kind] || "";

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-intersect"></i><div><h3>File Merger</h3></div></div>
        <small>Merge video, audio, PDF and Word files.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="File Merger">
          <ToolHeader icon="bi-intersect" onClose={() => setModel(false)} busy={job.busy} busyHint="Your files are being merged." />
          <div className="model-body">
            <Steps steps={["Add files", "Order & merge", "Download"]} current={step} />
            {(error || job.error) && <Alert onClose={() => { setError(null); job.clearError(); }}>{error || job.error}</Alert>}

            {files.length === 0 ? (
              <div className="stack-lg">
                <Dropzone accept={ACCEPT} multiple maxMB={200} onFiles={addFiles} onReject={setError} icon="bi-intersect" title="Drop the files you want to join" hint="Videos, audio, PDFs or Word documents · up to 30 files · same type only." kinds={["MP4 · MOV · MKV", "MP3 · WAV · M4A", "PDF", "DOCX"]} cta="Choose files" />
                <div className="k-features">
                  <div className="k-feature"><i className="bi bi-arrows-move" /><b>Drag to reorder</b><p>Arrange the files in the exact order you want before merging.</p></div>
                  <div className="k-feature"><i className="bi bi-lightning-charge" /><b>Fast when possible</b><p>Matching videos are joined without re-encoding, so quality stays untouched.</p></div>
                  <div className="k-feature"><i className="bi bi-shield-check" /><b>Checked for you</b><p>Mixed types are flagged immediately, before you wait for anything.</p></div>
                </div>
              </div>
            ) : (
              <div className="k-hero split">
                <div className="stack-lg">
                  {job.status === "done" ? (
                    <div className="result-preview">
                      <span className="done-badge"><i className="bi bi-check-circle-fill" />Merged successfully</span>
                      {kind === "video" && <video controls src={job.downloadUrl} />}
                      {kind === "audio" && <audio controls src={job.downloadUrl} />}
                      {(kind === "pdf" || kind === "doc") && <div className="empty-state"><i className={`bi ${kind === "pdf" ? "bi-file-earmark-pdf" : "bi-file-earmark-word"}`} /><b>{files.length} files combined</b><small>Download to open the merged document.</small></div>}
                      <div className="btn-row">
                        <a className="download-btn" href={job.downloadUrl} download><i className="bi bi-download" /> Download merged {ext.toUpperCase()}</a>
                        <button type="button" className="ghost-btn" onClick={reset}><i className="bi bi-arrow-repeat" /> Merge more files</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="row between">
                        <h2 className="section-title" style={{ margin: 0 }}><i className="bi bi-list-ol" />Order of files</h2>
                        <button type="button" className="link-btn" onClick={() => setFiles([])} disabled={job.busy}>Remove all</button>
                      </div>
                      <ul className="file-list" aria-label="Files to merge, in order">
                        {files.map((f, i) => (
                          <FileRow
                            key={`${f.name}-${f.size}-${i}`} file={f} index={i}
                            draggable={!job.busy} onDragStart={() => setDrag(i)} onDragOver={(e) => { e.preventDefault(); setOver(i); }} onDragEnd={() => { setDrag(null); setOver(null); }} onDrop={() => drop(i)}
                            className={`file-row${drag === i ? " dragging" : ""}${over === i && drag !== null && drag !== i ? " drop-before" : ""}`}
                            meta={`${kindOf(f).toUpperCase()} · ${formatBytes(f.size)}${kinds[i] !== kind && kind === null ? " · different type" : ""}`}
                            actions={
                              <>
                                <button type="button" className="icon-btn" aria-label={`Move ${f.name} up`} disabled={i === 0 || job.busy} onClick={() => move(i, -1)}><i className="bi bi-arrow-up" /></button>
                                <button type="button" className="icon-btn" aria-label={`Move ${f.name} down`} disabled={i === files.length - 1 || job.busy} onClick={() => move(i, 1)}><i className="bi bi-arrow-down" /></button>
                                <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} disabled={job.busy} onClick={() => setFiles((a) => a.filter((_, k) => k !== i))}><i className="bi bi-x-lg" /></button>
                              </>
                            }
                          ><span className="fr-grip" aria-hidden="true"><i className="bi bi-grip-vertical" /></span></FileRow>
                        ))}
                      </ul>
                      {!job.busy && <Dropzone compact multiple accept={ACCEPT} maxMB={200} onFiles={addFiles} onReject={setError} icon="bi-plus-lg" title="Add more files" hint="Drop here or click" />}
                      {job.busy && <ProgressCard title="Merging your files…" percent={job.progress} message={job.message} onCancel={job.cancel} />}
                    </>
                  )}
                </div>

                <aside className="k-aside stack">
                  <div className="panel">
                    <div className="panel-head"><span><i className="bi bi-info-circle" />Summary</span></div>
                    <div className="panel-body">
                      <div className="k-stats"><Stat label="Files" value={files.length} /><Stat label="Total size" value={formatBytes(totalBytes)} /><Stat label="Type" value={kind ? NOUN[kind] : "Mixed"} tone={kind ? undefined : "bad"} /></div>
                      {!sameKind && <Alert kind="warn">These files are different types. Remove the odd ones out – only one type can be merged at a time.</Alert>}
                      {sameKind && probe?.video && <small className="muted">First video: {probe.video.codec} · {probe.video.width}×{probe.video.height}{probe.all_same_type === false ? " · the videos differ, so “Smart” will re-encode" : ""}</small>}
                      {(kind === "video" || kind === "audio") && (
                        <div><span className="field-label">Merge mode</span><Segmented options={MODES} value={mode} onChange={setMode} disabled={job.busy} /></div>
                      )}
                    </div>
                  </div>
                  {job.status !== "done" && (
                    <div className="card-k">
                      <button type="button" className="primary-btn lg wide" onClick={start} disabled={!canMerge}><i className="bi bi-intersect" /> {job.busy ? "Merging…" : `Merge ${files.length} ${kind ? NOUN[kind] + "s" : "files"}`}</button>
                      {files.length < 2 && <small className="muted">Add at least one more file.</small>}
                    </div>
                  )}
                  <Tip>Tip: drag the <i className="bi bi-grip-vertical" /> handle, or use the arrow buttons, to change the order.</Tip>
                </aside>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
