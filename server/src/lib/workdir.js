// The private work area. Everything temporary (uploads, outputs, scratch files of every tool)
// lives under ONE directory because we point TMPDIR at it before any route is loaded.
// → one place to wipe on boot, one place to sweep while running.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";

export const workRoot = () => root;
export const uploadDir = () => {
  const d = path.join(root, "uploads");
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function safeToPurge(dir) {
  const parsed = path.parse(dir);
  return dir !== parsed.root && dir !== os.homedir() && dir.split(path.sep).filter(Boolean).length >= 2;
}

export function initWorkdir() {
  root = path.resolve(process.env.WORK_DIR || path.join(os.tmpdir(), "one-ai"));
  fs.mkdirSync(root, { recursive: true });
  if (safeToPurge(root)) {
    // A restart must never resurrect (or leak) somebody else's files.
    for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }
  for (const k of ["TMPDIR", "TMP", "TEMP"]) process.env[k] = root;
  return root;
}

function newestMtime(p, depth = 0) {
  let st;
  try { st = fs.statSync(p); } catch { return 0; }
  let newest = st.mtimeMs;
  if (st.isDirectory() && depth < 3) {
    let names = [];
    try { names = fs.readdirSync(p).slice(0, 200); } catch { /* vanished */ }
    for (const n of names) newest = Math.max(newest, newestMtime(path.join(p, n), depth + 1));
  }
  return newest;
}

/** Safety net: removes anything untouched for `maxAgeMs` (jobs normally clean up long before). */
export function startSweeper({ maxAgeMs, everyMs = 5 * 60_000, onSweep }) {
  const tick = async () => {
    let removed = 0;
    let names = [];
    try { names = await fs.promises.readdir(root); } catch { return; }
    const now = Date.now();
    for (const name of names) {
      const full = path.join(root, name);
      const isUploads = name === "uploads";
      if (isUploads) {
        // uploads are transient: anything older than 30 min is an orphan from an aborted request
        let files = [];
        try { files = await fs.promises.readdir(full); } catch { continue; }
        for (const f of files) {
          if (now - newestMtime(path.join(full, f)) > 30 * 60_000) {
            await fs.promises.rm(path.join(full, f), { recursive: true, force: true }).catch(() => {});
            removed++;
          }
        }
        continue;
      }
      if (now - newestMtime(full) > maxAgeMs) {
        await fs.promises.rm(full, { recursive: true, force: true }).catch(() => {});
        removed++;
      }
    }
    if (removed) onSweep?.(removed);
  };
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => clearInterval(t);
}

export async function wipeWorkdir() {
  if (!root || !safeToPurge(root)) return;
  await Promise.all((await fs.promises.readdir(root).catch(() => [])).map((n) => fs.promises.rm(path.join(root, n), { recursive: true, force: true }).catch(() => {})));
}
