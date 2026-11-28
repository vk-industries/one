#!/usr/bin/env python3
"""
Video background remover (rembg / U2-Net) -> transparent WebM (VP9 + alpha).

Frames are streamed FFmpeg -> model -> FFmpeg through pipes, so no temporary
PNG files are written (much faster and far less disk I/O than frame folders).

Usage:
  python videobgremover.py <input> <output.webm> [--preset fast|balanced|quality]
                           [--max-dim 1280] [--tmp DIR]
  python videobgremover.py --warmup [--preset balanced]   # pre-download the model

stdout protocol (parsed by routes/videobgremover.js):
  META {json}              video info
  PROGRESS <pct> <text>    progress updates
  DONE <path>
Fatal errors are written to stderr as "FATAL: <message>".

Exit codes: 0 ok | 1 failed | 2 bad usage | 3 missing python deps | 4 missing ffmpeg
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

# ---------- CONFIG ----------
PRESETS = {
    # model: rembg model | deadline/cpu_used/crf: libvpx-vp9 speed and quality
    "fast":     {"model": "u2netp", "deadline": "realtime", "cpu_used": "8", "crf": "34"},
    "balanced": {"model": "u2net",  "deadline": "realtime", "cpu_used": "6", "crf": "30"},
    "quality":  {"model": "u2net",  "deadline": "good",     "cpu_used": "2", "crf": "24"},
}
DEFAULT_PRESET = "balanced"
DEFAULT_MAX_DIM = 1280  # longest side of the output, in pixels (0 = keep original)
# ----------------------------


def emit(line):
    print(line, flush=True)


def progress(pct, msg):
    emit(f"PROGRESS {max(0, min(100, int(pct)))} {msg}")


def file_tail(path, limit=1200):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - limit))
            return f.read().decode("utf-8", "replace").strip()
    except OSError:
        return ""


def run(cmd, label):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError(f"{label} failed: {(p.stderr or '').strip()[-600:]}")
    return p.stdout


def parse_rate(text):
    try:
        if "/" in text:
            n, d = text.split("/")
            n, d = float(n), float(d)
            return n / d if d else 0.0
        return float(text)
    except (ValueError, TypeError, AttributeError):
        return 0.0


def pick_rate(stream):
    for key in ("avg_frame_rate", "r_frame_rate"):
        txt = stream.get(key) or ""
        fps = parse_rate(txt)
        if 1 <= fps <= 120:
            return txt, fps
    return "30", 30.0


def to_float(v):
    try:
        return float(v)
    except (ValueError, TypeError):
        return 0.0


def probe_video(path):
    raw = run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_streams", "-show_format", "-of", "json", path],
        "ffprobe",
    )
    data = json.loads(raw or "{}")
    streams = data.get("streams") or []
    if not streams:
        raise RuntimeError("No video stream found in this file")
    s = streams[0]
    fmt = data.get("format") or {}

    w, h = int(s.get("width") or 0), int(s.get("height") or 0)
    if w <= 0 or h <= 0:
        raise RuntimeError("Could not read the video dimensions")

    # phone videos are often stored rotated; FFmpeg auto-rotates on decode
    rotation = 0
    try:
        rotation = int(float((s.get("tags") or {}).get("rotate") or 0))
    except (ValueError, TypeError):
        pass
    for sd in s.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                rotation = int(float(sd["rotation"]))
            except (ValueError, TypeError):
                pass
    if abs(rotation) % 180 == 90:
        w, h = h, w

    rate_str, fps = pick_rate(s)
    duration = to_float(s.get("duration")) or to_float(fmt.get("duration"))
    nb = str(s.get("nb_frames") or "")
    frames = int(nb) if nb.isdigit() else 0
    if not frames and duration:
        frames = int(round(duration * fps))

    return {"width": w, "height": h, "rate": rate_str, "fps": fps,
            "duration": duration, "frames": frames}


def has_audio(path):
    try:
        out = run(["ffprobe", "-v", "error", "-select_streams", "a:0",
                   "-show_entries", "stream=codec_type", "-of", "csv=p=0", path], "probe-audio")
        return bool(out.strip())
    except RuntimeError:
        return False


def has_alpha(path):
    try:
        raw = run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                   "-show_streams", "-of", "json", path], "probe-alpha")
        s = (json.loads(raw).get("streams") or [{}])[0]
    except Exception:
        return False
    tags = {str(k).lower(): str(v) for k, v in (s.get("tags") or {}).items()}
    # native vp9 decoder reports yuv420p + alpha_mode tag; libvpx reports yuva420p
    return "a" in (s.get("pix_fmt") or "") or tags.get("alpha_mode") == "1"


def target_size(w, h, max_dim):
    scale = 1.0
    if max_dim and max(w, h) > max_dim:
        scale = max_dim / float(max(w, h))
    tw = max(2, int(w * scale) // 2 * 2)  # yuva420p needs even dimensions
    th = max(2, int(h * scale) // 2 * 2)
    return tw, th


def require_tools():
    for name in ("ffmpeg", "ffprobe"):
        if shutil.which(name) is None:
            raise FileNotFoundError(f"'{name}' not found on PATH. Install FFmpeg and restart the server.")
    encoders = run(["ffmpeg", "-hide_banner", "-encoders"], "ffmpeg-encoders")
    if "libvpx-vp9" not in encoders:
        raise FileNotFoundError("This FFmpeg build has no libvpx-vp9 encoder (needed for transparent WebM).")


def _terminate(_signum, _frame):
    raise SystemExit(143)


def main():
    ap = argparse.ArgumentParser(description="Remove video background -> transparent WebM")
    ap.add_argument("input", nargs="?")
    ap.add_argument("output", nargs="?")
    ap.add_argument("--preset", default=DEFAULT_PRESET, choices=sorted(PRESETS))
    ap.add_argument("--max-dim", type=int, default=DEFAULT_MAX_DIM)
    ap.add_argument("--tmp", default=None, help="parent folder for scratch files")
    ap.add_argument("--warmup", action="store_true", help="download the model and exit")
    args = ap.parse_args()
    cfg = PRESETS[args.preset]

    try:
        import numpy as np
        from PIL import Image
        from rembg import new_session, remove
    except ImportError as e:
        print(f"FATAL: Missing Python packages ({e}). "
              f"Install with: pip install \"rembg[cpu]\" pillow numpy", file=sys.stderr)
        sys.exit(3)

    if args.warmup:
        new_session(cfg["model"])
        emit(f"Model ready: {cfg['model']}")
        return

    if not args.input or not args.output:
        print("Usage: videobgremover.py <input> <output.webm> [options]", file=sys.stderr)
        sys.exit(2)
    in_path, out_path = args.input, args.output
    if not os.path.isfile(in_path):
        print(f"FATAL: Input not found: {in_path}", file=sys.stderr)
        sys.exit(2)

    try:
        require_tools()
    except FileNotFoundError as e:
        print(f"FATAL: {e}", file=sys.stderr)
        sys.exit(4)

    try:
        signal.signal(signal.SIGTERM, _terminate)
    except (ValueError, OSError):
        pass

    work = tempfile.mkdtemp(prefix="vbg-py-", dir=args.tmp or None)
    procs = []
    logs = []
    try:
        # 1. Inspect the source
        progress(2, "Reading video")
        info = probe_video(in_path)
        tw, th = target_size(info["width"], info["height"], args.max_dim)
        emit("META " + json.dumps({
            "width": tw, "height": th,
            "sourceWidth": info["width"], "sourceHeight": info["height"],
            "fps": round(info["fps"], 2), "frames": info["frames"],
            "duration": round(info["duration"], 2),
        }))

        # 2. Load the model (first run downloads it once)
        progress(4, f"Loading AI model ({cfg['model']})")
        session = new_session(cfg["model"])

        # 3. Decoder -> model -> encoder, all through pipes
        frame_size = tw * th * 3
        dec_log = open(os.path.join(work, "decode.log"), "wb")
        enc_log = open(os.path.join(work, "encode.log"), "wb")
        logs += [dec_log, enc_log]
        video_only = os.path.join(work, "video.webm")

        dec = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-nostdin", "-i", in_path,
             "-an", "-sn", "-dn",
             "-vf", f"fps={info['rate']},scale={tw}:{th}:flags=bicubic",
             "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
            stdout=subprocess.PIPE, stderr=dec_log, bufsize=frame_size,
        )
        procs.append(dec)

        enc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y",
             "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{tw}x{th}",
             "-framerate", info["rate"], "-i", "-",
             "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p",
             "-b:v", "0", "-crf", cfg["crf"],
             "-deadline", cfg["deadline"], "-cpu-used", cfg["cpu_used"],
             "-row-mt", "1", "-tile-columns", "2", "-auto-alt-ref", "0",
             "-an", "-f", "webm", video_only],
            stdin=subprocess.PIPE, stderr=enc_log,
        )
        procs.append(enc)

        total = info["frames"]
        done = 0
        started = time.time()
        last_report = 0.0
        progress(8, "Removing background")

        while True:
            buf = dec.stdout.read(frame_size)
            if len(buf) < frame_size:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape(th, tw, 3)

            mask = remove(Image.fromarray(frame), session=session, only_mask=True)
            if mask.size != (tw, th):
                mask = mask.resize((tw, th))
            alpha = np.asarray(mask.convert("L"), dtype=np.uint8)

            rgba = np.empty((th, tw, 4), dtype=np.uint8)
            rgba[..., :3] = frame
            rgba[..., 3] = alpha
            rgba[alpha < 2, :3] = 0  # fully transparent pixels cost no bitrate

            try:
                enc.stdin.write(rgba.tobytes())
            except (BrokenPipeError, OSError):
                raise RuntimeError("Encoder stopped unexpectedly: " + file_tail(os.path.join(work, "encode.log")))

            done += 1
            now = time.time()
            if now - last_report >= 0.4:
                last_report = now
                rate = done / max(now - started, 0.001)
                if total:
                    pct = 8 + 87 * min(done / total, 0.999)
                    label = f"Removing background · frame {done}/{total} · {rate:.1f} fps"
                else:
                    pct = min(94, 8 + done / 10)
                    label = f"Removing background · frame {done} · {rate:.1f} fps"
                progress(pct, label)

        if done == 0:
            raise RuntimeError("No frames could be decoded: " + (file_tail(os.path.join(work, "decode.log")) or "unsupported file"))

        enc.stdin.close()
        progress(96, "Encoding transparent WebM")
        if enc.wait() != 0:
            raise RuntimeError("Encoding failed: " + file_tail(os.path.join(work, "encode.log")))
        dec.wait()

        if not os.path.exists(video_only) or os.path.getsize(video_only) == 0:
            raise RuntimeError("Encoder produced an empty file")
        if not has_alpha(video_only):
            raise RuntimeError("Encoder dropped the alpha channel (transparency)")

        # 4. Keep the original audio when there is any (falls back to video-only)
        final = video_only
        if has_audio(in_path):
            progress(98, "Adding original audio")
            with_audio = os.path.join(work, "with-audio.webm")
            try:
                run(["ffmpeg", "-v", "error", "-y", "-i", video_only, "-i", in_path,
                     "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
                     "-c:a", "libopus", "-b:a", "128k", "-shortest", "-f", "webm", with_audio],
                    "mux-audio")
                if os.path.getsize(with_audio) > 0 and has_alpha(with_audio):
                    final = with_audio
            except RuntimeError:
                pass

        shutil.move(final, out_path)
        progress(100, "Done")
        emit(f"DONE {out_path}")

    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"FATAL: {e}", file=sys.stderr, flush=True)
        sys.exit(1)
    finally:
        for p in procs:
            try:
                if p.stdin:
                    p.stdin.close()
            except Exception:  # noqa: BLE001
                pass
            if p.poll() is None:
                p.kill()
        for f in logs:
            try:
                f.close()
            except Exception:  # noqa: BLE001
                pass
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()