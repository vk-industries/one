import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

// Empty string = same origin (production served by the Express server)
const BASE = `${API_URL}/api/video-audio-trimmer`;
const MAX_MB = 500;
const LOCAL_ANALYSIS_MB = 40; // smaller files get their waveform instantly in the browser
const MIN_CLIP = 0.05;
const THUMBS = 16;
const AUDIO_EXTS = new Set(["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac"]);

/* ===================== helpers ===================== */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (t) => {
  t = Math.round((Number.isFinite(t) && t > 0 ? t : 0) * 100) / 100;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(2).padStart(5, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};
const fmtShort = (t, fine) => {
  const m = Math.floor(t / 60), s = t % 60;
  return `${m}:${(fine ? s.toFixed(1) : String(Math.floor(s))).padStart(fine ? 4 : 2, "0")}`;
};
function parseTime(str) {
  const s = String(str).trim().replace(",", ".");
  if (!s) return null;
  const p = s.split(":");
  if (p.length > 3 || p.some((x) => x === "" || Number.isNaN(Number(x)) || Number(x) < 0)) return null;
  return p.reduce((a, x) => a * 60 + Number(x), 0);
}
const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`);

// everything NOT covered by `ranges`
function complement(ranges, dur, minLen = MIN_CLIP) {
  const rs = [...ranges].sort((a, b) => a.start - b.start);
  const out = [];
  let cur = 0;
  for (const r of rs) {
    if (r.start - cur >= minLen) out.push({ start: cur, end: r.start });
    cur = Math.max(cur, r.end);
  }
  if (dur - cur >= minLen) out.push({ start: cur, end: dur });
  return out;
}

// waveform buckets + silence map from decoded PCM (same maths as the server)
function analyzeSamples(data, sr, thresholdDb = -38) {
  const B = 1200;
  const spb = Math.max(1, Math.ceil(data.length / B));
  const peaks = new Array(B).fill(0);
  let max = 0;
  for (let b = 0; b < B; b++) {
    let m = 0;
    for (let i = b * spb, e = Math.min(data.length, i + spb); i < e; i++) {
      const a = Math.abs(data[i]);
      if (a > m) m = a;
    }
    peaks[b] = m;
    if (m > max) max = m;
  }
  const win = Math.max(1, Math.round(sr * 0.05));
  const silences = [];
  let runStart = null;
  for (let w = 0; w + win <= data.length; w += win) {
    let ss = 0;
    for (let i = w; i < w + win; i++) ss += data[i] * data[i];
    const rms = Math.sqrt(ss / win);
    const db = rms > 0 ? 20 * Math.log10(rms) : -120;
    const t = w / sr;
    if (db < thresholdDb) {
      if (runStart === null) runStart = t;
    } else if (runStart !== null) {
      silences.push([runStart, t]);
      runStart = null;
    }
  }
  if (runStart !== null) silences.push([runStart, data.length / sr]);
  return {
    peaks: peaks.map((v) => (max ? Math.round((v / max) * 100) : 0)),
    silences: silences.filter(([a, b]) => b - a >= 0.5),
  };
}

// start time of the loudest window of `len` seconds
function loudestWindow(peaks, dur, len) {
  const B = peaks.length;
  if (!B || len >= dur) return 0;
  const k = Math.max(1, Math.round((len / dur) * B));
  let sum = 0, best = 0, bestAt = 0;
  for (let i = 0; i < B; i++) {
    sum += peaks[i];
    if (i >= k) sum -= peaks[i - k];
    if (i >= k - 1 && sum > best) (best = sum), (bestAt = i - k + 1);
  }
  return clamp((bestAt / B) * dur, 0, dur - len);
}

async function localAnalysis(file) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error("no audio context");
  const ctx = new AC();
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    return analyzeSamples(buf.getChannelData(0), buf.sampleRate);
  } finally {
    ctx.close?.();
  }
}

// filmstrip frames drawn from a hidden copy of the video (never touches the server)
async function makeFilmstrip(url, out, onFrame, isStale) {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.playsInline = true; v.src = url;
  const once = (ev) =>
    new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("timeout")), 6000);
      v.addEventListener(ev, () => (clearTimeout(t), res()), { once: true });
      v.addEventListener("error", () => (clearTimeout(t), rej(new Error("decode"))), { once: true });
    });
  try {
    await once("loadeddata");
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 0) return;
    const h = 64, w = Math.max(24, Math.round((h * v.videoWidth) / v.videoHeight));
    for (let i = 0; i < THUMBS; i++) {
      if (isStale()) return;
      try {
        const p = once("seeked");
        v.currentTime = ((i + 0.5) / THUMBS) * dur;
        await p;
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(v, 0, 0, w, h);
        out[i] = c;
        onFrame();
      } catch {
        /* skip frame */
      }
    }
  } catch {
    /* no filmstrip, waveform still works */
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

async function api(path, opts) {
  const res = await fetch(`${BASE}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function xhrUpload(file, onProgress) {
  const x = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file);
    x.open("POST", `${BASE}/upload`);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let d = {};
      try { d = JSON.parse(x.responseText); } catch { /* not json */ }
      x.status >= 200 && x.status < 300 ? resolve(d) : reject(new Error(d.error || `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new Error("Network error during upload"));
    x.onabort = () => reject(Object.assign(new Error("aborted"), { aborted: true }));
    x.send(fd);
  });
  return { promise, abort: () => x.abort() };
}

/* ===================== timeline (canvas) ===================== */
function Timeline(props) {
  const cv = useRef(null);
  const P = useRef(props);
  P.current = props;
  const size = useRef({ w: 600, h: 150 });
  const drag = useRef(null);

  const draw = useCallback(() => {
    const c = cv.current;
    if (!c) return;
    const { dur, peaks, silences, scenes, thumbs, clips, selId, view, showSilence, getTime } = P.current;
    const { w: W, h: H } = size.current;
    const g = c.getContext("2d");
    g.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#0a0a0a";
    g.fillRect(0, 0, W, H);
    if (!dur) return;
    const [v0, v1] = view;
    const span = v1 - v0 || 1;
    const tx = (t) => ((t - v0) / span) * W;
    const top = 22, th = H - top, mid = top + th / 2;

    // filmstrip
    thumbs.forEach((tc, i) => {
      if (!tc) return;
      const a = (i * dur) / THUMBS, b = ((i + 1) * dur) / THUMBS;
      if (b < v0 || a > v1) return;
      g.globalAlpha = 0.5;
      g.drawImage(tc, tx(a), top, tx(b) - tx(a) + 0.5, th);
    });
    g.globalAlpha = 1;

    // waveform
    if (peaks.length) {
      const B = peaks.length;
      g.fillStyle = thumbs.some(Boolean) ? "rgba(255,255,255,.88)" : "#8a8a8a";
      for (let x = 0; x < W; x += 2) {
        const b0 = Math.max(0, Math.floor(((v0 + (x / W) * span) / dur) * B));
        const b1 = Math.min(B, Math.max(b0 + 1, Math.ceil(((v0 + ((x + 2) / W) * span) / dur) * B)));
        let m = 0;
        for (let b = b0; b < b1; b++) if (peaks[b] > m) m = peaks[b];
        const h = Math.pow(m / 100, 0.7) * th * 0.46;
        g.fillRect(x, mid - h, 1.6, Math.max(1, h * 2));
      }
    } else if (!thumbs.some(Boolean)) {
      g.fillStyle = "#222";
      g.fillRect(0, mid - 1, W, 2);
    }

    // silences + scene cuts
    if (showSilence) {
      g.fillStyle = "rgba(238,38,1,.2)";
      for (const [a, b] of silences) if (b >= v0 && a <= v1) g.fillRect(tx(a), top, tx(b) - tx(a), th);
    }
    g.strokeStyle = "rgba(255,255,255,.4)";
    g.setLineDash([4, 4]);
    for (const t of scenes) {
      if (t < v0 || t > v1) continue;
      g.beginPath(); g.moveTo(tx(t), top); g.lineTo(tx(t), H); g.stroke();
    }
    g.setLineDash([]);

    // dim everything outside the clips
    if (clips.length) {
      g.fillStyle = "rgba(0,0,0,.6)";
      for (const r of complement(clips, dur, 0)) g.fillRect(tx(r.start), top, tx(r.end) - tx(r.start), th);
    }
    // clips + handles
    clips.forEach((cl, i) => {
      const x0 = tx(cl.start), x1 = tx(cl.end), sel = cl.id === selId;
      if (x1 < 0 || x0 > W) return;
      g.fillStyle = sel ? "rgba(253,186,58,.24)" : "rgba(253,186,58,.12)";
      g.fillRect(x0, top, x1 - x0, th);
      g.fillStyle = "#FDBA3A";
      g.fillRect(x0, top, x1 - x0, 2);
      g.fillRect(x0, H - 2, x1 - x0, 2);
      for (const [x, left] of [[x0, true], [x1, false]]) {
        g.fillStyle = sel ? "#FDBA3A" : "#b98a2c";
        g.fillRect(left ? x : x - 8, top, 8, th);
        g.fillStyle = "#000";
        g.fillRect(left ? x + 3 : x - 5, mid - 10, 2, 20);
      }
      if (x1 - x0 > 28) {
        g.fillStyle = "#000";
        g.font = "700 11px system-ui, sans-serif";
        g.fillText(String(i + 1), x0 + 11, top + 14);
      }
    });

    // ruler
    const pps = W / span;
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => s * pps >= 80) || 3600;
    g.fillStyle = "#8a8a8a";
    g.font = "11px system-ui, sans-serif";
    for (let k = Math.ceil(v0 / step); k * step <= v1; k++) {
      const x = tx(k * step);
      g.fillRect(x, 14, 1, 8);
      g.fillText(fmtShort(k * step, step < 1), x + 3, 11);
    }

    // playhead
    const ph = getTime();
    if (ph >= v0 && ph <= v1) {
      const x = tx(ph);
      g.fillStyle = "#fff";
      g.fillRect(x - 1, 14, 2, H - 14);
      g.beginPath(); g.moveTo(x - 6, 14); g.lineTo(x + 6, 14); g.lineTo(x, 22); g.fill();
    }
  }, []);

  // size + dpr
  useEffect(() => {
    const c = cv.current;
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth, h = c.clientHeight;
      size.current = { w, h };
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      draw();
    });
    ro.observe(c);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => {
    draw();
  });

  // smooth playhead while playing
  useEffect(() => {
    if (!props.playing) return;
    let id;
    const loop = () => (draw(), (id = requestAnimationFrame(loop)));
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [props.playing, draw]);

  const xy = (e) => {
    const r = cv.current.getBoundingClientRect();
    return e.clientX - r.left;
  };
  const toT = (x) => {
    const [v0, v1] = P.current.view;
    return v0 + (x / size.current.w) * (v1 - v0);
  };
  const toX = (t) => {
    const [v0, v1] = P.current.view;
    return ((t - v0) / (v1 - v0 || 1)) * size.current.w;
  };
  const snapT = (t, bypass) => {
    if (bypass) return t;
    const [v0, v1] = P.current.view;
    const tol = (8 / size.current.w) * (v1 - v0);
    let best = t, bd = tol;
    for (const p of P.current.snapPts) {
      const d = Math.abs(p - t);
      if (d < bd) (bd = d), (best = p);
    }
    return best;
  };
  const hitHandle = (x) => {
    const { clips, selId } = P.current;
    const ordered = [...clips].sort((a, b) => (a.id === selId ? -1 : b.id === selId ? 1 : 0));
    for (const c of ordered) {
      if (Math.abs(x - toX(c.start)) <= 9) return { id: c.id, type: "start" };
      if (Math.abs(x - toX(c.end)) <= 9) return { id: c.id, type: "end" };
    }
    return null;
  };

  const down = (e) => {
    const { dur, clips } = P.current;
    if (!dur) return;
    cv.current.setPointerCapture(e.pointerId);
    const x = xy(e), t = clamp(toT(x), 0, dur);
    const h = hitHandle(x);
    if (h) {
      props.onSelect(h.id);
      drag.current = h;
      return;
    }
    const inside = clips.find((c) => t >= c.start && t <= c.end);
    if (inside) props.onSelect(inside.id);
    drag.current = { type: "new", anchor: t, created: null, x0: x, seek: true };
    props.onSeek(t);
  };
  const move = (e) => {
    const { dur, clips } = P.current;
    const x = xy(e);
    const d = drag.current;
    if (!d) {
      cv.current.style.cursor = hitHandle(x) ? "ew-resize" : "crosshair";
      return;
    }
    const t = snapT(clamp(toT(x), 0, dur), e.altKey);
    if (d.type === "start" || d.type === "end") {
      const c = clips.find((k) => k.id === d.id);
      if (!c) return;
      props.onChange(d.id, d.type === "start" ? { start: clamp(t, 0, c.end - MIN_CLIP) } : { end: clamp(t, c.start + MIN_CLIP, dur) });
      props.onSeek(d.type === "start" ? clamp(t, 0, c.end - MIN_CLIP) : clamp(t, c.start + MIN_CLIP, dur), true);
    } else if (d.type === "new") {
      if (!d.created && Math.abs(x - d.x0) > 5) {
        d.created = props.onCreate(Math.min(d.anchor, t), Math.max(d.anchor, t));
      } else if (d.created) {
        props.onChange(d.created, { start: Math.min(d.anchor, t), end: Math.max(d.anchor, t) });
      } else props.onSeek(clamp(toT(x), 0, dur));
    }
  };
  const up = () => (drag.current = null);

  // wheel = zoom at cursor, shift/horizontal = pan (non-passive so the page does not scroll)
  useEffect(() => {
    const c = cv.current;
    const onWheel = (e) => {
      const { dur, view } = P.current;
      if (!dur) return;
      e.preventDefault();
      const [v0, v1] = view;
      const span = v1 - v0;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dt = ((e.deltaX || e.deltaY) / size.current.w) * span;
        const a = clamp(v0 + dt, 0, dur - span);
        return props.setView([a, a + span]);
      }
      const anchor = toT(e.clientX - c.getBoundingClientRect().left);
      const ns = clamp(span * (e.deltaY < 0 ? 0.8 : 1.25), Math.min(0.5, dur), dur);
      const a = clamp(anchor - ((anchor - v0) / span) * ns, 0, dur - ns);
      props.setView([a, a + ns]);
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [props.setView]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <canvas
      ref={cv}
      className="tt-canvas"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      role="slider"
      aria-label="Timeline: drag to select a range, drag the yellow handles to adjust, scroll to zoom"
    />
  );
}

/* ===================== component ===================== */
export default function VideoAudioTrimmer({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState(null);
  const [session, setSession] = useState(null);
  const [up, setUp] = useState({ busy: false, pct: 0 });
  const [mediaDur, setMediaDur] = useState(0);
  const [analysis, setAnalysis] = useState(null);
  const [scenes, setScenes] = useState([]);
  const [sceneBusy, setSceneBusy] = useState(false);
  const [clips, setClips] = useState([]);
  const [selId, setSelId] = useState(null);
  const [view, setView] = useState([0, 0]);
  const [showSilence, setShowSilence] = useState(true);
  const [opts, setOpts] = useState({ mode: "auto", format: "same", merge: false, mute: false, normalize: false, fadeIn: 0, fadeOut: 0 });
  const [kf, setKf] = useState(null);
  const [job, setJob] = useState(null);
  const [resIdx, setResIdx] = useState(0);
  const [saving, setSaving] = useState("");
  const [previewOk, setPreviewOk] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [drafts, setDrafts] = useState({});
  const [, setTick] = useState(0);
  const [over, setOver] = useState(false);
  const [error, setError] = useState(null);

  const fileRef = useRef(null);
  const mediaRef = useRef(null);
  const timeRef = useRef(null);
  const curRef = useRef(0);
  const selEnd = useRef(null);
  const runRef = useRef(0);
  const uploadRef = useRef(null);
  const sessionRef = useRef(null);
  const thumbsRef = useRef([]);
  const initedRef = useRef(false);
  const idRef = useRef(0);
  const kbRef = useRef(null);
  const loadRef = useRef(null);

  const dur = session?.duration || mediaDur;
  const hasVideo = session ? session.hasVideo : !!file?.type?.startsWith("video/");
  const sorted = useMemo(() => [...clips].sort((a, b) => a.start - b.start), [clips]);
  const sel = clips.find((c) => c.id === selId) || null;
  const total = clips.reduce((a, c) => a + (c.end - c.start), 0);
  const canPick = typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
  sessionRef.current = session;

  const snapPts = useMemo(() => {
    const pts = [0, dur];
    (analysis?.silences || []).forEach(([a, b]) => pts.push(a, b));
    scenes.forEach((t) => pts.push(t));
    clips.forEach((c) => pts.push(c.start, c.end));
    return pts.filter((p) => p >= 0 && p <= dur);
  }, [analysis, scenes, clips, dur]);

  /* ---------- clip ops ---------- */
  const newId = () => `c${++idRef.current}`;
  const addClip = (start, end) => {
    const id = newId();
    setClips((cs) => [...cs, { id, start, end }]);
    setSelId(id);
    return id;
  };
  const updateClip = (id, patch) => setClips((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const removeClip = (id) => {
    setClips((cs) => cs.filter((c) => c.id !== id));
    setSelId((s) => (s === id ? null : s));
  };
  const setAll = (ranges, merge) => {
    const cs = ranges.map((r) => ({ id: newId(), start: r.start, end: r.end }));
    setClips(cs);
    setSelId(cs[0]?.id || null);
    if (merge !== undefined) setOpts((o) => ({ ...o, merge }));
    if (cs[0]) setView([0, dur]);
  };

  /* ---------- media element ---------- */
  const seek = (t, fromDrag) => {
    t = clamp(t, 0, dur || 0);
    const m = mediaRef.current;
    if (m && previewOk && (!fromDrag || m.paused)) m.currentTime = t;
    curRef.current = t;
    if (timeRef.current) timeRef.current.textContent = fmt(t);
    setTick((n) => n + 1);
  };
  const getTime = useCallback(() => (mediaRef.current && previewOk ? mediaRef.current.currentTime : curRef.current), [previewOk]);
  const togglePlay = () => {
    const m = mediaRef.current;
    if (!m || !previewOk) return;
    selEnd.current = null;
    m.paused ? m.play().catch(() => {}) : m.pause();
  };
  const playSelection = () => {
    const m = mediaRef.current;
    if (!m || !sel || !previewOk) return;
    m.currentTime = sel.start;
    selEnd.current = sel.end;
    m.play().catch(() => {});
  };
  const step = (dir) => {
    mediaRef.current?.pause();
    seek(getTime() + dir / (session?.fps || 30));
  };

  useEffect(() => {
    if (!playing) return;
    let id;
    const loop = () => {
      const m = mediaRef.current;
      if (m) {
        curRef.current = m.currentTime;
        if (timeRef.current) timeRef.current.textContent = fmt(m.currentTime);
        if (selEnd.current != null && m.currentTime >= selEnd.current) {
          m.pause();
          m.currentTime = selEnd.current;
          selEnd.current = null;
        }
      }
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  // default selection = whole file; view resets when the duration becomes known
  useEffect(() => {
    if (!dur) return;
    setView([0, dur]);
    if (!initedRef.current) {
      initedRef.current = true;
      const id = newId();
      setClips([{ id, start: 0, end: dur }]);
      setSelId(id);
    }
  }, [dur]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- load a file ---------- */
  const cleanupSession = (id) => {
    if (id) fetch(`${BASE}/${id}/cleanup`, { method: "POST", keepalive: true }).catch(() => {});
  };

  const resetAll = () => {
    runRef.current++;
    uploadRef.current?.abort();
    cleanupSession(sessionRef.current?.id);
    if (url) URL.revokeObjectURL(url);
    thumbsRef.current = [];
    initedRef.current = false;
    curRef.current = 0;
    selEnd.current = null;
    setFile(null); setUrl(null); setSession(null); setUp({ busy: false, pct: 0 });
    setMediaDur(0); setAnalysis(null); setScenes([]); setClips([]); setSelId(null); setView([0, 0]);
    setKf(null); setJob(null); setResIdx(0); setPlaying(false); setPreviewOk(true); setError(null);
    setOpts((o) => ({ ...o, format: "same", merge: false, mute: false }));
  };

  const handleFile = async (f) => {
    if (!f) return;
    const okType = /^(video|audio)\//.test(f.type) || /\.(mp4|m4v|mov|mkv|webm|avi|flv|wmv|ts|mts|3gp|mpe?g|ogv|mp3|m4a|aac|wav|flac|og[ga]|opus|wma|aiff?|amr)$/i.test(f.name);
    if (!okType) return setError("Please choose a video or audio file.");
    if (f.size > MAX_MB * 1024 * 1024) return setError(`File too large (max ${MAX_MB} MB).`);
    resetAll();
    const run = runRef.current;
    const stale = () => run !== runRef.current;
    const objectUrl = URL.createObjectURL(f);
    setFile(f);
    setUrl(objectUrl);
    setUp({ busy: true, pct: 0 });

    // 1) instant waveform in the browser for small files
    if (f.size <= LOCAL_ANALYSIS_MB * 1024 * 1024) {
      localAnalysis(f).then((a) => !stale() && setAnalysis((p) => p || a)).catch(() => {});
    }
    // 2) filmstrip for video
    if (f.type.startsWith("video/") || !f.type) {
      makeFilmstrip(objectUrl, thumbsRef.current, () => !stale() && setTick((n) => n + 1), stale);
    }
    // 3) upload once (streamed to disk on the server)
    const u = xhrUpload(f, (p) => !stale() && setUp({ busy: true, pct: Math.round(p * 100) }));
    uploadRef.current = u;
    try {
      const s = await u.promise;
      if (stale()) return cleanupSession(s.id);
      setSession(s);
      setUp({ busy: false, pct: 100 });
      // server analysis only when the browser could not do it (big files / odd codecs)
      api(`/${s.id}/analysis`).then((a) => !stale() && setAnalysis((p) => p || a)).catch(() => {});
    } catch (e) {
      if (e.aborted || stale()) return;
      setUp({ busy: false, pct: 0 });
      setError(e.message);
    }
  };
  loadRef.current = handleFile;

  useEffect(() => {
    const onHide = () => sessionRef.current && navigator.sendBeacon?.(`${BASE}/${sessionRef.current.id}/cleanup`);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      runRef.current++;
      uploadRef.current?.abort();
      cleanupSession(sessionRef.current?.id);
    };
  }, []);

  /* ---------- keyframe hint (where a lossless cut would land) ---------- */
  useEffect(() => {
    if (!session?.hasVideo || !sel) return setKf(null);
    const t = sel.start;
    const id = setTimeout(() => {
      api(`/${session.id}/keyframes?t=${t.toFixed(3)}`).then((k) => setKf({ ...k, t })).catch(() => setKf(null));
    }, 350);
    return () => clearTimeout(id);
  }, [session, sel?.start, selId]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- smart tools ---------- */
  const silences = analysis?.silences || [];
  const trimEnds = () => {
    if (!silences.length) return setError("No silence found at the start or end.");
    let a = 0, b = dur;
    if (silences[0][0] <= 0.05) a = Math.max(0, silences[0][1] - 0.1);
    const last = silences[silences.length - 1];
    if (last[1] >= dur - 0.1) b = Math.min(dur, last[0] + 0.1);
    if (b - a < MIN_CLIP) return setError("The whole file is silent.");
    setAll([{ start: a, end: b }]);
  };
  const shrunk = () =>
    silences.filter(([a, b]) => b - a > 0.4).map(([a, b]) => ({ start: a + 0.15, end: b - 0.15 })).filter((r) => r.end > r.start);
  const removeSilences = () => {
    const r = complement(shrunk(), dur, 0.3);
    r.length ? setAll(r, true) : setError("No silences to remove.");
  };
  const splitSilences = () => {
    const r = complement(shrunk(), dur, 0.3);
    r.length > 1 ? setAll(r, false) : setError("No silences to split on.");
  };
  const loadScenes = async () => {
    if (!session) return null;
    setSceneBusy(true);
    try {
      const d = await api(`/${session.id}/scenes`);
      setScenes(d.scenes);
      return d.scenes;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setSceneBusy(false);
    }
  };
  const splitScenes = async () => {
    const cuts = scenes.length ? scenes : await loadScenes();
    if (!cuts) return;
    const pts = [0, ...cuts.filter((t) => t > 0.5 && t < dur - 0.5), dur];
    const r = pts.slice(0, -1).map((a, i) => ({ start: a, end: pts[i + 1] })).filter((x) => x.end - x.start >= 1);
    r.length > 1 ? setAll(r.slice(0, 50), false) : setError("No clear scene changes found in this video.");
  };
  const loudest = (len) => {
    if (!analysis?.peaks?.length) return setError("The waveform is still loading.");
    const s = loudestWindow(analysis.peaks, dur, Math.min(len, dur));
    setAll([{ start: s, end: Math.min(dur, s + len) }]);
    seek(s);
  };

  /* ---------- run the trim ---------- */
  const startTrim = async () => {
    if (!session) return setError("The file is still uploading.");
    if (!clips.length) return setError("Select at least one range on the timeline.");
    setError(null);
    setResIdx(0);
    try {
      const body = { ...opts, clips: sorted.map(({ start, end }) => ({ start, end })) };
      const d = await api(`/${session.id}/trim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setJob({ id: d.jobId, status: "processing", progress: 0, message: "Starting…", notes: [], outputs: [] });
    } catch (e) {
      setError(e.message);
    }
  };

  useEffect(() => {
    if (!job || job.status !== "processing") return;
    let stop = false, timer;
    const tick = async () => {
      try {
        const j = await api(`/job/${job.id}`);
        if (stop) return;
        setJob((p) => ({ ...p, ...j, id: p.id }));
        if (j.status === "processing") timer = setTimeout(tick, 600);
        else if (j.status === "error") setError(j.message);
      } catch (e) {
        if (stop) return;
        setJob((p) => ({ ...p, status: "error", message: e.message }));
        setError(e.message);
      }
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [job?.id, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveAll = async () => {
    try {
      const dir = await window.showDirectoryPicker({ mode: "readwrite" });
      for (let i = 0; i < job.outputs.length; i++) {
        setSaving(`Saving ${i + 1}/${job.outputs.length}…`);
        const res = await fetch(`${BASE}/job/${job.id}/${i}/download`);
        if (!res.ok || !res.body) throw new Error("Could not read the file from the server");
        const fh = await dir.getFileHandle(job.outputs[i].name, { create: true });
        const w = await fh.createWritable();
        await res.body.pipeTo(w);
      }
      setSaving("Saved ✓");
      setTimeout(() => setSaving(""), 2500);
    } catch (e) {
      setSaving("");
      if (e.name !== "AbortError") setError(e.message);
    }
  };

  /* ---------- keyboard shortcuts ---------- */
  kbRef.current = (e) => {
    if (!model || !file || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === " ") (e.preventDefault(), togglePlay());
    else if (k === "i") {
      const t = getTime();
      sel ? updateClip(sel.id, { start: clamp(t, 0, sel.end - MIN_CLIP) }) : addClip(t, dur);
    } else if (k === "o") {
      const t = getTime();
      sel ? updateClip(sel.id, { end: clamp(t, sel.start + MIN_CLIP, dur) }) : addClip(0, Math.max(MIN_CLIP, t));
    } else if (k === "p") playSelection();
    else if (k === "arrowleft") (e.preventDefault(), e.shiftKey ? seek(getTime() - 1) : step(-1));
    else if (k === "arrowright") (e.preventDefault(), e.shiftKey ? seek(getTime() + 1) : step(1));
    else if ((k === "delete" || k === "backspace") && sel) removeClip(sel.id);
  };
  useEffect(() => {
    const h = (e) => kbRef.current?.(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // paste a media file
  useEffect(() => {
    if (!model) return;
    const onPaste = (e) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => /^(video|audio)\//.test(x.type));
      if (f) (e.preventDefault(), loadRef.current(f));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [model]);

  /* ---------- zoom ---------- */
  const zoomBy = (f) => {
    const c = getTime();
    const span = clamp((view[1] - view[0]) * f, Math.min(0.5, dur), dur);
    const a = clamp(c - span / 2, 0, dur - span);
    setView([a, a + span]);
  };
  const zoomSel = () => {
    if (!sel) return;
    const pad = Math.max(0.2, (sel.end - sel.start) * 0.1);
    setView([Math.max(0, sel.start - pad), Math.min(dur, sel.end + pad)]);
  };

  /* ---------- derived text ---------- */
  const forcedEncode = opts.format !== "same" || opts.fadeIn > 0 || opts.fadeOut > 0 || opts.normalize;
  const hint = (() => {
    if (!sel || !hasVideo) return forcedEncode ? "Re-encoding because of the chosen format or effects." : "Audio cuts are lossless and frame-exact.";
    if (forcedEncode) return "Re-encoding because of the chosen format or effects (hardware-accelerated when available).";
    if (opts.mode === "precise") return "Frame-accurate: every clip is re-encoded.";
    const exact = kf?.exact;
    if (opts.mode === "fast")
      return kf && kf.prev != null && !exact
        ? `Lossless, but the cut will start at the keyframe ${fmt(kf.prev)} — ${(kf.t - kf.prev).toFixed(2)} s earlier than selected.`
        : "Lossless copy — the start is on a keyframe.";
    if (!kf) return "Checking where your cut lands…";
    return exact
      ? "Lossless copy — this start is keyframe-exact, so it takes seconds."
      : `The start sits between keyframes (${kf.prev != null ? fmt(kf.prev) : "—"} / ${kf.next != null ? fmt(kf.next) : "—"}). Auto re-encodes only this clip for an exact cut.`;
  })();

  const commitTime = (which) => {
    const raw = drafts[which];
    setDrafts((d) => ({ ...d, [which]: undefined }));
    const t = parseTime(raw);
    if (t == null || !sel) return;
    updateClip(sel.id, which === "start" ? { start: clamp(t, 0, sel.end - MIN_CLIP) } : { end: clamp(t, sel.start + MIN_CLIP, dur) });
  };

  const out = job?.outputs?.[resIdx];
  const outIsAudio = out && AUDIO_EXTS.has(out.ext);

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-scissors"></i>
          <div>
            <h3>Video & Audio Trimmer</h3>
          </div>
        </div>
        <small>Trim any video or audio file with precise control.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Video and Audio Trimmer">
          <ToolHeader icon="bi-scissors" onClose={() => setModel(false)} />

          <div className="model-body">
            {error && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>{error}</span>
                <button className="alert-close" onClick={() => setError(null)} aria-label="Dismiss">
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            )}

            <input ref={fileRef} type="file" hidden accept="video/*,audio/*,.mkv,.avi,.flv,.wmv,.ts,.mts,.flac,.opus,.wma,.aiff,.amr" onChange={(e) => (handleFile(e.target.files?.[0]), (e.target.value = ""))} />

            {/* ---------- empty state ---------- */}
            {!file && (
              <div
                className={`dropzone ${over ? "over" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() => fileRef.current?.click()}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileRef.current?.click()}
                onDragOver={(e) => (e.preventDefault(), setOver(true))}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => (e.preventDefault(), setOver(false), handleFile(e.dataTransfer.files?.[0]))}
              >
                <i className="bi bi-scissors"></i>
                <b>Drop a video or audio file</b>
                <span>MP4, MOV, MKV, WebM, AVI, MP3, M4A, WAV, FLAC, OGG… · paste with Ctrl+V · up to {MAX_MB} MB</span>
              </div>
            )}

            {file && (
              <>
                {/* ---------- file bar ---------- */}
                <div className="chips" style={{ marginBottom: 14 }}>
                  <span className="chip">
                    <i className={`bi ${hasVideo ? "bi-camera-video" : "bi-music-note-beamed"}`}></i>
                    {file.name}
                  </span>
                  <span className="chip">
                    <i className="bi bi-hdd"></i>
                    {fmtSize(file.size)}
                  </span>
                  {dur > 0 && (
                    <span className="chip">
                      <i className="bi bi-clock"></i>
                      {fmt(dur)}
                    </span>
                  )}
                  {session?.width && (
                    <span className="chip">
                      <i className="bi bi-aspect-ratio"></i>
                      {session.width}×{session.height}
                      {session.fps ? ` · ${session.fps} fps` : ""}
                    </span>
                  )}
                  {session && (
                    <span className="chip">
                      <i className="bi bi-cpu"></i>
                      {[session.vcodec, session.acodec].filter(Boolean).join(" + ")}
                    </span>
                  )}
                  <button className="link-btn" onClick={() => fileRef.current?.click()}>
                    Change
                  </button>
                  <button className="link-btn" onClick={resetAll}>
                    Remove
                  </button>
                </div>

                {up.busy && (
                  <div className="progress-card" style={{ marginBottom: 14 }} aria-live="polite">
                    <div className="progress-top">
                      <span className="spinner" />
                      <span className="progress-title">Uploading to the trimmer… you can already mark your clips</span>
                      <b className="progress-pct">{up.pct}%</b>
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${up.pct}%` }} />
                    </div>
                  </div>
                )}

                {/* ---------- preview + timeline ---------- */}
                <div className="panel">
                  <div className="panel-head">
                    <span>
                      <i className="bi bi-film"></i>Preview and timeline
                    </span>
                    <div className="panel-actions">
                      <label className="tr-switch" title="Show silent parts in red">
                        <input type="checkbox" checked={showSilence} onChange={(e) => setShowSilence(e.target.checked)} />
                        <span className="tr-track" />
                        <span>Silence</span>
                      </label>
                    </div>
                  </div>
                  <div className="panel-body cp-compact">
                    {previewOk && url && hasVideo && (
                      <div className="stage bg-dark">
                        <video
                          ref={mediaRef}
                          src={url}
                          muted={muted}
                          playsInline
                          preload="metadata"
                          onClick={togglePlay}
                          onLoadedMetadata={(e) => setMediaDur(e.currentTarget.duration || 0)}
                          onPlay={() => setPlaying(true)}
                          onPause={() => setPlaying(false)}
                          onEnded={() => setPlaying(false)}
                          onSeeked={(e) => ((curRef.current = e.currentTarget.currentTime), timeRef.current && (timeRef.current.textContent = fmt(curRef.current)), setTick((n) => n + 1))}
                          onError={() => setPreviewOk(false)}
                        />
                      </div>
                    )}
                    {previewOk && url && !hasVideo && (
                      <audio
                        ref={mediaRef}
                        src={url}
                        muted={muted}
                        preload="metadata"
                        onLoadedMetadata={(e) => setMediaDur(e.currentTarget.duration || 0)}
                        onPlay={() => setPlaying(true)}
                        onPause={() => setPlaying(false)}
                        onEnded={() => setPlaying(false)}
                        onSeeked={(e) => ((curRef.current = e.currentTarget.currentTime), timeRef.current && (timeRef.current.textContent = fmt(curRef.current)), setTick((n) => n + 1))}
                        onError={() => setPreviewOk(false)}
                      />
                    )}
                    {!previewOk && (
                      <div className="tt-hint">
                        <i className="bi bi-eye-slash"></i>
                        This format can't be played in your browser, but trimming still works — set your range on the timeline.
                      </div>
                    )}

                    <div className="cp-controls">
                      <button className="translator-icon-btn" onClick={() => step(-1)} disabled={!previewOk} aria-label="Previous frame" title="Previous frame (←)">
                        <i className="bi bi-skip-backward-fill"></i>
                      </button>
                      <button className="translator-icon-btn" onClick={togglePlay} disabled={!previewOk} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
                        <i className={`bi ${playing ? "bi-pause-fill" : "bi-play-fill"}`}></i>
                      </button>
                      <button className="translator-icon-btn" onClick={() => step(1)} disabled={!previewOk} aria-label="Next frame" title="Next frame (→)">
                        <i className="bi bi-skip-forward-fill"></i>
                      </button>
                      <button className="translator-icon-btn" onClick={playSelection} disabled={!previewOk || !sel} aria-label="Play selection" title="Play selection (P)">
                        <i className="bi bi-play-btn"></i>
                      </button>
                      <button className={`translator-icon-btn ${muted ? "active" : ""}`} onClick={() => setMuted((m) => !m)} aria-label="Mute preview" title="Mute preview">
                        <i className={`bi ${muted ? "bi-volume-mute-fill" : "bi-volume-up-fill"}`}></i>
                      </button>
                      <span className="cp-time muted tt-grow">
                        <b ref={timeRef}>0:00.00</b> / {fmt(dur)}
                      </span>
                      <button className="translator-icon-btn" onClick={() => zoomBy(0.5)} aria-label="Zoom in" title="Zoom in (scroll)">
                        <i className="bi bi-zoom-in"></i>
                      </button>
                      <button className="translator-icon-btn" onClick={() => zoomBy(2)} aria-label="Zoom out" title="Zoom out">
                        <i className="bi bi-zoom-out"></i>
                      </button>
                      <button className="translator-icon-btn" onClick={() => setView([0, dur])} aria-label="Fit whole file" title="Fit whole file">
                        <i className="bi bi-arrows-angle-expand"></i>
                      </button>
                      <button className="translator-icon-btn" onClick={zoomSel} disabled={!sel} aria-label="Zoom to selection" title="Zoom to selection">
                        <i className="bi bi-bullseye"></i>
                      </button>
                    </div>

                    <Timeline
                      dur={dur}
                      peaks={analysis?.peaks || []}
                      silences={silences}
                      scenes={scenes}
                      thumbs={thumbsRef.current}
                      clips={sorted}
                      selId={selId}
                      view={view}
                      setView={setView}
                      showSilence={showSilence}
                      getTime={getTime}
                      playing={playing}
                      snapPts={snapPts}
                      onSeek={seek}
                      onSelect={setSelId}
                      onChange={updateClip}
                      onCreate={(a, b) => addClip(a, b)}
                    />
                    {dur > 0 && view[1] - view[0] < dur - 0.01 && (
                      <input
                        className="tt-scroll"
                        type="range"
                        min={0}
                        max={Math.max(0, dur - (view[1] - view[0]))}
                        step={(view[1] - view[0]) / 100}
                        value={view[0]}
                        aria-label="Scroll timeline"
                        onChange={(e) => setView([Number(e.target.value), Number(e.target.value) + (view[1] - view[0])])}
                      />
                    )}
                    <small className="muted tt-keys">
                      Drag on the timeline to select · drag the yellow handles · scroll to zoom · hold Alt to bypass snapping ·{" "}
                      <kbd>Space</kbd> play · <kbd>I</kbd>/<kbd>O</kbd> set in/out · <kbd>←</kbd>/<kbd>→</kbd> frame · <kbd>Del</kbd> remove
                    </small>
                  </div>
                </div>

                <div className="workspace" style={{ marginTop: 18 }}>
                  {/* ---------- clips + AI tools ---------- */}
                  <div className="panel">
                    <div className="panel-head">
                      <span>
                        <i className="bi bi-collection"></i>Clips ({clips.length}) · {fmt(total)} selected
                      </span>
                      <div className="panel-actions">
                        <button className="link-btn" onClick={() => dur && setAll([{ start: 0, end: dur }])}>
                          Whole file
                        </button>
                        <button className="link-btn" onClick={() => (setClips([]), setSelId(null))}>
                          Clear
                        </button>
                      </div>
                    </div>
                    <div className="panel-body cp-compact">
                      <div className="chips">
                        {sorted.map((c, i) => (
                          <span key={c.id} className={`chip ${c.id === selId ? "on" : ""}`}>
                            <button className="tt-chipmain" onClick={() => (setSelId(c.id), seek(c.start))}>
                              #{i + 1} {fmt(c.start)} → {fmt(c.end)} <small>({(c.end - c.start).toFixed(1)}s)</small>
                            </button>
                            <button onClick={() => removeClip(c.id)} aria-label={`Remove clip ${i + 1}`}>
                              <i className="bi bi-x"></i>
                            </button>
                          </span>
                        ))}
                        {!clips.length && <small className="muted">Drag on the timeline to create a clip.</small>}
                      </div>

                      {sel && (
                        <div className="cp-tools">
                          <label className="tt-field">
                            <span className="field-label">Start</span>
                            <input
                              className="translator-select tt-time"
                              value={drafts.start ?? fmt(sel.start)}
                              onChange={(e) => setDrafts((d) => ({ ...d, start: e.target.value }))}
                              onBlur={() => commitTime("start")}
                              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                              spellCheck={false}
                            />
                          </label>
                          <label className="tt-field">
                            <span className="field-label">End</span>
                            <input
                              className="translator-select tt-time"
                              value={drafts.end ?? fmt(sel.end)}
                              onChange={(e) => setDrafts((d) => ({ ...d, end: e.target.value }))}
                              onBlur={() => commitTime("end")}
                              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                              spellCheck={false}
                            />
                          </label>
                          <div className="tr-toolbar tt-nomargin">
                            <button className="ghost-btn" onClick={() => updateClip(sel.id, { start: clamp(getTime(), 0, sel.end - MIN_CLIP) })}>
                              <i className="bi bi-box-arrow-in-right"></i>Set start
                            </button>
                            <button className="ghost-btn" onClick={() => updateClip(sel.id, { end: clamp(getTime(), sel.start + MIN_CLIP, dur) })}>
                              <i className="bi bi-box-arrow-right"></i>Set end
                            </button>
                          </div>
                        </div>
                      )}

                      <div>
                        <div className="field-label">
                          <i className="bi bi-stars me-2"></i>Smart tools
                        </div>
                        <div className="tr-toolbar tt-nomargin" style={{ marginTop: 8 }}>
                          <button className="ghost-btn" onClick={trimEnds} disabled={!analysis} title="Cut silence from the start and end">
                            <i className="bi bi-arrows-collapse-vertical"></i>Trim silence at ends
                          </button>
                          <button className="ghost-btn" onClick={removeSilences} disabled={!analysis} title="Keep only the parts with sound and join them">
                            <i className="bi bi-volume-mute"></i>Remove silences
                          </button>
                          <button className="ghost-btn" onClick={splitSilences} disabled={!analysis} title="One clip between each silence">
                            <i className="bi bi-layout-split"></i>Split at silences
                          </button>
                          {hasVideo && (
                            <button className="ghost-btn" onClick={splitScenes} disabled={!session || sceneBusy} title="One clip per scene">
                              <i className="bi bi-camera-reels"></i>
                              {sceneBusy ? "Detecting scenes…" : scenes.length ? `Split at ${scenes.length} scenes` : "Split at scenes"}
                            </button>
                          )}
                          <button className="ghost-btn" onClick={() => setAll(complement(clips, dur))} disabled={!clips.length} title="Keep what you did NOT select (cut a part out)">
                            <i className="bi bi-arrow-left-right"></i>Invert
                          </button>
                        </div>
                        <div className="chips" style={{ marginTop: 10 }}>
                          <small className="muted">Loudest moment:</small>
                          {[15, 30, 60].map((n) => (
                            <button key={n} className="chip" onClick={() => loudest(n)} disabled={!analysis?.peaks?.length || dur <= 1}>
                              <i className="bi bi-soundwave"></i>
                              {n} s
                            </button>
                          ))}
                          {!analysis && (
                            <small className="muted">
                              <span className="spinner" style={{ display: "inline-block", verticalAlign: "middle", marginRight: 6 }} />
                              analysing audio…
                            </small>
                          )}
                          {analysis && (
                            <small className="muted">
                              {silences.length} silent {silences.length === 1 ? "part" : "parts"} found
                            </small>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* ---------- output ---------- */}
                  <div className="panel">
                    <div className="panel-head">
                      <span>
                        <i className="bi bi-sliders"></i>Output
                      </span>
                    </div>
                    <div className="panel-body cp-compact">
                      <div>
                        <div className="field-label">Trim mode</div>
                        <div className="segmented" style={{ marginTop: 8 }}>
                          {[
                            ["auto", "Auto", "Smartest — lossless when exact"],
                            ["fast", "Fast", "Lossless, snaps to keyframes"],
                            ["precise", "Precise", "Re-encode, frame-accurate"],
                          ].map(([k, t, s]) => (
                            <label key={k} className={opts.mode === k ? "on" : ""}>
                              <input type="radio" name="tt-mode" checked={opts.mode === k} onChange={() => setOpts((o) => ({ ...o, mode: k }))} />
                              <b>{t}</b>
                              <small>{s}</small>
                            </label>
                          ))}
                        </div>
                        {sel && (
                          <p className="tt-hint">
                            <i className="bi bi-lightbulb"></i>
                            {hint}
                          </p>
                        )}
                      </div>

                      <label className="tt-field">
                        <span className="field-label">Format</span>
                        <select className="translator-select" value={opts.format} onChange={(e) => setOpts((o) => ({ ...o, format: e.target.value }))}>
                          <option value="same">Keep original format{session?.sameExt ? ` (.${session.sameExt})` : ""}</option>
                          {hasVideo && (
                            <optgroup label="Video">
                              <option value="mp4">MP4 (H.264) — plays everywhere</option>
                              <option value="webm">WebM (VP9)</option>
                              <option value="mkv">MKV</option>
                            </optgroup>
                          )}
                          <optgroup label={hasVideo ? "Audio only (extract)" : "Audio"}>
                            <option value="mp3">MP3</option>
                            <option value="m4a">M4A (AAC)</option>
                            <option value="wav">WAV (lossless)</option>
                            <option value="ogg">OGG (Vorbis)</option>
                          </optgroup>
                        </select>
                      </label>

                      <div className="tt-switches">
                        <label className="tr-switch">
                          <input type="checkbox" checked={opts.merge} onChange={(e) => setOpts((o) => ({ ...o, merge: e.target.checked }))} disabled={clips.length < 2} />
                          <span className="tr-track" />
                          <span>Merge clips into one file</span>
                        </label>
                        {hasVideo && !["mp3", "m4a", "wav", "ogg"].includes(opts.format) && session?.hasAudio && (
                          <label className="tr-switch">
                            <input type="checkbox" checked={opts.mute} onChange={(e) => setOpts((o) => ({ ...o, mute: e.target.checked }))} />
                            <span className="tr-track" />
                            <span>Remove audio</span>
                          </label>
                        )}
                        {(session?.hasAudio ?? true) && !opts.mute && (
                          <label className="tr-switch">
                            <input type="checkbox" checked={opts.normalize} onChange={(e) => setOpts((o) => ({ ...o, normalize: e.target.checked }))} />
                            <span className="tr-track" />
                            <span>Normalise loudness</span>
                          </label>
                        )}
                      </div>

                      <div className="cp-tools">
                        <label className="cp-range">
                          <span className="field-label">Fade in: {opts.fadeIn ? `${opts.fadeIn} s` : "off"}</span>
                          <input type="range" min={0} max={3} step={0.5} value={opts.fadeIn} onChange={(e) => setOpts((o) => ({ ...o, fadeIn: Number(e.target.value) }))} />
                        </label>
                        <label className="cp-range">
                          <span className="field-label">Fade out: {opts.fadeOut ? `${opts.fadeOut} s` : "off"}</span>
                          <input type="range" min={0} max={3} step={0.5} value={opts.fadeOut} onChange={(e) => setOpts((o) => ({ ...o, fadeOut: Number(e.target.value) }))} />
                        </label>
                      </div>

                      <div className="btn-row">
                        <button className="primary-btn" onClick={startTrim} disabled={!session || !clips.length || job?.status === "processing"}>
                          <i className="bi bi-scissors"></i>
                          {job?.status === "processing" ? "Trimming…" : !session ? `Uploading ${up.pct}%…` : `Trim ${clips.length > 1 ? `${clips.length} clips` : "now"}`}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* ---------- progress ---------- */}
                {job?.status === "processing" && (
                  <div className="progress-card" style={{ marginTop: 18 }} aria-live="polite">
                    <div className="progress-top">
                      <span className="spinner" />
                      <span className="progress-title">{job.message}</span>
                      <b className="progress-pct">{job.progress}%</b>
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${job.progress}%` }} />
                    </div>
                    {job.etaSec != null && <small className="muted">about {job.etaSec} s left</small>}
                  </div>
                )}

                {/* ---------- result ---------- */}
                {job?.status === "done" && out && (
                  <div className="result-preview" style={{ marginTop: 18 }}>
                    <p className="done-badge">
                      <i className="bi bi-check-circle-fill"></i>
                      Done — {job.outputs.length > 1 ? `${job.outputs.length} files` : "your file"} ready
                    </p>
                    {outIsAudio ? (
                      <audio key={`${job.id}-${resIdx}`} src={`${BASE}/job/${job.id}/${resIdx}/preview`} controls style={{ width: "100%" }} />
                    ) : (
                      <video key={`${job.id}-${resIdx}`} src={`${BASE}/job/${job.id}/${resIdx}/preview`} controls playsInline preload="metadata" />
                    )}
                    <div className="tt-outs">
                      {job.outputs.map((o, i) => (
                        <div key={o.name} className={`tt-out ${i === resIdx ? "on" : ""}`}>
                          <button className="tt-outmain" onClick={() => setResIdx(i)}>
                            <b>{o.name}</b>
                            <small className="muted">
                              {fmt(o.duration)} · {fmtSize(o.size)}
                            </small>
                          </button>
                          <a className="download-btn" href={`${BASE}/job/${job.id}/${i}/download`} download={o.name}>
                            <i className="bi bi-box-arrow-in-down"></i>Download
                          </a>
                        </div>
                      ))}
                    </div>
                    {job.notes?.length > 0 && (
                      <ul className="tt-notes">
                        {job.notes.map((n) => (
                          <li key={n}>{n}</li>
                        ))}
                      </ul>
                    )}
                    <div className="btn-row">
                      {canPick && (
                        <button className="download-btn" onClick={saveAll} disabled={!!saving && saving !== "Saved ✓"}>
                          <i className="bi bi-folder-check"></i>
                          {saving || "Save to folder"}
                        </button>
                      )}
                      <button className="ghost-btn" onClick={() => setJob(null)}>
                        <i className="bi bi-pencil-square"></i>Edit and trim again
                      </button>
                      <button className="ghost-btn" onClick={resetAll}>
                        <i className="bi bi-arrow-clockwise"></i>New file
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}