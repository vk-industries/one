#!/usr/bin/env python3
"""
Persistent background-removal worker (rembg / ONNX, CPU).

Why a worker: importing rembg and loading the model takes 5-30 s. Doing that on every request
is the single biggest source of latency, so Node starts this process ONCE, the model stays in
memory, and each image then costs about a second.

Protocol (JSON lines):
  stdout  {"event":"ready","model":"..."}                       after the model is loaded
          {"id":N,"ok":true} | {"id":N,"ok":false,"error":".."}  one per request
  stdin   {"id":N,"input":"/path/in.png","output":"/path/out.png","matting":false}

Usage:
  rembg_worker.py             run as a worker
  rembg_worker.py --download  only fetch the model (used while building the Docker image)

Env: REMBG_MODEL (default isnet-general-use), REMBG_MAX_DIM (default 4096), U2NET_HOME (model cache dir)
"""
import json
import os
import sys

MODEL = os.environ.get("REMBG_MODEL", "isnet-general-use")
MAX_DIM = int(os.environ.get("REMBG_MAX_DIM", "4096"))


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    try:
        from PIL import Image, ImageOps
        from rembg import new_session, remove

        session = new_session(MODEL)
    except Exception as e:  # missing deps, no model, no network on first download...
        emit({"event": "fatal", "error": f"AI engine could not start: {e}"})
        return 1

    if "--download" in sys.argv:
        print(f"model {MODEL} ready", file=sys.stderr)
        return 0

    try:  # first inference initialises lazy buffers; do it now, not on a user's request
        remove(Image.new("RGB", (64, 64), (255, 255, 255)), session=session)
    except Exception:
        pass
    emit({"event": "ready", "model": MODEL})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            img = Image.open(req["input"])
            img = ImageOps.exif_transpose(img)  # phones store rotation in EXIF
            if max(img.size) > MAX_DIM:  # bounds RAM and time for huge photos
                img.thumbnail((MAX_DIM, MAX_DIM), Image.LANCZOS)
            img = img.convert("RGB") if img.mode not in ("RGB", "RGBA") else img
            result = remove(img, session=session, alpha_matting=bool(req.get("matting")))
            result.save(req["output"], "PNG", compress_level=3)  # level 3: ~2x faster than default, slightly larger
            emit({"id": rid, "ok": True})
        except Exception as e:
            emit({"id": rid, "ok": False, "error": f"Could not process this image ({type(e).__name__})."})
    return 0


if __name__ == "__main__":
    sys.exit(main())
