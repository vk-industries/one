import { API_URL } from "../config/env";
import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import "../Styles/Model.css";
import { ToolHeader } from "./kit";

// Dev: VITE_API_URL=http://localhost:5000     Prod (served by the same Express server): leave empty
const API = API_URL;
const ENDPOINT = `${API}/api/zip-converter`;

const STEPS = { create: ["Add files", "Create", "Save"], open: ["Choose archive", "Read", "Browse & save"] };
const SHOW_ROWS = 400;

const IMG = new Set("png jpg jpeg gif webp avif bmp ico svg".split(" "));
const VID = new Set("mp4 m4v webm ogv mov".split(" "));
const AUD = new Set("mp3 wav ogg oga m4a aac flac opus".split(" "));
const TXT = new Set(
  ("txt md markdown json jsonc csv tsv log xml html htm css scss less js mjs cjs ts tsx jsx vue svelte py rb php java kt c h cpp hpp cs go rs swift sh bash zsh bat cmd ps1 " +
    "yml yaml toml ini cfg conf env properties sql graphql srt vtt tex bib rst gitignore dockerfile makefile gradle lock ipynb").split(" ")
);
const ARCH = new Set("zip tar gz tgz 7z rar xz bz2 iso cab wim jar apk".split(" "));
const ICONS = {
  img: "bi-file-earmark-image", vid: "bi-file-earmark-play", aud: "bi-file-earmark-music", pdf: "bi-file-earmark-pdf",
  txt: "bi-file-earmark-code", arc: "bi-file-earmark-zip", doc: "bi-file-earmark-word", xls: "bi-file-earmark-excel",
  ppt: "bi-file-earmark-ppt", file: "bi-file-earmark",
};

const extOf = (n = "") => (n.includes(".") ? n.split(".").pop().toLowerCase() : n.toLowerCase());
const baseOf = (p = "") => p.split("/").filter(Boolean).pop() || p;
const kindOf = (p) => {
  const e = extOf(baseOf(p));
  if (IMG.has(e)) return "img";
  if (VID.has(e)) return "vid";
  if (AUD.has(e)) return "aud";
  if (e === "pdf") return "pdf";
  if (TXT.has(e)) return "txt";
  if (ARCH.has(e)) return "arc";
  if (["doc", "docx", "odt", "rtf"].includes(e)) return "doc";
  if (["xls", "xlsx", "ods"].includes(e)) return "xls";
  if (["ppt", "pptx", "odp"].includes(e)) return "ppt";
  return "file";
};
const iconFor = (p) => ICONS[kindOf(p)];
const fmtBytes = (b = 0) =>
  b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripExt = (n) => n.replace(/\.(tar\.gz|tar\.xz|tar\.bz2|tgz|zip|tar|gz|7z|rar|xz|bz2)$/i, "");
const safeSeg = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+$/, "_").slice(0, 200) || "_";

const sendCleanup = (id) => fetch(`${ENDPOINT}/${id}/cleanup`, { method: "POST", keepalive: true }).catch(() => {});

async function readError(res, fallback) {
  try {
    const j = await res.json();
    return j.error || fallback;
  } catch {
    return fallback;
  }
}
async function api(path, init, fallback = "Something went wrong") {
  let res;
  try {
    res = await fetch(`${ENDPOINT}${path}`, init);
  } catch {
    throw new Error("Cannot reach the server. Check that it is running and your connection.");
  }
  if (!res.ok) {
    const e = new Error(await readError(res, fallback));
    e.status = res.status;
    throw e;
  }
  return res.json();
}
const post = (path, body) =>
  api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

// XHR so we get real upload progress. Raw bytes as the body (no multipart).
function xhrSend(url, file, { onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded);
    x.onload = () => {
      let j = null;
      try {
        j = JSON.parse(x.responseText);
      } catch {
        /* not json */
      }
      if (x.status >= 200 && x.status < 300) return resolve(j || {});
      const err = new Error(j?.error || `Upload failed (${x.status})`);
      err.status = x.status;
      reject(err);
    };
    x.onerror = () => reject(Object.assign(new Error("Connection lost while uploading."), { network: true }));
    x.onabort = () => reject(Object.assign(new Error("Cancelled"), { aborted: true }));
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(file);
  });
}
async function sendWithRetry(url, file, opts) {
  for (let n = 0; ; n++) {
    try {
      return await xhrSend(url, file, opts);
    } catch (e) {
      if (e.aborted || !e.network || n >= 2) throw e;
      opts.onProgress?.(0);
      await sleep(600 * (n + 1));
    }
  }
}

// ---- dropped folders ----
const readAll = (reader) =>
  new Promise((res, rej) => {
    const out = [];
    const next = () =>
      reader.readEntries((b) => {
        if (!b.length) return res(out);
        out.push(...b);
        next();
      }, rej);
    next();
  });
