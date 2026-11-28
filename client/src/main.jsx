import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import 'bootstrap-icons/font/bootstrap-icons.css';
import './index.css';
import './Styles/Model.css';
import './Styles/app.css';

import App from './App.jsx';
import ErrorBoundary from './lib/ErrorBoundary';
import { UiProvider } from './lib/ui';
import { Toaster, installGlobalHandlers, notify } from './lib/notify';
import { initInstallCapture, registerServiceWorker } from './lib/pwa';
import { startServerMonitor } from './lib/server';
import { initAnalytics } from './lib/analytics';
import { validateEnv } from './config/env';

// Attach global listeners BEFORE React renders so nothing is missed.
installGlobalHandlers();
initInstallCapture();
validateEnv();

// A new deploy replaces hashed files; an old tab may then fail to load a chunk. Offer a clean reload.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  notify.warning({
    key: 'chunk-error',
    cooldown: 30000,
    title: 'ONE.AI was updated',
    message: 'Reload to get the latest version.',
    duration: 0,
    sticky: true,
    action: { label: 'Reload', onClick: () => window.location.reload() },
  });
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary name="root" variant="page">
      <BrowserRouter>
        <UiProvider>
          <App />
          <Toaster />
        </UiProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);

startServerMonitor();
initAnalytics();
registerServiceWorker();
