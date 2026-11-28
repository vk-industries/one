import React, { useEffect, useRef, useState } from "react";
import "../Styles/Model.css";
import {
  ToolHeader, Dropzone, Steps, Alert, ProgressCard, Segmented, Range, Tip, FileRow, Stat,
  useJob, useObjectUrl, formatBytes, saveBlob, fetchBlob,
} from "./kit";
import { notify } from "../lib/notify";

const BASE = "/api/creative-studio";
// CSS twins of the server-side ffmpeg filters, so the preview matches the export
const FILTERS = [
  { id: "none", label: "None", css: "none" },
  { id: "grayscale", label: "B&W", css: "grayscale(1)" },
  { id: "sepia", label: "Sepia", css: "sepia(1)" },
  { id: "vintage", label: "Vintage", css: "sepia(.45) contrast(1.1) saturate(.8) hue-rotate(-10deg)" },
  { id: "warm", label: "Warm", css: "sepia(.25) saturate(1.3) hue-rotate(-8deg)" },
  { id: "cool", label: "Cool", css: "saturate(1.1) hue-rotate(15deg) brightness(1.03)" },
  { id: "blur", label: "Blur", css: "blur(3px)" },
  { id: "sharpen", label: "Sharpen", css: "contrast(1.18)" },
  { id: "vignette", label: "Vignette", css: "none", vignette: true },
];
const RATIOS = [
  { value: "original", label: "Original", ar: null }, { value: "1:1", label: "Square", hint: "1:1 · Feed", ar: "1 / 1" },
  { value: "9:16", label: "Story", hint: "9:16 · Reels, Shorts", ar: "9 / 16" }, { value: "16:9", label: "Wide", hint: "16:9 · YouTube", ar: "16 / 9" },
  { value: "4:5", label: "Portrait", hint: "4:5 · Instagram", ar: "4 / 5" },
];
const SWATCH = ["#ffffff", "#000000", "#ffd400", "#ff3b30", "#34c759", "#0a84ff"];
const TABS = [["video", "bi-camera-video", "Video"], ["collage", "bi-grid-3x3-gap", "Collage"], ["audio", "bi-soundwave", "Audio"]];

function FadeAudio({ url, name, onDuration }) {
  return <audio controls src={url} aria-label={`Preview of ${name}`} style={{ width: "100%" }} onLoadedMetadata={(e) => onDuration?.(e.currentTarget.duration)} />;
}

