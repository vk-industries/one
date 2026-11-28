import React from 'react';
import { useServerStatus, checkServer } from '../lib/server';
import { notify } from '../lib/notify';

const LABEL = {
  online: ['Server online', 'ok'],
  offline: ['Server offline', 'bad'],
  unknown: ['Checking server…', 'wait'],
  unconfigured: ['Server not connected', 'warn'],
};

export default function StatusPill({ compact = false }) {
  const { status } = useServerStatus();
  const [label, tone] = LABEL[status] || LABEL.unknown;
  const recheck = async () => {
    const s = await checkServer();
    if (s === 'online') notify.success('Server is online.');
    else if (s === 'unconfigured') notify.warning({ title: 'Server not connected', message: 'Set VITE_API_URL to your hosted server and redeploy.' });
    else notify.error({ title: 'Server still offline', message: 'We could not reach it. Try again in a moment.' });
  };
  return (
    <button type="button" className={`status-pill tone-${tone} ${compact ? 'compact' : ''}`} onClick={recheck} title={`${label} – click to re-check`}>
      <span className="dot" aria-hidden="true" />
      <span className="status-text">{label}</span>
    </button>
  );
}
