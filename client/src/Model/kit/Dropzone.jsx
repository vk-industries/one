import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes } from './format';

const matches = (file, accept) => {
  if (!accept) return true;
  const rules = accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  return rules.some((r) => (r.startsWith('.') ? name.endsWith(r) : r.endsWith('/*') ? type.startsWith(r.slice(0, -1)) : type === r));
};

/**
 * Drag & drop, click, keyboard and (optionally) Ctrl/⌘+V paste, with friendly validation.
 * onFiles(files)  → accepted files only;  onReject(message) → human sentence.
 */
export default function Dropzone({
  accept, multiple = false, maxMB, onFiles, onReject, disabled = false, compact = false, paste = true,
  icon = 'bi-cloud-arrow-up', title = 'Drop a file here', hint, kinds, cta = 'Choose file', label,
}) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  const take = useCallback((list) => {
    let files = Array.from(list || []);
    if (!files.length) return;
    const bad = [];
    files = files.filter((f) => {
      if (!matches(f, accept)) { bad.push(`“${f.name}” is not a supported file type.`); return false; }
      if (maxMB && f.size > maxMB * 1048576) { bad.push(`“${f.name}” is ${formatBytes(f.size)}; the limit is ${maxMB} MB.`); return false; }
      if (!f.size) { bad.push(`“${f.name}” is empty.`); return false; }
      return true;
    });
    if (bad.length) onReject?.(bad[0] + (bad.length > 1 ? ` (+${bad.length - 1} more)` : ''));
    if (!files.length) return;
    onFiles?.(multiple ? files : files.slice(0, 1));
  }, [accept, maxMB, multiple, onFiles, onReject]);

  useEffect(() => {
    if (!paste || disabled) return undefined;
    const onPaste = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length) { e.preventDefault(); take(files); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [paste, disabled, take]);

  const open = () => !disabled && input.current?.click();

  return (
    <div
      className={`dropzone${compact ? ' compact' : ''}${over ? ' over' : ''}`}
      role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={label || title}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
      onDragEnter={(e) => { e.preventDefault(); depth.current++; setOver(true); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
      onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); depth.current = 0; setOver(false); if (!disabled) take(e.dataTransfer.files); }}
    >
      <input ref={input} type="file" hidden accept={accept} multiple={multiple} onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      <i className={`bi ${icon}`} aria-hidden="true" />
      <div className="dz-text" style={compact ? undefined : { display: 'contents' }}>
        <b>{over ? 'Drop to upload' : title}</b>
        {hint && <span>{hint}</span>}
      </div>
      {!compact && (
        <>
          <span className="primary-btn dz-cta" aria-hidden="true"><i className="bi bi-folder2-open" /> {cta}</span>
          {paste && <span style={{ fontSize: '.78rem' }}>or drag it in · paste with <kbd>Ctrl</kbd> + <kbd>V</kbd></span>}
          {kinds?.length > 0 && <div className="dz-kinds">{kinds.map((k) => <span key={k} className="badge-k">{k}</span>)}</div>}
        </>
      )}
    </div>
  );
}
