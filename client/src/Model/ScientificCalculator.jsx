import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { evaluate, derivative, compile, format } from "mathjs";
import "../Styles/Model.css";
import { ToolHeader, Segmented, CopyButton, Tip } from "./kit";
import { notify } from "../lib/notify";

const HIST_KEY = "one.calc.history";
const TABS = [["calc", "Calculator", "bi-calculator"], ["solve", "Solve", "bi-braces"], ["graph", "Graph", "bi-graph-up"], ["finance", "Finance", "bi-cash-coin"], ["health", "Health", "bi-heart-pulse"], ["units", "Units", "bi-rulers"]];

const KEYS = [
  ["sin(", "sin", "fn"], ["cos(", "cos", "fn"], ["tan(", "tan", "fn"], ["log(", "log", "fn"], ["ln(", "ln", "fn"],
  ["asin(", "sin⁻¹", "fn"], ["acos(", "cos⁻¹", "fn"], ["atan(", "tan⁻¹", "fn"], ["sqrt(", "√", "fn"], ["^", "xʸ", "fn"],
  ["pi", "π", "fn"], ["e", "e", "fn"], ["!", "n!", "fn"], ["abs(", "|x|", "fn"], [" mod ", "mod", "fn"],
];
const PAD = [
  ["(", "(", "op"], [")", ")", "op"], ["AC", "AC", "danger"], ["BK", "⌫", "danger"], ["/", "÷", "op"],
  ["7", "7"], ["8", "8"], ["9", "9"], ["*", "×", "op"], ["^2", "x²", "op"],
  ["4", "4"], ["5", "5"], ["6", "6"], ["-", "−", "op"], ["ANS", "Ans", "op"],
  ["1", "1"], ["2", "2"], ["3", "3"], ["+", "+", "op"], ["1/(", "1/x", "op"],
  ["0", "0"], [".", "."], ["E", "EE", "op"], ["EQ", "=", "eq"], ["NEG", "±", "op"],
];

const fmt = (v) => { try { return typeof v === "number" ? format(v, { precision: 12 }) : v?.toString?.() ?? String(v); } catch { return String(v); } };

