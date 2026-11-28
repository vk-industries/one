// Client-side image compositing for the background remover (no server involved, nothing uploaded).

export const loadBitmap = async (src) => {
  if (src instanceof Blob) return createImageBitmap(src);
  const blob = await (await fetch(src)).blob();
  return createImageBitmap(blob);
};

/** Bounding box of the non-transparent pixels, found on a down-scaled copy for speed. */
export function trimBounds(bitmap, threshold = 8) {
  const max = 600;
  const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > threshold) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { x: 0, y: 0, w: bitmap.width, h: bitmap.height };
  const pad = Math.ceil(1 / k);
  const x = Math.max(0, Math.floor(x0 / k) - pad), y = Math.max(0, Math.floor(y0 / k) - pad);
  return { x, y, w: Math.min(bitmap.width - x, Math.ceil((x1 + 1) / k) + pad - x), h: Math.min(bitmap.height - y, Math.ceil((y1 + 1) / k) + pad - y) };
}

const RATIOS = { '1:1': 1, '4:5': 4 / 5, '3:4': 3 / 4, '16:9': 16 / 9, '9:16': 9 / 16 };

function blurInto(ctx, img, w, h, radius) {
  // cover-fit the original, blurred
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s, dh = img.height * s, dx = (w - dw) / 2, dy = (h - dh) / 2;
  if ('filter' in ctx) {
    ctx.save();
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(img, dx - radius * 2, dy - radius * 2, dw + radius * 4, dh + radius * 4);
    ctx.restore();
  } else { // Safari fallback: shrink then enlarge
    const t = document.createElement('canvas');
    t.width = Math.max(8, Math.round(w / (radius * 1.2))); t.height = Math.max(8, Math.round(h / (radius * 1.2)));
    t.getContext('2d').drawImage(img, 0, 0, t.width, t.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(t, 0, 0, w, h);
  }
}

/**
 * Compose the cut-out subject onto a background and a canvas size.
 * opts: { bg: {type:'transparent'|'color'|'gradient'|'blur'|'image', color, from, to, image}, original, crop, padding(0-40 %), fit:'original'|'1:1'…, maxSide }
 */
export function composeImage(subject, opts = {}, target) {
  const { bg = { type: 'transparent' }, original, crop = false, padding = 0, fit = 'original', maxSide = 4096 } = opts;
  const box = crop ? trimBounds(subject) : { x: 0, y: 0, w: subject.width, h: subject.height };
  const pad = Math.round((Math.max(box.w, box.h) * padding) / 100);
  let cw = box.w + pad * 2, ch = box.h + pad * 2;
  if (fit !== 'original' && RATIOS[fit]) {
    const r = RATIOS[fit];
    if (cw / ch > r) ch = Math.round(cw / r); else cw = Math.round(ch * r);
  }
  const k = Math.min(1, maxSide / Math.max(cw, ch));
  const W = Math.max(1, Math.round(cw * k)), H = Math.max(1, Math.round(ch * k));
  const kFull = Math.min(1, 4096 / Math.max(cw, ch));
  const canvas = target || document.createElement('canvas');
  canvas.fullSize = [Math.round(cw * kFull), Math.round(ch * kFull)];
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  if (bg.type === 'color') { ctx.fillStyle = bg.color || '#fff'; ctx.fillRect(0, 0, W, H); }
  else if (bg.type === 'gradient') { const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, bg.from); g.addColorStop(1, bg.to); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
  else if (bg.type === 'blur' && original) blurInto(ctx, original, W, H, Math.max(6, Math.round(Math.max(W, H) / 60)));
  else if (bg.type === 'image' && bg.image) {
    const s = Math.max(W / bg.image.width, H / bg.image.height);
    ctx.drawImage(bg.image, (W - bg.image.width * s) / 2, (H - bg.image.height * s) / 2, bg.image.width * s, bg.image.height * s);
  }

  const sw = box.w * k, sh = box.h * k;
  const scale = Math.min((W - pad * 2 * k) / sw, (H - pad * 2 * k) / sh, fit === 'original' ? 1 : Infinity);
  const dw = sw * (Number.isFinite(scale) ? scale : 1), dh = sh * (Number.isFinite(scale) ? scale : 1);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(subject, box.x, box.y, box.w, box.h, (W - dw) / 2, (H - dh) / 2, dw, dh);
  return canvas;
}

export const canvasToBlob = (canvas, type = 'image/png', q = 0.92) => new Promise((res) => canvas.toBlob(res, type, q));
