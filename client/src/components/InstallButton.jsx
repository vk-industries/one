import React from 'react';
import { usePwaInstall } from '../lib/pwa';
import { useUi } from '../lib/ui';

/** One-tap "download & use": native install prompt when available, instructions dialog otherwise. */
export default function InstallButton({ variant = 'pill', label = 'Install app', className = '' }) {
  const { canPrompt, isStandalone, promptInstall } = usePwaInstall();
  const { openInstall } = useUi();
  if (isStandalone) return null;
  const onClick = async () => {
    if (canPrompt) await promptInstall();
    else openInstall();
  };
  return (
    <button type="button" className={`install-btn install-${variant} ${className}`} onClick={onClick} aria-label="Install ONE.AI as an app">
      <i className="bi bi-download" aria-hidden="true" />
      <span className="install-label">{label}</span>
    </button>
  );
}
