import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TOOLS } from '../../data/tools';
import { useTheme } from '../../lib/theme';
import { useServerStatus } from '../../lib/server';
import { notify } from '../../lib/notify';

/**
 * The one header every tool window uses: icon tile, title, one-line purpose, server status,
 * help (how it works + shortcuts), theme switch and a Close button that protects running jobs.
 */
export default function ToolHeader({ icon, title, subtitle, onClose, busy = false, busyHint = 'A job is still running.' }) {
  const tool = useMemo(() => TOOLS.find((t) => t.icon === icon), [icon]);
  title = title ?? tool?.name ?? 'Tool';
  const theme = useTheme();
  const { status } = useServerStatus();
  const [help, setHelp] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const popRef = useRef(null);
  const tint = tool?.tint || ['#0aa83a', '#046a1c'];
  const needsServer = tool && tool.server !== 'none';
  const down = needsServer && (status === 'offline' || status === 'unconfigured');
  const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

  const requestClose = () => {
    if (busy) { setHelp(false); setConfirm(true); } else onClose?.();
  };

  // lock the page behind the window while it is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
      if (e.key === 'Escape') {
        if (help || confirm) { setHelp(false); setConfirm(false); return; }
        if (!typing) requestClose();
      } else if (e.key === '?' && !typing) { e.preventDefault(); setHelp((h) => !h); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [help, confirm, busy, onClose]);

  useEffect(() => {
    if (!help && !confirm) return undefined;
    const away = (e) => { if (popRef.current && !popRef.current.contains(e.target) && !e.target.closest?.('.hdr-btn')) { setHelp(false); setConfirm(false); } };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [help, confirm]);

  return (
    <div className="model-header">
      <div className="header-row">
        <div className="header-main">
          <span className="header-tile" style={{ '--a': tint[0], '--b': tint[1] }}><i className={`bi ${String(icon).startsWith('bi-') ? icon : `bi-${icon}`}`} aria-hidden="true" /></span>
          <div className="header-text">
            <h1>{title}</h1>
            <small>{subtitle ?? tool?.description ?? 'Free · No sign-up'}</small>
          </div>
        </div>

        <div className="header-actions">
          {needsServer && (
            <span className={`hdr-pill ${down ? '' : 'ok'}`} title={down ? 'The processing server is not reachable right now.' : 'Processing server is online'}>
              <i className={`bi ${down ? 'bi-cloud-slash' : 'bi-cloud-check'}`} /><span className="lbl">{down ? 'Server offline' : 'Online'}</span>
            </span>
          )}
          <button type="button" className="hdr-btn" onClick={() => { setConfirm(false); setHelp((h) => !h); }} aria-expanded={help} aria-label="Help and shortcuts" title="Help (?)"><i className="bi bi-question-circle" /></button>
          <button type="button" className="hdr-btn" onClick={theme.toggle} aria-label={theme.effective === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title="Toggle theme"><i className={`bi ${theme.effective === 'dark' ? 'bi-sun' : 'bi-moon-stars'}`} /></button>
          <button type="button" className="hdr-btn is-close" onClick={requestClose} aria-label="Close tool" title={busy ? busyHint : 'Close (Esc)'}>
            <i className="bi bi-x-lg" /><span className="lbl">Close</span><kbd>Esc</kbd>
          </button>

          {help && (
            <div className="hdr-pop" ref={popRef} role="dialog" aria-label="Help">
              <h4>How {title} works</h4>
              {tool?.how && <ol>{tool.how.map((s) => <li key={s}>{s}</li>)}</ol>}
              <hr />
              <h4>Shortcuts</h4>
              <ul className="keys">
                <li><span>Close this tool</span><span><kbd>Esc</kbd></span></li>
                <li><span>Paste a file or image</span><span><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>V</kbd></span></li>
                <li><span>Show / hide this help</span><span><kbd>?</kbd></span></li>
              </ul>
              {tool?.faqs?.[0] && (<><hr /><p className="muted"><b>{tool.faqs[0].q}</b><br />{tool.faqs[0].a}</p></>)}
            </div>
          )}
          {confirm && (
            <div className="hdr-pop confirm-pop" ref={popRef} role="alertdialog" aria-label="Close while working?">
              <h4>Stop and close?</h4>
              <p>{busyHint} If you close now the result will be lost.</p>
              <div className="btn-row">
                <button type="button" className="ghost-btn sm" onClick={() => setConfirm(false)}>Keep working</button>
                <button type="button" className="primary-btn sm" onClick={() => { setConfirm(false); notify.info('Closed. Nothing was kept on the server.'); onClose?.(); }}>Close anyway</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
