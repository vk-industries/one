import React, { Suspense, lazy, useEffect, useMemo } from 'react';
import { TOOL_LOADERS } from '../data/toolLoaders';
import ErrorBoundary from '../lib/ErrorBoundary';
import { notify } from '../lib/notify';

const SELECTOR = '.alert-error, .done-badge';

/**
 * Mirrors the inline messages the tools already render (errors, warnings, "done")
 * into app-level toasts, so users notice them even when scrolled elsewhere.
 */
function useToolNotifications() {
  useEffect(() => {
    const last = new WeakMap();
    const consider = (el) => {
      if (!(el instanceof Element)) return;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 220);
      if (!text || last.get(el) === text) return;
      last.set(el, text);
      if (!el.getAttribute('role')) el.setAttribute('role', el.classList.contains('alert-error') ? 'alert' : 'status');
      if (el.classList.contains('done-badge')) notify.success({ title: 'Done', message: text, key: `done:${text}`, cooldown: 3000 });
      else if (el.classList.contains('alert-ok')) notify.success({ message: text, key: `ok:${text}`, cooldown: 3000 });
      else if (el.classList.contains('alert-warn')) notify.warning({ message: text, key: `warn:${text}`, cooldown: 4000 });
      else notify.error({ title: 'Couldn’t finish that', message: text, key: `err:${text}`, cooldown: 4000 });
    };
    const scan = (node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(SELECTOR)) consider(node);
      node.querySelectorAll(SELECTOR).forEach(consider);
    };
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach(scan);
        const holder = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest?.(SELECTOR);
        if (holder) consider(holder);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, []);
}

function ToolLoading({ tool }) {
  return (
    <div className="tool-loading" role="status" aria-live="polite">
      <span className="spinner big" />
      <strong>Opening {tool.name}…</strong>
      <small>Loading only what this tool needs.</small>
    </div>
  );
}

export default function ToolHost({ tool, onClose }) {
  useToolNotifications();
  const Tool = useMemo(() => lazy(TOOL_LOADERS[tool.id]), [tool.id]);
  return (
    <div className="tool-host">
      <ErrorBoundary variant="tool" name={tool.id} onReset={onClose}>
        <Suspense fallback={<ToolLoading tool={tool} />}>
          <Tool defaultOpen onClose={onClose} />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}
