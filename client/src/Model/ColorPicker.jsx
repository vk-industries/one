import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useMemo } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

// Empty string = same origin (production served by the Express server)
const BASE = `${API_URL}/api/colorpicker`;
const MAX_MB = 50;
const WIN = 11; // loupe sampling window (source pixels)
const LS = 110; // loupe size (css px)
const VIDEO_FRAMES = 12;

/* ===================== colour math ===================== */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const toHex = ({ r, g, b }) =>
  "#" + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");
const parseHex = (s) => {
  let h = String(s || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};

const LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const lin = (v) => LIN[Math.round(clamp(v, 0, 255))];

function rgbToLab({ r, g, b }) {
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const fy = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const fz = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function rgbToHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h: Math.round(h) % 360, s: Math.round(s * 100), l: Math.round(l * 100) };
}
function hslToRgb(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: Math.round(255 * f(0)), g: Math.round(255 * f(8)), b: Math.round(255 * f(4)) };
}
function rgbToHsv({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h: Math.round(h) % 360, s: Math.round(mx ? (d / mx) * 100 : 0), v: Math.round(mx * 100) };
}
function rgbToCmyk({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255, k = 1 - Math.max(R, G, B);
  if (k === 1) return { c: 0, m: 0, y: 0, k: 100 };
  const p = (v) => Math.round(((1 - v - k) / (1 - k)) * 100);
  return { c: p(R), m: p(G), y: p(B), k: Math.round(k * 100) };
}
function rgbToOklch({ r, g, b }) {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B2 = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  let h = (Math.atan2(B2, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L, C: Math.hypot(A, B2), h };
}
const luminance = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };
const textOn = (hex) => {
  const c = parseHex(hex) || BLACK;
  return contrast(c, WHITE) >= contrast(c, BLACK) ? "#fff" : "#000";
};
const mix = (a, b, t) =>
  toHex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
const wcag = (ratio) => (ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA Large" : "Fail");

/* ===================== names + mood (local, no API) ===================== */
const NAMED = (
  "AliceBlue:f0f8ff,AntiqueWhite:faebd7,Aqua:00ffff,Aquamarine:7fffd4,Azure:f0ffff,Beige:f5f5dc,Bisque:ffe4c4,Black:000000," +
  "BlanchedAlmond:ffebcd,Blue:0000ff,BlueViolet:8a2be2,Brown:a52a2a,Burlywood:deb887,CadetBlue:5f9ea0,Chartreuse:7fff00," +
  "Chocolate:d2691e,Coral:ff7f50,CornflowerBlue:6495ed,Cornsilk:fff8dc,Crimson:dc143c,DarkBlue:00008b,DarkCyan:008b8b," +
  "DarkGoldenrod:b8860b,DarkGray:a9a9a9,DarkGreen:006400,DarkKhaki:bdb76b,DarkMagenta:8b008b,DarkOliveGreen:556b2f," +
  "DarkOrange:ff8c00,DarkOrchid:9932cc,DarkRed:8b0000,DarkSalmon:e9967a,DarkSeaGreen:8fbc8f,DarkSlateBlue:483d8b," +
  "DarkSlateGray:2f4f4f,DarkTurquoise:00ced1,DarkViolet:9400d3,DeepPink:ff1493,DeepSkyBlue:00bfff,DimGray:696969," +
  "DodgerBlue:1e90ff,Firebrick:b22222,FloralWhite:fffaf0,ForestGreen:228b22,Fuchsia:ff00ff,Gainsboro:dcdcdc,GhostWhite:f8f8ff," +
  "Gold:ffd700,Goldenrod:daa520,Gray:808080,Green:008000,GreenYellow:adff2f,Honeydew:f0fff0,HotPink:ff69b4,IndianRed:cd5c5c," +
  "Indigo:4b0082,Ivory:fffff0,Khaki:f0e68c,Lavender:e6e6fa,LavenderBlush:fff0f5,LawnGreen:7cfc00,LemonChiffon:fffacd," +
  "LightBlue:add8e6,LightCoral:f08080,LightCyan:e0ffff,LightGoldenrod:fafad2,LightGray:d3d3d3,LightGreen:90ee90,LightPink:ffb6c1," +
  "LightSalmon:ffa07a,LightSeaGreen:20b2aa,LightSkyBlue:87cefa,LightSlateGray:778899,LightSteelBlue:b0c4de,LightYellow:ffffe0," +
  "Lime:00ff00,LimeGreen:32cd32,Linen:faf0e6,Maroon:800000,MediumAquamarine:66cdaa,MediumBlue:0000cd,MediumOrchid:ba55d3," +
  "MediumPurple:9370db,MediumSeaGreen:3cb371,MediumSlateBlue:7b68ee,MediumSpringGreen:00fa9a,MediumTurquoise:48d1cc," +
  "MediumVioletRed:c71585,MidnightBlue:191970,MintCream:f5fffa,MistyRose:ffe4e1,Moccasin:ffe4b5,NavajoWhite:ffdead,Navy:000080," +
  "OldLace:fdf5e6,Olive:808000,OliveDrab:6b8e23,Orange:ffa500,OrangeRed:ff4500,Orchid:da70d6,PaleGoldenrod:eee8aa,PaleGreen:98fb98," +
  "PaleTurquoise:afeeee,PaleVioletRed:db7093,PapayaWhip:ffefd5,PeachPuff:ffdab9,Peru:cd853f,Pink:ffc0cb,Plum:dda0dd," +
  "PowderBlue:b0e0e6,Purple:800080,RebeccaPurple:663399,Red:ff0000,RosyBrown:bc8f8f,RoyalBlue:4169e1,SaddleBrown:8b4513," +
  "Salmon:fa8072,SandyBrown:f4a460,SeaGreen:2e8b57,Seashell:fff5ee,Sienna:a0522d,Silver:c0c0c0,SkyBlue:87ceeb,SlateBlue:6a5acd," +
  "SlateGray:708090,Snow:fffafa,SpringGreen:00ff7f,SteelBlue:4682b4,Tan:d2b48c,Teal:008080,Thistle:d8bfd8,Tomato:ff6347," +
  "Turquoise:40e0d0,Violet:ee82ee,Wheat:f5deb3,White:ffffff,WhiteSmoke:f5f5f5,Yellow:ffff00,YellowGreen:9acd32"
)
  .split(",")
  .map((s) => {
    const [n, h] = s.split(":");
    return { name: n.replace(/([a-z])([A-Z])/g, "$1 $2"), lab: rgbToLab(parseHex(h)) };
  });

function nameOf(rgb) {
  const l = rgbToLab(rgb);
  let best = NAMED[0], bd = Infinity;
  for (const c of NAMED) {
    const d = dE(l, c.lab);
    if (d < bd) (bd = d), (best = c);
  }
  return best.name;
}
function moodOf({ h, s, l }) {
  const tone = l < 18 ? "Very dark" : l < 35 ? "Dark" : l > 88 ? "Very light" : l > 70 ? "Light" : "Medium";
  const sat = s < 10 ? "neutral" : s < 35 ? "muted" : s > 75 ? "vivid" : "balanced";
  const temp = s < 10 ? "" : h < 70 || h >= 330 ? "warm" : h < 165 ? "fresh" : "cool";
  return [tone, sat, temp].filter(Boolean).join(" · ");
}

/* ===================== palette extraction (browser) ===================== */
function makeHist() {
  const c = new Uint32Array(32768);
  const sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  let total = 0;
  return {
    get total() {
      return total;
    },
    add(d) {
      for (let i = 0; i + 3 < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        c[k]++; sr[k] += r; sg[k] += g; sb[k] += b; total++;
      }
    },
    palette(n) {
      if (!total) return [];
      const bins = [];
      for (let k = 0; k < 32768; k++) {
        if (c[k]) bins.push({ k, n: c[k], lab: rgbToLab({ r: sr[k] / c[k], g: sg[k] / c[k], b: sb[k] / c[k] }) });
      }
      bins.sort((a, b) => b.n - a.n);
      const th = n > 16 ? 9 : 14;
      const picks = [];
      for (const b of bins) {
        if (picks.length >= n || (picks.length && b.n < total * 0.0001)) break;
        if (picks.every((p) => dE(p.lab, b.lab) >= th)) picks.push({ lab: b.lab, w: 0, r: 0, g: 0, b: 0 });
      }
      for (const b of bins) {
        let best = picks[0], bd = Infinity;
        for (const p of picks) {
          const d = dE(p.lab, b.lab);
          if (d < bd) (bd = d), (best = p);
        }
        best.w += b.n; best.r += sr[b.k]; best.g += sg[b.k]; best.b += sb[b.k];
      }
      return picks
        .filter((p) => p.w)
        .map((p) => ({ hex: toHex({ r: p.r / p.w, g: p.g / p.w, b: p.b / p.w }), pct: (p.w / total) * 100 }))
        .sort((a, b) => b.pct - a.pct);
    },
  };
}

function pixelsOf(el, w, h, maxSide) {
  w = w || 300; h = h || 300;
  const sc = Math.min(1, maxSide / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(h * sc));
  const cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(el, 0, 0, cw, ch);
  return g.getImageData(0, 0, cw, ch).data;
}

const once = (el, ev, ms = 4000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("timeout")), ms);
    el.addEventListener(ev, () => (clearTimeout(t), res()), { once: true });
    el.addEventListener("error", () => (clearTimeout(t), rej(new Error("decode"))), { once: true });
  });