/* tiny form-driven calculators (Finance / Health) */
const FIN = {
  loan: { label: "Loan EMI", fields: [["P", "Loan amount", 500000], ["r", "Interest rate (% / year)", 9], ["y", "Tenure (years)", 5]], calc: ({ P, r, y }) => { const i = r / 1200, n = y * 12; const emi = i ? (P * i * (1 + i) ** n) / ((1 + i) ** n - 1) : P / n; return [["Monthly EMI", emi, true], ["Total payment", emi * n], ["Total interest", emi * n - P]]; } },
  compound: { label: "Compound interest", fields: [["P", "Principal", 100000], ["r", "Rate (% / year)", 7], ["n", "Compounds per year", 12], ["t", "Years", 10]], calc: ({ P, r, n, t }) => { const fv = P * (1 + r / 100 / n) ** (n * t); return [["Final amount", fv, true], ["Interest earned", fv - P], ["Growth", `${(((fv - P) / P) * 100).toFixed(1)}%`]]; } },
  sip: { label: "SIP / monthly saving", fields: [["m", "Monthly amount", 5000], ["r", "Expected return (% / year)", 12], ["y", "Years", 10]], calc: ({ m, r, y }) => { const i = r / 1200, n = y * 12; const fv = i ? m * (((1 + i) ** n - 1) / i) * (1 + i) : m * n; return [["Future value", fv, true], ["You invested", m * n], ["Estimated gain", fv - m * n]]; } },
  roi: { label: "ROI", fields: [["a", "Amount invested", 10000], ["b", "Final value", 13500]], calc: ({ a, b }) => [["Return on investment", `${(((b - a) / a) * 100).toFixed(2)}%`, true], ["Profit / loss", b - a]] },
  tax: { label: "GST / VAT / discount", fields: [["a", "Amount", 1000], ["r", "Rate (%)", 18]], calc: ({ a, r }) => [["Amount + tax", a * (1 + r / 100), true], ["Tax amount", a * (r / 100)], ["Amount − discount", a * (1 - r / 100)], ["Pre-tax from total", a / (1 + r / 100)]] },
};
const BMI_CAT = (b) => (b < 18.5 ? ["Underweight", "warn"] : b < 25 ? ["Healthy range", "ok"] : b < 30 ? ["Overweight", "warn"] : ["Obese range", "bad"]);
const HEALTH = {
  bmi: { label: "BMI", fields: [["w", "Weight (kg)", 70], ["h", "Height (cm)", 170]], calc: ({ w, h }) => { const b = w / (h / 100) ** 2; const [c, tone] = BMI_CAT(b); return [["BMI", b.toFixed(1), true], ["Category", c, false, tone]]; } },
  bmr: { label: "Calories (BMR / TDEE)", fields: [["w", "Weight (kg)", 70], ["h", "Height (cm)", 170], ["a", "Age", 30], ["s", "Sex", "m", ["m", "Male"], ["f", "Female"]], ["f", "Activity", "1.375", ["1.2", "Sedentary"], ["1.375", "Light (1–3 days/wk)"], ["1.55", "Moderate (3–5)"], ["1.725", "Very active (6–7)"]]], calc: ({ w, h, a, s, f }) => { const bmr = 10 * w + 6.25 * h - 5 * a + (s === "m" ? 5 : -161); return [["Daily calories (TDEE)", Math.round(bmr * Number(f)), true], ["BMR at rest", Math.round(bmr)], ["To lose ~0.5 kg/week", Math.round(bmr * Number(f) - 500)]]; } },
  water: { label: "Daily water", fields: [["w", "Weight (kg)", 70], ["e", "Exercise (min/day)", 30]], calc: ({ w, e }) => [["Water per day", `${((w * 0.033) + (e / 30) * 0.35).toFixed(1)} L`, true]] },
};
const UNIT_CATS = {
  Length: ["m", "km", "cm", "mm", "mile", "yd", "ft", "inch"], Mass: ["kg", "g", "mg", "lb", "oz", "tonne", "stone"], Temperature: ["degC", "degF", "K"],
  Volume: ["L", "mL", "gallon", "qt", "cup", "floz"], Speed: ["m/s", "km/h", "mile/hour"], Area: ["m^2", "ft^2", "acre"], Time: ["second", "minute", "hour", "day", "week"], Data: ["bit", "byte", "kilobyte", "megabyte", "gigabyte"],
};
const money = (v) => (typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : v);

function FormCalc({ defs, init }) {
  const [id, setId] = useState(init);
  const def = defs[id];
  const [vals, setVals] = useState({});
  const v = useMemo(() => Object.fromEntries(def.fields.map(([k, , d]) => [k, vals[`${id}.${k}`] ?? d])), [def, vals, id]);
  const out = useMemo(() => { try { const num = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "string" && /^[\d.]+$/.test(x) && !["s", "f"].includes(k) ? Number(x) : x])); return def.calc(num); } catch { return []; } }, [def, v]);
  return (
    <div className="k-hero split">
      <div className="panel"><div className="panel-body">
        <div className="chips" role="tablist">{Object.entries(defs).map(([k, d]) => <button key={k} type="button" className={`chip${id === k ? " on" : ""}`} onClick={() => setId(k)}>{d.label}</button>)}</div>
        <div className="lq-two">
          {def.fields.map(([k, label, d, ...opts]) => (
            <div key={k} className="stack" style={{ gap: 4 }}>
              <label className="field-label" htmlFor={`f-${id}-${k}`}>{label}</label>
              {opts.length ? <select id={`f-${id}-${k}`} value={v[k]} onChange={(e) => setVals((p) => ({ ...p, [`${id}.${k}`]: e.target.value }))}>{opts.map(([val, l]) => <option key={val} value={val}>{l}</option>)}</select>
                : <input id={`f-${id}-${k}`} type="number" inputMode="decimal" min="0" step="any" value={v[k]} onChange={(e) => setVals((p) => ({ ...p, [`${id}.${k}`]: e.target.value }))} />}
            </div>
          ))}
        </div>
      </div></div>
      <aside className="k-aside card-k" aria-live="polite">
        {out.map(([label, value, big, tone]) => (
          <div key={label} className="k-stat" style={big ? { background: "var(--m-brand-soft)", borderColor: "var(--m-brand)" } : undefined}>
            <small>{label}</small><b style={{ fontSize: big ? "1.7rem" : "1.1rem", color: tone === "bad" ? "var(--m-danger)" : tone === "warn" ? "var(--m-warn)" : undefined }}>{money(value)}</b>
          </div>
        ))}
        <CopyButton text={() => out.map(([l, x]) => `${l}: ${money(x)}`).join("\n")} label="Copy results" className="ghost-btn sm" />
      </aside>
    </div>
  );
}