async function walkEntry(entry, out, depth = 0) {
  if (depth > 40) return;
  if (entry.isFile) {
    await new Promise((res) =>
      entry.file(
        (f) => {
          out.push({ file: f, path: entry.fullPath.replace(/^\/+/, "") });
          res();
        },
        () => res()
      )
    );
  } else if (entry.isDirectory) {
    for (const c of await readAll(entry.createReader())) await walkEntry(c, out, depth + 1);
  }
}
async function filesFromDrop(dt) {
  const out = [];
  const entries = [...(dt.items || [])].map((i) => (i.kind === "file" && i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (entries.some(Boolean)) {
    for (const e of entries) if (e) await walkEntry(e, out);
  } else {
    for (const f of dt.files || []) out.push({ file: f, path: f.name });
  }
  return out;
}

// ---- saving ----
const canPick = typeof window !== "undefined" && "showSaveFilePicker" in window;
const canDir = typeof window !== "undefined" && "showDirectoryPicker" in window;
const anchorDownload = (url, name) => {
  const a = document.createElement("a");
  a.href = url;
  if (name) a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
};
async function streamToHandle(handle, url, knownSize, onBytes) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(await readError(res, "The file is no longer on the server. Please run it again."));
  const writable = await handle.createWritable();
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
      onBytes?.(value.byteLength);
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
      await dir.getFileHandle(cand); // already exists -> never overwrite the user's files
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

// ---- tree ----
function buildTree(entries) {
  const root = { name: "", path: "", dir: true, kids: new Map(), files: [], size: 0 };
  const dirOf = (parts) => {
    let n = root;
    let acc = "";
    for (const p of parts) {
      acc += `${p}/`;
      if (!n.kids.has(p)) n.kids.set(p, { name: p, path: acc, dir: true, kids: new Map(), files: [], size: 0 });
      n = n.kids.get(p);
    }
    return n;
  };
  for (const e of entries) {
    const parts = e.path.split("/").filter(Boolean);
    if (!parts.length) continue;
    if (e.dir) {
      dirOf(parts);
      continue;
    }
    const d = dirOf(parts.slice(0, -1));
    d.kids.set(parts[parts.length - 1], { name: parts[parts.length - 1], path: e.path, dir: false, e });
  }
  const sum = (n) => {
    if (!n.dir) return n.e.size;
    n.files = [];
    n.size = 0;
    for (const k of n.kids.values()) {
      if (k.dir) {
        sum(k);
        n.files.push(...k.files);
        n.size += k.size;
      } else {
        n.files.push(k.e.i);
        n.size += k.e.size;
      }
    }
    return n.size;
  };
  sum(root);
  return root;
}

class PreviewBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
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

function TextPane({ jobId, entry }) {
  const [s, setS] = useState({ state: "loading" });
  useEffect(() => {
    let off = false;
    setS({ state: "loading" });
    api(`/${jobId}/file/${entry.i}/text`)
      .then((j) => !off && setS({ state: "ready", ...j }))
      .catch((e) => !off && setS({ state: "error", error: e.message }));
    return () => {
      off = true;
    };
  }, [jobId, entry.i]);
  if (s.state === "loading") return <Notice busy title="Reading…" />;
  if (s.state === "error") return <Notice icon="bi-exclamation-triangle" title="Cannot read this file" text={s.error} />;
  if (s.binary) return <Notice icon="bi-file-earmark-binary" title="This looks like a binary file" text={`${fmtBytes(s.size)} — save it to open it with the right app.`} />;
  return (
    <>
      <pre className="doc-text">{s.text || "(empty file)"}</pre>
      {s.truncated && <small className="muted">Showing the first part of this file only. Save it to read the rest.</small>}
    </>
  );
}

function EntryPreview({ jobId, entry, locked }) {
  const kind = kindOf(entry.path);
  const url = `${ENDPOINT}/${jobId}/file/${entry.i}/preview`;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [entry.i]);
  if (locked) return <Notice icon="bi-lock" title="Password needed" text="Enter the archive password above to preview this file." />;
  if (entry.aes) return <Notice icon="bi-shield-lock" title="AES-encrypted file" text="Reading this needs the 7-Zip add-on on the server." />;
  if (failed) return <Notice icon="bi-exclamation-triangle" title="Cannot show this file" text="Save it to open it with another app." />;
  if (kind === "img") return <img className="doc-img" src={url} alt={entry.path} onError={() => setFailed(true)} />;
  if (kind === "vid") return <video className="doc-img" src={url} controls preload="metadata" onError={() => setFailed(true)} />;
  if (kind === "aud") return <audio src={url} controls preload="metadata" style={{ width: "100%" }} onError={() => setFailed(true)} />;
  if (kind === "pdf") return <iframe className="doc-frame" src={url} title={entry.path} />;
  if (kind === "txt" || entry.size < 262144) return <TextPane jobId={jobId} entry={entry} />;
  return <Notice icon={iconFor(entry.path)} title="No preview for this type" text={`${fmtBytes(entry.size)} — save it to open it.`} />;
}

// ===========================================================================
 function ZipConverter({ defaultOpen = false, onClose } = {}) {
  const [model, setModelState] = useState(!!defaultOpen);
  const setModel = (v) => { setModelState(v); if (!v && onClose) onClose(); };
  const [mode, setMode] = useState("create"); // create | open
  const [info, setInfo] = useState(null);
  const [infoErr, setInfoErr] = useState(null);

  // create inputs
  const [items, setItems] = useState([]); // { key, file, path, size, state, pct, error }
  const [filter, setFilter] = useState("");
  const [opts, setOpts] = useState({ name: "archive", format: "zip", level: "normal", smartStore: true, skipJunk: true, wrapFolder: false, usePw: false, password: "" });
  const [openFile, setOpenFile] = useState(null);

  // job
  const [phase, setPhase] = useState("idle"); // idle | uploading | processing | done | error
  const [jobId, setJobId] = useState(null);
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [uploadPct, setUploadPct] = useState(0);

  // browsing
  const [entries, setEntries] = useState([]);
  const [truncated, setTruncated] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const [sel, setSel] = useState(() => new Set());
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState(SHOW_ROWS);
  const [cur, setCur] = useState(null); // entry being previewed
  const [pw, setPw] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [saveS, setSaveS] = useState({ phase: "idle" });
  const [dragOver, setDragOver] = useState(false);

  const jobRef = useRef(null);
  const abortRef = useRef(null);
  const runRef = useRef(0);
  const filesRef = useRef(null);
  const folderRef = useRef(null);
  const openRef = useRef(null);

  const busy = phase === "uploading" || phase === "processing";
  const limits = info?.limits;
  const par = Math.max(1, Math.min(8, info?.uploadParallel || 4));

  // ---------- capabilities ----------
  const loadInfo = useCallback(async () => {
    setInfoErr(null);
    try {
      setInfo(await api("/info"));
    } catch (e) {
      setInfoErr(e.message);
    }
  }, []);
  useEffect(() => {
    if (model && !info) loadInfo();
  }, [model, info, loadInfo]);

  // ---------- lifecycle: leave nothing on the server ----------
  const dropServer = useCallback(() => {
    if (jobRef.current) sendCleanup(jobRef.current);
    jobRef.current = null;
  }, []);
  useEffect(() => {
    const onHide = () => jobRef.current && sendCleanup(jobRef.current);
    const onBefore = (e) => {
      if (busy) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("beforeunload", onBefore);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("beforeunload", onBefore);
    };
  }, [busy]);
  useEffect(() => () => {
    abortRef.current?.abort();
    dropServer();
  }, [dropServer]);
  useEffect(() => {
    if (!model) return undefined;
    const onKey = (e) => e.key === "Escape" && !busy && closeModal();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, busy]);

  const resetJob = useCallback(() => {
    runRef.current++;
    abortRef.current?.abort();
    dropServer();
    setPhase("idle");
    setJobId(null);
    setView(null);
    setError(null);
    setUploadPct(0);
    setEntries([]);
    setSel(new Set());
    setOpen(new Set());
    setCur(null);
    setSearch("");
    setPw("");
    setSaveS({ phase: "idle" });
    setItems((l) => l.map((i) => ({ ...i, state: "pending", pct: 0, error: null })));
  }, [dropServer]);

  function closeModal() {
    resetJob();
    setItems([]);
    setOpenFile(null);
    setModel(false);
  }
  const switchMode = (m) => {
    if (busy || m === mode) return;
    resetJob();
    setItems([]);
    setOpenFile(null);
    setMode(m);
  };

  // ---------- adding files ----------
  const addFiles = useCallback(
    (list) => {
      if (!list.length) return;
      resetJob();
      setItems((prev) => {
        const map = new Map(prev.map((i) => [i.path, i]));
        let skipped = 0;
        let total = prev.reduce((s, i) => s + i.size, 0);
        for (const { file, path } of list) {
          const p = (path || file.name).replace(/^\/+/, "");
          const old = map.get(p);
          if (limits && (file.size > limits.maxFileMb * 1048576 || total - (old?.size || 0) + file.size > limits.maxTotalMb * 1048576 || (!old && map.size >= limits.maxFiles))) {
            skipped++;
            continue;
          }
          total += file.size - (old?.size || 0);
          map.set(p, { key: p, file, path: p, size: file.size, state: "pending", pct: 0, error: null });
        }
        if (skipped) setError(`${skipped} file${skipped > 1 ? "s were" : " was"} skipped: over the limit (${limits.maxFileMb} MB per file, ${limits.maxTotalMb} MB total, ${limits.maxFiles} files).`);
        return [...map.values()];
      });
      setOpts((o) => (o.name === "archive" && list.length ? { ...o, name: list.length === 1 && !list[0].path.includes("/") ? stripExt(list[0].file.name) : list[0].path.includes("/") ? list[0].path.split("/")[0] : "archive" } : o));
    },
    [limits, resetJob]
  );
  const onPick = (e) => {
    addFiles([...(e.target.files || [])].map((f) => ({ file: f, path: f.webkitRelativePath || f.name })));
    e.target.value = "";
  };
  const onDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    if (busy) return;
    if (mode === "open") {
      const f = e.dataTransfer.files?.[0];
      if (f) pickArchive(f);
    } else addFiles(await filesFromDrop(e.dataTransfer));
  };
  const pickArchive = (f) => {
    resetJob();
    if (limits && f.size > limits.maxArchiveMb * 1048576) return setError(`That archive is over ${limits.maxArchiveMb} MB.`);
    setOpenFile(f);
  };
  const removeItem = (key) => setItems((l) => l.filter((i) => i.key !== key));

  // ---------- polling ----------
  const poll = useCallback(async (id, run) => {
    let delay = 500;
    for (;;) {
      await sleep(delay);
      delay = Math.min(1200, delay + 100);
      if (run !== runRef.current) return null;
      const v = await api(`/${id}`);
      if (run !== runRef.current) return null;
      setView(v);
      if (v.status === "done" || v.status === "error") return v;
    }
  }, []);

  const loadEntries = useCallback(async (id, run) => {
    const j = await api(`/${id}/entries`);
    if (run !== runRef.current) return;
    setEntries(j.entries);
    setTruncated(j.truncated);
    const root = new Set();
    const tops = j.entries.filter((e) => e.dir && e.path.split("/").filter(Boolean).length === 1);
    if (tops.length <= 3) tops.forEach((e) => root.add(e.path.endsWith("/") ? e.path : `${e.path}/`));
    setOpen(root);
    setSel(new Set());
    setCur(j.entries.find((e) => !e.dir && kindOf(e.path) === "img") || null);
  }, []);

  const finish = useCallback(
    async (id, run) => {
      const v = await poll(id, run);
      if (!v) return;
      if (v.status === "error") {
        if (v.needsPassword) {
          setPhase("error");
          setError(v.message || "This archive needs a password.");
          return;
        }
        setPhase("error");
        setError(v.message || "Something went wrong.");
        return;
      }
      if (v.browsable) await loadEntries(id, run);
      if (run === runRef.current) setPhase("done");
    },
    [poll, loadEntries]
  );

  // ---------- CREATE ----------
  const startCreate = async () => {
    const list = items.filter((i) => !filter || i.path.toLowerCase().includes(filter.toLowerCase()));
    if (!list.length) return setError("Add at least one file first.");
    const run = ++runRef.current;
    const ac = new AbortController();
    abortRef.current = ac;
    setError(null);
    setPhase("uploading");
    setUploadPct(0);
    setItems((l) => l.map((i) => ({ ...i, state: "pending", pct: 0, error: null })));
    try {
      const { jobId: id } = await post("/sessions");
      jobRef.current = id;
      setJobId(id);
      const total = list.reduce((s, i) => s + i.size, 0) || 1;
      const sent = new Map();
      const bump = (key, n) => {
        sent.set(key, n);
        let t = 0;
        sent.forEach((v) => (t += v));
        setUploadPct(Math.min(100, Math.round((t / total) * 100)));
      };
      let next = 0;
      const worker = async () => {
        while (next < list.length) {
          const it = list[next++];
          if (run !== runRef.current) return;
          setItems((l) => l.map((x) => (x.key === it.key ? { ...x, state: "uploading" } : x)));
          const url = `${ENDPOINT}/sessions/${id}/files?path=${encodeURIComponent(it.path)}&mtime=${it.file.lastModified || Date.now()}`;
          await sendWithRetry(url, it.file, {
            signal: ac.signal,
            onProgress: (n) => {
              bump(it.key, n);
              setItems((l) => l.map((x) => (x.key === it.key ? { ...x, pct: Math.round((n / Math.max(1, it.size)) * 100) } : x)));
            },
          });
          bump(it.key, it.size);
          setItems((l) => l.map((x) => (x.key === it.key ? { ...x, state: "done", pct: 100 } : x)));
        }
      };
      await Promise.all(Array.from({ length: Math.min(par, list.length) }, worker));
      if (run !== runRef.current) return;
      setPhase("processing");
      await post(`/sessions/${id}/create`, {
        name: opts.name.trim() || "archive", format: opts.format, level: opts.level,
        smartStore: opts.smartStore, skipJunk: opts.skipJunk, wrapFolder: opts.wrapFolder,
        password: opts.format === "zip" && opts.usePw ? opts.password : "",
      });
      await finish(id, run);
    } catch (e) {
      if (e.aborted || run !== runRef.current) return;
      abortRef.current?.abort();
      setPhase("error");
      setError(e.message);
    }
  };

  // ---------- OPEN ----------
  const startOpen = async () => {
    if (!openFile) return;
    const run = ++runRef.current;
    const ac = new AbortController();
    abortRef.current = ac;
    setError(null);
    setPhase("uploading");
    setUploadPct(0);
    try {
      const j = await sendWithRetry(`${ENDPOINT}/open?name=${encodeURIComponent(openFile.name)}`, openFile, {
        signal: ac.signal,
        onProgress: (n) => setUploadPct(Math.min(100, Math.round((n / Math.max(1, openFile.size)) * 100))),
      });
      if (run !== runRef.current) return;
      jobRef.current = j.jobId;
      setJobId(j.jobId);
      setPhase("processing");
      await finish(j.jobId, run);
    } catch (e) {
      if (e.aborted || run !== runRef.current) return;
      setPhase("error");
      setError(e.message);
    }
  };

  const cancel = async () => {
    runRef.current++;
    abortRef.current?.abort();
    dropServer();
    setPhase("idle");
    setView(null);
    setJobId(null);
    setUploadPct(0);
    setItems((l) => l.map((i) => ({ ...i, state: "pending", pct: 0 })));
  };

  // ---------- password ----------
  const submitPw = async () => {
    if (!pw || !jobId) return;
    setPwBusy(true);
    setError(null);
    try {
      const r = await post(`/${jobId}/password`, { password: pw });
      const run = runRef.current;
      if (r.retry) {
        setPhase("processing");
        await finish(jobId, run);
      } else setView(await api(`/${jobId}`));
      setPw("");
    } catch (e) {
      setError(e.message);
    } finally {
      setPwBusy(false);
    }
  };

  // ---------- verify ----------
  const startVerify = async () => {
    setError(null);
    try {
      const v = await post(`/${jobId}/verify`);
      setView((x) => ({ ...x, verify: v }));
      for (;;) {
        await sleep(600);
        const now = await api(`/${jobId}`);
        setView(now);
        if (!now.verify || now.verify.state !== "running") break;
      }
    } catch (e) {
      setError(e.message);
    }
  };

  // ---------- tree ----------
  const tree = useMemo(() => buildTree(entries), [entries]);
  const fileEntries = useMemo(() => entries.filter((e) => !e.dir), [entries]);
  const flat = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = [];
    if (q) {
      for (const e of entries) if (!e.dir && e.path.toLowerCase().includes(q)) out.push({ depth: 0, node: { name: e.path, path: e.path, dir: false, e } });
      return out;
    }
    const walk = (n, depth) => {
      const kids = [...n.kids.values()].sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.dir ? -1 : 1));
      for (const k of kids) {
        out.push({ depth, node: k });
        if (k.dir && open.has(k.path)) walk(k, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }, [tree, entries, open, search]);

  const toggleOpen = (p) =>
    setOpen((s) => {
      const n = new Set(s);
      n.has(p) ? n.delete(p) : n.add(p);
      return n;
    });
  const toggleSel = (indices, on) =>
    setSel((s) => {
      const n = new Set(s);
      indices.forEach((i) => (on ? n.add(i) : n.delete(i)));
      return n;
    });
  const selectAll = () => setSel(new Set(fileEntries.map((e) => e.i)));
  const selBytes = useMemo(() => fileEntries.reduce((s, e) => s + (sel.has(e.i) ? e.size : 0), 0), [fileEntries, sel]);

  const needPw = !!view?.encrypted && !view?.passwordSet;
  const isOpen = mode === "open";

  // ---------- saving ----------
  const withSave = async (label, fn) => {
    setError(null);
    setSaveS({ phase: "saving", label, pct: 0 });
    try {
      const r = await fn((pct) => setSaveS((s) => ({ ...s, pct })));
      setSaveS({ phase: "saved", label, browser: r === "browser" });
    } catch (e) {
      if (e?.name === "AbortError") return setSaveS({ phase: "idle" });
      setSaveS({ phase: "idle" });
      setError(e.message || "Could not save.");
    }
  };

  const saveArchive = (fmt = "zip") =>
    withSave(view?.outputName || "archive", async (onPct) => {
      const isCreate = mode === "create";
      const name = isCreate ? view.outputName : `${stripExt(view.archiveName || "archive")}${fmt === "zip" ? ".zip" : fmt === "tgz" ? ".tar.gz" : ".tar"}`;
      const url = `${ENDPOINT}/${jobId}/download${isCreate ? "" : `?format=${fmt}`}`;
      if (!canPick) return anchorDownload(url, name), "browser";
      const handle = await window.showSaveFilePicker({ suggestedName: name });
      let got = 0;
      const total = isCreate ? view.sizeBytes : 0;
      await streamToHandle(handle, url, total, (n) => ((got += n), total && onPct(Math.min(99, Math.round((got / total) * 100)))));
      return "file";
    });

  const saveSelectionZip = (fmt = "zip") =>
    withSave(`${sel.size} files`, async () => {
      const { token } = await post(`/${jobId}/selection`, { indices: [...sel] });
      const ext = fmt === "zip" ? ".zip" : fmt === "tgz" ? ".tar.gz" : ".tar";
      const name = `${stripExt(view.archiveName || "archive")}-selection${ext}`;
      const url = `${ENDPOINT}/${jobId}/download?format=${fmt}&sel=${token}`;
      if (!canPick) return anchorDownload(url, name), "browser";
      const handle = await window.showSaveFilePicker({ suggestedName: name });
      await streamToHandle(handle, url, 0, () => {});
      return "file";
    });

  const saveOneFile = (e) =>
    withSave(baseOf(e.path), async (onPct) => {
      const url = `${ENDPOINT}/${jobId}/file/${e.i}`;
      if (!canPick) return anchorDownload(url, baseOf(e.path)), "browser";
      const handle = await window.showSaveFilePicker({ suggestedName: baseOf(e.path) });
      let got = 0;
      await streamToHandle(handle, url, e.size, (n) => ((got += n), e.size && onPct(Math.min(99, Math.round((got / e.size) * 100)))));
      return "file";
    });

  // Extract the files (all, or only the selected ones) into a folder the person picks, keeping the folder structure.
  const saveToFolder = (onlySel) => {
    const list = onlySel ? fileEntries.filter((e) => sel.has(e.i)) : fileEntries;
    if (!list.length) return undefined;
    return withSave(`${list.length} file${list.length > 1 ? "s" : ""}`, async (onPct) => {
      if (!canDir) {
        if (onlySel) return saveSelectionZip("zip");
        anchorDownload(`${ENDPOINT}/${jobId}/download?format=zip`, `${stripExt(view.archiveName || "archive")}.zip`);
        return "browser";
      }
      const root = await window.showDirectoryPicker({ mode: "readwrite" });
      const total = list.reduce((s, e) => s + e.size, 0) || 1;
      let got = 0;
      const used = new Map();
      const failed = [];
      for (const e of list) {
        try {
          let dir = root;
          const segs = e.path.split("/").filter(Boolean).map(safeSeg);
          const leaf = segs.pop();
          for (const s of segs) dir = await dir.getDirectoryHandle(s, { create: true });
          const key = segs.join("/");
          if (!used.has(key)) used.set(key, new Set());
          const name = await freeName(dir, leaf, used.get(key));
          const fh = await dir.getFileHandle(name, { create: true });
          await streamToHandle(fh, `${ENDPOINT}/${jobId}/file/${e.i}`, e.size, (n) => ((got += n), onPct(Math.min(99, Math.round((got / total) * 100)))));
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          failed.push(e.path);
        }
      }
      if (failed.length) throw new Error(`${failed.length} file${failed.length > 1 ? "s" : ""} could not be saved (for example ${failed[0]}). The rest were saved.`);
      return "file";
    });
  };

  // ---------- derived UI ----------
  const step = phase === "done" ? 2 : busy ? 1 : 0;
  const shownItems = useMemo(() => (filter ? items.filter((i) => i.path.toLowerCase().includes(filter.toLowerCase())) : items), [items, filter]);
  const totalBytes = items.reduce((s, i) => s + i.size, 0);
  const stats = view?.stats;
  const setO = (k, v) => setOpts((o) => ({ ...o, [k]: v }));
  const verify = view?.verify;
  const locked = needPw && !!cur?.enc;
  const acceptOpen = info?.openExtensions?.join(",");

  const statusLine =
    phase === "uploading" ? `Uploading… ${uploadPct}%` : view?.status === "queued" ? (view.queuePosition ? `Waiting in line (#${view.queuePosition})…` : "Starting…") : view?.message || "Working…";
  const progressPct = phase === "uploading" ? uploadPct : view?.progress || 0;

  return (
    <section className="model-container">
      <div className="model-card" onClick={() => setModel(true)}>
        <div className="d-flex justify-content-between gap-2">
          <i className="bi bi-file-earmark-zip-fill"></i>
          <div>
            <h3>Zip Converter</h3>
          </div>
        </div>
        <small>Create, open, browse, preview and extract ZIP and TAR archives.</small>
      </div>

      {model && (
        <div className="model-launcher mw" role="dialog" aria-label="Zip Converter" aria-modal="true">
          <ToolHeader icon="bi-file-earmark-zip-fill" onClose={closeModal} busy={busy} />

          <div className="model-body">
            <ol className="stepper" aria-label="Progress">
              {STEPS[mode].map((label, i) => (
                <li key={label} className={`step ${i < step ? "done" : i === step ? "active" : ""}`}>
                  <span className="step-dot">{i < step ? <i className="bi bi-check-lg"></i> : i + 1}</span>
                  <span className="step-label">{label}</span>
                </li>
              ))}
            </ol>

            {infoErr && (
              <div className="alert-error" role="alert">
                <i className="bi bi-exclamation-triangle-fill"></i>
                <span>{infoErr}</span>
                <button className="link-btn" onClick={loadInfo}>
                  Retry
                </button>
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

            <input ref={filesRef} type="file" hidden multiple onChange={onPick} />
            <input ref={folderRef} type="file" hidden multiple webkitdirectory="" directory="" onChange={onPick} />
            <input ref={openRef} type="file" hidden accept={acceptOpen} onChange={(e) => (e.target.files?.[0] && pickArchive(e.target.files[0]), (e.target.value = ""))} />

            <div className="workspace">
              {/* ---------------- LEFT: input and options ---------------- */}
              <div className="panel">
                <div className="panel-head">
                  <div className="bg-switch" role="tablist" aria-label="Mode">
                    <button role="tab" aria-selected={mode === "create"} className={mode === "create" ? "on" : ""} onClick={() => switchMode("create")} disabled={busy}>
                      <i className="bi bi-file-earmark-zip"></i> Create archive
                    </button>
                    <button role="tab" aria-selected={mode === "open"} className={mode === "open" ? "on" : ""} onClick={() => switchMode("open")} disabled={busy}>
                      <i className="bi bi-box-arrow-up-right"></i> Open / extract
                    </button>
                  </div>
                  {(items.length > 0 || openFile) && !busy && (
                    <div className="panel-actions">
                      <button className="link-btn" onClick={() => (resetJob(), setItems([]), setOpenFile(null))}>
                        Clear all
                      </button>
                    </div>
                  )}
                </div>

                <div className="panel-body">
                  {!isOpen ? (
                    <>
                      <div
                        className={`dropzone ${items.length ? "compact" : ""} ${dragOver ? "over" : ""}`}
                        onClick={() => !busy && filesRef.current?.click()}
                        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), !busy && filesRef.current?.click())}
                        onDragOver={(e) => (e.preventDefault(), setDragOver(true))}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={onDrop}
                        role="button"
                        tabIndex={0}
                      >
                        <i className="bi bi-cloud-arrow-up"></i>
                        <strong>{items.length ? "Add more files or folders" : "Drop files or folders here, or click to browse"}</strong>
                        <span>
                          {limits ? `Up to ${limits.maxFiles.toLocaleString("en-US")} files · ${limits.maxFileMb.toLocaleString("en-US")} MB each · ${limits.maxTotalMb.toLocaleString("en-US")} MB total` : "Any file type"}
                        </span>
                      </div>
                      <div className="btn-row">
                        <button className="ghost-btn" onClick={() => filesRef.current?.click()} disabled={busy}>
                          <i className="bi bi-files"></i> Add files
                        </button>
                        <button className="ghost-btn" onClick={() => folderRef.current?.click()} disabled={busy}>
                          <i className="bi bi-folder-plus"></i> Add folder
                        </button>
                      </div>

                      {items.length > 0 && (
                        <>
                          <div className="chips">
                            <span className="chip">
                              <i className="bi bi-files"></i> {items.length.toLocaleString("en-US")} files
                            </span>
                            <span className="chip">{fmtBytes(totalBytes)}</span>
                          </div>
                          {items.length > 6 && (
                            <input className="zc-input" type="search" placeholder="Filter the list…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter files" />
                          )}
                          <ul className="doc-files">
                            {shownItems.slice(0, 300).map((it) => (
                              <li key={it.key} className={`doc-file ${it.state === "error" ? "bad" : ""}`}>
                                <div className="doc-file-main" title={it.path}>
                                  <i className={`bi ${iconFor(it.path)} doc-file-ico`}></i>
                                  <span className="doc-file-text">
                                    <b className="doc-file-name">{it.path}</b>
                                    <small className="doc-file-meta">
                                      {fmtBytes(it.size)}
                                      {it.state === "done" ? " · uploaded" : it.state === "uploading" ? ` · ${it.pct}%` : ""}
                                    </small>
                                  </span>
                                </div>
                                <div className="doc-file-actions">
                                  {!busy && (
                                    <button className="translator-icon-btn" onClick={() => removeItem(it.key)} title="Remove" aria-label={`Remove ${it.path}`}>
                                      <i className="bi bi-trash"></i>
                                    </button>
                                  )}
                                </div>
                                {it.state === "uploading" && (
                                  <div className="progress-bar">
                                    <div className="progress-fill" style={{ width: `${it.pct}%` }} />
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                          {shownItems.length > 300 && <small className="muted">Showing the first 300 of {shownItems.length.toLocaleString("en-US")} files. All of them will be added.</small>}
                        </>
                      )}

                      <div className="field-label">Archive name</div>
                      <input className="zc-input" value={opts.name} maxLength={100} disabled={busy} onChange={(e) => setO("name", e.target.value)} aria-label="Archive name" />

                      <div className="field-label">Format</div>
                      <div className="segmented" role="radiogroup" aria-label="Format">
                        {[["zip", "ZIP", "Works everywhere"], ["tar.gz", "TAR.GZ", "Linux / macOS"], ["tar", "TAR", "No compression"]].map(([v, t, s]) => (
                          <label key={v} className={opts.format === v ? "on" : ""}>
                            <input type="radio" name="zfmt" checked={opts.format === v} disabled={busy} onChange={() => setO("format", v)} />
                            <b>{t}</b>
                            <small>{s}</small>
                          </label>
                        ))}
                      </div>

                      {opts.format !== "tar" && (
                        <>
                          <div className="field-label">Compression</div>
                          <div className="segmented" style={{ gridTemplateColumns: "repeat(4, 1fr)" }} role="radiogroup" aria-label="Compression level">
                            {[["store", "Store", "Fastest"], ["fast", "Fast", "Quick"], ["normal", "Normal", "Balanced"], ["max", "Maximum", "Smallest"]].map(([v, t, s]) => (
                              <label key={v} className={opts.level === v ? "on" : ""}>
                                <input type="radio" name="zlvl" checked={opts.level === v} disabled={busy} onChange={() => setO("level", v)} />
                                <b>{t}</b>
                                <small>{s}</small>
                              </label>
                            ))}
                          </div>
                        </>
                      )}

                      <div className="zc-checks">
                        <label className="zc-check">
                          <input type="checkbox" checked={opts.smartStore} disabled={busy} onChange={(e) => setO("smartStore", e.target.checked)} />
                          <span>Don't recompress files that are already compressed (photos, videos, zips)</span>
                        </label>
                        <label className="zc-check">
                          <input type="checkbox" checked={opts.skipJunk} disabled={busy} onChange={(e) => setO("skipJunk", e.target.checked)} />
                          <span>Skip system junk (.DS_Store, Thumbs.db, __MACOSX)</span>
                        </label>
                        <label className="zc-check">
                          <input type="checkbox" checked={opts.wrapFolder} disabled={busy} onChange={(e) => setO("wrapFolder", e.target.checked)} />
                          <span>Put everything inside one folder named after the archive</span>
                        </label>
                        {opts.format === "zip" && (
                          <label className="zc-check">
                            <input type="checkbox" checked={opts.usePw} disabled={busy} onChange={(e) => setO("usePw", e.target.checked)} />
                            <span>Protect with a password</span>
                          </label>
                        )}
                      </div>
                      {opts.format === "zip" && opts.usePw && (
                        <>
                          <input className="zc-input" type="password" placeholder="Password" value={opts.password} maxLength={128} disabled={busy} autoComplete="new-password" onChange={(e) => setO("password", e.target.value)} aria-label="Password" />
                          <small className="muted">
                            <i className="bi bi-info-circle"></i> This uses the classic ZIP password method. It keeps casual readers out and opens in every tool, but it is not strong encryption. For sensitive data, encrypt the files with a dedicated tool first.
                          </small>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <div
                        className={`dropzone ${openFile ? "compact" : ""} ${dragOver ? "over" : ""}`}
                        onClick={() => !busy && openRef.current?.click()}
                        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), !busy && openRef.current?.click())}
                        onDragOver={(e) => (e.preventDefault(), setDragOver(true))}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={onDrop}
                        role="button"
                        tabIndex={0}
                      >
                        <i className="bi bi-file-earmark-zip"></i>
                        <strong>{openFile ? "Choose a different archive" : "Drop an archive here or click to browse"}</strong>
                        <span>{info ? `${info.openExtensions.join("  ")} · up to ${limits.maxArchiveMb.toLocaleString("en-US")} MB` : ".zip  .tar  .tar.gz  .tgz  .gz"}</span>
                      </div>
                      {openFile && (
                        <ul className="doc-files">
                          <li className="doc-file">
                            <div className="doc-file-main">
                              <i className="bi bi-file-earmark-zip doc-file-ico"></i>
                              <span className="doc-file-text">
                                <b className="doc-file-name">{openFile.name}</b>
                                <small className="doc-file-meta">{fmtBytes(openFile.size)}</small>
                              </span>
                            </div>
                          </li>
                        </ul>
                      )}
                      {info && !info.capabilities.sevenZip && (
                        <small className="muted">
                          <i className="bi bi-info-circle"></i> ZIP, TAR, TGZ and GZ are supported on this server. 7z, RAR and AES-encrypted ZIP files need 7-Zip installed on the server.
                        </small>
                      )}
                    </>
                  )}

                  {busy ? (
                    <div className="progress-card">
                      <div className="progress-top">
                        <span className="spinner" aria-hidden="true"></span>
                        <span className="progress-title">{statusLine}</span>
                        <strong className="progress-pct">{progressPct}%</strong>
                      </div>
                      <div className="progress-bar" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
                        <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                      <button className="ghost-btn" onClick={cancel}>
                        <i className="bi bi-x-circle"></i> Cancel
                      </button>
                    </div>
                  ) : phase === "done" ? (
                    <button className="ghost-btn" onClick={() => (resetJob(), setItems([]), setOpenFile(null))}>
                      <i className="bi bi-arrow-counterclockwise"></i> Start over
                    </button>
                  ) : (
                    <button
                      className="primary-btn wide"
                      onClick={isOpen ? startOpen : startCreate}
                      disabled={!info || (isOpen ? !openFile : !items.length) || (!isOpen && opts.usePw && opts.format === "zip" && !opts.password)}
                    >
                      <i className={`bi ${isOpen ? "bi-box-arrow-up-right" : "bi-file-earmark-zip"}`}></i>
                      {isOpen ? "Open archive" : `Create ${opts.format === "zip" ? "ZIP" : opts.format === "tar" ? "TAR" : "TAR.GZ"}`}
                    </button>
                  )}

                  <small className="muted">
                    Free and private: no sign-up and no cloud storage. Files are processed on this server and deleted about {limits?.ttlMin || 15} minutes after you finish, or the moment you close this window.
                  </small>
                </div>
              </div>

              {/* ---------------- RIGHT: result / browser / preview ---------------- */}
              <div className="panel">
                <div className="panel-head">
                  <span>
                    <i className={`bi ${phase === "done" ? "bi-folder2-open" : "bi-eye"}`}></i> {phase === "done" ? view?.outputName || view?.archiveName || "Archive" : "Result and preview"}
                  </span>
                  {phase === "done" && (
                    <span className="done-badge">
                      <i className="bi bi-check-circle-fill"></i> Ready
                    </span>
                  )}
                </div>

                <div className="panel-body">
                  {phase !== "done" ? (
                    phase === "error" && view?.needsPassword ? (
                      <>
                        <Notice icon="bi-lock" title="This archive is password-protected" text="Enter the password to open it." />
                        <div className="btn-row">
                          <input className="zc-input" type="password" placeholder="Archive password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submitPw()} autoComplete="off" aria-label="Archive password" />
                          <button className="primary-btn" onClick={submitPw} disabled={!pw || pwBusy}>
                            <i className="bi bi-unlock"></i> {pwBusy ? "Checking…" : "Unlock"}
                          </button>
                        </div>
                      </>
                    ) : (
                      <Notice
                        busy={busy}
                        icon="bi-file-earmark-zip"
                        title={busy ? statusLine : isOpen ? "Open an archive to browse what is inside" : "Your archive will appear here"}
                        text={busy ? null : isOpen ? "See every file, preview images, text, PDF, audio and video, then save only what you need." : "Add files or folders, choose your options, and press Create."}
                      />
                    )
                  ) : (
                    <>
                      {/* summary */}
                      {stats && (
                        <>
                          <div className="chips">
                            <span className="chip">
                              <i className="bi bi-files"></i> {stats.files.toLocaleString("en-US")} files
                            </span>
                            {stats.folders > 0 && (
                              <span className="chip">
                                <i className="bi bi-folder"></i> {stats.folders.toLocaleString("en-US")} folders
                              </span>
                            )}
                            <span className="chip">{fmtBytes(stats.size)} → {fmtBytes(stats.archiveSize || view.sizeBytes)}</span>
                            {view.encrypted && (
                              <span className="chip">
                                <i className="bi bi-lock-fill"></i> Password
                              </span>
                            )}
                            {stats.links > 0 && (
                              <span className="chip" title="Shortcuts (symlinks) are not extracted for safety">
                                <i className="bi bi-link-45deg"></i> {stats.links} shortcuts skipped
                              </span>
                            )}
                          </div>
                          {stats.saved > 0.005 && (
                            <div className="zc-ratio" title={`${Math.round(stats.saved * 100)}% smaller`}>
                              <div className="zc-ratio-fill" style={{ width: `${Math.round(stats.saved * 100)}%` }} />
                              <span>{Math.round(stats.saved * 100)}% smaller</span>
                            </div>
                          )}
                        </>
                      )}

                      {/* password for opened archive */}
                      {isOpen && needPw && (
                        <div className="btn-row">
                          <input className="zc-input" type="password" placeholder="Password for protected files" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submitPw()} autoComplete="off" aria-label="Archive password" />
                          <button className="ghost-btn" onClick={submitPw} disabled={!pw || pwBusy}>
                            <i className="bi bi-unlock"></i> {pwBusy ? "Checking…" : "Unlock"}
                          </button>
                        </div>
                      )}

                      {/* top actions */}
                      <div className="btn-row">
                        {mode === "create" ? (
                          <button className="primary-btn" onClick={() => saveArchive()} disabled={saveS.phase === "saving"}>
                            <i className={`bi ${canPick ? "bi-folder-check" : "bi-download"}`}></i> {canPick ? "Save archive…" : "Download archive"}
                          </button>
                        ) : (
                          <>
                            <button className="primary-btn" onClick={() => saveToFolder(false)} disabled={saveS.phase === "saving" || !fileEntries.length}>
                              <i className={`bi ${canDir ? "bi-folder-check" : "bi-download"}`}></i> {canDir ? "Extract all to folder…" : "Download all (ZIP)"}
                            </button>
                            <button className="ghost-btn" onClick={() => saveArchive("tgz")} disabled={saveS.phase === "saving"} title="Convert this archive to TAR.GZ">
                              <i className="bi bi-arrow-left-right"></i> To TAR.GZ
                            </button>
                            <button className="ghost-btn" onClick={() => saveArchive("zip")} disabled={saveS.phase === "saving"} title="Convert this archive to ZIP">
                              <i className="bi bi-arrow-left-right"></i> To ZIP
                            </button>
                          </>
                        )}
                        <button className="ghost-btn" onClick={startVerify} disabled={verify?.state === "running"} title="Read every file and check it against its checksum">
                          <i className="bi bi-shield-check"></i> {verify?.state === "running" ? "Checking…" : "Check integrity"}
                        </button>
                      </div>

                      {verify && verify.state !== "running" && (
                        <p className={verify.state === "ok" ? "saved-note" : "muted"} role="status">
                          {verify.state === "ok" ? (
                            <>
                              <i className="bi bi-check-circle-fill"></i> All {verify.files.toLocaleString("en-US")} files are intact.
                            </>
                          ) : (
                            <>
                              <i className="bi bi-exclamation-triangle-fill" style={{ color: "var(--color3)" }}></i> {verify.bad.length} problem{verify.bad.length > 1 ? "s" : ""}: {verify.bad[0]?.path || "archive"} — {verify.bad[0]?.error}
                            </>
                          )}
                        </p>
                      )}
                      {verify?.state === "running" && (
                        <div className="progress-bar">
                          <div className="progress-fill" style={{ width: `${verify.total ? Math.round((verify.done / verify.total) * 100) : 0}%` }} />
                        </div>
                      )}

                      {saveS.phase === "saving" && (
                        <div className="progress-card">
                          <div className="progress-top">
                            <span className="spinner" aria-hidden="true"></span>
                            <span className="progress-title">Saving {saveS.label}</span>
                            {saveS.pct > 0 && <strong className="progress-pct">{saveS.pct}%</strong>}
                          </div>
                          <div className="progress-bar">
                            <div className="progress-fill" style={{ width: `${saveS.pct || 5}%` }} />
                          </div>
                        </div>
                      )}
                      {saveS.phase === "saved" && (
                        <p className="saved-note">
                          <i className="bi bi-check-circle-fill"></i> {saveS.browser ? " Download started — check your browser's downloads." : ` Saved: ${saveS.label}`}
                        </p>
                      )}

                      {/* browser */}
                      {entries.length > 0 ? (
                        <>
                          <div className="zc-toolbar">
                            <input className="zc-input" type="search" placeholder={`Search ${fileEntries.length.toLocaleString("en-US")} files…`} value={search} onChange={(e) => (setSearch(e.target.value), setRows(SHOW_ROWS))} aria-label="Search files" />
                            <button className="link-btn" onClick={sel.size === fileEntries.length ? () => setSel(new Set()) : selectAll}>
                              {sel.size === fileEntries.length ? "Select none" : "Select all"}
                            </button>
                          </div>

                          <div className="zc-tree" role="tree" aria-label="Archive contents">
                            {flat.slice(0, rows).map(({ node, depth }) => {
                              const idxs = node.dir ? node.files : [node.e.i];
                              const n = idxs.reduce((c, i) => c + (sel.has(i) ? 1 : 0), 0);
                              const state = !idxs.length ? 0 : n === idxs.length ? 2 : n ? 1 : 0;
                              const isCur = !node.dir && cur?.i === node.e.i;
                              return (
                                <div key={node.dir ? node.path : `f${node.e.i}`} className={`zc-row ${isCur ? "sel" : ""}`} style={{ paddingLeft: 8 + depth * 16 }} role="treeitem" aria-expanded={node.dir ? open.has(node.path) : undefined}>
                                  <input
                                    type="checkbox"
                                    className="zc-box"
                                    checked={state === 2}
                                    ref={(el) => el && (el.indeterminate = state === 1)}
                                    disabled={!idxs.length}
                                    onChange={() => toggleSel(idxs, state !== 2)}
                                    aria-label={`Select ${node.name}`}
                                  />
                                  <button className="zc-name" onClick={() => (node.dir ? toggleOpen(node.path) : setCur(node.e))} title={node.path}>
                                    <i className={`bi ${node.dir ? (open.has(node.path) ? "bi-folder2-open" : "bi-folder-fill") : iconFor(node.name)}`}></i>
                                    <span>{node.name}</span>
                                    {!node.dir && node.e.enc && <i className="bi bi-lock-fill zc-lock" title="Password-protected"></i>}
                                  </button>
                                  <small className="zc-size">{fmtBytes(node.dir ? node.size : node.e.size)}</small>
                                </div>
                              );
                            })}
                            {flat.length === 0 && <small className="muted">No files match “{search}”.</small>}
                            {flat.length > rows && (
                              <button className="link-btn" onClick={() => setRows((r) => r + SHOW_ROWS)}>
                                Show more ({(flat.length - rows).toLocaleString("en-US")} left)
                              </button>
                            )}
                          </div>
                          {truncated && <small className="muted">This archive is very large — only the first part of the list is shown. “Extract all” still saves everything.</small>}

                          {sel.size > 0 && (
                            <div className="btn-row">
                              <button className="primary-btn" onClick={() => saveToFolder(true)} disabled={saveS.phase === "saving"}>
                                <i className={`bi ${canDir ? "bi-folder-check" : "bi-download"}`}></i> Save {sel.size.toLocaleString("en-US")} selected ({fmtBytes(selBytes)})
                              </button>
                              <button className="ghost-btn" onClick={() => saveSelectionZip("zip")} disabled={saveS.phase === "saving"}>
                                <i className="bi bi-file-earmark-zip"></i> As ZIP
                              </button>
                              <button className="ghost-btn" onClick={() => saveSelectionZip("tgz")} disabled={saveS.phase === "saving"}>
                                <i className="bi bi-file-earmark-zip"></i> As TAR.GZ
                              </button>
                            </div>
                          )}

                          {/* preview */}
                          {cur && (
                            <div className="zc-preview">
                              <div className="panel-head">
                                <span title={cur.path}>
                                  <i className={`bi ${iconFor(cur.path)}`}></i> {baseOf(cur.path)} · {fmtBytes(cur.size)}
                                </span>
                                <button className="translator-icon-btn" onClick={() => saveOneFile(cur)} disabled={saveS.phase === "saving" || locked} title="Save this file" aria-label={`Save ${baseOf(cur.path)}`}>
                                  <i className={`bi ${canPick ? "bi-folder-check" : "bi-download"}`}></i>
                                </button>
                              </div>
                              <PreviewBoundary resetKey={cur.i} fallback={<Notice icon="bi-exclamation-triangle" title="Cannot show this file" text="Save it to open it with another app." />}>
                                <EntryPreview key={`${jobId}-${cur.i}-${view?.passwordSet}`} jobId={jobId} entry={cur} locked={locked} />
                              </PreviewBoundary>
                            </div>
                          )}
                        </>
                      ) : (
                        <Notice icon="bi-archive" title="No files to list" text={mode === "create" ? "Your archive is ready to save." : "This archive is empty or cannot be browsed."} />
                      )}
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
export default ZipConverter;