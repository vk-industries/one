import React, { useMemo, useState } from "react";
import "../Styles/Model.css";
import {
  ToolHeader, Dropzone, BeforeAfter, Steps, Alert, ProgressCard, Segmented, Switch, Stat, Tip, CopyButton,
  useBatch, fetchBlob, cleanupJob, saveBlob, formatBytes, baseName,
} from "./kit";
import { notify } from "../lib/notify";

const BASE = "/api/image-svg";
const ACCEPT = "image/png,image/jpeg,image/webp,image/bmp,image/gif,.png,.jpg,.jpeg,.webp,.bmp,.gif";

const minify = (svg) => svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?xml[^>]*\?>\s*/i, "").replace(/>\s+</g, "><").replace(/\s{2,}/g, " ").trim();
const stats = (svg) => {
  const vb = svg.match(/viewBox="([\d.\s-]+)"/)?.[1]?.trim().split(/\s+/).map(Number);
  const w = Number(svg.match(/\swidth="([\d.]+)/)?.[1]) || vb?.[2];
  const h = Number(svg.match(/\sheight="([\d.]+)/)?.[1]) || vb?.[3];
  return { paths: (svg.match(/<path\b/g) || []).length, w, h };
};

async function svgToPng(svgText, scale) {
  const { w, h } = stats(svgText);
  const blobUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = blobUrl;
    await img.decode();
    const W = Math.round((w || img.naturalWidth || 512) * scale), H = Math.round((h || img.naturalHeight || 512) * scale);
    const cv = document.createElement("canvas");
    cv.width = Math.min(W, 8192); cv.height = Math.min(H, 8192);
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise((r) => cv.toBlob(r, "image/png"));
  } finally { URL.revokeObjectURL(blobUrl); }
}

export default function ImageSvgConverter({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [error, setError] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [view, setView] = useState("compare");
  const [stageBg, setStageBg] = useState("checker");
  const [min, setMin] = useState(true);
  const [pngScale, setPngScale] = useState("2");

  const batch = useBatch(BASE, {
    max: 10,
    buildForm: (file) => { const fd = new FormData(); fd.append("image", file); return fd; },
    after: async (out, it, signal) => {
      const blob = await fetchBlob(out.previewUrl, signal);
      const svg = await blob.text();
      cleanupJob(BASE, out.jobId); // delete on the server straight away
      return { svg, resultUrl: URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })), jobId: null };
    },
  });
  const { items } = batch;
  const active = items.find((i) => i.id === activeId) || items[0] || null;
  const done = active?.status === "done";
  const svgText = useMemo(() => (done ? (min ? minify(active.svg) : active.svg) : ""), [done, active, min]);
  const st = useMemo(() => (done ? stats(active.svg) : null), [done, active]);
  const step = items.length === 0 ? 0 : batch.pending ? 1 : 2;

  const onFiles = (files) => {
    setError(null);
    const { added, skipped } = batch.add(files);
    if (skipped) notify.info(`Added ${added.length} images (limit 10 at a time).`);
    setActiveId((c) => c ?? added[0]?.id);
  };
  const outName = (it) => `${baseName(it.file.name)}.svg`;
  const downloadSvg = () => { saveBlob(new Blob([svgText], { type: "image/svg+xml" }), outName(active)); notify.success(`Saved ${outName(active)} (${formatBytes(new Blob([svgText]).size)})`); };
  const downloadPng = async () => {
    try { const b = await svgToPng(active.svg, Number(pngScale)); saveBlob(b, `${baseName(active.file.name)}@${pngScale}x.png`); notify.success("PNG saved"); }
    catch { notify.error("Could not render the PNG. Try a smaller scale."); }
  };
  const dataUri = () => `url("data:image/svg+xml,${encodeURIComponent(svgText).replace(/'/g, "%27").replace(/"/g, "%22")}")`;
  const svgBytes = svgText ? new Blob([svgText]).size : 0;

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-vector-pen"></i><div><h3>Image to SVG</h3></div></div>
        <small>Convert any image into scalable vector graphics.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Image to SVG">
          <ToolHeader icon="bi-vector-pen" onClose={() => setModel(false)} busy={batch.processing} busyHint="Images are still being converted." />
          <div className="model-body">
            <Steps steps={["Add images", "Trace vectors", "Preview & export"]} current={step} />
            {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

            {items.length === 0 ? (
              <div className="stack-lg">
                <Dropzone accept={ACCEPT} multiple maxMB={25} onFiles={onFiles} onReject={setError} icon="bi-vector-pen" title="Drop logos, icons or illustrations" hint="Up to 10 images · 25 MB each. Tracing starts automatically." kinds={["PNG", "JPG", "WebP", "GIF", "BMP"]} cta="Choose images" />
                <div className="k-features">
                  <div className="k-feature"><i className="bi bi-arrows-fullscreen" /><b>Sharp at any size</b><p>Vectors scale from a favicon to a billboard without getting blurry.</p></div>
                  <div className="k-feature"><i className="bi bi-code-slash" /><b>Developer friendly</b><p>Copy the SVG code or a ready-to-paste CSS background.</p></div>
                  <div className="k-feature"><i className="bi bi-file-earmark-image" /><b>PNG at 1×–4×</b><p>Need a bitmap again? Export crisp PNGs from the vector.</p></div>
                  <div className="k-feature"><i className="bi bi-lightbulb" /><b>Best results</b><p>Flat colours and clear shapes trace best. Detailed photos make large files.</p></div>
                </div>
              </div>
            ) : (
              <div className="stack-lg">
                <div className="k-thumbs" role="tablist">
                  {items.map((it) => (
                    <button key={it.id} type="button" role="tab" aria-selected={active?.id === it.id} className={`k-thumb${active?.id === it.id ? " on" : ""}`} onClick={() => setActiveId(it.id)} title={it.file.name}>
                      <img src={it.url} alt={it.file.name} />
                      <span className={`k-thumb-state ${it.status === "done" ? "done" : it.status === "error" ? "err" : ""}`}>{it.status === "done" ? <i className="bi bi-check-lg" /> : it.status === "error" ? <i className="bi bi-exclamation-lg" /> : <span className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} />}</span>
                    </button>
                  ))}
                  {items.length < 10 && <div style={{ flex: "none", width: 200 }}><Dropzone compact multiple accept={ACCEPT} maxMB={25} onFiles={onFiles} onReject={setError} icon="bi-plus-lg" title="Add more" hint="Drop or click" /></div>}
                </div>

                {active && (
                  <div className="k-hero split">
                    <div className="stack">
                      {done ? (
                        <>
                          <div className="stage-bar">
                            <span className="done-badge"><i className="bi bi-check-circle-fill" />Vector ready</span>
                            <div className="k-viewtabs" role="tablist">
                              {[["compare", "Compare"], ["preview", "Preview"], ["code", "Code"]].map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{l}</button>)}
                            </div>
                          </div>
                          {view === "compare" && <BeforeAfter before={active.url} after={active.resultUrl} checker beforeLabel="Bitmap" afterLabel="Vector" alt={active.file.name} />}
                          {view === "preview" && (
                            <>
                              <div className={`stage bg-${stageBg}`} style={{ display: "grid", placeItems: "center", padding: 16, minHeight: 300 }}><img src={active.resultUrl} alt="SVG preview" style={{ maxHeight: "56vh", width: "100%", objectFit: "contain" }} /></div>
                              <div className="chips" role="group" aria-label="Preview background">
                                {[["checker", "Transparent"], ["light", "White"], ["dark", "Black"]].map(([v, l]) => <button key={v} type="button" className={`chip${stageBg === v ? " on" : ""}`} onClick={() => setStageBg(v)}>{l}</button>)}
                              </div>
                            </>
                          )}
                          {view === "code" && <pre className="k-code" tabIndex={0}>{svgText.length > 20000 ? `${svgText.slice(0, 20000)}\n… (${formatBytes(svgBytes)} total – copy or download to get everything)` : svgText}</pre>}
                        </>
                      ) : active.status === "error" ? (
                        <div className="card-k">
                          <Alert>{active.error}</Alert>
                          <div className="stage"><img src={active.url} alt="" style={{ maxHeight: "36vh" }} /></div>
                          <div className="btn-row"><button type="button" className="primary-btn" onClick={() => batch.retry(active.id)}><i className="bi bi-arrow-repeat" /> Try again</button><button type="button" className="ghost-btn" onClick={() => batch.remove(active.id)}>Remove</button></div>
                        </div>
                      ) : (
                        <>
                          <div className="stage bg-checker" style={{ display: "grid", placeItems: "center", padding: 12 }}><img src={active.url} alt={active.file.name} style={{ maxHeight: "44vh", maxWidth: "100%", objectFit: "contain" }} /></div>
                          <ProgressCard title={active.status === "processing" ? "Tracing shapes and curves…" : "Waiting in line…"} percent={active.progress} message={active.message} onCancel={() => batch.remove(active.id)} cancelLabel="Remove" />
                        </>
                      )}
                    </div>

                    <aside className="k-aside stack">
                      <div className="panel">
                        <div className="panel-head"><span><i className="bi bi-info-circle" />Details</span></div>
                        <div className="panel-body">
                          <div className="k-stats">
                            <Stat label="Original" value={formatBytes(active.file.size)} />
                            <Stat label="SVG" value={done ? formatBytes(svgBytes) : "…"} tone={done && svgBytes < active.file.size ? "good" : undefined} />
                            {st && <Stat label="Paths" value={st.paths.toLocaleString()} />}
                            {st?.w && <Stat label="Size" value={`${Math.round(st.w)} × ${Math.round(st.h)}`} />}
                          </div>
                          <Switch checked={min} onChange={setMin} label="Minify the SVG code" />
                          {done && st?.paths > 4000 && <Alert kind="warn">This SVG is very detailed. Simpler artwork gives smaller, cleaner files.</Alert>}
                        </div>
                      </div>
                      <div className="card-k">
                        <button type="button" className="primary-btn lg wide" disabled={!done} onClick={downloadSvg}><i className="bi bi-download" /> Download SVG</button>
                        <div>
                          <span className="field-label">Or export a PNG</span>
                          <div className="row">
                            <div className="grow"><Segmented options={[{ value: "1", label: "1×" }, { value: "2", label: "2×" }, { value: "4", label: "4×" }]} value={pngScale} onChange={setPngScale} /></div>
                            <button type="button" className="ghost-btn" disabled={!done} onClick={downloadPng}><i className="bi bi-file-earmark-image" /> PNG</button>
                          </div>
                        </div>
                        <div className="btn-row">
                          <CopyButton text={() => svgText} label="Copy SVG code" icon="bi-clipboard-code" className="ghost-btn sm" />
                          <CopyButton text={() => `background-image: ${dataUri()};`} label="Copy CSS" icon="bi-filetype-css" className="ghost-btn sm" />
                          <button type="button" className="ghost-btn sm danger-btn" onClick={() => { batch.clear(); setActiveId(null); }}><i className="bi bi-trash3" /> Clear</button>
                        </div>
                      </div>
                      <Tip>Tracing works best on logos, icons and flat artwork.</Tip>
                    </aside>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