function Graph() {
  const [fx, setFx] = useState("sin(x)");
  const [range, setRange] = useState(10);
  const cv = useRef(null);
  const [err, setErr] = useState(null);
  const draw = useCallback(() => {
    const c = cv.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    const ctx = c.getContext("2d"); ctx.scale(dpr, dpr);
    const css = getComputedStyle(c);
    const col = (n) => css.getPropertyValue(n).trim();
    ctx.fillStyle = col("--m-surface"); ctx.fillRect(0, 0, W, H);
    let f; try { f = compile(fx); setErr(null); } catch (e) { setErr(e.message); return; }
    const ys = []; const N = 600;
    for (let i = 0; i <= N; i++) { const x = -range + (2 * range * i) / N; let y = NaN; try { y = Number(f.evaluate({ x })); } catch { /* skip */ } ys.push([x, Number.isFinite(y) ? y : NaN]); }
    const fin = ys.map((p) => p[1]).filter(Number.isFinite).sort((a, b) => a - b);
    const lo = fin.length ? Math.max(fin[Math.floor(fin.length * 0.02)], -range * 4) : -range, hi = fin.length ? Math.min(fin[Math.floor(fin.length * 0.98)], range * 4) : range;
    const pad = (hi - lo) * 0.12 || 1; const y0 = lo - pad, y1 = hi + pad;
    const sx = (x) => ((x + range) / (2 * range)) * W, sy = (y) => H - ((y - y0) / (y1 - y0)) * H;
    ctx.strokeStyle = col("--m-line"); ctx.lineWidth = 1; ctx.fillStyle = col("--m-text-3"); ctx.font = "11px system-ui";
    const step = range > 20 ? 5 : range > 8 ? 2 : 1;
    for (let x = Math.ceil(-range / step) * step; x <= range; x += step) { ctx.beginPath(); ctx.moveTo(sx(x), 0); ctx.lineTo(sx(x), H); ctx.stroke(); if (x) ctx.fillText(String(x), sx(x) + 3, Math.min(H - 4, Math.max(12, sy(0) + 13))); }
    ctx.strokeStyle = col("--m-line-strong"); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, sy(0)); ctx.lineTo(W, sy(0)); ctx.moveTo(sx(0), 0); ctx.lineTo(sx(0), H); ctx.stroke();
    ctx.strokeStyle = col("--m-brand"); ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.beginPath();
    let pen = false;
    ys.forEach(([x, y]) => { if (!Number.isFinite(y) || y < y0 - (y1 - y0) || y > y1 + (y1 - y0)) { pen = false; return; } if (!pen) { ctx.moveTo(sx(x), sy(y)); pen = true; } else ctx.lineTo(sx(x), sy(y)); });
    ctx.stroke();
  }, [fx, range]);
  useEffect(() => { draw(); window.addEventListener("resize", draw); return () => window.removeEventListener("resize", draw); }, [draw]);
  return (
    <div className="stack-lg">
      <div className="card-k">
        <label className="field-label" htmlFor="gx">f(x) =</label>
        <input id="gx" value={fx} onChange={(e) => setFx(e.target.value)} spellCheck="false" placeholder="e.g. x^2 - 3x + 2" style={{ fontFamily: "ui-monospace, Consolas, monospace" }} />
        <div className="chips">{["sin(x)", "x^2", "x^3 - 3x", "1/x", "e^(-x^2)", "sqrt(abs(x))", "tan(x)"].map((s) => <button key={s} type="button" className="chip" onClick={() => setFx(s)}>{s}</button>)}</div>
        <div className="row"><span className="field-label" style={{ margin: 0 }}>Zoom</span>{[[2, "±2"], [5, "±5"], [10, "±10"], [25, "±25"], [100, "±100"]].map(([v, l]) => <button key={v} type="button" className={`chip${range === v ? " on" : ""}`} onClick={() => setRange(v)}>{l}</button>)}</div>
      </div>
      {err && <div className="alert-error"><i className="bi bi-exclamation-triangle-fill" /><span>{err}</span></div>}
      <canvas ref={cv} style={{ width: "100%", height: "min(420px, 55vh)", borderRadius: 16, border: "1px solid var(--m-line)", display: "block" }} aria-label={`Graph of ${fx}`} />
    </div>
  );
}

