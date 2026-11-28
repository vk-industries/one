import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '../../config/env';
import { runJob } from './runJob';

const IDLE = { status: 'idle', progress: 0, message: '', error: null, jobId: null, meta: null };

/**
 * The standard "upload → server job → live progress → download" lifecycle used by the file tools.
 *   const job = useJob('/api/media-optimizer');
 *   job.start(formData)         // POST (to base, or base + startPath)
 *   job.cancel() / job.reset()  // reset also tells the server to delete the files right away
 * Live updates use the server's long-poll (?since&wait); against an older server it falls back to 1 s polling.
 */
export function useJob(base, { startPath = '' } = {}) {
  const [s, setS] = useState(IDLE);
  const run = useRef(0); // incremented on cancel/reset so stale loops stop
  const jobRef = useRef(null);
  const ctrl = useRef(null);

  const url = useCallback((p = '') => `${API_URL}${base}${p}`, [base]);

  const cleanup = useCallback((id) => {
    if (id) fetch(url(`/${id}/cleanup`), { method: 'POST', keepalive: true }).catch(() => {});
  }, [url]);

  const reset = useCallback(() => {
    run.current++;
    ctrl.current?.abort();
    cleanup(jobRef.current);
    jobRef.current = null;
    setS(IDLE);
  }, [cleanup]);

  const cancel = reset;

  useEffect(() => () => { run.current++; ctrl.current?.abort(); cleanup(jobRef.current); }, [cleanup]);

  const start = useCallback(async (formData, pathOverride) => {
    const my = ++run.current;
    ctrl.current?.abort();
    cleanup(jobRef.current);
    jobRef.current = null;
    ctrl.current = new AbortController();
    setS({ ...IDLE, status: 'processing', message: 'Uploading…' });
    try {
      const out = await runJob(base, formData, {
        startPath: pathOverride ?? startPath,
        signal: ctrl.current.signal,
        onUpdate: (u) => {
          if (run.current !== my) return;
          jobRef.current = u.jobId;
          setS((p) => ({ ...p, jobId: u.jobId, progress: u.progress || p.progress, message: u.message || p.message, meta: { ...(p.meta || {}), ...(u.meta || {}) } }));
        },
      });
      if (run.current !== my) return;
      setS((p) => ({ ...p, status: 'done', progress: 100, message: out.meta?.message || 'Ready', downloadUrl: out.downloadUrl, previewUrl: out.previewUrl, meta: out.meta }));
    } catch (err) {
      if (err.name === 'AbortError' || run.current !== my) return;
      setS((p) => ({ ...p, status: 'error', error: err.message || 'Something went wrong.' }));
    }
  }, [base, cleanup, startPath]);

  return { ...s, busy: s.status === 'processing', start, cancel, reset, setError: (e) => setS((p) => ({ ...p, error: e })), clearError: () => setS((p) => ({ ...p, error: null })) };
}
