import { spawn } from "node:child_process";
import path from "node:path";
import { HttpError } from "./http.js";

const dir = process.env.FFMPEG_LOCATION || "";
const bin = (n) => (dir ? path.join(dir, n) : n);
export const FFMPEG = bin("ffmpeg");
export const FFPROBE = bin("ffprobe");

function collect(cmd, args, { timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(t); reject(e.code === "ENOENT" ? new HttpError(503, "Media engine (ffmpeg) is not installed on this server.") : e); });
    p.on("close", (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").slice(-3).join(" ") || `exit ${code}`)); });
  });
}

/** { duration, hasAudio, hasVideo, width, height } – fast (~50 ms). */
export async function probe(file) {
  const raw = await collect(FFPROBE, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file]);
  const j = JSON.parse(raw || "{}");
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  return { duration: Number(j.format?.duration) || 0, hasAudio: streams.some((s) => s.codec_type === "audio"), hasVideo: !!v, width: v?.width || 0, height: v?.height || 0 };
}

/**
 * Runs ffmpeg with machine-readable progress. onProgress(0..1) is called as encoding advances,
 * which is what drives the live progress bar in the UI.
 */
export function runFfmpeg(args, { durationSec = 0, onProgress, timeoutMs = 30 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "", buf = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new HttpError(504, "Processing took too long and was stopped.")); }, timeoutMs);
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const m = line.match(/^out_time_(?:us|ms)=(\d+)/);
        if (m && durationSec > 0 && onProgress) onProgress(Math.min(0.99, Number(m[1]) / 1e6 / durationSec));
      }
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    p.on("error", (e) => { clearTimeout(t); reject(e.code === "ENOENT" ? new HttpError(503, "Media engine (ffmpeg) is not installed on this server.") : e); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) return resolve();
      reject(new Error(err.trim().split("\n").slice(-2).join(" ") || `ffmpeg exit ${code}`));
    });
  });
}