export default function ScientificCalculator({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [tab, setTab] = useState("calc");
  const [expr, setExpr] = useState("");
  const [ans, setAns] = useState(0);
  const [deg, setDeg] = useState(true);
  const [sci, setSci] = useState(true);
  const [mem, setMem] = useState(0);
  const [history, setHistory] = useState([]);
  const [unitCat, setUnitCat] = useState("Length");
  const [uFrom, setUFrom] = useState("m");
  const [uTo, setUTo] = useState("ft");
  const [uVal, setUVal] = useState("1");
  const input = useRef(null);
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

  useEffect(() => { try { setHistory(JSON.parse(localStorage.getItem(HIST_KEY) || "[]").slice(0, 30)); } catch { /* ignore */ } }, []);
  const pushHist = (h) => setHistory((cur) => { const n = [h, ...cur.filter((x) => x.expr !== h.expr)].slice(0, 30); try { localStorage.setItem(HIST_KEY, JSON.stringify(n)); } catch { /* ignore */ } return n; });

  const scope = useCallback(() => {
    const r = Math.PI / 180;
    const s = { ans };
    if (deg) Object.assign(s, { sin: (x) => Math.sin(x * r), cos: (x) => Math.cos(x * r), tan: (x) => Math.tan(x * r), asin: (x) => Math.asin(x) / r, acos: (x) => Math.acos(x) / r, atan: (x) => Math.atan(x) / r });
    return s;
  }, [ans, deg]);

  const live = useMemo(() => {
    if (!expr.trim()) return { text: "0" };
    try {
      let src = expr.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
      const open = (src.match(/\(/g) || []).length - (src.match(/\)/g) || []).length;
      if (open > 0) src += ")".repeat(open);
      const v = evaluate(src, scope());
      if (typeof v === "function" || v === undefined) return { text: "…" };
      return { text: fmt(v), value: v };
    } catch (e) { return { text: "", err: e.message }; }
  }, [expr, scope]);

  const equals = () => {
    if (!expr.trim()) return;
    if (live.err || live.value === undefined) { notify.warning(live.err ? live.err.slice(0, 120) : "That expression is incomplete."); return; }
    pushHist({ expr, result: live.text });
    if (typeof live.value === "number") setAns(live.value);
    setExpr(live.text);
  };
  const press = (k) => {
    if (k === "AC") return setExpr("");
    if (k === "BK") return setExpr((e) => e.replace(/(asin\(|acos\(|atan\(|sqrt\(|sin\(|cos\(|tan\(|log\(|ln\(|abs\(| mod |\s|.)$/, ""));
    if (k === "EQ") return equals();
    if (k === "ANS") return setExpr((e) => `${e}ans`);
    if (k === "NEG") return setExpr((e) => (e.startsWith("-") ? e.slice(1) : e ? `-${e}` : "-"));
    if (k === "E") return setExpr((e) => `${e}*10^`);
    setExpr((e) => e + k);
    if (!coarse) input.current?.focus();
  };

  const uconv = useMemo(() => { try { return fmt(evaluate(`${Number(uVal) || 0} ${uFrom} to ${uTo}`)); } catch { return "—"; } }, [uVal, uFrom, uTo]);
  const chooseCat = (c) => { setUnitCat(c); setUFrom(UNIT_CATS[c][0]); setUTo(UNIT_CATS[c][1]); };

  /* solve f(x)=g(x) with Newton's method from several starts */
  const [eq, setEq] = useState("x^2 - 4 = 0");
  const roots = useMemo(() => {
    try {
      const [l, r] = eq.split("=").map((s) => s.trim());
      if (r === undefined || r === "") return { err: "Write an equation with “=”, for example x^2 - 4 = 0" };
      const d = `(${l}) - (${r})`; const dd = derivative(d, "x"); const found = [];
      for (const x0 of [-100, -20, -8, -3, -1, 0.5, 1, 3, 8, 20, 100]) {
        let x = x0;
        for (let i = 0; i < 80; i++) { const fx = evaluate(d, { x }), dfx = evaluate(dd, { x }); if (!Number.isFinite(fx) || Math.abs(dfx) < 1e-12) break; const n = x - fx / dfx; if (Math.abs(n - x) < 1e-11) { x = n; break; } x = n; }
        if (Number.isFinite(x) && Math.abs(evaluate(d, { x })) < 1e-7 && !found.some((y) => Math.abs(y - x) < 1e-6)) found.push(x);
      }
      return { list: found.sort((a, b) => a - b).slice(0, 6) };
    } catch (e) { return { err: e.message.slice(0, 120) }; }
  }, [eq]);

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2"><i className="bi bi-calculator"></i><div><h3>Scientific Calculator</h3></div></div>
        <small>Basic math, equation solving, finance, health, unit conversion.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Scientific Calculator">
          <ToolHeader icon="bi-calculator" onClose={() => setModel(false)} />
          <div className="model-body">
            <div className="chip-row" style={{ display: "flex", gap: 8, overflowX: "auto", marginBottom: 20 }} role="tablist">
              {TABS.map(([id, label, icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={`chip${tab === id ? " on" : ""}`} style={{ minHeight: 40, padding: "0 16px", flex: "none" }} onClick={() => setTab(id)}><i className={`bi ${icon}`} />{label}</button>)}
            </div>

            {tab === "calc" && (
              <div className="k-calc">
                <div className="stack">
                  <div className="k-display" onClick={() => input.current?.focus()}>
                    <input ref={input} className="expr" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="Type or tap…" aria-label="Expression" spellCheck="false" autoComplete="off" inputMode={coarse ? "none" : "text"}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); equals(); } else if (e.key === "Escape") { e.stopPropagation(); setExpr(""); } }}
                      style={{ border: 0, background: "transparent", textAlign: "right", boxShadow: "none", minHeight: 0, padding: 0, font: "500 1.2rem ui-monospace, Consolas, monospace", color: "var(--m-text-2)" }} />
                    <div className={`res${live.err ? " err" : ""}`} aria-live="polite">{live.err && expr ? "…" : live.text}</div>
                  </div>
                  <div className="row between">
                    <div className="k-viewtabs"><button type="button" className={deg ? "on" : ""} onClick={() => setDeg(true)}>DEG</button><button type="button" className={!deg ? "on" : ""} onClick={() => setDeg(false)}>RAD</button></div>
                    <div className="row" style={{ gap: 6 }}>
                      {["MC", "MR", "M+", "M−"].map((m) => <button key={m} type="button" className="chip" disabled={m === "MR" && !mem} title={`Memory: ${mem}`} onClick={() => { if (m === "MC") setMem(0); else if (m === "MR") setExpr((e) => e + fmt(mem)); else if (typeof live.value === "number") setMem((x) => x + (m === "M+" ? live.value : -live.value)); }}>{m}</button>)}
                      <button type="button" className={`chip${sci ? " on" : ""}`} onClick={() => setSci((s) => !s)}>f(x)</button>
                    </div>
                  </div>
                  {sci && <div className="k-keys">{KEYS.map(([v, l, c]) => <button key={v} type="button" className={`k-key ${c}`} onClick={() => press(v)} aria-label={l}>{l}</button>)}</div>}
                  <div className="k-keys">{PAD.map(([v, l, c]) => <button key={v} type="button" className={`k-key ${c || ""}`} onClick={() => press(v)} aria-label={l === "⌫" ? "Backspace" : l} style={v === "EQ" ? { gridColumn: "span 1" } : undefined}>{l}</button>)}</div>
                  <Tip icon="bi-keyboard">You can also type: <code>2(3+4)^2</code>, <code>sqrt(81)</code>, <code>5!</code>, <code>20% of 150</code> → use <code>0.2*150</code>. Press Enter for =.</Tip>
                </div>
                <aside className="k-aside panel">
                  <div className="panel-head"><span><i className="bi bi-clock-history" />History</span>{history.length > 0 && <button type="button" className="link-btn" onClick={() => { setHistory([]); localStorage.removeItem(HIST_KEY); }}>Clear</button>}</div>
                  <div className="panel-body">
                    {history.length === 0 ? <div className="empty-state" style={{ padding: 16 }}><i className="bi bi-journal-text" /><small>Your calculations appear here and are saved on this device only.</small></div> : (
                      <div className="k-history">{history.map((h) => <button key={h.expr} type="button" className="k-hist" onClick={() => setExpr(h.expr)} title="Use this expression"><small>{h.expr}</small><b>= {h.result}</b></button>)}</div>
                    )}
                    {history[0] && <CopyButton text={history[0].result} label="Copy last result" className="ghost-btn sm" />}
                  </div>
                </aside>
              </div>
            )}

            {tab === "solve" && (
              <div className="k-hero split">
                <div className="card-k">
                  <label className="field-label" htmlFor="eq">Equation in x</label>
                  <input id="eq" value={eq} onChange={(e) => setEq(e.target.value)} spellCheck="false" style={{ fontFamily: "ui-monospace, Consolas, monospace", fontSize: "1.1rem" }} />
                  <div className="chips">{["x^2 - 4 = 0", "2x + 6 = 0", "x^3 = 27", "sin(x) = 0.5", "e^x = 10", "x^2 - 5x + 6 = 0"].map((s) => <button key={s} type="button" className="chip" onClick={() => setEq(s)}>{s}</button>)}</div>
                  <Tip>Uses Newton’s method from many starting points, so equations with several answers (like x² = 4) show all of them. Trig uses radians here.</Tip>
                </div>
                <aside className="k-aside card-k" aria-live="polite">
                  {roots.err ? <div className="alert-error"><i className="bi bi-exclamation-triangle-fill" /><span>{roots.err}</span></div>
                    : roots.list.length ? roots.list.map((x, i) => <div key={i} className="k-stat" style={{ background: "var(--m-brand-soft)" }}><small>Solution {i + 1}</small><b>x = {fmt(Math.abs(x) < 1e-9 ? 0 : x)}</b></div>)
                    : <div className="empty-state"><i className="bi bi-slash-circle" /><b>No real solution found</b></div>}
                </aside>
              </div>
            )}

            {tab === "graph" && <Graph />}
            {tab === "finance" && <FormCalc defs={FIN} init="loan" />}
            {tab === "health" && <FormCalc defs={HEALTH} init="bmi" />}

            {tab === "units" && (
              <div className="k-hero split">
                <div className="card-k">
                  <div className="chips" role="tablist">{Object.keys(UNIT_CATS).map((c) => <button key={c} type="button" className={`chip${unitCat === c ? " on" : ""}`} onClick={() => chooseCat(c)}>{c}</button>)}</div>
                  <div className="lq-two">
                    <div><label className="field-label" htmlFor="uv">Value</label><input id="uv" type="number" inputMode="decimal" step="any" value={uVal} onChange={(e) => setUVal(e.target.value)} /></div>
                    <div />
                    <div><label className="field-label" htmlFor="uf">From</label><select id="uf" value={uFrom} onChange={(e) => setUFrom(e.target.value)}>{UNIT_CATS[unitCat].map((u) => <option key={u}>{u}</option>)}</select></div>
                    <div><label className="field-label" htmlFor="ut">To</label><select id="ut" value={uTo} onChange={(e) => setUTo(e.target.value)}>{UNIT_CATS[unitCat].map((u) => <option key={u}>{u}</option>)}</select></div>
                  </div>
                  <button type="button" className="ghost-btn" onClick={() => { setUFrom(uTo); setUTo(uFrom); }}><i className="bi bi-arrow-left-right" /> Swap units</button>
                </div>
                <aside className="k-aside card-k" aria-live="polite">
                  <div className="k-stat" style={{ background: "var(--m-brand-soft)", borderColor: "var(--m-brand)" }}><small>{uVal || 0} {uFrom} =</small><b style={{ fontSize: "1.5rem", wordBreak: "break-all" }}>{uconv}</b></div>
                  <CopyButton text={uconv} label="Copy result" className="ghost-btn sm" />
                </aside>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
