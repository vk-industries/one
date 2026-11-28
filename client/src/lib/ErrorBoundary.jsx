import React from 'react';
import { reportError } from './reportError';
import { notify } from './notify';

/**
 * Catches render errors so one broken tool never white-screens the whole app.
 * variant="page" -> full card with navigation options
 * variant="tool" -> compact card that keeps the rest of the page usable
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    reportError(error, { kind: 'react', where: this.props.name || 'unknown', stack: info?.componentStack?.slice(0, 600) });
    notify.error({ key: `boundary-${this.props.name || 'x'}`, title: 'This part of the app crashed', message: 'We caught the error so the rest of the app keeps working. You can try again.' });
  }

  componentDidUpdate(prev) {
    // Leaving the broken route should clear the error automatically.
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  reset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const compact = this.props.variant === 'tool';
    return (
      <div className={`error-card ${compact ? 'compact' : ''}`} role="alert">
        <div className="error-card-icon"><i className="bi bi-bug-fill" /></div>
        <h2>{compact ? 'This tool hit a problem' : 'Something went wrong'}</h2>
        <p>
          {compact
            ? 'The tool stopped unexpectedly. Your files were not changed. Try opening it again.'
            : 'The page failed to load correctly. This is on us, not you. Try again, or go back to the start.'}
        </p>
        <div className="error-card-actions">
          <button type="button" className="btn btn-primary" onClick={this.reset}><i className="bi bi-arrow-clockwise" /> Try again</button>
          {!compact && <button type="button" className="btn btn-ghost" onClick={() => window.location.assign('/')}><i className="bi bi-house" /> Go home</button>}
          {!compact && <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>Reload page</button>}
        </div>
        <details className="error-card-details">
          <summary>Technical details</summary>
          <pre>{String(error?.message || error)}</pre>
        </details>
      </div>
    );
  }
}
