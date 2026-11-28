import React, { useEffect, useRef } from 'react';
import { usePwaInstall } from '../lib/pwa';
import { useUi } from '../lib/ui';
import Logo from './Logo';

function steps({ isIOS, isAndroid }) {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isSafari = /safari/i.test(ua) && !/chrome|crios|android|edg/i.test(ua);
  const isFirefox = /firefox|fxios/i.test(ua);
  if (isIOS) return { title: 'Add to Home Screen (iPhone / iPad)', list: ['Open this page in Safari.', 'Tap the Share button (square with an arrow).', 'Scroll down and tap “Add to Home Screen”.', 'Tap “Add”. ONE.AI now opens full-screen like an app.'] };
  if (isAndroid) return { title: 'Install on Android', list: ['Open the browser menu (⋮) in Chrome or Edge.', 'Tap “Install app” or “Add to Home screen”.', 'Confirm. ONE.AI appears with your other apps.'] };
  if (isFirefox) return { title: 'Firefox desktop', list: ['Firefox does not install web apps on desktop yet.', 'Right-click the tab and choose “Pin Tab” for one-click access.', 'For the full app experience use Chrome, Edge or Safari.'] };
  if (isSafari) return { title: 'Safari on Mac', list: ['Open the File menu.', 'Choose “Add to Dock…”.', 'Click “Add”. ONE.AI opens in its own window.'] };
  return { title: 'Chrome / Edge on desktop', list: ['Look for the install icon (a monitor with a down arrow) at the right of the address bar.', 'Or open the browser menu and choose “Install ONE.AI…”.', 'Click “Install”. ONE.AI gets its own window and a desktop shortcut.'] };
}

export default function InstallDialog() {
  const { installOpen, closeInstall } = useUi();
  const pwa = usePwaInstall();
  const ref = useRef(null);

  useEffect(() => {
    if (!installOpen) return undefined;
    const prev = document.activeElement;
    ref.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') closeInstall(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [installOpen, closeInstall]);

  if (!installOpen) return null;
  const s = steps(pwa);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeInstall(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="install-title" ref={ref} tabIndex={-1}>
        <button type="button" className="modal-close" onClick={closeInstall} aria-label="Close"><i className="bi bi-x-lg" /></button>
        <div className="modal-head">
          <Logo height={44} text={false} />
          <div>
            <h2 id="install-title">Get ONE.AI as an app</h2>
            <p>Free, tiny and instant. No app store needed.</p>
          </div>
        </div>
        <ul className="modal-benefits">
          <li><i className="bi bi-lightning-charge-fill" /> Opens in one tap from your home screen or desktop</li>
          <li><i className="bi bi-window-fullscreen" /> Full-screen window with no browser clutter</li>
          <li><i className="bi bi-wifi-off" /> Calculator and Glass Studio keep working offline</li>
          <li><i className="bi bi-bookmark-star-fill" /> Long-press the icon for shortcuts to popular tools</li>
        </ul>
        {pwa.canPrompt ? (
          <button type="button" className="btn btn-primary btn-lg btn-block" onClick={async () => { await pwa.promptInstall(); closeInstall(); }}>
            <i className="bi bi-download" /> Install now
          </button>
        ) : (
          <div className="install-steps">
            <h3>{s.title}</h3>
            <ol>{s.list.map((t) => <li key={t}>{t}</li>)}</ol>
          </div>
        )}
      </div>
    </div>
  );
}
