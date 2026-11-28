import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useCallback } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

// Empty string = same origin (production served by the Express server)
const BASE = `${API_URL}/api/translator`;

const RAW =
  "af|Afrikaans;sq|Albanian;am|Amharic;ar|Arabic;hy|Armenian;as|Assamese;ay|Aymara;az|Azerbaijani;bm|Bambara;eu|Basque;be|Belarusian;bn|Bengali;bho|Bhojpuri;bs|Bosnian;bg|Bulgarian;ca|Catalan;ceb|Cebuano;ny|Chichewa;zh-CN|Chinese (Simplified);zh-TW|Chinese (Traditional);co|Corsican;hr|Croatian;cs|Czech;da|Danish;dv|Dhivehi;doi|Dogri;nl|Dutch;en|English;eo|Esperanto;et|Estonian;ee|Ewe;tl|Filipino;fi|Finnish;fr|French;fy|Frisian;gl|Galician;ka|Georgian;de|German;el|Greek;gn|Guarani;gu|Gujarati;ht|Haitian Creole;ha|Hausa;haw|Hawaiian;iw|Hebrew;hi|Hindi;hmn|Hmong;hu|Hungarian;is|Icelandic;ig|Igbo;ilo|Ilocano;id|Indonesian;ga|Irish;it|Italian;ja|Japanese;jw|Javanese;kn|Kannada;kk|Kazakh;km|Khmer;rw|Kinyarwanda;gom|Konkani;ko|Korean;kri|Krio;ku|Kurdish (Kurmanji);ckb|Kurdish (Sorani);ky|Kyrgyz;lo|Lao;la|Latin;lv|Latvian;ln|Lingala;lt|Lithuanian;lg|Luganda;lb|Luxembourgish;mk|Macedonian;mai|Maithili;mg|Malagasy;ms|Malay;ml|Malayalam;mt|Maltese;mi|Maori;mr|Marathi;mni-Mtei|Meiteilon (Manipuri);lus|Mizo;mn|Mongolian;my|Myanmar (Burmese);ne|Nepali;no|Norwegian;or|Odia (Oriya);om|Oromo;ps|Pashto;fa|Persian;pl|Polish;pt|Portuguese;pa|Punjabi;qu|Quechua;ro|Romanian;ru|Russian;sm|Samoan;sa|Sanskrit;gd|Scots Gaelic;nso|Sepedi;sr|Serbian;st|Sesotho;sn|Shona;sd|Sindhi;si|Sinhala;sk|Slovak;sl|Slovenian;so|Somali;es|Spanish;su|Sundanese;sw|Swahili;sv|Swedish;tg|Tajik;ta|Tamil;tt|Tatar;te|Telugu;th|Thai;ti|Tigrinya;ts|Tsonga;tr|Turkish;tk|Turkmen;ak|Twi;uk|Ukrainian;ur|Urdu;ug|Uyghur;uz|Uzbek;vi|Vietnamese;cy|Welsh;xh|Xhosa;yi|Yiddish;yo|Yoruba;zu|Zulu";
const ALL = RAW.split(";").map((s) => {
  const [code, name] = s.split("|");
  return { code, name };
});
const NAME = { auto: "Detect language", ...Object.fromEntries(ALL.map((l) => [l.code, l.name])) };
const POPULAR = ["en", "hi", "ml", "ta", "te", "kn", "bn", "es", "fr", "de", "ar", "zh-CN", "ja", "ko", "ru", "pt"];
const POPULAR_LIST = POPULAR.map((c) => ({ code: c, name: NAME[c] }));

const MAX_CHARS = 30000;
const LIVE_MAX = 3000;

