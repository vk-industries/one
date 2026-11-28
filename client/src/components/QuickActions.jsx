import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { notify } from '../lib/notify';
import { DONATE_URL } from '../config/env';
import { useUi } from '../lib/ui';
import { usePwaInstall } from '../lib/pwa';

export default function QuickActions() {
  const [open, setOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const box = useRef(null);
  const { openInstall } = useUi();
  const pwa = usePwaInstall();

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 500);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const read = () => {
    if (!('speechSynthesis' in window)) { notify.warning({ title: 'Not supported', message: 'This browser can’t read pages aloud.' }); return; }
    if (speaking) { window.speechSynthesis.cancel(); setSpeaking(false); return; }
    // Read only the page content, not the menus.
    const text = (document.querySelector('main')?.innerText || '').slice(0, 12000);
    if (!text.trim()) return;
    const u = new SpeechSynthesisUtterance(text);
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(u);
    setSpeaking(true);
    notify.info('Reading this page aloud. Tap again to stop.');
    setOpen(false);
  };
  const share = async () => {
    const data = { title: document.title, text: 'Free online tools for every file – ONE.AI', url: window.location.href };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(data.url); notify.success('Link copied to clipboard.'); }
    } catch (e) { if (e?.name !== 'AbortError') notify.error('Couldn’t share. Copy the address from the browser bar instead.'); }
    setOpen(false);
  };

  return (
    <div className="quick" ref={box}>
      {open && (
        <div className="quick-menu" role="menu">
          {!pwa.isStandalone && <button type="button" role="menuitem" onClick={async () => { setOpen(false); if (pwa.canPrompt) await pwa.promptInstall(); else openInstall(); }}><i className="bi bi-download" /> Install app</button>}
          <button type="button" role="menuitem" onClick={share}><i className="bi bi-share" /> Share</button>
          <button type="button" role="menuitem" onClick={read}><i className={`bi ${speaking ? 'bi-stop-fill' : 'bi-volume-up-fill'}`} /> {speaking ? 'Stop reading' : 'Read aloud'}</button>
          {DONATE_URL
            ? <a role="menuitem" href={DONATE_URL} target="_blank" rel="noopener noreferrer"><i className="bi bi-heart-fill" /> Support us</a>
            : <Link role="menuitem" to="/community#support" onClick={() => setOpen(false)}><i className="bi bi-heart-fill" /> Support us</Link>}
          {scrolled && <button type="button" role="menuitem" onClick={() => { window.scrollTo({ top: 0, behavior: 'smooth' }); setOpen(false); }}><i className="bi bi-arrow-up" /> Back to top</button>}
        </div>
      )}
      <button type="button" className={`quick-fab ${open ? 'open' : ''}`} aria-expanded={open} aria-haspopup="menu" aria-label="Quick actions" onClick={() => setOpen((o) => !o)}>
        <i className={`bi ${open ? 'bi-x-lg' : 'bi-lightning-charge-fill'}`} aria-hidden="true" />
      </button>
    </div>
  );
}
