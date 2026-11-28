import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../Styles/Model.css";
import {
  ToolHeader, Dropzone, BeforeAfter, Steps, Alert, ProgressCard, Segmented, Switch, Range, Stat, Tip,
  runJob, cleanupJob, fetchBlob, saveBlob, composeImage, loadBitmap, canvasToBlob, formatBytes, baseName,
} from "./kit";
import { notify } from "../lib/notify";

const BASE = "/api/image-bg-remover";
const MAX_ITEMS = 10;
const FITS = [
  { value: "original", label: "Original" }, { value: "1:1", label: "Square 1:1" }, { value: "4:5", label: "Portrait 4:5" },
  { value: "16:9", label: "Wide 16:9" },
];
const SOLIDS = ["#ffffff", "#000000", "#f3f4f6", "#009a0d", "#2563eb", "#f59e0b", "#ef4444", "#7c3aed"];
const GRADIENTS = [["#ff9a9e", "#fad0c4"], ["#a18cd1", "#fbc2eb"], ["#43e97b", "#38f9d7"], ["#4facfe", "#00f2fe"], ["#fa709a", "#fee140"], ["#0f2027", "#2c5364"]];

let uid = 0;

export default function ImageBgRemover({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };

  const [items, setItems] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [error, setError] = useState(null);
  const [view, setView] = useState("compare");
  const [bg, setBg] = useState({ type: "transparent" });
  const [fit, setFit] = useState("original");
  const [crop, setCrop] = useState(false);
  const [padding, setPadding] = useState(6);
  const [format, setFormat] = useState("png");
  const [quality, setQuality] = useState(92);
  const [bgImage, setBgImage] = useState(null);
  const [outSize, setOutSize] = useState(null);

  const ctrls = useRef({});
  const bitmaps = useRef({});
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const previewRef = useRef(null);
  const bgInput = useRef(null);

  const patch = useCallback((id, p) => setItems((a) => a.map((i) => (i.id === id ? { ...i, ...p } : i))), []);
  const active = items.find((i) => i.id === activeId) || items[0] || null;
  const processing = items.some((i) => i.status === "processing");
  const doneCount = items.filter((i) => i.status === "done").length;

  /* ── queue: images are processed one after another, automatically ── */
  const runItem = useCallback(async (it) => {
    const ctrl = new AbortController();
    ctrls.current[it.id] = ctrl;
    patch(it.id, { status: "processing", progress: 0, message: "Uploading…", error: null });
    try {
      const fd = new FormData();
      fd.append("image", it.file);
      const out = await runJob(BASE, fd, { signal: ctrl.signal, onUpdate: (u) => patch(it.id, { progress: u.progress, message: u.message }) });
      const blob = await fetchBlob(out.previewUrl, ctrl.signal);
      cleanupJob(BASE, out.jobId); // the server deletes its copy right now
      patch(it.id, { status: "done", progress: 100, blob, resultUrl: URL.createObjectURL(blob) });
    } catch (e) {
      if (e.name === "AbortError") return;
      patch(it.id, { status: "error", error: e.message || "Could not remove the background." });
    }
  }, [patch]);

  useEffect(() => {
    if (items.some((i) => i.status === "processing")) return;
    const next = items.find((i) => i.status === "queued");
    if (next) runItem(next);
  }, [items, runItem]);

  useEffect(() => () => {
    Object.values(ctrls.current).forEach((c) => c.abort());
    itemsRef.current.forEach((i) => { i.url && URL.revokeObjectURL(i.url); i.resultUrl && URL.revokeObjectURL(i.resultUrl); });
  }, []);

  const addFiles = (files) => {
    setError(null);
    const room = MAX_ITEMS - items.length;
    if (room <= 0) return notify.warning(`You can process up to ${MAX_ITEMS} images at once.`);
    const added = files.slice(0, room).map((file) => ({ id: ++uid, file, url: URL.createObjectURL(file), status: "queued", progress: 0, message: "Waiting…" }));
    if (files.length > room) notify.info(`Added ${room} images. The limit is ${MAX_ITEMS} at a time.`);
    setItems((a) => [...a, ...added]);
    setActiveId((cur) => cur ?? added[0].id);
  };

  const removeItem = (id) => {
    ctrls.current[id]?.abort();
    const it = items.find((i) => i.id === id);
    it?.url && URL.revokeObjectURL(it.url);
    it?.resultUrl && URL.revokeObjectURL(it.resultUrl);
    delete bitmaps.current[id];
    setItems((a) => a.filter((i) => i.id !== id));
    if (activeId === id) setActiveId(null);
  };
  const resetAll = () => { items.forEach((i) => removeItem(i.id)); setView("compare"); setError(null); };

  /* ── edit preview ── */
  const bitmapsFor = useCallback(async (it, needOriginal) => {
    const c = (bitmaps.current[it.id] ||= {});
    c.subject ||= await loadBitmap(it.blob);
    if (needOriginal) c.original ||= await loadBitmap(it.file);
    return c;
  }, []);
  const fullBg = useMemo(() => {
    if (bg.type === "image" && bgImage) return { ...bg, image: bgImage };
    if (format !== "png" && bg.type === "transparent") return { type: "color", color: "#ffffff" };
    return bg;
  }, [bg, bgImage, format]);

  useEffect(() => {
    if (view !== "edit" || active?.status !== "done" || !previewRef.current) return undefined;
    let dead = false;
    (async () => {
      const c = await bitmapsFor(active, bg.type === "blur");
      if (dead || !previewRef.current) return;
      const cv = composeImage(c.subject, { bg: fullBg, original: c.original, crop, padding, fit, maxSide: 1100 }, previewRef.current);
      setOutSize(cv.fullSize);
    })().catch(() => {});
    return () => { dead = true; };
  }, [view, active, fullBg, bg.type, crop, padding, fit, bitmapsFor]);

  const mime = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" }[format];
  const exportItem = useCallback(async (it) => {
    const c = await bitmapsFor(it, bg.type === "blur");
    const cv = composeImage(c.subject, { bg: fullBg, original: c.original, crop, padding, fit, maxSide: 4096 });
    const blob = await canvasToBlob(cv, mime, quality / 100);
    return { blob, name: `${baseName(it.file.name)}-no-bg.${format === "jpeg" ? "jpg" : format}` };
  }, [bitmapsFor, bg.type, fullBg, crop, padding, fit, mime, quality, format]);

  const download = async () => {
    try { const { blob, name } = await exportItem(active); saveBlob(blob, name); notify.success(`Saved ${name} (${formatBytes(blob.size)})`); }
    catch { notify.error("Could not create the image. Try a smaller size."); }
  };
  const downloadAll = async () => {
    const list = items.filter((i) => i.status === "done");
    for (const it of list) { try { const { blob, name } = await exportItem(it); saveBlob(blob, name); } catch { /* skip */ } await new Promise((r) => setTimeout(r, 450)); }
    notify.success(`Saved ${list.length} images`);
  };
  const copy = async () => {
    try {
      const cv = composeImage((await bitmapsFor(active, bg.type === "blur")).subject, { bg: fullBg, original: bitmaps.current[active.id]?.original, crop, padding, fit, maxSide: 2048 });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": canvasToBlob(cv, "image/png") })]);
      notify.success("Image copied. Paste it into a chat or document.");
    } catch { notify.error("Your browser can't copy images. Use Download instead."); }
  };
  const share = async () => {
    try {
      const { blob, name } = await exportItem(active);
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: name });
      else notify.info("Sharing files isn't supported here. Use Download.");
    } catch (e) { if (e?.name !== "AbortError") notify.error("Could not share the image."); }
  };
  const canShare = typeof navigator !== "undefined" && !!navigator.canShare;

  const pickBgImage = async (file) => {
    if (!file) return;
    try { setBgImage(await createImageBitmap(file)); setBg({ type: "image" }); } catch { notify.error("That background image could not be read."); }
  };

  const step = items.length === 0 ? 0 : processing || items.some((i) => i.status === "queued") ? 1 : 2;
  const solidColor = bg.type === "color" ? bg.color : null;

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-image-fill"></i><div><h3>Image Background Remover</h3></div></div>
        <small>Remove background from any image with AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Image Background Remover">
          <ToolHeader icon="bi-image-fill" onClose={() => setModel(false)} busy={processing} busyHint="Images are still being processed." />

          <div className="model-body">
            <Steps steps={["Add photos", "AI cut-out", "Style & download"]} current={step} />
            {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

            {items.length === 0 ? (
              <div className="stack-lg">
                <Dropzone
                  accept="image/png,image/jpeg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp" multiple maxMB={20} onFiles={addFiles} onReject={setError}
                  icon="bi-image" title="Drop your photos here" hint="Up to 10 images · 20 MB each. The cut-out starts automatically."
                  kinds={["PNG", "JPG", "WebP", "BMP"]} cta="Choose photos" label="Add photos to remove their background"
                />
                <div className="k-features">
                  <div className="k-feature"><i className="bi bi-magic" /><b>One-click AI cut-out</b><p>The subject is separated from the background automatically, hair and fine edges included.</p></div>
                  <div className="k-feature"><i className="bi bi-palette" /><b>Replace the background</b><p>Keep it transparent, pick a colour or gradient, blur the original, or use your own picture.</p></div>
                  <div className="k-feature"><i className="bi bi-aspect-ratio" /><b>Ready for any platform</b><p>Crop to the subject and export 1:1, 4:5 or 16:9 as PNG, JPG or WebP.</p></div>
                  <div className="k-feature"><i className="bi bi-shield-check" /><b>Private by design</b><p>Your photo is deleted from the server as soon as the result reaches your device.</p></div>
                </div>
              </div>
            ) : (
              <div className="stack-lg">
                <div className="k-thumbs" role="tablist" aria-label="Your images">
                  {items.map((it) => (
                    <button key={it.id} type="button" role="tab" aria-selected={active?.id === it.id} className={`k-thumb${active?.id === it.id ? " on" : ""}`} onClick={() => setActiveId(it.id)} title={it.file.name}>
                      <img src={it.url} alt={it.file.name} />
                      <span className={`k-thumb-state ${it.status === "done" ? "done" : it.status === "error" ? "err" : ""}`}>
                        {it.status === "done" ? <i className="bi bi-check-lg" /> : it.status === "error" ? <i className="bi bi-exclamation-lg" /> : <span className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} />}
                      </span>
                    </button>
                  ))}
                  {items.length < MAX_ITEMS && (
                    <div style={{ flex: "none", width: 200 }}>
                      <Dropzone compact multiple accept="image/png,image/jpeg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp" maxMB={20} onFiles={addFiles} onReject={setError} icon="bi-plus-lg" title="Add more" hint="Drop or click" />
                    </div>
                  )}
                </div>

                {active && (
                  <div className="k-hero split">
                    <div className="stack">
                      {active.status === "done" ? (
                        <>
                          <div className="stage-bar">
                            <span className="done-badge"><i className="bi bi-check-circle-fill" />Background removed</span>
                            <div className="k-viewtabs" role="tablist">
                              <button type="button" role="tab" aria-selected={view === "compare"} className={view === "compare" ? "on" : ""} onClick={() => setView("compare")}>Compare</button>
                              <button type="button" role="tab" aria-selected={view === "edit"} className={view === "edit" ? "on" : ""} onClick={() => setView("edit")}>Edit &amp; export</button>
                            </div>
                          </div>
                          {view === "compare" ? (
                            <BeforeAfter before={active.url} after={active.resultUrl} checker alt={active.file.name} />
                          ) : (
                            <div className={`stage k-canvas-wrap ${fullBg.type === "transparent" ? "bg-checker" : ""}`}><canvas ref={previewRef} /></div>
                          )}
                          <Tip icon="bi-hand-index">{view === "compare" ? "Drag the handle (or use the arrow keys) to compare. Switch to “Edit & export” to change the background." : "This is a preview. The download uses the full resolution."}</Tip>
                        </>
                      ) : active.status === "error" ? (
                        <div className="card-k">
                          <Alert>{active.error}</Alert>
                          <div className="stage"><img src={active.url} alt="" style={{ maxHeight: "40vh" }} /></div>
                          <div className="btn-row">
                            <button type="button" className="primary-btn" onClick={() => patch(active.id, { status: "queued", error: null })}><i className="bi bi-arrow-repeat" /> Try again</button>
                            <button type="button" className="ghost-btn" onClick={() => removeItem(active.id)}>Remove image</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="stage"><img src={active.url} alt={active.file.name} style={{ maxHeight: "46vh", width: "100%", objectFit: "contain" }} /></div>
                          <ProgressCard title={active.status === "processing" ? "Removing background…" : "Waiting in line…"} percent={active.progress} message={active.message} onCancel={() => removeItem(active.id)} cancelLabel="Remove" />
                        </>
                      )}
                    </div>

                    <aside className="k-aside stack">
                      <div className="panel">
                        <div className="panel-head"><span><i className="bi bi-sliders2" />Style</span></div>
                        <div className="panel-body">
                          <div>
                            <span className="field-label">Background</span>
                            <div className="k-swatches" role="group" aria-label="Background">
                              <button type="button" className={`k-swatch none${bg.type === "transparent" ? " on" : ""}`} title="Transparent" aria-label="Transparent" onClick={() => setBg({ type: "transparent" })} />
                              {SOLIDS.map((c) => <button key={c} type="button" className={`k-swatch${solidColor === c ? " on" : ""}`} style={{ background: c }} title={c} aria-label={`Colour ${c}`} onClick={() => setBg({ type: "color", color: c })} />)}
                              <label className={`k-swatch${bg.type === "color" && !SOLIDS.includes(bg.color) ? " on" : ""}`} style={{ background: "conic-gradient(red, yellow, lime, aqua, blue, magenta, red)", position: "relative", overflow: "hidden" }} title="Custom colour">
                                <input type="color" aria-label="Custom colour" value={bg.color || "#009a0d"} onChange={(e) => setBg({ type: "color", color: e.target.value })} style={{ position: "absolute", inset: 0, opacity: 0, width: "100%", height: "100%", cursor: "pointer" }} />
                              </label>
                            </div>
                          </div>
                          <div className="chips">
                            {GRADIENTS.map(([a, b]) => <button key={a} type="button" className={`k-swatch${bg.type === "gradient" && bg.from === a ? " on" : ""}`} style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} aria-label="Gradient background" onClick={() => setBg({ type: "gradient", from: a, to: b })} />)}
                            <button type="button" className={`chip${bg.type === "blur" ? " on" : ""}`} onClick={() => setBg({ type: "blur" })}><i className="bi bi-droplet-half" />Blurred original</button>
                            <button type="button" className={`chip${bg.type === "image" ? " on" : ""}`} onClick={() => bgInput.current?.click()}><i className="bi bi-image" />Your image</button>
                            <input ref={bgInput} type="file" hidden accept="image/*" onChange={(e) => { pickBgImage(e.target.files?.[0]); e.target.value = ""; }} />
                          </div>
                          <div>
                            <span className="field-label">Canvas</span>
                            <Segmented options={FITS} value={fit} onChange={setFit} className="lq-seg4" />
                          </div>
                          <Switch checked={crop} onChange={setCrop} label="Crop to the subject" />
                          {(crop || fit !== "original") && <Range label="Padding" value={padding} min={0} max={40} onChange={setPadding} format={(v) => `${v}%`} />}
                          <div>
                            <span className="field-label">Format</span>
                            <Segmented options={[{ value: "png", label: "PNG", hint: "Transparent" }, { value: "jpeg", label: "JPG", hint: "Smallest" }, { value: "webp", label: "WebP", hint: "Modern" }]} value={format} onChange={setFormat} />
                          </div>
                          {format !== "png" && <Range label="Quality" value={quality} min={50} max={100} onChange={setQuality} format={(v) => `${v}%`} />}
                          {format === "jpeg" && bg.type === "transparent" && <small>JPG can't be transparent, so white is used.</small>}
                        </div>
                      </div>

                      <div className="card-k">
                        {outSize && view === "edit" && <div className="k-stats"><Stat label="Output size" value={`${outSize[0]} × ${outSize[1]}`} /><Stat label="Format" value={format.toUpperCase()} /></div>}
                        <button type="button" className="primary-btn lg wide" disabled={active.status !== "done"} onClick={download}><i className="bi bi-download" /> Download {format === "jpeg" ? "JPG" : format.toUpperCase()}</button>
                        <div className="btn-row">
                          <button type="button" className="ghost-btn sm" disabled={active.status !== "done"} onClick={copy}><i className="bi bi-clipboard-check" /> Copy</button>
                          {canShare && <button type="button" className="ghost-btn sm" disabled={active.status !== "done"} onClick={share}><i className="bi bi-share" /> Share</button>}
                          {doneCount > 1 && <button type="button" className="ghost-btn sm" onClick={downloadAll}><i className="bi bi-collection" /> Download all ({doneCount})</button>}
                          <button type="button" className="ghost-btn sm danger-btn" onClick={resetAll}><i className="bi bi-trash3" /> Clear</button>
                        </div>
                      </div>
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
