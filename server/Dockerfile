# syntax=docker/dockerfile:1.7
# ONE.AI API – production image for Render (or any Docker host).
#
# Python 3.12 is used on purpose: it is the version the Python packages in requirements.txt were
# developed and tested with. Node 22 is copied in from the official Node image.
#
#  1. node_deps : npm packages (production only)
#  2. py_build  : virtualenv + the AI models downloaded INTO the image (no download on cold start)
#  3. runtime   : python:3.12-slim + media/office tooling + node + our code, running as a normal user

# ───────────── 1. npm packages ─────────────
FROM node:22-bookworm-slim AS node_deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ───────────── 2. python env + models ─────────────
FROM python:3.12-slim-bookworm AS py_build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
COPY requirements.txt /tmp/requirements.txt
RUN /opt/venv/bin/pip install -r /tmp/requirements.txt

# Models: isnet-general-use (image tool default, ~170 MB) + u2net/u2netp (video tool presets).
# If you set REMBG_MODEL to something else in render.yaml, add it to this list.
ARG REMBG_MODELS="isnet-general-use u2net u2netp"
ENV U2NET_HOME=/opt/models
COPY services/rembg_worker.py /tmp/rembg_worker.py
RUN mkdir -p /opt/models && for m in $REMBG_MODELS; do REMBG_MODEL=$m /opt/venv/bin/python /tmp/rembg_worker.py --download; done

# ───────────── 3. runtime ─────────────
FROM python:3.12-slim-bookworm AS runtime
ENV DEBIAN_FRONTEND=noninteractive
# ffmpeg (media) · LibreOffice (Office ↔ PDF) · poppler (PDF → text/images) · tesseract (OCR) · 7-zip (archives)
# fonts (real glyphs in converted documents and video text overlays) · tini (reaps child processes) · curl (health check)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tini curl libstdc++6 \
      ffmpeg \
      libreoffice-writer libreoffice-calc libreoffice-impress libreoffice-core \
      poppler-utils tesseract-ocr tesseract-ocr-eng \
      p7zip-full \
      fonts-dejavu-core fonts-liberation fonts-noto-core fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 app

COPY --from=node_deps /usr/local/bin/node /usr/local/bin/node
COPY --from=py_build /opt/venv /opt/venv
COPY --from=py_build /opt/models /opt/models

ENV NODE_ENV=production \
    PYTHON_BIN=/opt/venv/bin/python \
    YTDLP_PATH=/opt/venv/bin/yt-dlp \
    U2NET_HOME=/opt/models \
    FONT_FILE=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf \
    WORK_DIR=/tmp/one-ai \
    PORT=10000 \
    HOME=/home/app

WORKDIR /app
COPY --from=node_deps --chown=app:app /app/node_modules ./node_modules
COPY --chown=app:app . .
RUN mkdir -p /tmp/one-ai && chown -R app:app /tmp/one-ai

# Unprivileged user; /tmp/one-ai is the only place that is written to (and it is wiped on every start).
USER app

EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
