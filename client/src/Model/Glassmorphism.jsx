import React, { useMemo, useRef, useState } from "react";
import "../Styles/Model.css";
import { ToolHeader, Range, Segmented, CopyButton, Tip, Switch } from "./kit";
import { notify } from "../lib/notify";

const PRESETS = {
  obsidian: { label: "Obsidian", tint: "#ffffff", alpha: 0.06, blur: 24, sat: 180, border: 0.12, radius: 20, shadow: 0.25 },
  frost: { label: "Frost", tint: "#f8fafc", alpha: 0.28, blur: 18, sat: 160, border: 0.4, radius: 24, shadow: 0.18 },
  emerald: { label: "Emerald", tint: "#10b981", alpha: 0.14, blur: 22, sat: 190, border: 0.22, radius: 20, shadow: 0.25 },
  amber: { label: "Amber", tint: "#f59e0b", alpha: 0.16, blur: 20, sat: 180, border: 0.25, radius: 22, shadow: 0.25 },
  midnight: { label: "Midnight", tint: "#0f172a", alpha: 0.45, blur: 16, sat: 140, border: 0.14, radius: 16, shadow: 0.4 },
  candy: { label: "Candy", tint: "#f9a8d4", alpha: 0.22, blur: 14, sat: 200, border: 0.35, radius: 28, shadow: 0.2 },
};
const BGS = {
  aurora: ["Aurora", "radial-gradient(at 18% 22%, #43e97b 0, transparent 52%), radial-gradient(at 82% 28%, #38f9d7 0, transparent 50%), radial-gradient(at 48% 92%, #4facfe 0, transparent 55%), #0b1b2b"],
  sunset: ["Sunset", "radial-gradient(at 15% 25%, #ff9a9e 0, transparent 52%), radial-gradient(at 85% 18%, #fbc2eb 0, transparent 50%), radial-gradient(at 60% 92%, #a18cd1 0, transparent 55%), #2a1a3a"],
  ocean: ["Ocean", "radial-gradient(at 20% 80%, #00c6ff 0, transparent 55%), radial-gradient(at 80% 20%, #0072ff 0, transparent 55%), radial-gradient(at 55% 50%, #7f00ff 0, transparent 60%), #06122b"],
  citrus: ["Citrus", "radial-gradient(at 25% 25%, #f7971e 0, transparent 52%), radial-gradient(at 80% 30%, #ffd200 0, transparent 50%), radial-gradient(at 50% 90%, #f43b47 0, transparent 55%), #2b1408"],
  paper: ["Light", "radial-gradient(at 20% 20%, #c7d2fe 0, transparent 52%), radial-gradient(at 80% 30%, #fbcfe8 0, transparent 50%), radial-gradient(at 50% 90%, #bbf7d0 0, transparent 55%), #f1f5f9"],
  mono: ["Mono", "radial-gradient(at 20% 20%, #475569 0, transparent 55%), radial-gradient(at 85% 80%, #1e293b 0, transparent 55%), #0f172a"],
};
const ORBS = [["12%", "18%", 120, "#fff", 0.5], ["78%", "62%", 150, "#fff", 0.35], ["55%", "8%", 70, "#fff", 0.45]];

const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

