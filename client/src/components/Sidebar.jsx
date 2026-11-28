import React from 'react';
import { NavLink, Link } from 'react-router-dom';
import Logo from './Logo';
import InstallButton from './InstallButton';
import StatusPill from './StatusPill';
import { CATEGORIES, getTool, toolPath } from '../data/tools';
import { useToolPrefs } from '../lib/useTools';
import { usePwaInstall } from '../lib/pwa';
import { useTheme } from '../lib/theme';
import { APP_VERSION } from '../config/env';

const NAV = [
  { to: '/', icon: 'bi-house-door', label: 'Home', end: true },
  { to: '/tools', icon: 'bi-grid-3x3-gap', label: 'All tools', end: true },
  { to: '/community', icon: 'bi-people', label: 'Community' },
];

export default function Sidebar() {
  const { favorites } = useToolPrefs();
  const { isStandalone } = usePwaInstall();
  const theme = useTheme();
  const favTools = favorites.map(getTool).filter(Boolean).slice(0, 5);

  return (
    <aside className="sidebar" aria-label="Main navigation">
      <Link to="/" className="sidebar-brand" aria-label="ONE.AI home"><Logo height={38} /></Link>

      <nav className="sidebar-nav">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} title={n.label}>
            <i className={`bi ${n.icon}`} aria-hidden="true" />
            <span className="nav-label">{n.label}</span>
          </NavLink>
        ))}

        <p className="nav-heading">Categories</p>
        {CATEGORIES.map((c) => (
          <Link key={c.id} to={`/tools?cat=${c.id}`} className="nav-item" title={c.label}>
            <i className={`bi ${c.icon}`} aria-hidden="true" />
            <span className="nav-label">{c.label}</span>
          </Link>
        ))}

        {favTools.length > 0 && (
          <>
            <p className="nav-heading">Favourites</p>
            {favTools.map((t) => (
              <Link key={t.id} to={toolPath(t)} className="nav-item" title={t.name}>
                <i className="bi bi-star-fill fav-star" aria-hidden="true" />
                <span className="nav-label">{t.short}</span>
              </Link>
            ))}
          </>
        )}
      </nav>

      <div className="sidebar-foot">
        {!isStandalone && (
          <div className="install-card">
            <strong>Use it like an app</strong>
            <p>Install for one-tap access and a full-screen window.</p>
            <InstallButton variant="solid" label="Install free" />
          </div>
        )}
        <div className="sidebar-actions">
          <StatusPill />
          <button type="button" className="icon-btn" onClick={theme.toggle} aria-label={theme.effective === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title="Toggle theme">
            <i className={`bi ${theme.effective === 'dark' ? 'bi-sun' : 'bi-moon-stars'}`} aria-hidden="true" />
          </button>
        </div>
        <small className="version">v{APP_VERSION}</small>
      </div>
    </aside>
  );
}
