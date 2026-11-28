import React, { useId, useState } from 'react';
import { notify } from '../../lib/notify';
import { KIND_ICON, formatBytes, kindOf } from './format';

export function Alert({ kind = 'error', children, onClose }) {
  const icon = { error: 'bi-exclamation-triangle-fill', warn: 'bi-exclamation-circle-fill', ok: 'bi-check-circle-fill', info: 'bi-info-circle-fill' }[kind];
  const cls = kind === 'error' ? '' : ` alert-${kind}`;
  return (
    <div className={`alert-error${cls}`} role={kind === 'error' ? 'alert' : 'status'}>
      <i className={`bi ${icon}`} aria-hidden="true" />
      <span>{children}</span>
      {onClose && <button type="button" className="alert-close" onClick={onClose} aria-label="Dismiss"><i className="bi bi-x-lg" /></button>}
    </div>
  );
}

export function ProgressCard({ title, percent = 0, message, onCancel, cancelLabel = 'Cancel' }) {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className="progress-card" role="status" aria-live="polite">
      <div className="progress-top">
        <span className="spinner" aria-hidden="true" />
        <span className="progress-title">{title}</span>
        <span className="progress-pct">{p}%</span>
      </div>
      <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p}><div className="progress-fill" style={{ width: `${p}%` }} /></div>
      <div className="row between">
        <small>{message || 'Working…'}</small>
        {onCancel && <button type="button" className="link-btn" onClick={onCancel}>{cancelLabel}</button>}
      </div>
    </div>
  );
}

export function Range({ label, value, min = 0, max = 100, step = 1, onChange, format, hint, disabled }) {
  const id = useId();
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="k-option">
      <div className="k-opt-head">
        <label htmlFor={id} className="field-label" style={{ margin: 0 }}>{label}</label>
        <output htmlFor={id}>{format ? format(value) : value}</output>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled} style={{ '--fill': `${fill}%` }} onChange={(e) => onChange(Number(e.target.value))} />
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Segmented({ options, value, onChange, name, disabled, className = '' }) {
  const uid = useId();
  return (
    <div className={`segmented ${className}`} role="radiogroup">
      {options.map((o) => (
        <label key={o.value} className={value === o.value ? 'on' : ''}>
          <input type="radio" name={name || uid} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} />
          <b>{o.icon && <i className={`bi ${o.icon}`} />}{o.label}</b>
          {o.hint && <small>{o.hint}</small>}
        </label>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }) {
  return (
    <label className="tr-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="tr-track" />
      <span>{label}</span>
    </label>
  );
}

export const Stat = ({ label, value, tone }) => (
  <div className={`k-stat ${tone || ''}`}><small>{label}</small><b>{value}</b></div>
);

export const Tip = ({ icon = 'bi-lightbulb', children }) => (
  <div className="k-tip"><i className={`bi ${icon}`} aria-hidden="true" /><span>{children}</span></div>
);

export function CopyButton({ text, label = 'Copy', done = 'Copied', className = 'ghost-btn sm', icon = 'bi-clipboard' }) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
      setOk(true);
      notify.success(`${done} to clipboard`);
      setTimeout(() => setOk(false), 1600);
    } catch { notify.error('Could not access the clipboard. Select the text and copy it manually.'); }
  };
  return <button type="button" className={className} onClick={copy}><i className={`bi ${ok ? 'bi-check2' : icon}`} /> {ok ? done : label}</button>;
}

export function FileRow({ file, index, actions, meta, children, className = 'file-row', ...rest }) {
  const kind = kindOf(file);
  return (
    <li className={className} {...rest}>
      {children}
      {index !== undefined && <span className="fr-num">{index + 1}</span>}
      <span className="fr-ico"><i className={`bi ${KIND_ICON[kind]}`} /></span>
      <span className="fr-text">
        <span className="fr-name" title={file.name}>{file.name}</span>
        <span className="fr-meta">{meta || `${kind.toUpperCase()} · ${formatBytes(file.size)}`}</span>
      </span>
      <span className="fr-actions">{actions}</span>
    </li>
  );
}
