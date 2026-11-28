import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import Logo from './Logo';
import InstallButton from './InstallButton';
import { useUi } from '../lib/ui';
import { useTheme } from '../lib/theme';
import { DONATE_URL } from '../config/env';

export default function TopBar() {
  const { openPalette } = useUi();
  const theme = useTheme();
  const { pathname } = useLocation();
  const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

  return (
    <header className="topbar">
      <Link to="/" className="topbar-brand" aria-label="ONE.AI home"><Logo height={30} /></Link>

      <button type="button" className="search-trigger" onClick={openPalette} aria-label="Search tools and pages">
        <i className="bi bi-search" aria-hidden="true" />
        <span className="search-trigger-text">Search tools… e.g. “remove background”</span>
        <kbd>{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      <div className="topbar-actions">
        <button type="button" className="icon-btn mobile-only" onClick={openPalette} aria-label="Search"><i className="bi bi-search" aria-hidden="true" /></button>
        <button type="button" className="icon-btn" onClick={theme.toggle} aria-label={theme.effective === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
          <i className={`bi ${theme.effective === 'dark' ? 'bi-sun' : 'bi-moon-stars'}`} aria-hidden="true" />
        </button>
        {DONATE_URL ? (
          <a className="icon-btn support-btn" href={DONATE_URL} target="_blank" rel="noopener noreferrer" aria-label="Support ONE.AI" title="Support ONE.AI"><i className="bi bi-heart-fill" aria-hidden="true" /></a>
        ) : (
          pathname !== '/community' && <Link className="icon-btn support-btn" to="/community#support" aria-label="Support ONE.AI" title="Support ONE.AI"><i className="bi bi-heart-fill" aria-hidden="true" /></Link>
        )}
        <InstallButton variant="pill" label="Install" />
      </div>
    </header>
  );
}
