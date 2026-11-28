import React, { useEffect, useRef, useState } from "react";
import "../Styles/Model.css";
import { ToolHeader, Alert, CopyButton, formatBytes, kindOf, apiUrl } from "./kit";
import { notify } from "../lib/notify";

const SUGGESTIONS = [
  { icon: "bi-image", text: "Describe this image in detail", need: "image" },
  { icon: "bi-fonts", text: "Read and extract all the text you can see", need: "image" },
  { icon: "bi-translate", text: "Translate the text in this image to English", need: "image" },
  { icon: "bi-camera-video", text: "Summarize what happens in this video", need: "video" },
  { icon: "bi-mic", text: "Transcribe this audio", need: "audio" },
  { icon: "bi-chat-dots", text: "Explain how photosynthesis works, simply", need: null },
];
const SLOTS = [["image", "bi-image", "image/*", "Image"], ["video", "bi-camera-video", "video/*", "Video"], ["audio", "bi-music-note", "audio/*", "Audio"]];

export default function MiniCPMStudio({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [files, setFiles] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [speak, setSpeak] = useState(false);
  const [configured, setConfigured] = useState(null);
  const [speaking, setSpeaking] = useState(null);
  const ctrl = useRef(null);
  const end = useRef(null);
  const pickers = useRef({});

  useEffect(() => {
    if (!model) return;
    fetch(apiUrl("/api/minicpm-studio/status"), { silent: true }).then((r) => r.json()).then((d) => setConfigured(!!d.configured)).catch(() => setConfigured(null));
  }, [model]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [messages, loading]);
  useEffect(() => () => { ctrl.current?.abort(); window.speechSynthesis?.cancel(); }, []);

  const setFile = (kind, f) => {
    if (f && f.size > 40 * 1048576) return setError(`“${f.name}” is ${formatBytes(f.size)}; the limit is 40 MB.`);
    setFiles((p) => ({ ...p, [kind]: f || undefined }));
  };
  const onPaste = (e) => {
    const f = Array.from(e.clipboardData?.files || []).find((x) => kindOf(x) === "image");
    if (f) { e.preventDefault(); setFile("image", f); }
  };
  const onDrop = (e) => {
    e.preventDefault();
    Array.from(e.dataTransfer.files).forEach((f) => { const k = kindOf(f); if (["image", "video", "audio"].includes(k)) setFile(k, f); });
  };

  const say = (id, t) => {
    const s = window.speechSynthesis;
    if (!s) return notify.warning("This browser can't read text aloud.");
    if (speaking === id) { s.cancel(); setSpeaking(null); return; }
    s.cancel();
    const u = new SpeechSynthesisUtterance(t);
    u.onend = u.onerror = () => setSpeaking(null);
    setSpeaking(id); s.speak(u);
  };

  const ask = async (prompt, attach = files) => {
    const q = (prompt ?? text).trim();
    if (!q && !Object.keys(attach).length) return setError("Type a question or attach a file first.");
    setError(null); setLoading(true);
    const id = Date.now();
    setMessages((m) => [...m, { id, role: "me", text: q || "Describe this content.", attach: Object.entries(attach).filter(([, f]) => f).map(([k, f]) => `${k}: ${f.name}`) }]);
    setText("");
    const fd = new FormData();
    // the server is stateless, so a short recap lets follow-up questions make sense
    const recap = messages.slice(-4).map((m) => `${m.role === "me" ? "User" : "Assistant"}: ${m.text.slice(0, 400)}`).join("\n");
    fd.append("prompt", recap ? `Conversation so far:\n${recap}\n\nNew question: ${q || "Describe this content."}` : q || "Describe this content.");
    Object.entries(attach).forEach(([k, f]) => f && fd.append(k, f));
    if (speak) fd.append("speech", "true");
    ctrl.current = new AbortController();
    try {
      const res = await fetch(apiUrl("/api/minicpm-studio/analyze"), { method: "POST", body: fd, signal: ctrl.current.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "The assistant could not answer.");
      const reply = data.reply || "(No answer came back.)";
      const rid = id + 1;
      setMessages((m) => [...m, { id: rid, role: "ai", text: reply, question: q, attach }]);
      if (speak) say(rid, reply);
    } catch (e) { if (e.name !== "AbortError") setError(e.message); }
    finally { setLoading(false); }
  };
  const regenerate = (m) => { setMessages((all) => all.filter((x) => x.id !== m.id)); ask(m.question, m.attach); };
  const hasFiles = Object.values(files).some(Boolean);

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-eye-fill"></i><div><h3>AI Assistant</h3></div></div>
        <small>See, hear, and speak — multimodal AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="AI Assistant" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          <ToolHeader icon="bi-eye-fill" onClose={() => setModel(false)} busy={loading} busyHint="The assistant is still answering." />
          <div className="model-body" style={{ display: "flex", flexDirection: "column" }}>
            {configured === false && <Alert kind="warn">The AI model isn’t connected to this server yet, so answers aren’t available. The site owner needs to set it up (MINICPM_URL).</Alert>}
            {error && <Alert onClose={() => setError(null)}>{error}</Alert>}

            <div className="k-chat" style={{ flex: 1 }} aria-live="polite">
              {messages.length === 0 && (
                <div className="stack-lg">
                  <div className="page-intro"><h2>Ask anything about a picture, video or recording</h2><p>Attach files below (or drag and paste them in), then ask a question. Files stay attached so you can ask follow-ups.</p></div>
                  <div className="k-presets">
                    {SUGGESTIONS.map((s) => {
                      const ok = !s.need || files[s.need];
                      return <button key={s.text} type="button" className="k-preset" disabled={loading} onClick={() => (ok ? ask(s.text) : (setText(s.text), pickers.current[s.need]?.click()))}><b><i className={`bi ${s.icon}`} />{s.need ? `${s.need[0].toUpperCase()}${s.need.slice(1)}` : "Question"}</b><small>{s.text}{!ok ? " · attach a file first" : ""}</small></button>;
                    })}
                  </div>
                </div>
              )}
              {messages.map((m) => (
                <div key={m.id} className={`k-msg ${m.role}`}>
                  <span className="k-av"><i className={`bi ${m.role === "ai" ? "bi-stars" : "bi-person"}`} /></span>
                  <div className="stack" style={{ minWidth: 0 }}>
                    <div className="k-bubble">{m.text}</div>
                    {m.attach?.length > 0 && m.role === "me" && <div className="chips">{m.attach.map((a) => <span key={a} className="chip"><i className="bi bi-paperclip" />{a}</span>)}</div>}
                    {m.role === "ai" && (
                      <div className="btn-row">
                        <CopyButton text={m.text} label="Copy" className="ghost-btn sm" />
                        <button type="button" className="ghost-btn sm" onClick={() => say(m.id, m.text)}><i className={`bi ${speaking === m.id ? "bi-stop-fill" : "bi-volume-up"}`} /> {speaking === m.id ? "Stop" : "Listen"}</button>
                        <button type="button" className="ghost-btn sm" disabled={loading} onClick={() => regenerate(m)}><i className="bi bi-arrow-repeat" /> Regenerate</button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {loading && <div className="k-msg ai"><span className="k-av"><i className="bi bi-stars" /></span><div className="k-bubble"><span className="k-typing" aria-label="Thinking"><i /><i /><i /></span></div></div>}
              <div ref={end} />
            </div>

            <div className="k-sticky" style={{ marginTop: 20 }}>
              {hasFiles && (
                <div className="chips" style={{ marginBottom: 10 }}>
                  {SLOTS.filter(([k]) => files[k]).map(([k, icon,, label]) => (
                    <span key={k} className="chip on"><i className={`bi ${icon}`} />{label}: {files[k].name.length > 26 ? `${files[k].name.slice(0, 24)}…` : files[k].name}
                      <button type="button" className="link-btn" aria-label={`Remove ${label}`} onClick={() => setFile(k, null)} style={{ padding: 0 }}><i className="bi bi-x-lg" /></button></span>
                  ))}
                </div>
              )}
              <div className="row" style={{ alignItems: "flex-end", flexWrap: "nowrap" }}>
                <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
                  {SLOTS.map(([k, icon, accept, label]) => (
                    <React.Fragment key={k}>
                      <button type="button" className={`icon-btn${files[k] ? " active" : ""}`} aria-label={`Attach ${label.toLowerCase()}`} title={`Attach ${label.toLowerCase()}`} onClick={() => pickers.current[k]?.click()}><i className={`bi ${icon}`} /></button>
                      <input ref={(el) => (pickers.current[k] = el)} type="file" hidden accept={accept} onChange={(e) => { setFile(k, e.target.files?.[0]); e.target.value = ""; }} />
                    </React.Fragment>
                  ))}
                </div>
                <textarea
                  className="grow" rows={1} value={text} placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)" aria-label="Your question"
                  onChange={(e) => setText(e.target.value)} onPaste={onPaste}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!loading) ask(); } }}
                  style={{ minHeight: 46, maxHeight: 160, resize: "none" }}
                />
                {loading
                  ? <button type="button" className="ghost-btn danger-btn" onClick={() => { ctrl.current?.abort(); setLoading(false); }}><i className="bi bi-stop-fill" /> Stop</button>
                  : <button type="button" className="primary-btn" onClick={() => ask()} disabled={!text.trim() && !hasFiles}><i className="bi bi-send-fill" /> <span className="app-send-label">Send</span></button>}
              </div>
              <div className="row between" style={{ marginTop: 10 }}>
                <label className="tr-switch" style={{ fontSize: ".82rem" }}><input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /><span className="tr-track" />Read answers aloud</label>
                {messages.length > 0 && <button type="button" className="link-btn" onClick={() => { setMessages([]); window.speechSynthesis?.cancel(); }}>New chat</button>}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
