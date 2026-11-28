import { API_URL } from '../../config/env';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const apiUrl = (p) => `${API_URL}${p}`;

export const cleanupJob = (base, jobId) => {
  if (jobId) fetch(apiUrl(`${base}/${jobId}/cleanup`), { method: 'POST', keepalive: true }).catch(() => {});
};

/**
 * Starts a server job and follows it to the end with live updates (long-poll; 1 s polling on older servers).
 * onUpdate({ jobId, status, progress, message, meta }) is called on every change.
 * Resolves with { jobId, meta, downloadUrl, previewUrl }. Rejects with Error(message).
 */
export async function runJob(base, formData, { startPath = '', signal, onUpdate } = {}) {
  const res = await fetch(apiUrl(`${base}${startPath}`), { method: 'POST', body: formData, signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.jobId) throw new Error(data.error || 'The server could not start this job.');
  const jobId = data.jobId;
  onUpdate?.({ jobId, status: 'processing', progress: 0, message: 'Queued…' });

  let v = -1;
  for (;;) {
    if (signal?.aborted) { cleanupJob(base, jobId); throw Object.assign(new Error('Cancelled'), { name: 'AbortError' }); }
    const t0 = Date.now();
    const r = await fetch(apiUrl(`${base}/${jobId}?since=${v}&wait=20`), { signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The result is no longer available.');
    v = j.v ?? -1;
    onUpdate?.({ jobId, status: j.status, progress: j.progress ?? 0, message: j.message || '', meta: j });
    if (j.status === 'done') return { jobId, meta: j, downloadUrl: apiUrl(`${base}/${jobId}/download`), previewUrl: apiUrl(`${base}/${jobId}/preview`) };
    if (j.status === 'error') { cleanupJob(base, jobId); throw new Error(j.message || 'Processing failed.'); }
    if (j.v === undefined || Date.now() - t0 < 250) await sleep(900);
  }
}

export async function fetchBlob(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('Could not download the result.');
  return r.blob();
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
