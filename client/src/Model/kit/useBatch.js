import { useCallback, useEffect, useRef, useState } from 'react';
import { runJob, cleanupJob } from './runJob';

let uid = 0;

/**
 * A queue of files that are sent to a server job tool one after another.
 *   const b = useBatch('/api/media-optimizer', { buildForm: (file, it) => FormData, max: 10, after: async (out, it) => ({...extra}) })
 * Items: { id, file, url(original preview), status: queued|processing|done|error, progress, message, error, jobId, downloadUrl, previewUrl, meta, ...after() }
 * Results stay on the server until remove()/clear()/unmount (tools that download immediately can call cleanupJob in `after`).
 */
export function useBatch(base, { buildForm, max = 10, after, startPath = '' } = {}) {
  const [items, setItems] = useState([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const ctrls = useRef({});
  const buildRef = useRef(buildForm);
  buildRef.current = buildForm;
  const afterRef = useRef(after);
  afterRef.current = after;

  const patch = useCallback((id, p) => setItems((a) => a.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const runItem = useCallback(async (it) => {
    const ctrl = new AbortController();
    ctrls.current[it.id] = ctrl;
    patch(it.id, { status: 'processing', progress: 0, message: 'Uploading…', error: null });
    try {
      const out = await runJob(base, buildRef.current(it.file, it), {
        startPath, signal: ctrl.signal,
        onUpdate: (u) => patch(it.id, { progress: u.progress, message: u.message, jobId: u.jobId }),
      });
      const extra = (await afterRef.current?.(out, it, ctrl.signal)) || {};
      patch(it.id, { status: 'done', progress: 100, message: 'Ready', jobId: out.jobId, downloadUrl: out.downloadUrl, previewUrl: out.previewUrl, meta: out.meta, ...extra });
    } catch (e) {
      if (e.name === 'AbortError') return;
      patch(it.id, { status: 'error', error: e.message || 'Processing failed.' });
    }
  }, [base, patch, startPath]);

  useEffect(() => {
    if (items.some((i) => i.status === 'processing')) return;
    const next = items.find((i) => i.status === 'queued');
    if (next) runItem(next);
  }, [items, runItem]);

  const dispose = useCallback((it) => {
    ctrls.current[it.id]?.abort();
    delete ctrls.current[it.id];
    if (it.jobId) cleanupJob(base, it.jobId);
    if (it.url) URL.revokeObjectURL(it.url);
    if (it.resultUrl) URL.revokeObjectURL(it.resultUrl);
  }, [base]);

  useEffect(() => () => itemsRef.current.forEach(dispose), [dispose]);

  const add = useCallback((files, extra = {}) => {
    const room = max - itemsRef.current.length;
    const take = files.slice(0, Math.max(0, room));
    const added = take.map((file) => ({ id: ++uid, file, url: file.type?.startsWith('image/') || file.type?.startsWith('video/') ? URL.createObjectURL(file) : null, status: 'queued', progress: 0, message: 'Waiting…', ...extra }));
    setItems((a) => [...a, ...added]);
    return { added, skipped: files.length - take.length };
  }, [max]);

  const remove = useCallback((id) => {
    const it = itemsRef.current.find((i) => i.id === id);
    if (it) dispose(it);
    setItems((a) => a.filter((i) => i.id !== id));
  }, [dispose]);

  const retry = useCallback((id) => patch(id, { status: 'queued', error: null }), [patch]);
  const requeue = useCallback((id) => { // run an already finished item again (e.g. after the settings changed)
    const it = itemsRef.current.find((i) => i.id === id);
    if (it?.jobId) cleanupJob(base, it.jobId);
    patch(id, { status: 'queued', jobId: null, downloadUrl: null, previewUrl: null, meta: null, error: null });
  }, [base, patch]);
  const clear = useCallback(() => { itemsRef.current.forEach(dispose); setItems([]); }, [dispose]);

  return { items, add, remove, retry, requeue, clear, patch, processing: items.some((i) => i.status === 'processing'), pending: items.some((i) => i.status === 'queued' || i.status === 'processing') };
}
