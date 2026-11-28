import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TOOLS, searchTools, toolPath } from '../data/tools';
import { useUi } from '../lib/ui';
import { useTheme } from '../lib/theme';
import { usePwaInstall } from '../lib/pwa';
import { notify } from '../lib/notify';

const PAGES = [
  { id: 'p-home', label: 'Home', hint: 'Start page', icon: 'bi-house-door', to: '/' },
  { id: 'p-tools', label: 'All tools', hint: 'Browse every tool', icon: 'bi-grid-3x3-gap', to: '/tools' },
  { id: 'p-community', label: 'Community & contact', hint: 'About, roadmap, contact form', icon: 'bi-people', to: '/community' },
  { id: 'p-privacy', label: 'Privacy policy', hint: 'How we handle your data', icon: 'bi-shield-check', to: '/privacy' },
  { id: 'p-terms', label: 'Terms of use', hint: 'Rules for using ONE.AI', icon: 'bi-file-earmark-text', to: '/terms' },
];

export default function CommandPalette() {
  const { paletteOpen, closePalette, openInstall } = useUi();
  const navigate = useNavigate();
  const theme = useTheme();
  const pwa = usePwaInstall();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const items = useMemo(() => {
    const query = q.trim();
    const tools = (query ? searchTools(query) : TOOLS.filter((t) => t.popular)).map((t) => ({
      id: `t-${t.id}`, group: 'Tools', label: t.name, hint: t.description, icon: t.icon, tint: t.tint, run: () => navigate(toolPath(t)),
    }));
    const lower = query.toLowerCase();
    const pages = PAGES.filter((p) => !query || `${p.label} ${p.hint}`.toLowerCase().includes(lower)).map((p) => ({ ...p, group: 'Pages', run: () => navigate(p.to) }));
    const actions = [
      !pwa.isStandalone && { id: 'a-install', label: 'Install ONE.AI as an app', hint: 'Download & use like a native app', icon: 'bi-download', run: () => (pwa.canPrompt ? pwa.promptInstall() : openInstall()) },
      { id: 'a-theme', label: theme.effective === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', hint: 'Appearance', icon: theme.effective === 'dark' ? 'bi-sun' : 'bi-moon-stars', run: () => theme.toggle() },
      { id: 'a-share', label: 'Share ONE.AI', hint: 'Copy or share the link', icon: 'bi-share', run: async () => {
        const data = { title: 'ONE.AI – free online tools', text: 'Free tools for every file: remove backgrounds, compress video, QR codes and more.', url: window.location.origin };
        try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(data.url); notify.success('Link copied to clipboard.'); } } catch { /* cancelled */ }
      } },
    ].filter(Boolean).filter((a) => !query || `${a.label} ${a.hint}`.toLowerCase().includes(lower)).map((a) => ({ ...a, group: 'Actions' }));
    return [...tools, ...pages, ...actions];
  }, [q, navigate, theme, pwa, openInstall]);

  useEffect(() => { setIdx(0); }, [q, paletteOpen]);
  useEffect(() => {
    if (paletteOpen) { setQ(''); setTimeout(() => inputRef.current?.focus(), 30); }
  }, [paletteOpen]);
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [idx]);

  if (!paletteOpen) return null;

  const run = (item) => { closePalette(); setTimeout(() => item.run?.(), 0); };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && items[idx]) { e.preventDefault(); run(items[idx]); }
  };

  let lastGroup = '';
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closePalette(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search ONE.AI" onKeyDown={onKeyDown}>
        <div className="palette-input">
          <i className="bi bi-search" aria-hidden="true" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="What do you want to do? e.g. remove background, compress video, QR code"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[idx] ? `opt-${items[idx].id}` : undefined}
            autoComplete="off"
            spellCheck="false"
            enterKeyHint="go"
          />
          <button type="button" className="palette-esc" onClick={closePalette} aria-label="Close search">Esc</button>
        </div>
        <ul className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {items.length === 0 && (
            <li className="palette-empty">
              <i className="bi bi-emoji-neutral" />
              <p>Nothing matches “{q}”.</p>
              <small>Try words like <b>compress</b>, <b>convert</b>, <b>QR</b> or <b>translate</b>.</small>
            </li>
          )}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <React.Fragment key={it.id}>
                {header && <li className="palette-group" role="presentation">{q.trim() || header !== 'Tools' ? header : 'Popular tools'}</li>}
                <li id={`opt-${it.id}`} role="option" aria-selected={i === idx} className={`palette-item ${i === idx ? 'active' : ''}`} onMouseMove={() => setIdx(i)} onClick={() => run(it)}>
                  <span className="palette-glyph" style={it.tint ? { '--a': it.tint[0], '--b': it.tint[1] } : undefined}><i className={`bi ${it.icon}`} aria-hidden="true" /></span>
                  <span className="palette-label"><b>{it.label}</b><small>{it.hint}</small></span>
                  {i === idx && <kbd>↵</kbd>}
                </li>
              </React.Fragment>
            );
          })}
        </ul>
        <div className="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
      </div>
    </div>
  );
}
