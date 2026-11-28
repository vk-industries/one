import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";
import { PluginPreviewRenderer, detectFileType, setAssetBasePath } from "@lamberl-lee/file-preview";
import { createFullPreviewRegistry } from "@lamberl-lee/file-preview/full";
import "@lamberl-lee/file-preview/styles/index.css";

// Resource path for the viewer's optional assets (PDF.js worker, RTF.js) — same origin
setAssetBasePath("");

// Dev: VITE_API_URL=http://localhost:5000     Prod (served by the same Express server): leave empty
const API = API_URL;
const ENDPOINT = `${API}/api/document-formatter`;

const DEFAULT_INPUTS = "pdf,doc,docx,odt,rtf,txt,md,html,htm,xls,xlsx,ods,csv,ppt,pptx,odp,png,jpg,jpeg".split(",");
const STEPS = ["Add files", "Convert", "Save"];

const ICONS = {
  pdf: "bi-file-earmark-pdf", doc: "bi-file-earmark-word", docx: "bi-file-earmark-word",
  odt: "bi-file-earmark-text", rtf: "bi-file-earmark-richtext", txt: "bi-file-earmark-text",
  md: "bi-file-earmark-text", html: "bi-filetype-html", htm: "bi-filetype-html", epub: "bi-book",
  xls: "bi-file-earmark-excel", xlsx: "bi-file-earmark-excel", ods: "bi-file-earmark-spreadsheet",
  csv: "bi-filetype-csv", ppt: "bi-file-earmark-ppt", pptx: "bi-file-earmark-ppt",
  odp: "bi-file-earmark-slides", png: "bi-file-earmark-image", jpg: "bi-file-earmark-image",
  jpeg: "bi-file-earmark-image",
};
const iconFor = (ext) => ICONS[ext] || "bi-file-earmark";

const LIB_EXT = new Set(["docx", "xlsx", "pptx", "csv"]); // rendered in the browser by the viewer library
const SERVER_PDF_EXT = new Set(["doc", "odt", "rtf", "xls", "ods", "ppt", "odp"]); // shown through a server-made PDF

const extOf = (name = "") => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtBytes = (b = 0) =>
  b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

const sendCleanup = (id, action = "cleanup") =>
  fetch(`${ENDPOINT}/${id}/${action}`, { method: "POST", keepalive: true }).catch(() => {});

async function readError(res, fallback) {
  try {
    const j = await res.json();
    return j.error || fallback;
  } catch {
    return fallback;
  }
}

function viewKind(ext, isResult) {
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg"].includes(ext)) return "image";
  if (["html", "htm"].includes(ext)) return "html";
  if (["txt", "md"].includes(ext)) return "text";
  if (LIB_EXT.has(ext)) return "lib";
  if (isResult && SERVER_PDF_EXT.has(ext)) return "server-pdf";
  return null;
}

const anchorDownload = (url, name) => {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
};

async function streamToHandle(handle, url, knownSize, onPct) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error("The result is no longer on the server. Please convert again.");
  const total = Number(res.headers.get("Content-Length")) || knownSize || 0;
  const writable = await handle.createWritable();
  try {
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
      got += value.byteLength;
      if (total) onPct(Math.min(99, Math.round((got / total) * 100)));
    }
    await writable.close();
  } catch (e) {
    try {
      await writable.abort();
    } catch {
      /* ignore */
    }
    throw e;
  }
}

async function freeName(dir, name, used) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 0; n < 500; n++) {
    const cand = n === 0 ? name : `${base} (${n})${ext}`;
    if (used.has(cand.toLowerCase())) continue;
    try {
      await dir.getFileHandle(cand); // exists -> never overwrite the user's files
    } catch (e) {
      if (e?.name === "NotFoundError") {
        used.add(cand.toLowerCase());
        return cand;
      }
      throw e;
    }
  }
  throw new Error("Could not find a free file name");
}

// ---------------------------------------------------------------------------
// Viewer pieces
// ---------------------------------------------------------------------------
class ViewerBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err) {
    this.props.onError?.(err);
  }
  componentDidUpdate(prev) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Notice({ icon = "bi-eye-slash", title, text, busy }) {
  return (
    <div className="empty-state">
      {busy ? <span className="spinner" aria-hidden="true"></span> : <i className={`bi ${icon}`}></i>}
      <strong>{title}</strong>
      {text && <span>{text}</span>}
    </div>
  );
}

