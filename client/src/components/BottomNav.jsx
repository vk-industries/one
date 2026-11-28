import React from 'react';
import { NavLink } from 'react-router-dom';
import { useUi } from '../lib/ui';

/** Phone-style tab bar, visible on small screens only. */
export default function BottomNav() {
  const { openPalette } = useUi();
  const tab = ({ isActive }) => `tab ${isActive ? 'active' : ''}`;
  return (
    <nav className="tabbar" aria-label="Primary">
      <NavLink to="/" end className={tab}><i className="bi bi-house-door" aria-hidden="true" /><span>Home</span></NavLink>
      <NavLink to="/tools" className={tab}><i className="bi bi-grid-3x3-gap" aria-hidden="true" /><span>Tools</span></NavLink>
      <button type="button" className="tab" onClick={openPalette}><i className="bi bi-search" aria-hidden="true" /><span>Search</span></button>
      <NavLink to="/community" className={tab}><i className="bi bi-people" aria-hidden="true" /><span>Community</span></NavLink>
    </nav>
  );
}