export default function CreativeStudio({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [mode, setMode] = useState("video");
  const [error, setError] = useState(null);
  const job = useJob(BASE);

  // video
  const [video, setVideo] = useState(null);
  const [music, setMusic] = useState(null);
  const [filter, setFilter] = useState("none");
  const [ratio, setRatio] = useState("original");
  const [text, setText] = useState("");
  const [textColor, setTextColor] = useState("#ffffff");
  const [textSize, setTextSize] = useState(48);
  const [musicVolume, setMusicVolume] = useState(0.3);
  // collage
  const [images, setImages] = useState([]);
  const [columns, setColumns] = useState(2);
  const [gap, setGap] = useState(10);
  const [bgColor, setBgColor] = useState("#111111");
  // audio
  const [audio, setAudio] = useState(null);
  const [fadeIn, setFadeIn] = useState(0);
  const [fadeOut, setFadeOut] = useState(0);
  const [audioDur, setAudioDur] = useState(0);

  const videoUrl = useObjectUrl(video);
  const musicUrl = useObjectUrl(music);
  const audioUrl = useObjectUrl(audio);
  const [imgUrls, setImgUrls] = useState([]);
  useEffect(() => { const u = images.map((f) => URL.createObjectURL(f)); setImgUrls(u); return () => u.forEach(URL.revokeObjectURL); }, [images]);

  useEffect(() => { job.reset(); setError(null); /* switching mode starts clean */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  useEffect(() => { if (job.error) setError(job.error); }, [job.error]);

  const f = FILTERS.find((x) => x.id === filter);
  const ratioDef = RATIOS.find((r) => r.value === ratio);
  const hasInput = mode === "video" ? !!video : mode === "collage" ? images.length >= 2 : !!audio;
  const done = job.status === "done";
  const step = done ? 2 : hasInput ? 1 : 0;

  const render = () => {
    setError(null);
    const fd = new FormData();
    if (mode === "video") {
      fd.append("video", video); if (music) fd.append("music", music);
      fd.append("filter", filter); fd.append("ratio", ratio); fd.append("text", text.trim());
      fd.append("textColor", textColor); fd.append("textSize", String(textSize)); fd.append("musicVolume", String(musicVolume));
    } else if (mode === "collage") {
      images.forEach((img) => fd.append("images", img));
      fd.append("columns", String(columns)); fd.append("gap", String(gap)); fd.append("bgColor", bgColor);
    } else { fd.append("audio", audio); fd.append("fadeIn", String(fadeIn)); fd.append("fadeOut", String(fadeOut)); }
    job.start(fd, `/${mode}`);
  };
  const save = async () => {
    try {
      const blob = await fetchBlob(job.downloadUrl);
      saveBlob(blob, mode === "video" ? "studio-video.mp4" : mode === "collage" ? "collage.jpg" : "studio-audio.mp3");
      notify.success("Saved to your device");
    } catch { notify.error("Could not download the result."); }
  };
  const editAgain = () => job.reset();
  const clearAll = () => { job.reset(); setVideo(null); setMusic(null); setImages([]); setAudio(null); setText(""); setAudioDur(0); };
  const moveImg = (i, d) => setImages((a) => { const j = i + d; if (j < 0 || j >= a.length) return a; const n = [...a]; [n[i], n[j]] = [n[j], n[i]]; return n; });

  const resultNode = done && (
    <div className="result-preview">
      <span className="done-badge"><i className="bi bi-check-circle-fill" />Your {mode} is ready</span>
      {mode === "video" && <video controls playsInline src={job.downloadUrl} />}
      {mode === "collage" && <img src={job.downloadUrl} alt="Collage result" style={{ width: "100%", maxHeight: "60vh", objectFit: "contain", borderRadius: 12 }} />}
      {mode === "audio" && <audio controls src={job.downloadUrl} />}
    </div>
  );

  const maxFade = Math.max(1, Math.min(30, Math.floor((audioDur || 20) / 2)));

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-magic"></i><div><h3>Creative Studio</h3></div></div>
        <small>Filters, ratios, text, music, collages, audio fades.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Creative Studio">
          <ToolHeader icon="bi-magic" onClose={() => setModel(false)} busy={job.busy} busyHint="Your creation is being rendered." />
          <div className="model-body">
            <div className="row between" style={{ marginBottom: 18 }}>
              <div className="k-viewtabs" role="tablist" aria-label="What do you want to make?">
                {TABS.map(([id, ic, label]) => <button key={id} type="button" role="tab" aria-selected={mode === id} className={mode === id ? "on" : ""} onClick={() => setMode(id)} disabled={job.busy}><i className={`bi ${ic}`} /> {label}</button>)}
              </div>
              <Steps steps={["Add media", "Style", "Export"]} current={step} />
            </div>
            {error && <Alert onClose={() => { setError(null); job.clearError(); }}>{error}</Alert>}

            <div className="k-hero split">
              {/* ───────── left: preview ───────── */}
              <div className="stack">
                {job.busy ? (
                  <ProgressCard title={mode === "video" ? "Rendering your video…" : mode === "collage" ? "Building the collage…" : "Processing audio…"} percent={job.progress} message={job.message} onCancel={job.cancel} />
                ) : done ? resultNode : (
                  <>
                    {mode === "video" && (!video ? (
                      <Dropzone accept="video/*,.mkv,.mov" maxMB={200} onFiles={([x]) => setVideo(x)} onReject={setError} icon="bi-camera-video" title="Drop a video to start" hint="MP4, MOV, MKV or WebM · up to 200 MB" cta="Choose video" />
                    ) : (
                      <div className="stack">
                        <div className="stage bg-dark" style={{ display: "grid", placeItems: "center", containerType: "inline-size", padding: 0 }}>
                          <div style={{ position: "relative", width: "100%", maxHeight: "60vh", aspectRatio: ratioDef.ar || undefined, overflow: "hidden", display: "grid", placeItems: "center" }}>
                            <video src={videoUrl} controls playsInline loop muted style={{ width: "100%", height: ratioDef.ar ? "100%" : "auto", maxHeight: "60vh", objectFit: ratioDef.ar ? "cover" : "contain", filter: f.css }} />
                            {f.vignette && <div style={{ position: "absolute", inset: 0, pointerEvents: "none", background: "radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,.65) 100%)" }} />}
                            {text.trim() && <div style={{ position: "absolute", left: "50%", bottom: "7%", transform: "translateX(-50%)", maxWidth: "92%", padding: ".25em .5em", borderRadius: 6, background: "rgba(0,0,0,.5)", color: textColor, fontWeight: 700, lineHeight: 1.2, fontSize: `calc(${textSize} / 1080 * 100cqw)`, textAlign: "center", pointerEvents: "none", wordBreak: "break-word" }}>{text}</div>}
                          </div>
                        </div>
                        <ul className="file-list"><FileRow file={video} actions={<button type="button" className="icon-btn" aria-label="Remove video" onClick={() => setVideo(null)}><i className="bi bi-x-lg" /></button>} /></ul>
                        <Tip icon="bi-eye">The preview shows how filters, framing and text will look. Final quality is rendered on the server.</Tip>
                      </div>
                    ))}

                    {mode === "collage" && (images.length === 0 ? (
                      <Dropzone accept="image/*" multiple maxMB={25} onFiles={(fs) => setImages((a) => [...a, ...fs].slice(0, 9))} onReject={setError} icon="bi-images" title="Drop 2–9 photos" hint="JPG, PNG or WebP · they appear in the order you add them" cta="Choose photos" />
                    ) : (
                      <div className="stack">
                        <div className="stage" style={{ padding: gap / 2, background: bgColor }}>
                          <div style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, 1fr)`, gap: Math.max(1, gap / 2) }}>
                            {imgUrls.map((u, i) => <div key={u} style={{ aspectRatio: "4 / 3", background: bgColor, display: "grid", placeItems: "center" }}><img src={u} alt={`Photo ${i + 1}`} style={{ width: "100%", height: "100%", objectFit: "contain" }} /></div>)}
                          </div>
                        </div>
                        <ul className="file-list">
                          {images.map((img, i) => (
                            <FileRow key={`${img.name}-${i}`} file={img} index={i} actions={<>
                              <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => moveImg(i, -1)}><i className="bi bi-arrow-up" /></button>
                              <button type="button" className="icon-btn" aria-label="Move down" disabled={i === images.length - 1} onClick={() => moveImg(i, 1)}><i className="bi bi-arrow-down" /></button>
                              <button type="button" className="icon-btn" aria-label="Remove photo" onClick={() => setImages((a) => a.filter((_, k) => k !== i))}><i className="bi bi-x-lg" /></button>
                            </>} />
                          ))}
                        </ul>
                        {images.length < 9 && <Dropzone compact multiple accept="image/*" maxMB={25} onFiles={(fs) => setImages((a) => [...a, ...fs].slice(0, 9))} onReject={setError} icon="bi-plus-lg" title="Add more photos" hint={`${images.length}/9 added`} />}
                      </div>
                    ))}

                    {mode === "audio" && (!audio ? (
                      <Dropzone accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus" maxMB={100} onFiles={([x]) => setAudio(x)} onReject={setError} icon="bi-soundwave" title="Drop an audio file" hint="MP3, WAV, OGG, M4A, FLAC · up to 100 MB" cta="Choose audio" />
                    ) : (
                      <div className="card-k">
                        <FileRow file={audio} actions={<button type="button" className="icon-btn" aria-label="Remove audio" onClick={() => { setAudio(null); setAudioDur(0); }}><i className="bi bi-x-lg" /></button>} />
                        <FadeAudio url={audioUrl} name={audio.name} onDuration={setAudioDur} />
                        {audioDur > 0 && <div className="k-stats"><Stat label="Length" value={`${Math.floor(audioDur / 60)}:${String(Math.floor(audioDur % 60)).padStart(2, "0")}`} /><Stat label="Size" value={formatBytes(audio.size)} /></div>}
                      </div>
                    ))}
                  </>
                )}
              </div>

              {/* ───────── right: options ───────── */}
              <aside className="k-aside stack">
                {!done && (
                  <div className="panel">
                    <div className="panel-head"><span><i className="bi bi-sliders2" />{mode === "video" ? "Video style" : mode === "collage" ? "Layout" : "Fades"}</span></div>
                    <div className="panel-body">
                      {mode === "video" && (
                        <>
                          <div><span className="field-label">Filter</span><div className="chips">{FILTERS.map((x) => <button key={x.id} type="button" className={`chip${filter === x.id ? " on" : ""}`} aria-pressed={filter === x.id} onClick={() => setFilter(x.id)}>{x.label}</button>)}</div></div>
                          <div><span className="field-label">Frame</span><Segmented options={RATIOS} value={ratio} onChange={setRatio} className="seg2" /></div>
                          <div className="stack">
                            <span className="field-label" style={{ marginBottom: 0 }}>Text overlay</span>
                            <input type="text" maxLength={140} placeholder="Add a caption (optional)" value={text} onChange={(e) => setText(e.target.value)} aria-label="Caption text" />
                            {text && (<>
                              <div className="k-swatches" role="group" aria-label="Text colour">{SWATCH.map((c) => <button key={c} type="button" className={`k-swatch${textColor === c ? " on" : ""}`} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => setTextColor(c)} />)}<input type="color" aria-label="Custom text colour" value={textColor} onChange={(e) => setTextColor(e.target.value)} /></div>
                              <Range label="Text size" value={textSize} min={20} max={140} onChange={setTextSize} />
                            </>)}
                          </div>
                          <div className="stack">
                            <span className="field-label" style={{ marginBottom: 0 }}>Background music</span>
                            {music ? (<><FadeAudio url={musicUrl} name={music.name} /><div className="row between"><small className="file-name">{music.name}</small><button type="button" className="link-btn" onClick={() => setMusic(null)}>Remove</button></div><Range label="Music volume" value={musicVolume} min={0} max={1} step={0.05} onChange={setMusicVolume} format={(v) => `${Math.round(v * 100)}%`} /></>) : (
                              <Dropzone compact paste={false} accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus" maxMB={100} onFiles={([x]) => setMusic(x)} onReject={setError} icon="bi-music-note-beamed" title="Add music" hint="Mixed under the original sound" />
                            )}
                          </div>
                        </>
                      )}
                      {mode === "collage" && (
                        <>
                          <Range label="Columns" value={columns} min={1} max={5} onChange={setColumns} />
                          <Range label="Spacing" value={gap} min={0} max={60} onChange={setGap} format={(v) => `${v}px`} />
                          <div><span className="field-label">Background</span><div className="k-swatches">{["#111111", "#ffffff", "#f3f4f6", "#009a0d", "#2563eb", "#f59e0b"].map((c) => <button key={c} type="button" className={`k-swatch${bgColor === c ? " on" : ""}`} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => setBgColor(c)} />)}<input type="color" aria-label="Custom background" value={bgColor} onChange={(e) => setBgColor(e.target.value)} /></div></div>
                        </>
                      )}
                      {mode === "audio" && (
                        <>
                          <Range label="Fade in" value={fadeIn} min={0} max={maxFade} step={0.5} onChange={setFadeIn} format={(v) => `${v}s`} />
                          <Range label="Fade out" value={fadeOut} min={0} max={maxFade} step={0.5} onChange={setFadeOut} format={(v) => `${v}s`} />
                          <Tip>Fades make a clip start and end smoothly. The result is exported as a 192 kbps MP3.</Tip>
                        </>
                      )}
                    </div>
                  </div>
                )}
                <div className="card-k">
                  {done ? (
                    <>
                      <button type="button" className="primary-btn lg wide" onClick={save}><i className="bi bi-download" /> Download</button>
                      <div className="btn-row"><button type="button" className="ghost-btn" onClick={editAgain}><i className="bi bi-pencil" /> Edit again</button><button type="button" className="ghost-btn danger-btn" onClick={clearAll}><i className="bi bi-trash3" /> Start over</button></div>
                    </>
                  ) : (
                    <>
                      <button type="button" className="primary-btn lg wide" disabled={!hasInput || job.busy} onClick={render}><i className="bi bi-stars" /> {mode === "video" ? "Render video" : mode === "collage" ? "Create collage" : "Apply fades"}</button>
                      {!hasInput && <small>{mode === "collage" ? "Add at least two photos to continue." : "Add a file to continue."}</small>}
                      {hasInput && !job.busy && <button type="button" className="ghost-btn danger-btn" onClick={clearAll}><i className="bi bi-trash3" /> Clear</button>}
                    </>
                  )}
                </div>
              </aside>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