function Preview({ item, mode, fetchResult, registry }) {
  const isResult = mode === "result";
  const name = isResult ? item.result?.name : item.file?.name;
  const baseKind = viewKind(extOf(name), isResult);
  const [libFailed, setLibFailed] = useState(false);
  const kind = libFailed && isResult ? "server-pdf" : baseKind;
  const [data, setData] = useState({ state: "loading" });

  // stable descriptor: the viewer must not see a "new" file on every parent render
  const libInfo = useMemo(() => {
    if (kind !== "lib" || data.state !== "ready" || !data.file) return null;
    return {
      id: `${item.key}-${mode}-${item.jobId || "src"}`,
      name,
      size: data.file.size,
      type: data.file.type || "",
      fileType: detectFileType(name, data.file.type || ""),
      source: { kind: "file", file: data.file },
    };
  }, [kind, data.state, data.file, item.key, item.jobId, mode, name]);

  useEffect(() => {
    setLibFailed(false);
  }, [item.key, mode, item.jobId]);

  useEffect(() => {
    let off = false;
    let revoke = null;
    if (!kind || (!isResult && !item.file)) {
      setData({ state: "none" });
      return undefined;
    }
    setData({ state: "loading" });

    if (!isResult) {
      const f = item.file;
      if (kind === "pdf" || kind === "image") {
        const url = URL.createObjectURL(f);
        revoke = url;
        setData({ state: "ready", url, file: f });
      } else if (kind === "html" || kind === "text") {
        f.text().then((t) => !off && setData({ state: "ready", text: t, file: f })).catch((e) => !off && setData({ state: "error", error: e.message }));
      } else {
        setData({ state: "ready", file: f });
      }
      return () => {
        off = true;
        if (revoke) URL.revokeObjectURL(revoke);
      };
    }

    fetchResult(item, kind === "server-pdf" ? "pdf" : "preview")
      .then(async (v) => {
        if (off) return;
        if (kind === "html" || kind === "text") setData({ state: "ready", text: await v.file.text(), file: v.file });
        else setData({ state: "ready", url: v.url, file: v.file });
      })
      .catch((e) => !off && setData({ state: "error", error: e.message }));
    return () => {
      off = true;
    };
  }, [kind, isResult, item.key, item.jobId, item.file, fetchResult]);

  if (data.state === "loading") return <Notice busy title={isResult ? "Preparing preview…" : "Loading…"} />;
  if (data.state === "error") return <Notice icon="bi-exclamation-triangle" title="Preview unavailable" text={data.error} />;
  if (data.state === "none" || !kind)
    return (
      <Notice
        icon={iconFor(extOf(name))}
        title={isResult ? "No preview for this format" : "Preview appears after converting"}
        text={isResult ? "Use the Text tab, or save the file and open it." : `.${extOf(name) || "file"} files are shown once converted.`}
      />
    );

  if (kind === "pdf" || kind === "server-pdf")
    return (
      <div className="stage">
        <iframe className="doc-frame" title={name} src={data.url} />
      </div>
    );
  if (kind === "image")
    return (
      <div className="stage">
        <img className="doc-img" src={data.url} alt={name} />
      </div>
    );
  if (kind === "html")
    return (
      <div className="stage">
        <iframe className="doc-frame" title={name} sandbox="" srcDoc={data.text} />
      </div>
    );
  if (kind === "text") return <pre className="doc-text">{data.text}</pre>;

  // kind === "lib": docx / xlsx / pptx / csv through the viewer library
  if (!libInfo) return <Notice busy title="Loading…" />;
  const fail = isResult ? null : <Notice icon="bi-eye-slash" title="Preview not available" text="Convert the file to see it here." />;
  return (
    <div className="stage">
      <div className="doc-viewer">
        <ViewerBoundary resetKey={libInfo.id} fallback={fail} onError={() => setLibFailed(true)}>
          <PluginPreviewRenderer file={libInfo} registry={registry} />
        </ViewerBoundary>
      </div>
    </div>
  );
}

