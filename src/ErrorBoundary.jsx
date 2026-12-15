import { Component } from 'react'

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, info) {
    console.error(`[Discypln] ${this.props.label || 'Application'} render error:`, error, info)
  }

  componentDidUpdate(previousProps) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, error: null })
    }
  }

  retry = () => this.setState({ hasError: false, error: null })

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <section role="alert" aria-live="assertive" style={{ maxWidth: 620, margin: '32px auto', padding: '28px 22px', border: '1px solid var(--glass-border)', borderRadius: 'var(--radius-xl)', background: 'var(--glass-bg)', color: 'var(--text-primary)', textAlign: 'center' }}>
        <div aria-hidden="true" style={{ width: 42, height: 42, margin: '0 auto 14px', borderRadius: 14, display: 'grid', placeItems: 'center', background: 'var(--surface-secondary, rgba(128,128,128,.12))', fontSize: 22 }}>!</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 19 }}>This part of Discypln ran into a problem</h2>
        <p style={{ margin: '0 auto 18px', maxWidth: 440, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.6 }}>This screen couldn't finish loading. Check your connection if you're online, then try again. If the problem continues, the app may need an update or its data service may be temporarily unavailable. Your saved information has not been intentionally deleted.</p>
        <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 9 }}>
          <button type="button" className="btn btn-primary" onClick={this.retry}>Try again</button>
          <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>Reload app</button>
        </div>
      </section>
    )
  }
}