// speech-recognition / voice locale hints
const BCP = {
  en: "en-US", hi: "hi-IN", ml: "ml-IN", ta: "ta-IN", te: "te-IN", kn: "kn-IN", bn: "bn-IN", gu: "gu-IN",
  mr: "mr-IN", pa: "pa-IN", ur: "ur-PK", iw: "he-IL", no: "nb-NO", tl: "fil-PH", jw: "jv-ID", es: "es-ES",
  fr: "fr-FR", de: "de-DE", ja: "ja-JP", ko: "ko-KR", ar: "ar-SA", ru: "ru-RU", pt: "pt-BR", it: "it-IT",
};
const bcp = (c) => BCP[c] || c;

const load = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? d;
  } catch {
    return d;
  }
};
const store = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full / blocked */
  }
};

async function post(path, body, signal) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function splitSpeech(text, max = 180) {
  const sentences = text.replace(/\s+/g, " ").match(/[^.!?।。！？؟]+[.!?।。！？؟]*/g) || [text];
  const out = [];
  let cur = "";
  for (let s of sentences) {
    while (s.length > max) {
      if (cur) out.push(cur), (cur = "");
      out.push(s.slice(0, max));
      s = s.slice(max);
    }
    if (cur && (cur + s).length > max) out.push(cur), (cur = "");
    cur += s;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function LangOptions({ withAuto }) {
  return (
    <>
      {withAuto && <option value="auto">Detect language</option>}
      <optgroup label="Popular">
        {POPULAR_LIST.map((l) => (
          <option key={`p-${l.code}`} value={l.code}>
            {l.name}
          </option>
        ))}
      </optgroup>
      <optgroup label="All languages">
        {ALL.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </optgroup>
    </>
  );
}

// ---------------------------------------------------------------------------
// Handwriting pad (draw a character/word, pick the recognised text)
// ---------------------------------------------------------------------------
function HandwritingPad({ lang, onPick, onClose }) {
  const W = 600;
  const H = 240;
  const canvasRef = useRef(null);
  const strokes = useRef([]);
  const cur = useRef(null);
  const t0 = useRef(0);
  const timer = useRef(null);
  const [cands, setCands] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const redraw = () => {
    const g = canvasRef.current?.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, W, H);
    g.lineWidth = 4;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = "#FDBA3A";
    for (const s of strokes.current) {
      g.beginPath();
      s.x.forEach((x, i) => (i ? g.lineTo(x, s.y[i]) : g.moveTo(x, s.y[i])));
      if (s.x.length === 1) g.lineTo(s.x[0] + 0.1, s.y[0]);
      g.stroke();
    }
  };

  const recognize = async () => {
    if (!strokes.current.length) return setCands([]);
    setBusy(true);
    setErr("");
    try {
      const d = await post("/handwriting", { strokes: strokes.current, language: lang, width: W, height: H });
      setCands(d.candidates || []);
      if (!d.candidates?.length) setErr("Nothing recognised — try writing larger or clearer.");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const point = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) * W) / r.width), Math.round(((e.clientY - r.top) * H) / r.height)];
  };
  const down = (e) => {
    canvasRef.current.setPointerCapture(e.pointerId);
    clearTimeout(timer.current);
    if (!strokes.current.length) t0.current = performance.now();
    const [x, y] = point(e);
    cur.current = { x: [x], y: [y], t: [Math.round(performance.now() - t0.current)] };
    strokes.current.push(cur.current);
    redraw();
  };
  const move = (e) => {
    if (!cur.current) return;
    const [x, y] = point(e);
    cur.current.x.push(x);
    cur.current.y.push(y);
    cur.current.t.push(Math.round(performance.now() - t0.current));
    redraw();
  };
  const up = () => {
    if (!cur.current) return;
    cur.current = null;
    timer.current = setTimeout(recognize, 450);
  };
  const clear = () => {
    clearTimeout(timer.current);
    strokes.current = [];
    setCands([]);
    setErr("");
    redraw();
  };
  const undo = () => {
    clearTimeout(timer.current);
    strokes.current.pop();
    redraw();
    if (strokes.current.length) timer.current = setTimeout(recognize, 300);
    else setCands([]);
  };

  useEffect(() => {
    redraw();
    return () => clearTimeout(timer.current);
  }, []);

  return (
    <div className="tr-pad">
      <div className="tr-pad-head">
        <b>
          <i className="bi bi-pencil-fill me-2"></i>Draw a letter or word
        </b>
        <div className="translator-actions">
          <button className="translator-icon-btn" onClick={undo} title="Undo stroke" aria-label="Undo stroke">
            <i className="bi bi-arrow-counterclockwise"></i>
          </button>
          <button className="translator-icon-btn" onClick={clear} title="Clear" aria-label="Clear">
            <i className="bi bi-trash"></i>
          </button>
          <button className="translator-icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <i className="bi bi-x-lg"></i>
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={W}
        height={H}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      />
      <div className="tr-cands" aria-live="polite">
        {busy && <span className="spinner" />}
        {cands.map((c, i) => (
          <button
            key={`${c}-${i}`}
            className="chip tr-cand"
            onClick={() => {
              onPick(c);
              clear();
            }}
          >
            {c}
          </button>
        ))}
        {err && <small className="muted">{err}</small>}
        {!busy && !cands.length && !err && <small className="muted">Write with your finger, stylus or mouse.</small>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function Translator({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [sourceText, setSourceText] = useState("");
  const [sourceLang, setSourceLang] = useState(() => load("tr.from", "auto"));
  const [targetLang, setTargetLang] = useState(() => load("tr.to", "hi"));
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState(() => load("tr.live", true));
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [showPad, setShowPad] = useState(false);
  const [showMulti, setShowMulti] = useState(false);
  const [multiTargets, setMultiTargets] = useState(() => load("tr.multi", ["en", "es", "fr"]));
  const [multiRes, setMultiRes] = useState([]);
  const [multiLoading, setMultiLoading] = useState(false);
  const [tab, setTab] = useState(null); // null | history | saved
  const [history, setHistory] = useState(() => load("tr.history", []));
  const [saved, setSaved] = useState(() => load("tr.saved", []));
  const [copied, setCopied] = useState("");

  const srcRef = useRef("");
  const abortRef = useRef(null);
  const multiAbortRef = useRef(null);
  const cacheRef = useRef(new Map());
  const recRef = useRef(null);
  const audioRef = useRef(null);
  const speechToken = useRef(0);
  const fileRef = useRef(null);
  srcRef.current = sourceText;

  const trimmed = sourceText.trim();
  const tooLong = trimmed.length > LIVE_MAX;
  const outText = result?.translatedText || "";
  const detectedName = result?.detectedSource ? NAME[result.detectedSource] || result.detectedSource : null;

  // persist preferences
  useEffect(() => store("tr.from", sourceLang), [sourceLang]);
  useEffect(() => store("tr.to", targetLang), [targetLang]);
  useEffect(() => store("tr.live", live), [live]);
  useEffect(() => store("tr.multi", multiTargets), [multiTargets]);

  // ---------------- translate ----------------
  const execute = useCallback(async (text, from, to) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    setError(null);
    try {
      const key = `${from}|${to}|${text}`;
      let data = cacheRef.current.get(key);
      if (!data) {
        data = await post("/translate", { text, from, to }, ac.signal);
        cacheRef.current.set(key, data);
        if (cacheRef.current.size > 100) cacheRef.current.delete(cacheRef.current.keys().next().value);
      }
      setResult({ ...data, _src: text, _from: from, _to: to });
    } catch (e) {
      if (e.name !== "AbortError") setError(e.message);
    } finally {
      if (abortRef.current === ac) setLoading(false);
    }
  }, []);

  const executeMulti = useCallback(async (text, from, targets) => {
    multiAbortRef.current?.abort();
    if (!targets.length) return setMultiRes([]);
    const ac = new AbortController();
    multiAbortRef.current = ac;
    setMultiLoading(true);
    try {
      const d = await post("/batch", { text, from, targets }, ac.signal);
      setMultiRes(d.results || []);
    } catch (e) {
      if (e.name !== "AbortError") setError(e.message);
    } finally {
      if (multiAbortRef.current === ac) setMultiLoading(false);
    }
  }, []);

  const run = useCallback(() => {
    const t = srcRef.current.trim();
    if (!t) return;
    execute(t, sourceLang, targetLang);
    if (showMulti) executeMulti(t, sourceLang, multiTargets);
  }, [execute, executeMulti, sourceLang, targetLang, showMulti, multiTargets]);

  // live translation: debounce typing, cancel stale requests
  useEffect(() => {
    if (!live) return;
    if (!trimmed) {
      abortRef.current?.abort();
      multiAbortRef.current?.abort();
      setResult(null);
      setMultiRes([]);
      setLoading(false);
      return;
    }
    if (tooLong) return;
    const id = setTimeout(run, 450);
    return () => clearTimeout(id);
  }, [sourceText, live, trimmed, tooLong, run]);

  // history: record only after the user pauses on a finished result
  useEffect(() => {
    if (!result || result._src.length > 500) return;
    const id = setTimeout(() => {
      if (srcRef.current.trim() !== result._src) return;
      setHistory((h) => {
        const next = [
          { s: result._src, from: result._from, to: result._to, t: result.translatedText, ts: Date.now() },
          ...h.filter((x) => !(x.s === result._src && x.to === result._to)),
        ].slice(0, 30);
        store("tr.history", next);
        return next;
      });
    }, 1500);
    return () => clearTimeout(id);
  }, [result]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      multiAbortRef.current?.abort();
      recRef.current?.stop();
      speechToken.current++;
      window.speechSynthesis?.cancel();
      audioRef.current?.pause();
    },
    []
  );

  // ---------------- voice output ----------------
  const stopSpeech = () => {
    speechToken.current++;
    window.speechSynthesis?.cancel();
    audioRef.current?.pause();
    setSpeaking(false);
  };

  const speak = (text, lang) => {
    stopSpeech();
    const t = text.trim();
    if (!t) return;
    const want = bcp(lang).toLowerCase();
    const base = lang.split("-")[0].toLowerCase();
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const voice =
      voices.find((v) => v.lang.toLowerCase() === want) ||
      voices.find((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base);

    if (voice) {
      const u = new SpeechSynthesisUtterance(t);
      u.voice = voice;
      u.lang = voice.lang;
      u.onend = u.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(u);
      return;
    }
    // no local voice for this language -> server voice (works for most languages)
    const parts = splitSpeech(t);
    const token = ++speechToken.current;
    let i = 0;
    setSpeaking(true);
    const next = () => {
      if (token !== speechToken.current) return;
      if (i >= parts.length) return setSpeaking(false);
      const a = new Audio(`${BASE}/speak?to=${encodeURIComponent(lang)}&text=${encodeURIComponent(parts[i++])}`);
      audioRef.current = a;
      a.onended = next;
      a.onerror = () => {
        setSpeaking(false);
        setError("Voice is not available for this language right now.");
      };
      a.play().catch(() => setSpeaking(false));
    };
    next();
  };

  // ---------------- voice input ----------------
  const startListening = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return setError("Voice input needs Chrome, Edge or Safari.");
    const rec = new SR();
    rec.lang = sourceLang === "auto" ? navigator.language || "en-US" : bcp(sourceLang);
    rec.interimResults = true;
    rec.continuous = true;
    const base = srcRef.current ? srcRef.current.trimEnd() + " " : "";
    let finals = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals += r[0].transcript;
        else interim += r[0].transcript;
      }
      setSourceText(base + finals + interim);
    };
    rec.onerror = (ev) => {
      setListening(false);
      if (ev.error !== "no-speech" && ev.error !== "aborted") setError(`Microphone problem: ${ev.error}`);
    };
    rec.onend = () => setListening(false);
    try {
      rec.start();
      recRef.current = rec;
      setListening(true);
      setError(null);
    } catch {
      setListening(false);
    }
  };
  const stopListening = () => {
    recRef.current?.stop();
    setListening(false);
  };

  // ---------------- small actions ----------------
  const copy = async (text, key) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(""), 1200);
    } catch {
      setError("Copy is blocked by the browser.");
    }
  };

  const swap = () => {
    const det = result?.detectedSource;
    const newTarget = sourceLang === "auto" ? (NAME[det] ? det : "en") : sourceLang;
    setSourceLang(targetLang);
    setTargetLang(newTarget);
    if (outText) setSourceText(outText);
    setResult(null);
  };

  const clearAll = () => {
    stopListening();
    stopSpeech();
    setSourceText("");
    setResult(null);
    setMultiRes([]);
    setError(null);
    setNotice("");
  };

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > 1_000_000) return setError("File too large (max 1 MB of plain text).");
    const txt = await f.text();
    setNotice(txt.length > MAX_CHARS ? `Loaded the first ${MAX_CHARS.toLocaleString()} characters.` : `Loaded ${f.name}`);
    setSourceText(txt.slice(0, MAX_CHARS));
  };

  const downloadTxt = () => {
    if (!outText) return;
    const url = URL.createObjectURL(new Blob([outText], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `translation-${targetLang}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isSaved = result && saved.some((x) => x.s === result._src && x.to === result._to);
  const toggleSave = () => {
    if (!result) return;
    setSaved((list) => {
      const exists = list.some((x) => x.s === result._src && x.to === result._to);
      const next = exists
        ? list.filter((x) => !(x.s === result._src && x.to === result._to))
        : [{ s: result._src, from: result._from, to: result._to, t: result.translatedText, ts: Date.now() }, ...list].slice(0, 100);
      store("tr.saved", next);
      return next;
    });
  };

  const restore = (item) => {
    setSourceLang(item.from);
    setTargetLang(item.to);
    setSourceText(item.s);
    setTab(null);
  };

  const addMulti = (code) => {
    if (!code || multiTargets.includes(code) || multiTargets.length >= 8) return;
    setMultiTargets((m) => [...m, code]);
  };

  const speakSrcLang = sourceLang === "auto" ? result?.detectedSource || "en" : sourceLang;

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-translate"></i>
          <div>
            <h3>Text Translator</h3>
          </div>
        </div>
        <small>Translate your text with AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Text Translator">
          <ToolHeader icon="bi-translate" onClose={() => setModel(false)} />

          <div className="model-body">
            {error && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill me-2"></i>
                <span>{error}</span>
                <button className="alert-close" onClick={() => setError(null)} aria-label="Dismiss">
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            )}

            <div className="translator-grid">
              {/* ---------- Source ---------- */}
              <div className="translator-panel">
                <div className="translator-lang-row">
                  <select
                    className="translator-select"
                    value={sourceLang}
                    onChange={(e) => setSourceLang(e.target.value)}
                    aria-label="Source language"
                  >
                    <LangOptions withAuto />
                  </select>
                  <div className="translator-actions">
                    <button
                      className={`translator-icon-btn ${listening ? "active tr-pulse" : ""}`}
                      onClick={listening ? stopListening : startListening}
                      title={listening ? "Stop listening" : "Speak"}
                      aria-label={listening ? "Stop listening" : "Speak"}
                    >
                      <i className={`bi ${listening ? "bi-mic-fill" : "bi-mic"}`}></i>
                    </button>
                    <button
                      className={`translator-icon-btn ${showPad ? "active" : ""}`}
                      onClick={() => setShowPad((v) => !v)}
                      title="Handwriting"
                      aria-label="Handwriting"
                    >
                      <i className="bi bi-pencil"></i>
                    </button>
                    <button
                      className={`translator-icon-btn ${speaking ? "active" : ""}`}
                      onClick={() => (speaking ? stopSpeech() : speak(sourceText, speakSrcLang))}
                      disabled={!trimmed}
                      title="Listen"
                      aria-label="Listen to source"
                    >
                      <i className={`bi ${speaking ? "bi-stop-fill" : "bi-volume-up"}`}></i>
                    </button>
                    <button
                      className="translator-icon-btn"
                      onClick={() => fileRef.current?.click()}
                      title="Open a .txt file"
                      aria-label="Open text file"
                    >
                      <i className="bi bi-upload"></i>
                    </button>
                    <button
                      className="translator-icon-btn"
                      onClick={clearAll}
                      disabled={!sourceText}
                      title="Clear"
                      aria-label="Clear"
                    >
                      <i className="bi bi-x-circle"></i>
                    </button>
                  </div>
                  <input ref={fileRef} type="file" accept=".txt,.md,.csv,.srt,text/plain" hidden onChange={onFile} />
                </div>

                <textarea
                  className="translator-textarea"
                  dir="auto"
                  placeholder="Type, paste, speak or draw…"
                  value={sourceText}
                  maxLength={MAX_CHARS}
                  onChange={(e) => {
                    setSourceText(e.target.value);
                    setNotice("");
                  }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run();
                  }}
                  rows={8}
                  spellCheck
                />

                <div className="tr-meta">
                  <span>
                    {sourceText.length.toLocaleString()} / {MAX_CHARS.toLocaleString()}
                  </span>
                  {detectedName && sourceLang === "auto" && (
                    <span className="tr-badge">
                      <i className="bi bi-magic me-1"></i>
                      {detectedName}
                      {typeof result?.confidence === "number" && result.confidence > 0
                        ? ` · ${Math.round(result.confidence * 100)}%`
                        : ""}
                    </span>
                  )}
                  {notice && <span className="muted">{notice}</span>}
                </div>

                {result?.correction && (
                  <button className="tr-correct" onClick={() => setSourceText(result.correction)}>
                    <i className="bi bi-lightbulb me-2"></i>
                    Did you mean: <b>{result.correction}</b>
                  </button>
                )}
                {result?.translit?.source && <p className="tr-translit">{result.translit.source}</p>}

                {showPad && (
                  <HandwritingPad
                    lang={sourceLang}
                    onClose={() => setShowPad(false)}
                    onPick={(c) => setSourceText((t) => t + c)}
                  />
                )}
              </div>

              {/* ---------- Swap ---------- */}
              <div className="translator-swap">
                <button className="translator-swap-btn" onClick={swap} title="Swap languages" aria-label="Swap languages">
                  <i className="bi bi-arrow-left-right"></i>
                </button>
              </div>

              {/* ---------- Target ---------- */}
              <div className="translator-panel">
                <div className="translator-lang-row">
                  <select
                    className="translator-select"
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value)}
                    aria-label="Target language"
                  >
                    <LangOptions />
                  </select>
                  <div className="translator-actions">
                    <button
                      className={`translator-icon-btn ${speaking ? "active" : ""}`}
                      onClick={() => (speaking ? stopSpeech() : speak(outText, targetLang))}
                      disabled={!outText}
                      title="Listen"
                      aria-label="Listen to translation"
                    >
                      <i className={`bi ${speaking ? "bi-stop-fill" : "bi-volume-up"}`}></i>
                    </button>
                    <button
                      className="translator-icon-btn"
                      onClick={() => copy(outText, "main")}
                      disabled={!outText}
                      title="Copy"
                      aria-label="Copy translation"
                    >
                      <i className={`bi ${copied === "main" ? "bi-check2" : "bi-copy"}`}></i>
                    </button>
                    <button
                      className={`translator-icon-btn ${isSaved ? "active" : ""}`}
                      onClick={toggleSave}
                      disabled={!result}
                      title={isSaved ? "Remove from saved" : "Save phrase"}
                      aria-label="Save phrase"
                    >
                      <i className={`bi ${isSaved ? "bi-star-fill" : "bi-star"}`}></i>
                    </button>
                    <button
                      className="translator-icon-btn"
                      onClick={downloadTxt}
                      disabled={!outText}
                      title="Download as .txt"
                      aria-label="Download translation"
                    >
                      <i className="bi bi-download"></i>
                    </button>
                  </div>
                </div>

                <div
                  className={`tr-output ${loading ? "busy" : ""}`}
                  dir="auto"
                  aria-live="polite"
                  aria-busy={loading}
                >
                  {outText ? (
                    outText
                  ) : loading ? (
                    <span className="tr-skeleton" />
                  ) : (
                    <span className="tr-placeholder">Translation appears here instantly as you type.</span>
                  )}
                </div>

                {result?.translit?.target && <p className="tr-translit">{result.translit.target}</p>}

                {result?.alternatives?.length > 0 && (
                  <div className="tr-alts">
                    <small className="field-label">Other translations</small>
                    <div className="chips">
                      {result.alternatives.map((a) => (
                        <button
                          key={a}
                          className="chip tr-alt"
                          onClick={() => setResult((r) => ({ ...r, translatedText: a }))}
                        >
                          {a}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {result && result.engine !== "google" && (
                  <small className="translator-detected">Backup engine in use — some extras may be missing.</small>
                )}
              </div>
            </div>

            {/* ---------- Dictionary / definitions / examples ---------- */}
            {(result?.dictionary?.length > 0 || result?.definitions?.length > 0 || result?.examples?.length > 0) && (
              <div className="tr-dict">
                {result.dictionary?.length > 0 && (
                  <div>
                    <div className="field-label">
                      <i className="bi bi-book me-2"></i>Dictionary
                    </div>
                    {result.dictionary.map((d) => (
                      <div key={d.pos} className="tr-pos">
                        <b>{d.pos}</b>
                        <ul>
                          {d.entries.map((e) => (
                            <li key={e.word}>
                              <button className="tr-word" onClick={() => setResult((r) => ({ ...r, translatedText: e.word }))}>
                                {e.word}
                              </button>
                              {e.reverse?.length > 0 && <span className="muted"> — {e.reverse.join(", ")}</span>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}
                {result.definitions?.length > 0 && (
                  <div>
                    <div className="field-label">
                      <i className="bi bi-card-text me-2"></i>Definitions
                    </div>
                    {result.definitions.map((d) => (
                      <div key={d.pos} className="tr-pos">
                        <b>{d.pos}</b>
                        <ol>
                          {d.items.map((it) => (
                            <li key={it}>{it}</li>
                          ))}
                        </ol>
                      </div>
                    ))}
                  </div>
                )}
                {result.examples?.length > 0 && (
                  <div>
                    <div className="field-label">
                      <i className="bi bi-chat-quote me-2"></i>Examples
                    </div>
                    <ul className="tr-examples">
                      {result.examples.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* ---------- Toolbar ---------- */}
            <div className="tr-toolbar">
              <label className="tr-switch" title="Translate while you type">
                <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
                <span className="tr-track" />
                <span>
                  <i className="bi bi-lightning-charge-fill me-1"></i>Live
                </span>
              </label>
              <button className={`ghost-btn ${showMulti ? "tr-on" : ""}`} onClick={() => setShowMulti((v) => !v)}>
                <i className="bi bi-grid me-2"></i>Many languages
              </button>
              <button className={`ghost-btn ${tab === "history" ? "tr-on" : ""}`} onClick={() => setTab(tab === "history" ? null : "history")}>
                <i className="bi bi-clock-history me-2"></i>History
              </button>
              <button className={`ghost-btn ${tab === "saved" ? "tr-on" : ""}`} onClick={() => setTab(tab === "saved" ? null : "saved")}>
                <i className="bi bi-star me-2"></i>Saved
              </button>
            </div>

            {(!live || tooLong) && (
              <div className="translator-footer">
                <button className="primary-btn" onClick={run} disabled={loading || !trimmed}>
                  {loading ? (
                    <>
                      <span className="spinner me-2" role="status"></span>Translating…
                    </>
                  ) : (
                    <>
                      <i className="bi bi-translate me-2"></i>Translate
                    </>
                  )}
                </button>
              </div>
            )}
            {live && tooLong && (
              <p className="muted" style={{ textAlign: "center" }}>
                Long text: live mode pauses above {LIVE_MAX.toLocaleString()} characters. Press Translate (or Ctrl+Enter).
              </p>
            )}

            {/* ---------- Many languages ---------- */}
            {showMulti && (
              <div className="tr-multi">
                <div className="tr-multi-head">
                  <b>
                    <i className="bi bi-grid me-2"></i>Translate into many languages at once
                  </b>
                  <select
                    className="translator-select"
                    value=""
                    onChange={(e) => addMulti(e.target.value)}
                    aria-label="Add language"
                  >
                    <option value="">Add language ({multiTargets.length}/8)…</option>
                    {ALL.filter((l) => !multiTargets.includes(l.code)).map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="chips">
                  {multiTargets.map((c) => (
                    <span className="chip" key={c}>
                      {NAME[c]}
                      <button onClick={() => setMultiTargets((m) => m.filter((x) => x !== c))} aria-label={`Remove ${NAME[c]}`}>
                        <i className="bi bi-x"></i>
                      </button>
                    </span>
                  ))}
                  {!live && trimmed && (
                    <button className="chip tr-alt" onClick={run}>
                      <i className="bi bi-arrow-repeat me-1"></i>Update
                    </button>
                  )}
                </div>
                {multiLoading && <span className="spinner" />}
                <div className="tr-cards">
                  {multiRes.map((r) => (
                    <div className="tr-card" key={r.to}>
                      <div className="tr-card-head">
                        <b>{NAME[r.to] || r.to}</b>
                        {!r.error && (
                          <span className="translator-actions">
                            <button className="translator-icon-btn" onClick={() => speak(r.translatedText, r.to)} aria-label={`Listen ${NAME[r.to]}`}>
                              <i className="bi bi-volume-up"></i>
                            </button>
                            <button className="translator-icon-btn" onClick={() => copy(r.translatedText, r.to)} aria-label={`Copy ${NAME[r.to]}`}>
                              <i className={`bi ${copied === r.to ? "bi-check2" : "bi-copy"}`}></i>
                            </button>
                          </span>
                        )}
                      </div>
                      <p dir="auto">{r.error || r.translatedText}</p>
                      {r.translit && <small className="tr-translit">{r.translit}</small>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ---------- History / Saved ---------- */}
            {tab && (
              <div className="tr-list">
                <div className="tr-list-head">
                  <b>{tab === "history" ? "Recent translations" : "Saved phrases"}</b>
                  {(tab === "history" ? history : saved).length > 0 && (
                    <button
                      className="link-btn"
                      onClick={() => {
                        if (tab === "history") {
                          setHistory([]);
                          store("tr.history", []);
                        } else {
                          setSaved([]);
                          store("tr.saved", []);
                        }
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>
                {(tab === "history" ? history : saved).length === 0 && (
                  <p className="muted">{tab === "history" ? "Nothing yet — your translations show up here." : "Tap the star on a translation to keep it."}</p>
                )}
                {(tab === "history" ? history : saved).map((x) => (
                  <button key={`${x.ts}-${x.to}`} className="tr-item" onClick={() => restore(x)}>
                    <span className="tr-item-langs">
                      {NAME[x.from] || x.from} → {NAME[x.to] || x.to}
                    </span>
                    <span dir="auto" className="tr-item-src">{x.s}</span>
                    <span dir="auto" className="tr-item-out">{x.t}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}