const loadImg = (url) =>
  new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("decode"));
    i.src = url;
  });

async function sampleVideo(url, isStale, onProgress) {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.playsInline = true; v.src = url;
  try {
    await once(v, "loadeddata", 8000);
    const hist = makeHist();
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 0) {
      hist.add(pixelsOf(v, v.videoWidth, v.videoHeight, 140));
      return hist;
    }
    for (let i = 0; i < VIDEO_FRAMES; i++) {
      if (isStale()) break;
      try {
        const p = once(v, "seeked");
        v.currentTime = ((i + 0.5) / VIDEO_FRAMES) * dur;
        await p;
        hist.add(pixelsOf(v, v.videoWidth, v.videoHeight, 140));
      } catch {
        /* skip a frame that fails to seek */
      }
      onProgress((i + 1) / VIDEO_FRAMES);
    }
    return hist;
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

/* ===================== derived colour info ===================== */
const SIMS = {
  Protanopia: [[0.567, 0.433, 0], [0.558, 0.442, 0], [0, 0.242, 0.758]],
  Deuteranopia: [[0.625, 0.375, 0], [0.7, 0.3, 0], [0, 0.3, 0.7]],
  Tritanopia: [[0.95, 0.05, 0], [0, 0.433, 0.567], [0, 0.475, 0.525]],
};

function buildInfo(hex) {
  const rgb = parseHex(hex);
  const hsl = rgbToHsl(rgb), hsv = rgbToHsv(rgb), cmyk = rgbToCmyk(rgb), lab = rgbToLab(rgb), ok = rgbToOklch(rgb);
  const n = (v) => +(v / 255).toFixed(3);
  const H = hex.toUpperCase().slice(1);
  const rows = [
    ["HEX", hex.toUpperCase()],
    ["RGB", `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`],
    ["HSL", `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`],
    ["HSV", `hsv(${hsv.h}, ${hsv.s}%, ${hsv.v}%)`],
    ["CMYK", `cmyk(${cmyk.c}%, ${cmyk.m}%, ${cmyk.y}%, ${cmyk.k}%)`],
    ["LAB", `lab(${lab[0].toFixed(1)} ${lab[1].toFixed(1)} ${lab[2].toFixed(1)})`],
    ["OKLCH", `oklch(${(ok.L * 100).toFixed(1)}% ${ok.C.toFixed(3)} ${ok.h.toFixed(1)})`],
    ["Flutter", `Color(0xFF${H})`],
    ["SwiftUI", `Color(red: ${n(rgb.r)}, green: ${n(rgb.g)}, blue: ${n(rgb.b)})`],
  ];
  const hue = (deg) => toHex(hslToRgb((hsl.h + deg + 360) % 360, hsl.s, hsl.l));
  return {
    rgb, hsl, rows,
    name: nameOf(rgb),
    mood: moodOf(hsl),
    cW: contrast(rgb, WHITE),
    cB: contrast(rgb, BLACK),
    shades: [0.85, 0.7, 0.5, 0.25].map((t) => mix(rgb, WHITE, t)).concat(hex, [0.2, 0.4, 0.6, 0.8].map((t) => mix(rgb, BLACK, t))),
    harmonies: [
      ["Complementary", [hex, hue(180)]],
      ["Analogous", [hue(-30), hex, hue(30)]],
      ["Split complementary", [hex, hue(150), hue(210)]],
      ["Triadic", [hex, hue(120), hue(240)]],
      ["Tetradic", [hex, hue(90), hue(180), hue(270)]],
    ],
    sims: Object.entries(SIMS).map(([label, m]) => [
      label,
      toHex({
        r: m[0][0] * rgb.r + m[0][1] * rgb.g + m[0][2] * rgb.b,
        g: m[1][0] * rgb.r + m[1][1] * rgb.g + m[1][2] * rgb.b,
        b: m[2][0] * rgb.r + m[2][1] * rgb.g + m[2][2] * rgb.b,
      }),
    ]),
  };
}

/* ===================== export helpers ===================== */
const EXPORTS = { css: ["CSS variables", "css"], scss: ["SCSS", "scss"], tailwind: ["Tailwind config", "js"], json: ["JSON", "json"], hex: ["HEX list", "txt"] };

function exportText(list, fmt) {
  const used = {};
  const items = list.map((hex) => {
    let s = nameOf(parseHex(hex)).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    used[s] = (used[s] || 0) + 1;
    if (used[s] > 1) s += `-${used[s]}`;
    return [s, hex];
  });
  if (fmt === "css") return `:root {\n${items.map(([s, h]) => `  --color-${s}: ${h};`).join("\n")}\n}`;
  if (fmt === "scss") return items.map(([s, h]) => `$color-${s}: ${h};`).join("\n");
  if (fmt === "tailwind")
    return `module.exports = {\n  theme: {\n    extend: {\n      colors: {\n${items.map(([s, h]) => `        '${s}': '${h}',`).join("\n")}\n      },\n    },\n  },\n};`;
  if (fmt === "json") return JSON.stringify(Object.fromEntries(items), null, 2);
  return list.join("\n");
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadPng(list) {
  const w = 160, h = 220;
  const cv = document.createElement("canvas");
  cv.width = w * list.length; cv.height = h;
  const g = cv.getContext("2d");
  list.forEach((hex, i) => {
    g.fillStyle = hex;
    g.fillRect(i * w, 0, w, h);
    g.fillStyle = textOn(hex);
    g.font = "600 18px system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText(hex.toUpperCase(), i * w + w / 2, h - 24);
  });
  cv.toBlob((b) => b && saveBlob(b, "palette.png"));
}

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
    /* storage blocked */
  }
};
const fmtTime = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/* ===================== component ===================== */
export default function ColorPicker({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [media, setMedia] = useState(null); // { url, kind, name, size, ok }
  const [palette, setPalette] = useState([]); // [{hex,pct}]
  const [source, setSource] = useState("");
  const [selectedHex, setSelectedHex] = useState(null);
  const [count, setCount] = useState(12);
  const [sortKey, setSortKey] = useState("share");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState(null);
  const [over, setOver] = useState(false);
  const [draft, setDraft] = useState(null);
  const [copied, setCopied] = useState("");
  const [fmt, setFmt] = useState("css");
  const [saved, setSaved] = useState(() => load("cp.palette", []));
  const [history, setHistory] = useState(() => load("cp.history", []));
  const [vt, setVt] = useState({ t: 0, d: 0, playing: false });

  const fileRef = useRef(null);
  const mediaRef = useRef(null);
  const stageRef = useRef(null);
  const loupeRef = useRef(null);
  const dialRef = useRef(null);
  const labelRef = useRef(null);
  const sampler = useRef(null);
  const histRef = useRef(null);
  const fullHistRef = useRef(null);
  const runRef = useRef(0);
  const urlRef = useRef(null);
  const loadRef = useRef(null);
  const countRef = useRef(12);
  countRef.current = count;

  const canEye = typeof window !== "undefined" && "EyeDropper" in window;

  useEffect(() => store("cp.palette", saved), [saved]);
  useEffect(() => store("cp.history", history), [history]);

  useEffect(() => {
    if (histRef.current) setPalette(histRef.current.palette(count));
  }, [count]);

  useEffect(
    () => () => {
      runRef.current++;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  useEffect(() => {
    if (!model) return;
    const onPaste = (e) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => /^(image|video)\//.test(x.type));
      if (f) {
        e.preventDefault();
        loadRef.current(f);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [model]);

  const applyHist = (h, label) => {
    if (!h || !h.total) throw new Error("No visible colors found in this file.");
    histRef.current = h;
    const p = h.palette(countRef.current);
    setPalette(p);
    setSource(label);
    return p;
  };

  const loadFile = async (file) => {
    if (!file) return;
    const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
    if (!kind) return setError("Please choose an image or a video file.");
    if (file.size > MAX_MB * 1024 * 1024) return setError(`File too large (max ${MAX_MB} MB).`);

    const run = ++runRef.current;
    const stale = () => run !== runRef.current;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(file);
    urlRef.current = url;

    setError(null);
    setMedia({ url, kind, name: file.name, size: file.size, ok: true });
    setPalette([]);
    setSelectedHex(null);
    setVt({ t: 0, d: 0, playing: false });
    setProgress(0);
    setBusy("Analyzing colors…");
    histRef.current = fullHistRef.current = null;

    try {
      let h;
      if (kind === "image") {
        const img = await loadImg(url);
        h = makeHist();
        h.add(pixelsOf(img, img.naturalWidth, img.naturalHeight, 200));
      } else {
        h = await sampleVideo(url, stale, (p) => !stale() && setProgress(Math.round(p * 100)));
      }
      if (stale()) return;
      fullHistRef.current = h;
      const p = applyHist(h, kind === "video" ? `${VIDEO_FRAMES} frames across the video` : "whole image");
      setSelectedHex(p[0].hex);
    } catch (e) {
      if (stale()) return;
      try {
        setBusy("Browser can't open this format — using the server…");
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch(`${BASE}/extract?count=${countRef.current}`, { method: "POST", body: fd });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "Extraction failed");
        if (stale()) return;
        const p = d.colors.map((c) => ({ hex: c.hex, pct: c.percentage }));
        histRef.current = null;
        setPalette(p);
        setSource("server (preview unavailable)");
        setSelectedHex(p[0]?.hex || null);
        setMedia((m) => m && { ...m, ok: false });
      } catch (e2) {
        if (!stale()) setError(e2.message === "decode" ? "This file could not be read." : e2.message);
      }
    } finally {
      if (!stale()) setBusy("");
    }
  };
  loadRef.current = loadFile;

  const clearAll = () => {
    runRef.current++;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    histRef.current = fullHistRef.current = null;
    setMedia(null);
    setPalette([]);
    setSelectedHex(null);
    setBusy("");
    setError(null);
  };

  const getSampler = () => {
    if (!sampler.current) {
      const cv = document.createElement("canvas");
      cv.width = cv.height = WIN;
      sampler.current = { cv, ctx: cv.getContext("2d", { willReadFrequently: true }) };
    }
    return sampler.current;
  };

  const sampleAt = (e) => {
    const el = mediaRef.current;
    if (!el) return null;
    const nw = el.naturalWidth || el.videoWidth, nh = el.naturalHeight || el.videoHeight;
    if (!nw || !nh) return null;
    const rect = el.getBoundingClientRect();
    const sx = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * nw), 0, nw - 1);
    const sy = clamp(Math.floor(((e.clientY - rect.top) / rect.height) * nh), 0, nh - 1);
    const half = (WIN - 1) / 2;
    const ox = clamp(sx - half, 0, Math.max(0, nw - WIN)), oy = clamp(sy - half, 0, Math.max(0, nh - WIN));
    const { cv, ctx } = getSampler();
    ctx.clearRect(0, 0, WIN, WIN);
    try {
      ctx.drawImage(el, ox, oy, Math.min(WIN, nw), Math.min(WIN, nh), 0, 0, Math.min(WIN, nw), Math.min(WIN, nh));
      const cx = sx - ox, cy = sy - oy;
      const d = ctx.getImageData(cx, cy, 1, 1).data;
      return { hex: toHex({ r: d[0], g: d[1], b: d[2] }), a: d[3], cx, cy, cv };
    } catch {
      return null;
    }
  };

  const showLoupe = (e) => {
    const s = sampleAt(e);
    const lp = loupeRef.current, dial = dialRef.current, st = stageRef.current;
    if (!s || !lp || !dial || !st) return;
    const g = dial.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, LS, LS);
    g.drawImage(s.cv, 0, 0, WIN, WIN, 0, 0, LS, LS);
    const cell = LS / WIN;
    g.lineWidth = 2;
    g.strokeStyle = "#000";
    g.strokeRect(s.cx * cell, s.cy * cell, cell, cell);
    g.strokeStyle = "#fff";
    g.strokeRect(s.cx * cell + 2, s.cy * cell + 2, cell - 4, cell - 4);
    const lb = labelRef.current;
    lb.textContent = s.a < 10 ? "transparent" : s.hex.toUpperCase();
    lb.style.background = s.hex;
    lb.style.color = textOn(s.hex);
    const r = st.getBoundingClientRect();
    let x = e.clientX - r.left + 20, y = e.clientY - r.top - LS - 34;
    if (x + LS > r.width) x = e.clientX - r.left - LS - 20;
    if (y < 0) y = e.clientY - r.top + 20;
    lp.style.transform = `translate(${Math.max(0, x)}px, ${y}px)`;
    lp.style.display = "block";
  };
  const hideLoupe = () => {
    if (loupeRef.current) loupeRef.current.style.display = "none";
  };

  const pushHistory = (hex) =>
    setHistory((h) => [hex, ...h.filter((x) => x !== hex)].slice(0, 24));
  const choose = (hex) => {
    setSelectedHex(hex);
    setDraft(null);
    pushHistory(hex);
  };

  const onPick = (e) => {
    const el = mediaRef.current;
    if (el && el.tagName === "VIDEO" && !el.paused) el.pause();
    const s = sampleAt(e);
    if (s && s.a >= 10) choose(s.hex);
    if (e.pointerType !== "mouse") hideLoupe();
  };

  const pickFromScreen = async () => {
    if (!canEye) return setError("Screen picking needs Chrome or Edge 95+ on desktop.");
    try {
      const r = await new window.EyeDropper().open();
      choose(r.sRGBHex.toLowerCase());
    } catch (e) {
      if (e.name !== "AbortError") setError("Could not pick a color from the screen.");
    }
  };

  const video = () => (mediaRef.current?.tagName === "VIDEO" ? mediaRef.current : null);
  const togglePlay = () => {
    const v = video();
    if (v) v.paused ? v.play() : v.pause();
  };
  const step = (dir) => {
    const v = video();
    if (!v) return;
    v.pause();
    v.currentTime = clamp(v.currentTime + dir / 30, 0, v.duration || 0);
  };
  const paletteFromFrame = () => {
    const v = video();
    if (!v) return;
    try {
      const h = makeHist();
      h.add(pixelsOf(v, v.videoWidth, v.videoHeight, 220));
      const p = applyHist(h, `frame at ${fmtTime(v.currentTime)}`);
      setSelectedHex(p[0]?.hex || null);
    } catch (e) {
      setError(e.message);
    }
  };
  const paletteFromVideo = () => {
    if (!fullHistRef.current) return;
    applyHist(fullHistRef.current, `${VIDEO_FRAMES} frames across the video`);
  };

  const copy = async (text, key) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(""), 1200);
    } catch {
      setError("Copy is blocked by the browser.");
    }
  };
  const toggleSaved = (hex) =>
    setSaved((s) => (s.includes(hex) ? s.filter((x) => x !== hex) : [...s, hex].slice(0, 32)));
  const addAll = () => setSaved((s) => [...new Set([...s, ...palette.map((c) => c.hex)])].slice(0, 32));

  const named = useMemo(() => palette.map((c) => ({ ...c, name: nameOf(parseHex(c.hex)) })), [palette]);
  const list = useMemo(() => {
    const a = [...named];
    if (sortKey === "share") return a;
    const key = (c) => rgbToHsl(parseHex(c.hex));
    return a.sort((x, y) =>
      sortKey === "hue" ? key(x).h - key(y).h : sortKey === "light" ? key(y).l - key(x).l : key(y).s - key(x).s
    );
  }, [named, sortKey]);

  const info = useMemo(() => (selectedHex ? buildInfo(selectedHex) : null), [selectedHex]);
  const exported = useMemo(() => (saved.length ? exportText(saved, fmt) : ""), [saved, fmt]);
  const gradient = saved.length > 1 ? `linear-gradient(90deg, ${saved.join(", ")})` : "";

  const Dot = ({ hex }) => (
    <button
      className={`cp-dot ${selectedHex === hex ? "on" : ""}`}
      style={{ background: hex }}
      title={hex.toUpperCase()}
      aria-label={hex}
      onClick={() => choose(hex)}
    />
  );

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-palette-fill"></i>
          <div>
            <h3>Color Picker</h3>
          </div>
        </div>
        <small>Upload a file or pick color from the screen with AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-modal="true" aria-label="Color Picker">
          <ToolHeader icon="bi-palette-fill" onClose={() => setModel(false)} />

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

            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*"
              hidden
              onChange={(e) => {
                loadFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />

            {!media && (
              <>
                <div
                  className={`dropzone ${over ? "over" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => fileRef.current?.click()}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileRef.current?.click()}
                  onDragOver={(e) => (e.preventDefault(), setOver(true))}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(false);
                    loadFile(e.dataTransfer.files?.[0]);
                  }}
                >
                  <i className="bi bi-eyedropper"></i>
                  <b>Drop an image or video here</b>
                  <span>or click to browse · paste with Ctrl+V · up to {MAX_MB} MB · processed in your browser</span>
                </div>
                <div className="btn-row" style={{ marginTop: 14 }}>
                  <button className="ghost-btn" onClick={pickFromScreen}>
                    <i className="bi bi-eyedropper"></i>Pick from screen
                  </button>
                </div>
              </>
            )}

            {media && (
              <div className="workspace">
                <div className="panel">
                  <div className="panel-head">
                    <span className="file-name">
                      <i className={`bi ${media.kind === "video" ? "bi-camera-video" : "bi-image"}`}></i>
                      {media.name}
                    </span>
                    <div className="panel-actions">
                      <button className="link-btn" onClick={() => fileRef.current?.click()}>
                        Change
                      </button>
                      <button className="link-btn" onClick={clearAll}>
                        Remove
                      </button>
                    </div>
                  </div>
                  <div className="panel-body cp-compact">
                    {media.ok ? (
                      <div className="stage bg-checker cp-stage" ref={stageRef}>
                        {media.kind === "image" ? (
                          <img
                            ref={mediaRef}
                            className="cp-media"
                            src={media.url}
                            alt="Preview — click to pick a color"
                            draggable={false}
                            onError={() => setMedia((m) => m && { ...m, ok: false })}
                            onPointerMove={showLoupe}
                            onPointerDown={(e) => e.pointerType !== "mouse" && showLoupe(e)}
                            onPointerUp={onPick}
                            onPointerLeave={hideLoupe}
                            onPointerCancel={hideLoupe}
                          />
                        ) : (
                          <video
                            ref={mediaRef}
                            className="cp-media"
                            src={media.url}
                            muted
                            loop
                            playsInline
                            preload="auto"
                            onError={() => setMedia((m) => m && { ...m, ok: false })}
                            onLoadedMetadata={(e) => {
                              const duration = e.currentTarget.duration;
                              setVt((s) => ({ ...s, d: duration || 0 }));
                            }}
                            onTimeUpdate={(e) => {
                              const currentTime = e.currentTarget.currentTime;
                              setVt((s) => ({ ...s, t: currentTime }));
                            }}
                            onPlay={() => setVt((s) => ({ ...s, playing: true }))}
                            onPause={() => setVt((s) => ({ ...s, playing: false }))}
                            onPointerMove={showLoupe}
                            onPointerDown={(e) => e.pointerType !== "mouse" && showLoupe(e)}
                            onPointerUp={onPick}
                            onPointerLeave={hideLoupe}
                            onPointerCancel={hideLoupe}
                          />
                        )}
                        <div className="cp-loupe" ref={loupeRef}>
                          <canvas ref={dialRef} width={LS} height={LS} className="cp-dial" />
                          <span ref={labelRef} className="cp-loupe-label" />
                        </div>
                      </div>
                    ) : (
                      <div className="empty-state">
                        <i className="bi bi-eye-slash"></i>
                        <strong>Preview not supported in this browser</strong>
                        <span>Colors were extracted on the server. Convert to JPG, PNG or MP4 to pick from the preview.</span>
                      </div>
                    )}

                    {media.ok && media.kind === "video" && (
                      <div className="cp-controls">
                        <button className="translator-icon-btn" onClick={() => step(-1)} aria-label="Previous frame" title="Previous frame">
                          <i className="bi bi-skip-backward-fill"></i>
                        </button>
                        <button className="translator-icon-btn" onClick={togglePlay} aria-label={vt.playing ? "Pause" : "Play"}>
                          <i className={`bi ${vt.playing ? "bi-pause-fill" : "bi-play-fill"}`}></i>
                        </button>
                        <button className="translator-icon-btn" onClick={() => step(1)} aria-label="Next frame" title="Next frame">
                          <i className="bi bi-skip-forward-fill"></i>
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={vt.d || 0}
                          step={0.01}
                          value={vt.t}
                          aria-label="Seek"
                          onChange={(e) => {
                            const v = video();
                            if (v) (v.pause(), (v.currentTime = Number(e.target.value)));
                          }}
                        />
                        <span className="muted cp-time">
                          {fmtTime(vt.t)} / {fmtTime(vt.d)}
                        </span>
                      </div>
                    )}

                    {media.ok && (
                      <small className="muted">
                        <i className="bi bi-cursor me-1"></i>
                        Hover for the magnifier, click to pick any pixel
                        {media.kind === "video" ? " — pause on any frame first" : ""}.
                      </small>
                    )}

                    {media.ok && media.kind === "video" && (
                      <div className="btn-row">
                        <button className="ghost-btn" onClick={paletteFromFrame}>
                          <i className="bi bi-camera"></i>Palette of this frame
                        </button>
                        <button className="ghost-btn" onClick={paletteFromVideo} disabled={!fullHistRef.current}>
                          <i className="bi bi-film"></i>Palette of whole video
                        </button>
                      </div>
                    )}

                    {busy && (
                      <div className="progress-card" aria-live="polite">
                        <div className="progress-top">
                          <span className="spinner" />
                          <span className="progress-title">{busy}</span>
                          {media.kind === "video" && <b className="progress-pct">{progress}%</b>}
                        </div>
                        {media.kind === "video" && (
                          <div className="progress-bar">
                            <div className="progress-fill" style={{ width: `${progress}%` }} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <span>
                      <i className="bi bi-droplet-half"></i>Selected color
                    </span>
                    <div className="translator-actions">
                      {canEye && (
                        <button className="translator-icon-btn" onClick={pickFromScreen} title="Pick from screen" aria-label="Pick from screen">
                          <i className="bi bi-eyedropper"></i>
                        </button>
                      )}
                      <label className="translator-icon-btn cp-native" title="Open color wheel" aria-label="Open color wheel">
                        <i className="bi bi-palette2"></i>
                        <input type="color" value={selectedHex || "#000000"} onChange={(e) => setSelectedHex(e.target.value.toLowerCase())} />
                      </label>
                      <button
                        className={`translator-icon-btn ${selectedHex && saved.includes(selectedHex) ? "active" : ""}`}
                        onClick={() => selectedHex && toggleSaved(selectedHex)}
                        disabled={!selectedHex}
                        title="Save to my palette"
                        aria-label="Save to my palette"
                      >
                        <i className={`bi ${selectedHex && saved.includes(selectedHex) ? "bi-star-fill" : "bi-star"}`}></i>
                      </button>
                    </div>
                  </div>
                  <div className="panel-body cp-compact">
                    {!info ? (
                      <div className="empty-state">
                        <i className="bi bi-eyedropper"></i>
                        <strong>No color selected</strong>
                        <span>Click the preview or any extracted swatch.</span>
                      </div>
                    ) : (
                      <>
                        <div className="color-box cp-big" style={{ background: selectedHex, color: textOn(selectedHex) }}>
                          <b>{info.name}</b>
                          <small>{info.mood}</small>
                        </div>

                        <input
                          className="translator-select cp-hex"
                          aria-label="Hex value"
                          spellCheck={false}
                          value={draft ?? selectedHex}
                          onChange={(e) => {
                            setDraft(e.target.value);
                            const c = parseHex(e.target.value);
                            if (c) setSelectedHex(toHex(c));
                          }}
                          onBlur={() => setDraft(null)}
                        />

                        <div className="cp-rows">
                          {info.rows.map(([k, v]) => (
                            <button key={k} className="cp-row" onClick={() => copy(v, k)} title="Click to copy">
                              <span>{k}</span>
                              <code>{v}</code>
                              <i className={`bi ${copied === k ? "bi-check2" : "bi-copy"}`}></i>
                            </button>
                          ))}
                        </div>

                        <div>
                          <div className="field-label">Text contrast (WCAG)</div>
                          <div className="cp-contrast">
                            <span style={{ background: selectedHex, color: "#fff" }}>
                              Aa White <small>{info.cW.toFixed(2)}</small> <b className="cp-tag">{wcag(info.cW)}</b>
                            </span>
                            <span style={{ background: selectedHex, color: "#000" }}>
                              Aa Black <small>{info.cB.toFixed(2)}</small> <b className="cp-tag">{wcag(info.cB)}</b>
                            </span>
                          </div>
                        </div>

                        <div>
                          <div className="field-label">Tints and shades</div>
                          <div className="cp-strip">
                            {info.shades.map((h, i) => (
                              <Dot key={`${h}-${i}`} hex={h} />
                            ))}
                          </div>
                        </div>

                        {info.harmonies.map(([label, hexes]) => (
                          <div key={label}>
                            <div className="field-label">{label}</div>
                            <div className="cp-strip">
                              {hexes.map((h, i) => (
                                <Dot key={`${h}-${i}`} hex={h} />
                              ))}
                            </div>
                          </div>
                        ))}

                        <div>
                          <div className="field-label">Color-blind preview (approx.)</div>
                          <div className="cp-strip">
                            {info.sims.map(([label, h]) => (
                              <span key={label} className="cp-sim">
                                <span className="cp-dot" style={{ background: h }} title={`${label} ${h.toUpperCase()}`} />
                                <small className="muted">{label}</small>
                              </span>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            {palette.length > 0 && (
              <div className="panel" style={{ marginTop: 18 }}>
                <div className="panel-head">
                  <span>
                    <i className="bi bi-grid-3x3-gap"></i>Extracted colors ({palette.length})
                    <small className="muted"> · {source}</small>
                  </span>
                  <div className="panel-actions">
                    <button className="link-btn" onClick={addAll}>
                      Add all to my palette
                    </button>
                    <button className="link-btn" onClick={() => copy(palette.map((c) => c.hex).join(", "), "all")}>
                      {copied === "all" ? "Copied" : "Copy HEX"}
                    </button>
                  </div>
                </div>
                <div className="panel-body cp-compact">
                  <div className="cp-tools">
                    <label className="cp-range">
                      <span className="field-label">Colors: {count}</span>
                      <input
                        type="range"
                        min={3}
                        max={32}
                        value={count}
                        onChange={(e) => setCount(Number(e.target.value))}
                        disabled={!histRef.current}
                        aria-label="Number of colors"
                      />
                    </label>
                    <select className="translator-select" value={sortKey} onChange={(e) => setSortKey(e.target.value)} aria-label="Sort colors">
                      <option value="share">Sort: most used</option>
                      <option value="hue">Sort: hue</option>
                      <option value="light">Sort: lightness</option>
                      <option value="sat">Sort: saturation</option>
                    </select>
                  </div>
                  <div className="cp-grid">
                    {list.map((c) => (
                      <div key={c.hex} className={`cp-sw ${selectedHex === c.hex ? "on" : ""}`}>
                        <button className="cp-sw-main" onClick={() => choose(c.hex)} title={`${c.hex.toUpperCase()} · ${c.pct.toFixed(1)}%`}>
                          <span className="cp-sw-color" style={{ background: c.hex, color: textOn(c.hex) }}>
                            {c.pct.toFixed(1)}%
                          </span>
                          <b>{c.hex.toUpperCase()}</b>
                          <small className="muted">{c.name}</small>
                          <span className="cp-sw-bar">
                            <i style={{ width: `${Math.min(100, c.pct * 2.5)}%`, background: c.hex }} />
                          </span>
                        </button>
                        <button
                          className={`cp-sw-add ${saved.includes(c.hex) ? "on" : ""}`}
                          onClick={() => toggleSaved(c.hex)}
                          aria-label={saved.includes(c.hex) ? "Remove from my palette" : "Add to my palette"}
                          title={saved.includes(c.hex) ? "Remove from my palette" : "Add to my palette"}
                        >
                          <i className={`bi ${saved.includes(c.hex) ? "bi-check-lg" : "bi-plus-lg"}`}></i>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {saved.length > 0 && (
              <div className="panel" style={{ marginTop: 18 }}>
                <div className="panel-head">
                  <span>
                    <i className="bi bi-star-fill"></i>My palette ({saved.length}/32)
                  </span>
                  <button className="link-btn" onClick={() => setSaved([])}>
                    Clear
                  </button>
                </div>
                <div className="panel-body cp-compact">
                  <div className="chips">
                    {saved.map((h) => (
                      <span className="chip" key={h}>
                        <button className="cp-sq" style={{ background: h }} onClick={() => choose(h)} aria-label={`Select ${h}`} />
                        {h.toUpperCase()}
                        <button onClick={() => toggleSaved(h)} aria-label={`Remove ${h}`}>
                          <i className="bi bi-x"></i>
                        </button>
                      </span>
                    ))}
                  </div>
                  {gradient && (
                    <button className="cp-gradient" style={{ background: gradient }} onClick={() => copy(`background: ${gradient};`, "grad")} title="Click to copy CSS gradient">
                      <span>{copied === "grad" ? "Copied" : "Copy CSS gradient"}</span>
                    </button>
                  )}
                  <div className="cp-tools">
                    <select className="translator-select" value={fmt} onChange={(e) => setFmt(e.target.value)} aria-label="Export format">
                      {Object.entries(EXPORTS).map(([k, [label]]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <div className="btn-row">
                      <button className="ghost-btn" onClick={() => copy(exported, "export")}>
                        <i className={`bi ${copied === "export" ? "bi-check2" : "bi-copy"}`}></i>Copy
                      </button>
                      <button
                        className="ghost-btn"
                        onClick={() => saveBlob(new Blob([exported], { type: "text/plain;charset=utf-8" }), `palette.${EXPORTS[fmt][1]}`)}
                      >
                        <i className="bi bi-download"></i>File
                      </button>
                      <button className="ghost-btn" onClick={() => downloadPng(saved)}>
                        <i className="bi bi-image"></i>PNG
                      </button>
                    </div>
                  </div>
                  <textarea className="translator-textarea cp-code" readOnly value={exported} rows={Math.min(10, exported.split("\n").length + 1)} aria-label="Exported palette" />
                </div>
              </div>
            )}

            {history.length > 0 && (
              <div className="panel" style={{ marginTop: 18 }}>
                <div className="panel-head">
                  <span>
                    <i className="bi bi-clock-history"></i>Recent picks
                  </span>
                  <button className="link-btn" onClick={() => setHistory([])}>
                    Clear
                  </button>
                </div>
                <div className="panel-body cp-compact">
                  <div className="cp-strip">
                    {history.map((h) => (
                      <Dot key={h} hex={h} />
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}