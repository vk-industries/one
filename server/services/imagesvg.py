#!/usr/bin/env python3
"""Raster -> SVG with vtracer. Usage: imagesvg.py <input> <output.svg>
Large inputs are down-scaled first (vtracer's cost grows with pixel count) - env SVG_MAX_DIM, default 2500."""
import os
import sys
import tempfile

import vtracer

MAX_DIM = int(os.environ.get("SVG_MAX_DIM", "2500"))


def prepare(path):
    """Decode with Pillow so WebP/BMP/GIF/EXIF-rotated files work, and bound the size."""
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return path, None
    img = ImageOps.exif_transpose(Image.open(path))
    if max(img.size) > MAX_DIM:
        img.thumbnail((MAX_DIM, MAX_DIM), Image.LANCZOS)
    img = img.convert("RGBA")
    tmp = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
    tmp.close()
    img.save(tmp.name, "PNG", compress_level=1)
    return tmp.name, tmp.name


def main():
    if len(sys.argv) != 3:
        print("Usage: imagesvg.py <input> <output>", file=sys.stderr)
        return 2
    src, out = sys.argv[1], sys.argv[2]
    prepared, tmp = prepare(src)
    try:
        vtracer.convert_image_to_svg_py(
            prepared, out,
            colormode="color", hierarchical="stacked", mode="spline",
            filter_speckle=4, color_precision=6, layer_difference=16,
            corner_threshold=60, length_threshold=4.0, max_iterations=10,
            splice_threshold=45, path_precision=3,
        )
    finally:
        if tmp and os.path.exists(tmp):
            os.remove(tmp)
    print("DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
