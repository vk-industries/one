import React from 'react';
import logoSm from '../assets/logo-sm.png';

export default function Logo({ height = 34, text = true, className = '' }) {
  return (
    <span className={`logo ${className}`}>
      <img src={logoSm} height={height} width={Math.round(height * (2 / 3))} alt="" decoding="async" />
      {text && (
        <span className="logo-word" aria-label="ONE.AI">
          ONE<span>.AI</span>
        </span>
      )}
    </span>
  );
}