function TextPane({ item, caps }) {
  const [st, setSt] = useState({ loading: true, data: null, error: null });
  const [lang, setLang] = useState(caps?.ocrDefault || "eng");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    let off = false;
    setSt({ loading: true, data: null, error: null });
    fetch(`${ENDPOINT}/${item.jobId}/text`)
      .then(async (r) => {
        if (!r.ok) throw new Error(await readError(r, "Could not read the text of this file."));
        return r.json();
      })
      .then((d) => !off && setSt({ loading: false, data: d, error: null }))
      .catch((e) => !off && setSt({ loading: false, data: null, error: e.message }));
    return () => {
      off = true;
    };
  }, [item.jobId]);

  const runOcr = async () => {
    setOcrBusy(true);
    try {
      const r = await fetch(`${ENDPOINT}/${item.jobId}/text?ocr=1&lang=${encodeURIComponent(lang)}`);
      if (!r.ok) throw new Error(await readError(r, "OCR failed"));
      setSt({ loading: false, data: await r.json(), error: null });
    } catch (e) {
      setSt((s) => ({ ...s, error: e.message }));
    } finally {
      setOcrBusy(false);
    }
  };

  const flash = (m) => {
    setNote(m);
    setTimeout(() => setNote(""), 1800);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(st.data.text);
      flash("Copied");
    } catch {
      flash("Copy blocked by the browser");
    }
  };
  const saveTxt = async () => {
    const name = `${(item.result?.name || "document").replace(/\.[^.]+$/, "")}.txt`;
    const blob = new Blob([st.data.text], { type: "text/plain;charset=utf-8" });
    if ("showSaveFilePicker" in window) {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: "Text file", accept: { "text/plain": [".txt"] } }] });
        const w = await h.createWritable();
        await w.write(blob);
        await w.close();
        return flash(`Saved ${h.name}`);
      } catch (e) {
        if (e?.name === "AbortError") return undefined;
      }
    }
    const url = URL.createObjectURL(blob);
    anchorDownload(url, name);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return flash("Download started");
  };

  if (st.loading) return <Notice busy title="Reading text…" />;
  if (st.error && !st.data) return <Notice icon="bi-exclamation-triangle" title="Text view unavailable" text={st.error} />;
  const d = st.data;
  const hasText = d.text.trim().length > 0;

  return (
    <div className="download">
      {st.error && (
        <div className="alert-error" role="alert">
          <i className="bi bi-exclamation-triangle-fill"></i>
          <span>{st.error}</span>
        </div>
      )}
      <div className="chips">
        <span className="chip">{d.words.toLocaleString()} words</span>
        <span className="chip">{d.chars.toLocaleString()} characters</span>
        <span className="chip">{d.method}</span>
        {d.truncated && <span className="chip">Showing the first part only</span>}
      </div>
      {hasText ? (
        <pre className="doc-text">{d.text}</pre>
      ) : (
        <Notice
          icon="bi-card-text"
          title="No selectable text found"
          text={d.needsOcr ? "This looks like a scan or an image. Run OCR to read the text." : "This file has no readable text."}
        />
      )}
      <div className="btn-row">
        {hasText && (
          <>
            <button className="ghost-btn" onClick={copy}>
              <i className="bi bi-clipboard"></i> Copy text
            </button>
            <button className="ghost-btn" onClick={saveTxt}>
              <i className="bi bi-file-earmark-arrow-down"></i> Save as .txt
            </button>
          </>
        )}
        {d.ocrAvailable && (item.result?.ext === "pdf" || item.result?.ext === "png" || item.result?.ext === "jpg") && (
          <>
            {caps?.ocrLangs?.length > 1 && (
              <select className="translator-select" value={lang} onChange={(e) => setLang(e.target.value)} disabled={ocrBusy} aria-label="OCR language" style={{ flex: "0 1 160px" }}>
                {caps.ocrLangs.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            )}
            <button className="ghost-btn" onClick={runOcr} disabled={ocrBusy}>
              <i className="bi bi-upc-scan"></i> {ocrBusy ? "Reading…" : d.method === "ocr" ? "Run OCR again" : "Run OCR"}
            </button>
          </>
        )}
        {note && <span className="saved-note">{note}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function DocumentFormatter({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [fmt, setFmt] = useState(null); // server rules: formats, matrix, limits, capabilities
  const [fmtError, setFmtError] = useState(null);
  const [items, setItems] = useState([]);
  const [selKey, setSelKey] = useState(null);
  const [tab, setTab] = useState("source");
  const [target, setTarget] = useState("pdf");
  const [batch, setBatch] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState(null);
  const [save, setSave] = useState({ phase: "idle", pct: 0, label: "", browser: false });
  const [merging, setMerging] = useState(false);

  const inputRef = useRef(null);
  const itemsRef = useRef([]);
  const xhrs = useRef(new Map());
  const blobs = useRef(new Map());
  const cancelAll = useRef(false);
  const fails = useRef(new Map());
  itemsRef.current = items;

  const registry = useMemo(() => createFullPreviewRegistry(), []);
  const canPick = typeof window !== "undefined" && "showSaveFilePicker" in window;
  const canDir = typeof window !== "undefined" && "showDirectoryPicker" in window;

  const patch = useCallback((key, p) => setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...p } : i))), []);

  const BUSY = ["uploading", "queued", "processing"];
  const busy = items.some((i) => BUSY.includes(i.status));
  const sel = items.find((i) => i.key === selKey) || null;
  const effTab = sel && sel.status === "done" ? tab : "source";
  const matrix = fmt?.matrix || {};
  const maxMb = fmt?.limits?.maxMb || 100;
  const maxFiles = fmt?.limits?.maxFiles || 10;
  const caps = fmt?.capabilities || {};
  const compatible = (it) => !!matrix[it.ext]?.includes(target);

  // ---------- rules from the server ----------
  const loadRules = useCallback(() => {
    setFmtError(null);
    fetch(`${ENDPOINT}/formats`, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error("bad response");
        return r.json();
      })
      .then(setFmt)
      .catch(() => setFmtError("Cannot reach the server. Make sure it is running, then retry."));
  }, []);
  useEffect(() => {
    if (model && !fmt) loadRules();
  }, [model, fmt, loadRules]);

  // targets that at least one selected file can become
  const union = useMemo(() => {
    const s = new Set();
    items.forEach((i) => (matrix[i.ext] || []).forEach((t) => s.add(t)));
    return s;
  }, [items, matrix]);

  useEffect(() => {
    if (!fmt || !union.size || union.has(target)) return;
    const first = fmt.formats.find((f) => union.has(f.ext));
    if (first) setTarget(first.ext);
  }, [union, target, fmt]);

  // show the result as soon as the selected file finishes
  useEffect(() => {
    if (sel?.status === "done") setTab("result");
  }, [sel?.key, sel?.status, sel?.result?.ext]);

  // ---------- lifecycle guards ----------
  useEffect(() => {
    if (!busy) return undefined;
    const h = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [busy]);

  useEffect(() => {
    const onHide = () => itemsRef.current.forEach((i) => i.jobId && navigator.sendBeacon?.(`${ENDPOINT}/${i.jobId}/cleanup`));
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      xhrs.current.forEach((x) => x.abort());
      itemsRef.current.forEach((i) => i.jobId && sendCleanup(i.jobId));
      blobs.current.forEach((p) => p.then((v) => URL.revokeObjectURL(v.url)).catch(() => {}));
    };
  }, []);

  useEffect(() => {
    if (!model) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !busy) setModel(false);
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [model, busy]);

  // ---------- polling (one loop for every running file) ----------
  const pollKey = items.filter((i) => i.jobId && (i.status === "queued" || i.status === "processing")).map((i) => i.key).join(",");
  useEffect(() => {
    if (!pollKey) return undefined;
    let stop = false;
    let timer;
    const tick = async () => {
      const live = itemsRef.current.filter((i) => i.jobId && (i.status === "queued" || i.status === "processing"));
      await Promise.all(
        live.map(async (it) => {
          try {
            const r = await fetch(`${ENDPOINT}/${it.jobId}`, { cache: "no-store" });
            if (stop) return;
            if (r.status === 404) return patch(it.key, { status: "error", error: "This job expired. Please convert again.", jobId: null });
            if (!r.ok) throw new Error("status");
            fails.current.delete(it.key);
            const j = await r.json();
            if (stop) return;
            if (j.status === "done")
              patch(it.key, { status: "done", progress: 100, message: "Ready", result: { name: j.outputName, ext: j.ext, sizeBytes: j.sizeBytes } });
            else if (j.status === "error") patch(it.key, { status: "error", error: j.message || "Conversion failed", jobId: null });
            else patch(it.key, { status: j.status === "processing" ? "processing" : "queued", progress: j.progress, message: j.message, queuePosition: j.queuePosition });
          } catch {
            const n = (fails.current.get(it.key) || 0) + 1;
            fails.current.set(it.key, n);
            if (n >= 4 && !stop) patch(it.key, { status: "error", error: "Lost connection to the server." });
          }
        })
      );
      if (!stop) timer = setTimeout(tick, 900);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pollKey, patch]);

  // ---------- adding files ----------
  const accepted = fmt?.inputFormats || DEFAULT_INPUTS;
  const addFiles = (fileList) => {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    setError(null);
    const skipped = [];
    const fresh = [];
    const have = new Set(itemsRef.current.map((i) => i.sig));
    let room = maxFiles - itemsRef.current.length;
    for (const f of incoming) {
      const ext = extOf(f.name);
      const sig = `${f.name}|${f.size}|${f.lastModified}`;
      if (!accepted.includes(ext)) skipped.push(`${f.name} (unsupported type)`);
      else if (f.size === 0) skipped.push(`${f.name} (empty)`);
      else if (f.size > maxMb * 1024 * 1024) skipped.push(`${f.name} (over ${maxMb} MB)`);
      else if (have.has(sig)) continue;
      else if (room <= 0) skipped.push(`${f.name} (limit is ${maxFiles} files)`);
      else {
        room -= 1;
        have.add(sig);
        fresh.push({ key: uid(), sig, file: f, name: f.name, size: f.size, ext, status: "ready", progress: 0, uploadPct: 0, message: "", error: null, jobId: null, result: null, queuePosition: 0 });
      }
    }
    if (skipped.length) setError(`Skipped: ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? ` and ${skipped.length - 3} more` : ""}`);
    if (fresh.length) {
      setItems((prev) => [...prev, ...fresh]);
      if (!selKey) {
        setSelKey(fresh[0].key);
        setTab("source");
      }
      setSave({ phase: "idle", pct: 0, label: "", browser: false });
    }
  };

  const onPick = (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  };
  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    addFiles(e.dataTransfer.files);
  };

  // ---------- converting ----------
  const uploadItem = (it, fmtTarget) =>
    new Promise((resolve) => {
      if (it.jobId) {
        sendCleanup(it.jobId); // converting again: drop the previous result
        dropBlobs(it.jobId);
      }
      patch(it.key, { status: "uploading", uploadPct: 0, progress: 0, message: "Uploading", error: null, jobId: null, result: null });
      const fd = new FormData();
      fd.append("file", it.file);
      fd.append("targetFormat", fmtTarget);
      const xhr = new XMLHttpRequest();
      xhrs.current.set(it.key, xhr);
      xhr.open("POST", `${ENDPOINT}/convert`);
      xhr.upload.onprogress = (e) => e.lengthComputable && patch(it.key, { uploadPct: Math.round((e.loaded / e.total) * 100) });
      xhr.onload = () => {
        xhrs.current.delete(it.key);
        let body = {};
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* non-JSON */
        }
        if (xhr.status === 202 && body.jobId) patch(it.key, { status: "queued", jobId: body.jobId, progress: 4, message: "Queued" });
        else patch(it.key, { status: "error", error: body.error || `Upload failed (${xhr.status})` });
        resolve();
      };
      xhr.onerror = () => {
        xhrs.current.delete(it.key);
        patch(it.key, { status: "error", error: "Cannot reach the server. Make sure it is running." });
        resolve();
      };
      xhr.onabort = () => {
        xhrs.current.delete(it.key);
        patch(it.key, { status: "ready", uploadPct: 0, progress: 0, message: "" });
        resolve();
      };
      xhr.send(fd);
    });

  const pending = items.filter((i) => !i.virtual && compatible(i) && (i.status === "ready" || i.status === "error" || (i.status === "done" && i.result?.ext !== target)));

  const convertAll = async () => {
    if (!pending.length) return setError(items.length ? `None of the selected files can be converted to .${target}.` : "Add a file first.");
    setError(null);
    cancelAll.current = false;
    setBatch(pending.map((i) => i.key));
    setSave({ phase: "idle", pct: 0, label: "", browser: false });
    for (const it of pending) {
      if (cancelAll.current) break;
      // eslint-disable-next-line no-await-in-loop
      await uploadItem(it, target);
    }
  };

  const cancelItem = (it) => {
    xhrs.current.get(it.key)?.abort();
    if (it.jobId) sendCleanup(it.jobId, "cancel");
    patch(it.key, { status: "ready", jobId: null, progress: 0, uploadPct: 0, message: "", result: null });
  };
  const cancelEverything = () => {
    cancelAll.current = true;
    itemsRef.current.filter((i) => BUSY.includes(i.status)).forEach(cancelItem);
  };

  const dropBlobs = (jobId) => {
    for (const [k, p] of blobs.current) {
      if (k.startsWith(`${jobId}:`)) {
        p.then((v) => URL.revokeObjectURL(v.url)).catch(() => {});
        blobs.current.delete(k);
      }
    }
  };
  const removeItem = (it) => {
    xhrs.current.get(it.key)?.abort();
    if (it.jobId) {
      sendCleanup(it.jobId);
      dropBlobs(it.jobId);
    }
    const rest = itemsRef.current.filter((i) => i.key !== it.key);
    setItems(rest);
    if (selKey === it.key) {
      setSelKey(rest[0]?.key || null);
      setTab("source");
    }
  };
  const resetAll = () => {
    cancelAll.current = true;
    itemsRef.current.forEach((i) => {
      xhrs.current.get(i.key)?.abort();
      if (i.jobId) {
        sendCleanup(i.jobId);
        dropBlobs(i.jobId);
      }
    });
    setItems([]);
    setSelKey(null);
    setBatch([]);
    setError(null);
    setTab("source");
    setSave({ phase: "idle", pct: 0, label: "", browser: false });
  };

  // ---------- viewer data (cached blobs of finished results) ----------
  const fetchResult = useCallback((it, path) => {
    const k = `${it.jobId}:${path}`;
    if (!blobs.current.has(k)) {
      const p = fetch(`${ENDPOINT}/${it.jobId}/${path}`).then(async (r) => {
        if (!r.ok) throw new Error(await readError(r, "Could not load the preview."));
        const b = await r.blob();
        return { file: new File([b], it.result?.name || "result", { type: b.type }), url: URL.createObjectURL(b) };
      });
      p.catch(() => blobs.current.delete(k));
      blobs.current.set(k, p);
    }
    return blobs.current.get(k);
  }, []);

  // ---------- saving to the user's own folders ----------
  const saveOne = async (it) => {
    if (!it.result || save.phase === "saving") return;
    setError(null);
    const url = `${ENDPOINT}/${it.jobId}/download`;
    const name = it.result.name;
    if (!canPick) {
      anchorDownload(url, name);
      return setSave({ phase: "saved", pct: 100, label: name, browser: true });
    }
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: `${it.result.ext.toUpperCase()} file`, accept: { "application/octet-stream": [`.${it.result.ext}`] } }],
      });
    } catch (e) {
      if (e?.name === "AbortError") return undefined;
      anchorDownload(url, name); // picker blocked in this context
      return setSave({ phase: "saved", pct: 100, label: name, browser: true });
    }
    setSave({ phase: "saving", pct: 0, label: handle.name, browser: false });
    try {
      await streamToHandle(handle, url, it.result.sizeBytes, (pct) => setSave((s) => ({ ...s, pct })));
      return setSave({ phase: "saved", pct: 100, label: handle.name, browser: false });
    } catch (e) {
      setSave({ phase: "idle", pct: 0, label: "", browser: false });
      return setError(e.message || "Saving failed");
    }
  };

  const saveAll = async () => {
    const list = itemsRef.current.filter((i) => i.status === "done" && i.result);
    if (!list.length || save.phase === "saving") return;
    setError(null);
    if (!canDir) {
      for (const it of list) {
        anchorDownload(`${ENDPOINT}/${it.jobId}/download`, it.result.name);
        // eslint-disable-next-line no-await-in-loop
        await sleep(450);
      }
      return setSave({ phase: "saved", pct: 100, label: `${list.length} files`, browser: true });
    }
    let dir;
    try {
      dir = await window.showDirectoryPicker({ mode: "readwrite" });
    } catch (e) {
      if (e?.name !== "AbortError") setError("Could not open that folder.");
      return undefined;
    }
    setSave({ phase: "saving", pct: 0, label: `0 of ${list.length}`, browser: false });
    const used = new Set();
    try {
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        // eslint-disable-next-line no-await-in-loop
        const nm = await freeName(dir, it.result.name, used);
        // eslint-disable-next-line no-await-in-loop
        const fh = await dir.getFileHandle(nm, { create: true });
        // eslint-disable-next-line no-await-in-loop
        await streamToHandle(fh, `${ENDPOINT}/${it.jobId}/download`, it.result.sizeBytes, (p) =>
          setSave({ phase: "saving", pct: Math.round(((i + p / 100) / list.length) * 100), label: `${i + 1} of ${list.length} · ${nm}`, browser: false })
        );
      }
      return setSave({ phase: "saved", pct: 100, label: `${list.length} file${list.length > 1 ? "s" : ""} saved to “${dir.name}”`, browser: false });
    } catch (e) {
      setSave({ phase: "idle", pct: 0, label: "", browser: false });
      return setError(e.message || "Saving failed");
    }
  };

  // ---------- merge finished PDFs ----------
  const mergeable = items.filter((i) => i.status === "done" && i.result?.ext === "pdf" && i.jobId);
  const merge = async () => {
    if (mergeable.length < 2 || merging) return;
    setMerging(true);
    setError(null);
    try {
      const r = await fetch(`${ENDPOINT}/merge`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobIds: mergeable.map((i) => i.jobId) }) });
      if (!r.ok) throw new Error(await readError(r, "Merge failed"));
      const j = await r.json();
      const key = uid();
      setItems((prev) => [
        ...prev,
        { key, sig: key, file: null, virtual: true, name: j.outputName, size: j.sizeBytes, ext: "pdf", status: "done", progress: 100, uploadPct: 0, message: "Ready", error: null, jobId: j.jobId, queuePosition: 0, result: { name: j.outputName, ext: "pdf", sizeBytes: j.sizeBytes } },
      ]);
      setSelKey(key);
      setTab("result");
    } catch (e) {
      setError(e.message);
    } finally {
      setMerging(false);
    }
  };

  // ---------- derived UI ----------
  const doneCount = items.filter((i) => i.status === "done").length;
  const step = busy ? 1 : doneCount ? 2 : 0;
  const batchItems = items.filter((i) => batch.includes(i.key));
  const overall = batchItems.length
    ? Math.round(
        batchItems.reduce((sum, i) => sum + (i.status === "done" ? 100 : i.status === "uploading" ? i.uploadPct * 0.2 : i.status === "queued" || i.status === "processing" ? 20 + i.progress * 0.8 : 0), 0) / batchItems.length
      )
    : 0;
  const targetMeta = fmt?.formats.find((f) => f.ext === target);
  const noteText = [targetMeta?.note, items.some((i) => i.ext === "pdf") ? fmt?.pdfNotes?.[target] : null].filter(Boolean).join(" · ");

  const rowStatus = (it) => {
    if (it.status === "uploading") return `Uploading ${it.uploadPct}%`;
    if (it.status === "queued") return it.message || "Queued";
    if (it.status === "processing") return `Converting ${it.progress}%`;
    if (it.status === "done") return `${it.result.name} · ${fmtBytes(it.result.sizeBytes)}`;
    if (it.status === "error") return it.error || "Failed";
    if (!compatible(it)) return `Cannot convert to .${target}`;
    return `${fmtBytes(it.size)} · ready`;
  };

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-file-earmark-pdf-fill"></i>
          <div>
            <h3>Document Formatter</h3>
          </div>
        </div>
        <small>Convert documents between any format with AI.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-label="Document Formatter" aria-modal="true">
          <ToolHeader icon="bi-file-earmark-pdf-fill" onClose={() => setModel(false)} busy={busy} />

          <div className="model-body">
            <ol className="stepper" aria-label="Progress">
              {STEPS.map((label, i) => (
                <li key={label} className={`step ${i < step ? "done" : i === step ? "active" : ""}`}>
                  <span className="step-dot">{i < step ? <i className="bi bi-check-lg"></i> : i + 1}</span>
                  <span className="step-label">{label}</span>
                </li>
              ))}
            </ol>

            {fmtError && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>{fmtError}</span>
                <button className="link-btn" onClick={loadRules}>
                  Retry
                </button>
              </div>
            )}
            {caps.engine === "none" && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>The server has no document converter installed (LibreOffice). PDF text and image export still work.</span>
              </div>
            )}
            {error && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>{error}</span>
                <button className="alert-close" onClick={() => setError(null)} aria-label="Dismiss">
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            )}

            <input ref={inputRef} type="file" hidden multiple accept={accepted.map((e) => `.${e}`).join(",")} onChange={onPick} />

            <div className="workspace">
              {/* ---------------- FILES + OPTIONS ---------------- */}
              <div className="panel">
                <div className="panel-head">
                  <span>
                    <i className="bi bi-files"></i> Your documents
                  </span>
                  {items.length > 0 && (
                    <div className="panel-actions">
                      <button className="link-btn" onClick={resetAll} disabled={busy}>
                        Clear all
                      </button>
                    </div>
                  )}
                </div>

                <div className="panel-body">
                  <div
                    className={`dropzone ${items.length ? "compact" : ""} ${dragOver ? "over" : ""}`}
                    onClick={() => inputRef.current?.click()}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), inputRef.current?.click())}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    role="button"
                    tabIndex={0}
                  >
                    <i className="bi bi-cloud-arrow-up"></i>
                    <strong>{items.length ? "Add more documents" : "Drop documents here or click to browse"}</strong>
                    <span>
                      PDF, Word, Excel, PowerPoint, OpenDocument, RTF, CSV, TXT, HTML, images · up to {maxMb} MB each · {maxFiles} files at a time
                    </span>
                  </div>

                  {items.length > 0 && (
                    <ul className="doc-files">
                      {items.map((it) => (
                        <li key={it.key} className={`doc-file ${it.key === selKey ? "sel" : ""} ${it.status === "error" ? "bad" : ""}`}>
                          <button className="doc-file-main" onClick={() => setSelKey(it.key)} title={it.name}>
                            <i className={`bi ${iconFor(it.ext)} doc-file-ico`}></i>
                            <span className="doc-file-text">
                              <b className="doc-file-name">{it.name}</b>
                              <small className="doc-file-meta">{rowStatus(it)}</small>
                            </span>
                          </button>
                          <div className="doc-file-actions">
                            {BUSY.includes(it.status) ? (
                              <button className="translator-icon-btn" onClick={() => cancelItem(it)} title="Cancel" aria-label={`Cancel ${it.name}`}>
                                <i className="bi bi-x-circle"></i>
                              </button>
                            ) : (
                              <>
                                {it.status === "done" && (
                                  <button className="translator-icon-btn" onClick={() => saveOne(it)} title="Save to a folder" aria-label={`Save ${it.result.name}`}>
                                    <i className={`bi ${canPick ? "bi-folder-check" : "bi-download"}`}></i>
                                  </button>
                                )}
                                <button className="translator-icon-btn" onClick={() => removeItem(it)} title="Remove" aria-label={`Remove ${it.name}`}>
                                  <i className="bi bi-trash"></i>
                                </button>
                              </>
                            )}
                          </div>
                          {BUSY.includes(it.status) && (
                            <div className="progress-bar" role="progressbar" aria-valuenow={it.status === "uploading" ? it.uploadPct : it.progress} aria-valuemin={0} aria-valuemax={100}>
                              <div className="progress-fill" style={{ width: `${it.status === "uploading" ? it.uploadPct : it.progress}%` }} />
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {fmt && (
                    <>
                      <div className="field-label">Convert to</div>
                      <div className="chips" role="radiogroup" aria-label="Output format">
                        {fmt.formats.map((f) => {
                          const enabled = !items.length || union.has(f.ext);
                          return (
                            <button
                              key={f.ext}
                              role="radio"
                              aria-checked={target === f.ext}
                              className={`chip ${target === f.ext ? "on" : ""}`}
                              disabled={!enabled || busy}
                              onClick={() => setTarget(f.ext)}
                              title={f.note || f.label}
                            >
                              <i className={`bi ${f.icon}`}></i>
                              {f.label}
                            </button>
                          );
                        })}
                      </div>
                      {noteText && <small className="muted">{noteText}</small>}
                    </>
                  )}

                  {busy ? (
                    <div className="progress-card">
                      <div className="progress-top">
                        <span className="spinner" aria-hidden="true"></span>
                        <span className="progress-title">
                          Converting {batchItems.filter((i) => i.status === "done").length} of {batchItems.length}…
                        </span>
                        <strong className="progress-pct">{overall}%</strong>
                      </div>
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${overall}%` }} />
                      </div>
                      <button className="ghost-btn" onClick={cancelEverything}>
                        <i className="bi bi-x-circle"></i> Cancel all
                      </button>
                    </div>
                  ) : (
                    <button className="primary-btn wide" onClick={convertAll} disabled={!fmt || !items.length || !pending.length}>
                      <i className="bi bi-arrow-left-right"></i>
                      {pending.length > 1 ? `Convert ${pending.length} documents` : "Convert document"}
                    </button>
                  )}

                  {doneCount > 0 && !busy && (
                    <div className="btn-row">
                      <button className="primary-btn" onClick={saveAll} disabled={save.phase === "saving"}>
                        <i className={`bi ${canDir || canPick ? "bi-folder-check" : "bi-download"}`}></i>
                        {doneCount > 1 ? (canDir ? "Save all to folder…" : "Download all") : canPick ? "Save to folder…" : "Download"}
                      </button>
                      {caps.merge && mergeable.length > 1 && (
                        <button className="ghost-btn" onClick={merge} disabled={merging}>
                          <i className="bi bi-collection"></i> {merging ? "Merging…" : `Merge ${mergeable.length} PDFs`}
                        </button>
                      )}
                    </div>
                  )}

                  {save.phase === "saving" && (
                    <div className="progress-card">
                      <div className="progress-top">
                        <span className="spinner" aria-hidden="true"></span>
                        <span className="progress-title">Saving {save.label}</span>
                        <strong className="progress-pct">{save.pct}%</strong>
                      </div>
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${save.pct}%` }} />
                      </div>
                    </div>
                  )}
                  {save.phase === "saved" && (
                    <p className="saved-note">
                      <i className="bi bi-check-circle-fill"></i>
                      {save.browser ? " Download started — check your browser's downloads." : ` Saved: ${save.label}`}
                    </p>
                  )}

                  <small className="muted">
                    Free and private: no sign-up, nothing is stored permanently. Files are deleted from the server about {fmt?.limits?.ttlMin || 15} minutes after conversion.
                  </small>
                </div>
              </div>

              {/* ---------------- VIEWER ---------------- */}
              <div className="panel">
                <div className="panel-head">
                  <span>
                    <i className="bi bi-eye"></i> {sel ? sel.name : "Document viewer"}
                  </span>
                  {sel?.status === "done" && (
                    <span className="done-badge">
                      <i className="bi bi-check-circle-fill"></i> Ready
                    </span>
                  )}
                </div>

                <div className="panel-body">
                  {!sel ? (
                    <Notice icon="bi-file-earmark-richtext" title="Preview and read your documents here" text="Add a file to see it, convert it, then switch between the document and its text." />
                  ) : (
                    <>
                      <div className="bg-switch" role="tablist" aria-label="Viewer">
                        <button role="tab" aria-selected={effTab === "source"} className={effTab === "source" ? "on" : ""} onClick={() => setTab("source")} disabled={sel.virtual}>
                          Original
                        </button>
                        <button role="tab" aria-selected={effTab === "result"} className={effTab === "result" ? "on" : ""} onClick={() => setTab("result")} disabled={sel.status !== "done"}>
                          Converted
                        </button>
                        <button role="tab" aria-selected={effTab === "text"} className={effTab === "text" ? "on" : ""} onClick={() => setTab("text")} disabled={sel.status !== "done"}>
                          Text
                        </button>
                      </div>

                      {effTab === "text" ? (
                        <TextPane key={sel.jobId} item={sel} caps={caps} />
                      ) : (
                        <Preview key={`${sel.key}-${effTab}-${sel.jobId || ""}`} item={sel} mode={effTab === "result" ? "result" : "source"} fetchResult={fetchResult} registry={registry} />
                      )}

                      <div className="chips">
                        {effTab === "source" ? (
                          <>
                            <span className="chip">
                              <i className={`bi ${iconFor(sel.ext)}`}></i> .{sel.ext}
                            </span>
                            <span className="chip">{fmtBytes(sel.size)}</span>
                          </>
                        ) : (
                          sel.result && (
                            <>
                              <span className="chip">
                                <i className={`bi ${iconFor(sel.result.ext)}`}></i> {sel.result.name}
                              </span>
                              <span className="chip">{fmtBytes(sel.result.sizeBytes)}</span>
                            </>
                          )
                        )}
                      </div>

                      {sel.status === "done" && (
                        <div className="btn-row">
                          <button className="primary-btn" onClick={() => saveOne(sel)} disabled={save.phase === "saving"}>
                            <i className={`bi ${canPick ? "bi-folder-check" : "bi-download"}`}></i>
                            {canPick ? "Save to folder…" : "Download"}
                          </button>
                        </div>
                      )}
                      {sel.status === "error" && <small className="muted">{sel.error}</small>}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}