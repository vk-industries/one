#!/usr/bin/env python3
"""
server/services/linkqr.py  -  media worker for the Link-to-QR feature.

Called by routes/linkqr.js as:  python3 linkqr.py <command> [args]
Every command prints ONE JSON line on stdout (the result) and human-readable
progress on stderr (prefixed [linkqr.py], forwarded to the server terminal).

Commands
  check                       -> report python / Pillow / ffmpeg availability
  image <in> <out.jpg>        -> normalise the AR trigger image (EXIF rotate, flatten
                                 alpha, max 1024px, JPEG) + score how well it will
                                 TRACK in AR (edges, contrast, entropy, coverage)
  video <in> <out.mp4>        -> make any video phone-safe: H.264 + AAC + faststart.
                                 Fast remux when already compatible, else transcode.

Exit codes: 0 ok | 2 bad input (fatal, user must fix) | 3 tool unavailable
(Node then falls back to a plain copy and logs a warning).

Optional deps:  pip install Pillow      (image command)
                ffmpeg + ffprobe in PATH (video command)
"""
import json
import math
import os
import shutil
import subprocess
import sys
import time

T0 = time.time()


def log(msg):
    print(f"[linkqr.py] {msg}", file=sys.stderr, flush=True)


def emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()
    sys.exit(code)


def fatal(msg):
    log(f"✖ {msg}")
    emit({"ok": False, "fatal": True, "error": msg}, 2)


def unavailable(msg):
    log(f"⚠ {msg}")
    emit({"ok": False, "unavailable": True, "error": msg}, 3)


# --------------------------------------------------------------------------- check
def cmd_check():
    info = {"ok": True, "python": sys.version.split()[0],
            "ffmpeg": bool(shutil.which("ffmpeg")), "ffprobe": bool(shutil.which("ffprobe"))}
    try:
        import PIL
        info["pillow"] = PIL.__version__
    except Exception:
        info["pillow"] = None
    emit(info)


# --------------------------------------------------------------------------- image
def cmd_image(src, dst):
    try:
        from PIL import Image, ImageFilter, ImageOps, ImageStat
    except Exception:
        unavailable("Pillow not installed (pip install Pillow)")

    try:
        im = Image.open(src)
        im.load()
    except Exception as e:
        fatal(f"Trigger image is not a valid image: {e}")

    im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    im = im.convert("RGB")

    w0, h0 = im.size
    longest = max(w0, h0)
    if longest > 1024:
        r = 1024 / longest
        im = im.resize((max(1, round(w0 * r)), max(1, round(h0 * r))), Image.LANCZOS)
    w, h = im.size

    gray = im.convert("L")
    contrast = ImageStat.Stat(gray).stddev[0]
    edges = gray.filter(ImageFilter.FIND_EDGES)
    edge_mean = ImageStat.Stat(edges).mean[0]

    hist = gray.histogram()
    total = float(sum(hist)) or 1.0
    entropy = -sum((c / total) * math.log2(c / total) for c in hist if c)

    # feature coverage: share of 6x6 grid cells that contain real detail
    cells, good = 6, 0
    cw, ch = max(1, w // cells), max(1, h // cells)
    for gy in range(cells):
        for gx in range(cells):
            box = (gx * cw, gy * ch, min(w, (gx + 1) * cw), min(h, (gy + 1) * ch))
            if ImageStat.Stat(edges.crop(box)).mean[0] > 6:
                good += 1
    coverage = good / (cells * cells)

    score = round(100 * (0.35 * min(1, edge_mean / 18) + 0.25 * min(1, contrast / 60)
                         + 0.20 * min(1, entropy / 7) + 0.20 * coverage))
    rating = "Excellent" if score >= 75 else "Good" if score >= 55 else "Fair" if score >= 35 else "Poor"

    tips = []
    if min(w0, h0) < 300:
        tips.append("Image is small - use at least 500px on the short side.")
    if contrast < 35:
        tips.append("Low contrast - pick a bolder image.")
    if coverage < 0.5:
        tips.append("Detail is concentrated in one area - AR tracking works best with texture across the whole image.")
    if edge_mean < 6:
        tips.append("Very few edges/corners - avoid flat colours, gradients and plain logos.")
    if max(w, h) / max(1, min(w, h)) > 3:
        tips.append("Extreme aspect ratio - tracking is steadier on near-square or 4:3 images.")

    try:
        im.save(dst, "JPEG", quality=90, optimize=True)
    except Exception as e:
        fatal(f"Could not save trigger image: {e}")

    log(f"✔ image {w0}x{h0} -> {w}x{h}, track score {score} ({rating}) in {time.time() - T0:.2f}s")
    emit({"ok": True, "width": w, "height": h, "score": score, "rating": rating,
          "tips": tips, "bytes": os.path.getsize(dst)})


# --------------------------------------------------------------------------- video
def run(cmd, timeout=900):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def cmd_video(src, dst):
    if not shutil.which("ffprobe") or not shutil.which("ffmpeg"):
        unavailable("ffmpeg/ffprobe not found in PATH")

    p = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", src], 60)
    if p.returncode != 0:
        fatal("Video file is corrupt or unsupported")
    try:
        data = json.loads(p.stdout)
    except Exception:
        fatal("Could not read video metadata")

    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v:
        fatal("File has no video track")

    codec, pix = v.get("codec_name"), v.get("pix_fmt")
    vw, vh = int(v.get("width", 0)), int(v.get("height", 0))
    duration = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
    if duration <= 0 or codec in ("png", "mjpeg", "gif", "bmp", "webp"):
        fatal("That file is an image, not a playable video")
    warnings = []
    if duration > 180:
        warnings.append(f"Video is {duration:.0f}s long - short loops (<60s) feel better in AR.")

    compatible_v = codec == "h264" and pix == "yuv420p" and max(vw, vh) <= 1920
    compatible_a = a is None or a.get("codec_name") in ("aac", "mp3")

    if compatible_v and compatible_a:
        action = "remux"
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
               "-c", "copy", "-movflags", "+faststart", dst]
    elif compatible_v:
        action = "audio-transcode"
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
               "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", dst]
    else:
        action = "transcode"
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
               "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264", "-preset", "veryfast",
               "-crf", "25", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
               "-movflags", "+faststart", dst]
    log(f"video {codec}/{pix} {vw}x{vh} {duration:.1f}s -> {action}")

    try:
        r = run(cmd)
    except subprocess.TimeoutExpired:
        fatal("Video conversion timed out - try a shorter or smaller video")
    if r.returncode != 0 or not os.path.exists(dst):
        fatal("Video conversion failed: " + (r.stderr.strip().splitlines() or ["unknown error"])[-1])

    log(f"✔ video {action} done in {time.time() - T0:.2f}s ({os.path.getsize(dst) / 1e6:.1f} MB)")
    emit({"ok": True, "action": action, "codec": codec, "width": vw, "height": vh,
          "duration": round(duration, 1), "bytes": os.path.getsize(dst), "warnings": warnings})


# --------------------------------------------------------------------------- main
if __name__ == "__main__":
    a = sys.argv[1:]
    try:
        if a[:1] == ["check"]:
            cmd_check()
        elif a[:1] == ["image"] and len(a) == 3:
            cmd_image(a[1], a[2])
        elif a[:1] == ["video"] and len(a) == 3:
            cmd_video(a[1], a[2])
        else:
            fatal("usage: linkqr.py check | image <in> <out> | video <in> <out>")
    except SystemExit:
        raise
    except Exception as e:  # never leave Node without a JSON line
        log(f"✖ unexpected: {e!r}")
        emit({"ok": False, "unavailable": True, "error": repr(e)}, 3)