export default function Glassmorphism({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [preset, setPreset] = useState("obsidian");
  const [p, setP] = useState(PRESETS.obsidian);
  const [bg, setBg] = useState("aurora");
  const [bgImg, setBgImg] = useState(null);
  const [shape, setShape] = useState("card");
  const [darkText, setDarkText] = useState(false);
  const [tab, setTab] = useState("css");
  const file = useRef(null);
  const set = (k) => (v) => { setP((x) => ({ ...x, [k]: v })); setPreset("custom"); };

  const [r, g, b] = rgb(p.tint);
  const fill = `rgba(${r}, ${g}, ${b}, ${p.alpha})`;
  const edge = `rgba(255, 255, 255, ${p.border})`;
  const shadow = `0 8px 32px rgba(0, 0, 0, ${p.shadow})`;
  const filter = `blur(${p.blur}px) saturate(${p.sat}%)`;

  const code = useMemo(() => ({
    css: `.glass {\n  background: ${fill};\n  -webkit-backdrop-filter: ${filter};\n  backdrop-filter: ${filter};\n  border: 1px solid ${edge};\n  border-radius: ${p.radius}px;\n  box-shadow: ${shadow};\n}\n\n/* fallback for browsers without backdrop-filter */\n@supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {\n  .glass { background: rgba(${r}, ${g}, ${b}, ${Math.min(0.9, p.alpha + 0.6).toFixed(2)}); }\n}`,
    tailwind: `<div class="bg-[${fill.replace(/ /g, "")}] backdrop-blur-[${p.blur}px] backdrop-saturate-[${p.sat}%] border border-[${edge.replace(/ /g, "")}] rounded-[${p.radius}px] shadow-[0_8px_32px_rgba(0,0,0,${p.shadow})]">\n  …\n</div>`,
    react: `const glass = {\n  background: "${fill}",\n  WebkitBackdropFilter: "${filter}",\n  backdropFilter: "${filter}",\n  border: "1px solid ${edge}",\n  borderRadius: ${p.radius},\n  boxShadow: "${shadow}",\n};\n\n// <div style={glass}>…</div>`,
  }), [fill, filter, edge, shadow, p, r, g, b]);

  const choosePreset = (id) => { setPreset(id); setP(PRESETS[id]); };
  const randomize = () => { const rnd = (a, z) => Math.round(a + Math.random() * (z - a)); setP({ tint: `#${[rnd(60, 255), rnd(60, 255), rnd(60, 255)].map((x) => x.toString(16).padStart(2, "0")).join("")}`, alpha: rnd(5, 40) / 100, blur: rnd(8, 40), sat: rnd(120, 220), border: rnd(8, 45) / 100, radius: rnd(8, 36), shadow: rnd(10, 40) / 100 }); setPreset("custom"); };
  const pickImage = (f) => { if (!f) return; if (bgImg) URL.revokeObjectURL(bgImg); setBgImg(URL.createObjectURL(f)); setBg("image"); };

  const stageBg = bg === "image" && bgImg ? `center / cover url(${bgImg})` : BGS[bg]?.[1] || BGS.aurora[1];
  const text = darkText ? "#0f172a" : "#ffffff";
  const glassStyle = { background: fill, WebkitBackdropFilter: filter, backdropFilter: filter, border: `1px solid ${edge}`, borderRadius: p.radius, boxShadow: shadow, color: text };

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-layers-half"></i><div><h3>Glass Studio</h3></div></div>
        <small>Design frosted-glass UI and copy the CSS.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Glassmorphism CSS Generator">
          <ToolHeader icon="bi-layers-half" onClose={() => setModel(false)} />
          <div className="model-body">
            <div className="k-hero split">
              <div className="stack">
                <div className="gs-preview-stage" style={{ background: stageBg }}>
                  {ORBS.map(([x, y, s, c, o], i) => <span key={i} aria-hidden="true" style={{ position: "absolute", left: x, top: y, width: s, height: s, borderRadius: "50%", background: c, opacity: o * 0.5, filter: "blur(2px)" }} />)}
                  {shape === "card" && (
                    <div className="gs-glass" style={{ ...glassStyle, padding: "26px 28px", maxWidth: 380, position: "relative" }}>
                      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 14 }}><span style={{ width: 44, height: 44, borderRadius: 14, display: "grid", placeItems: "center", background: "rgba(255,255,255,.22)", fontSize: "1.3rem" }}><i className="bi bi-stars" /></span><div><b style={{ fontSize: "1.1rem" }}>Glass card</b><div style={{ opacity: 0.8, fontSize: ".85rem" }}>Frosted, soft and modern</div></div></div>
                      <p style={{ opacity: 0.9, fontSize: ".92rem", lineHeight: 1.6 }}>Move the sliders and watch the blur, tint and edges respond in real time.</p>
                      <div style={{ display: "flex", gap: 8, marginTop: 16 }}><span className="gs-badge" style={{ color: text }}>blur {p.blur}px</span><span className="gs-badge" style={{ color: text }}>{Math.round(p.alpha * 100)}% tint</span></div>
                    </div>
                  )}
                  {shape === "nav" && (
                    <div className="gs-glass" style={{ ...glassStyle, display: "flex", gap: 18, alignItems: "center", padding: "12px 20px", width: "100%", maxWidth: 520, position: "relative" }}>
                      <b style={{ fontFamily: "var(--font-brand)" }}>BRAND</b><span style={{ opacity: 0.85 }}>Home</span><span style={{ opacity: 0.85 }}>Features</span><span style={{ opacity: 0.85 }}>Pricing</span>
                      <span style={{ marginLeft: "auto", padding: "7px 16px", borderRadius: 999, background: "rgba(255,255,255,.25)", fontWeight: 700, fontSize: ".85rem" }}>Sign in</span>
                    </div>
                  )}
                  {shape === "button" && (
                    <div style={{ display: "flex", gap: 14, flexWrap: "wrap", justifyContent: "center", position: "relative" }}>
                      <button type="button" className="gs-glass" style={{ ...glassStyle, padding: "14px 30px", font: "inherit", fontWeight: 800, cursor: "pointer" }}>Get started</button>
                      <button type="button" className="gs-glass" style={{ ...glassStyle, padding: "14px 22px", font: "inherit", fontWeight: 700, cursor: "pointer", borderRadius: 999 }}><i className="bi bi-play-fill" /> Watch demo</button>
                    </div>
                  )}
                  {shape === "modal" && (
                    <div className="gs-glass" style={{ ...glassStyle, padding: 24, maxWidth: 320, textAlign: "center", position: "relative" }}>
                      <i className="bi bi-bell" style={{ fontSize: "2rem" }} /><h3 style={{ margin: "8px 0 6px", color: "inherit" }}>Stay in the loop</h3><p style={{ opacity: 0.85, fontSize: ".88rem", marginBottom: 14 }}>Get a notification when your files are ready.</p>
                      <span style={{ display: "inline-block", padding: "9px 22px", borderRadius: 12, background: "rgba(255,255,255,.28)", fontWeight: 800 }}>Allow</span>
                    </div>
                  )}
                </div>

                <div className="row between">
                  <div className="k-viewtabs" role="tablist" aria-label="Preview element">
                    {[["card", "Card"], ["nav", "Navbar"], ["button", "Buttons"], ["modal", "Dialog"]].map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={shape === v} className={shape === v ? "on" : ""} onClick={() => setShape(v)}>{l}</button>)}
                  </div>
                  <Switch checked={darkText} onChange={setDarkText} label="Dark text" />
                </div>
                <div className="k-swatches" role="group" aria-label="Preview background">
                  {Object.entries(BGS).map(([id, [label, css]]) => <button key={id} type="button" className={`k-swatch${bg === id ? " on" : ""}`} style={{ background: css, width: 52 }} title={label} aria-label={`${label} background`} onClick={() => setBg(id)} />)}
                  <button type="button" className={`chip${bg === "image" ? " on" : ""}`} onClick={() => file.current?.click()}><i className="bi bi-image" />Your image</button>
                  <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = ""; }} />
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <span><i className="bi bi-code-slash" />Code</span>
                    <div className="k-viewtabs">{[["css", "CSS"], ["tailwind", "Tailwind"], ["react", "React"]].map(([v, l]) => <button key={v} type="button" className={tab === v ? "on" : ""} onClick={() => setTab(v)}>{l}</button>)}</div>
                  </div>
                  <div className="panel-body"><pre className="k-code" tabIndex={0}>{code[tab]}</pre><div className="btn-row"><CopyButton text={code[tab]} label={`Copy ${tab === "css" ? "CSS" : tab === "tailwind" ? "Tailwind" : "React"}`} className="primary-btn sm" /></div></div>
                </div>
              </div>

              <aside className="k-aside stack">
                <div className="panel">
                  <div className="panel-head"><span><i className="bi bi-magic" />Presets</span><button type="button" className="link-btn" onClick={randomize}><i className="bi bi-shuffle" /> Surprise me</button></div>
                  <div className="panel-body">
                    <div className="chips">{Object.entries(PRESETS).map(([id, v]) => <button key={id} type="button" className={`chip${preset === id ? " on" : ""}`} onClick={() => choosePreset(id)}><span className="gs-chip-swatch" style={{ background: v.tint }} />{v.label}</button>)}</div>
                  </div>
                </div>
                <div className="panel">
                  <div className="panel-head"><span><i className="bi bi-sliders2" />Material</span><button type="button" className="link-btn" onClick={() => { choosePreset("obsidian"); notify.info("Reset to Obsidian"); }}>Reset</button></div>
                  <div className="panel-body">
                    <Range label="Blur" value={p.blur} min={0} max={50} onChange={set("blur")} format={(v) => `${v}px`} />
                    <Range label="Tint opacity" value={Math.round(p.alpha * 100)} min={0} max={80} onChange={(v) => set("alpha")(v / 100)} format={(v) => `${v}%`} />
                    <Range label="Saturation" value={p.sat} min={100} max={250} step={5} onChange={set("sat")} format={(v) => `${v}%`} />
                    <Range label="Border light" value={Math.round(p.border * 100)} min={0} max={80} onChange={(v) => set("border")(v / 100)} format={(v) => `${v}%`} />
                    <Range label="Corner radius" value={p.radius} min={0} max={48} onChange={set("radius")} format={(v) => `${v}px`} />
                    <Range label="Shadow" value={Math.round(p.shadow * 100)} min={0} max={60} onChange={(v) => set("shadow")(v / 100)} format={(v) => `${v}%`} />
                    <div className="row"><label className="field-label" style={{ margin: 0 }} htmlFor="gs-tint">Tint colour</label><input id="gs-tint" type="color" value={p.tint} onChange={(e) => set("tint")(e.target.value)} /><code>{p.tint}</code></div>
                  </div>
                </div>
                <Tip>Glass looks best over colourful or detailed backgrounds. Keep text contrast high: switch “Dark text” on light glass.</Tip>
              </aside>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
