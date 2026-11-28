#!/usr/bin/env python3
"""
File merger: video, audio, PDF, DOCX.
Usage:
  merger.py probe <files...>
  merger.py merge <files...> --output <path> --mode auto|copy|reencode
"""
import sys, os, json, subprocess, tempfile
from pathlib import Path

def log(msg): print(msg, flush=True)
def progress(pct, msg): print(f"PROGRESS {pct} {msg}", flush=True)

# ---------- Probe ----------
def probe(files):
    result = {"types": [], "video": None, "audio": None, "pdf": None, "docx": None}
    for f in files:
        ext = Path(f).suffix.lower()
        if ext in (".mp4", ".webm", ".mkv", ".mov", ".avi"):
            result["types"].append("video")
        elif ext in (".mp3", ".wav", ".aac", ".ogg", ".flac"):
            result["types"].append("audio")
        elif ext == ".pdf":
            result["types"].append("pdf")
        elif ext in (".docx", ".doc"):
            result["types"].append("docx")
        else:
            result["types"].append("unknown")

    # Probe first media file for codec info
    media = [f for f in files if Path(f).suffix.lower() in (".mp4", ".webm", ".mkv", ".mov", ".avi", ".mp3", ".wav", ".aac", ".ogg")]
    if media:
        try:
            out = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "v:0",
                 "-show_entries", "stream=codec_name,width,height,r_frame_rate",
                 "-of", "json", media[0]],
                capture_output=True, text=True
            ).stdout
            data = json.loads(out)
            if data.get("streams"):
                s = data["streams"][0]
                result["video"] = {
                    "codec": s.get("codec_name"),
                    "width": s.get("width"),
                    "height": s.get("height"),
                    "fps": s.get("r_frame_rate"),
                }
        except Exception as e:
            result["probe_error"] = str(e)

    result["all_same_type"] = len(set(result["types"])) == 1
    return result

# ---------- Merge dispatcher ----------
def merge(files, output_base, mode):
    exts = {Path(f).suffix.lower() for f in files}
    types = set()
    for e in exts:
        if e in (".mp4", ".webm", ".mkv", ".mov", ".avi"): types.add("video")
        elif e in (".mp3", ".wav", ".aac", ".ogg", ".flac"): types.add("audio")
        elif e == ".pdf": types.add("pdf")
        elif e in (".docx", ".doc"): types.add("docx")

    if len(types) > 1:
        raise RuntimeError(f"Mixed types not supported: {types}. Merge same-type files only.")

    t = types.pop()
    progress(20, f"Merging {len(files)} {t} files...")

    if t in ("video", "audio"):
        return merge_media(files, output_base, mode, t)
    elif t == "pdf":
        return merge_pdf(files, output_base)
    elif t == "docx":
        return merge_docx(files, output_base)
    else:
        raise RuntimeError("Unsupported file type")

# ---------- Media (video/audio) ----------
def merge_media(files, output_base, mode, kind):
    # Determine output extension
    first_ext = Path(files[0]).suffix.lower()
    ext = first_ext if first_ext in (".mp4", ".mkv", ".webm", ".mp3", ".wav", ".aac", ".ogg") else ".mp4"
    output = output_base + ext

    if mode == "copy" or mode == "auto":
        # Try concat demuxer with stream copy
        list_file = output_base + ".txt"
        with open(list_file, "w", encoding="utf-8") as f:
            for fp in files:
                # Escape single quotes in path
                safe = str(Path(fp).resolve()).replace("'", "'\\''")
                f.write(f"file '{safe}'\n")

        cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", list_file, "-c", "copy", output]
        log(f"[copy] {' '.join(cmd)}")
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode == 0 and os.path.getsize(output) > 0:
            progress(100, "Done (stream copy, zero loss)")
            return output
        if mode == "copy":
            raise RuntimeError(f"Stream copy failed: {r.stderr[-300:]}")
        log("[auto] Copy failed, falling back to re-encode")

    # Re-encode via concat filter
    progress(40, "Re-encoding (codecs differ)...")
    inputs = []
    for fp in files:
        inputs.extend(["-i", fp])

    n = len(files)
    if kind == "video":
        filter_parts = []
        for i in range(n):
            filter_parts.append(f"[{i}:v:0]setpts=PTS-STARTPTS[v{i}]")
        concat_inputs = "".join(f"[v{i}]" for i in range(n))
        filter_complex = ";".join(filter_parts) + f";{concat_inputs}concat=n={n}:v=1:a=0[outv]"
        cmd = ["ffmpeg", "-y"] + inputs + [
            "-filter_complex", filter_complex,
            "-map", "[outv]",
            "-c:v", "libx264", "-crf", "20", "-preset", "fast",
            output
        ]
    else:  # audio
        filter_parts = []
        for i in range(n):
            filter_parts.append(f"[{i}:a:0]asetpts=PTS-STARTPTS[a{i}]")
        concat_inputs = "".join(f"[a{i}]" for i in range(n))
        filter_complex = ";".join(filter_parts) + f";{concat_inputs}concat=n={n}:v=0:a=1[outa]"
        cmd = ["ffmpeg", "-y"] + inputs + [
            "-filter_complex", filter_complex,
            "-map", "[outa]",
            "-c:a", "aac", "-b:a", "192k",
            output
        ]

    log(f"[reencode] {' '.join(cmd[:8])}...")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"Re-encode failed: {r.stderr[-400:]}")
    progress(100, "Done (re-encoded)")
    return output

# ---------- PDF ----------
def merge_pdf(files, output_base):
    try:
        from pypdf import PdfWriter
    except ImportError:
        raise RuntimeError("pip install pypdf")

    output = output_base + ".pdf"
    writer = PdfWriter()
    for fp in files:
        writer.append(fp)
    with open(output, "wb") as f:
        writer.write(f)
    writer.close()
    progress(100, "Done (PDF merged)")
    return output

# ---------- DOCX ----------
def merge_docx(files, output_base):
    try:
        from docx import Document
    except ImportError:
        raise RuntimeError("pip install python-docx")

    output = output_base + ".docx"
    merged = Document()
    for fp in files:
        doc = Document(fp)
        for para in doc.paragraphs:
            merged.add_paragraph(para.text)
    merged.save(output)
    progress(100, "Done (DOCX merged, text only)")
    return output

# ---------- CLI ----------
if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: merger.py probe|merge ...", file=sys.stderr)
        sys.exit(2)

    action = sys.argv[1]
    if action == "probe":
        files = sys.argv[2:]
        print(json.dumps(probe(files)))
    elif action == "merge":
        args = sys.argv[2:]
        files, output_base, mode = [], None, "auto"
        i = 0
        while i < len(args):
            if args[i] == "--output":
                output_base = args[i+1]; i += 2
            elif args[i] == "--mode":
                mode = args[i+1]; i += 2
            else:
                files.append(args[i]); i += 1
        if not output_base:
            print("Missing --output", file=sys.stderr)
            sys.exit(2)
        try:
            out = merge(files, output_base, mode)
            print(f"DONE {out}")
        except Exception as e:
            print(f"FATAL: {e}", file=sys.stderr)
            sys.exit(1)