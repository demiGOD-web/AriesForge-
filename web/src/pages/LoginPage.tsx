import { useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const { login } = useAuth();
  const [tenantSlug, setTenantSlug] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email.trim(), password, tenantSlug.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <div className="brand-mark">AF</div>
          <div>
            <h1 className="auth-title">AriesForge ERP</h1>
            <div className="brand-sub">Sign in to your NestJS backend workspace</div>
          </div>
        </div>

        {error ? <div className="alert alert-danger">{error}</div> : null}

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="tenantSlug">Company slug</label>
            <input
              id="tenantSlug"
              className="input"
              type="text"
              required
              autoComplete="organization"
              placeholder="e.g. demo-bakery"
              value={tenantSlug}
              onChange={(e) => setTenantSlug(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              className="input"
              type="email"
              required
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="input"
              type="password"
              required
              minLength={10}
              autoComplete="current-password"
              placeholder="Minimum 10 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary full-width" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign in'}
          </button>
        </form>

        <div className="spacer-sm" />
        <p className="page-subtitle">
          Sessions are stored in <span className="mono">sessionStorage</span> only and backed by{' '}
          <span className="mono">/api/auth</span>. No business data is persisted in{' '}
          <span className="mono">localStorage</span>.
        </p>
      </div>
    </div>
  );
}
