import { useState, type FormEvent } from 'react';
import { apiFetch } from '../api';
import type { AuthUser, PermissionsMap } from '../types';

interface AuthGateProps {
  initialized: boolean;
  envOverride: boolean;
  onAuthenticated: (payload: {
    user: AuthUser;
    token: string;
    permissions: PermissionsMap;
    deliveryMode: 'simple' | 'detailed';
  }) => void;
}

export function AuthGate({ initialized, envOverride, onAuthenticated }: AuthGateProps) {
  const [adminPassword, setAdminPassword] = useState('');
  const [salesmanPassword, setSalesmanPassword] = useState('');
  const [username, setUsername] = useState<'admin' | 'salesman' | string>('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSetup(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        user: AuthUser;
        token: string;
        permissions: PermissionsMap;
        deliveryMode: 'simple' | 'detailed';
      }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ adminPassword, salesmanPassword }),
      });
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        user: AuthUser;
        token: string;
        permissions: PermissionsMap;
        deliveryMode: 'simple' | 'detailed';
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-neutral-200 rounded-md p-8">
        <div className="border-b border-neutral-200 pb-5 mb-6">
          <h1 className="text-xl font-semibold text-neutral-900 tracking-tight">Gosi Jewels</h1>
          <p className="text-sm text-neutral-600 mt-1">
            {!initialized && !envOverride
              ? 'First-run setup: configure Admin and Salesman passwords.'
              : 'Order Management & Production Control'}
          </p>
        </div>

        {error && (
          <div className="mb-4 px-3 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded space-y-1">
            <div>{error}</div>
            {initialized && (
              <div className="text-xs text-red-600">
                Forgot your Admin password? Set <span className="font-mono font-semibold">ADMIN_PASSCODE</span> in AI Studio Secrets and apply to override it.
              </div>
            )}
          </div>
        )}

        {!initialized && !envOverride ? (
          <form onSubmit={handleSetup} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-neutral-800 mb-1">
                Admin Password (Head Office)
              </label>
              <input
                type="password"
                required
                minLength={4}
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Minimum 4 characters"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-neutral-800 mb-1">
                Salesman Password (Shop Floor)
              </label>
              <input
                type="password"
                required
                minLength={4}
                value={salesmanPassword}
                onChange={(e) => setSalesmanPassword(e.target.value)}
                placeholder="Minimum 4 characters"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <p className="text-xs text-neutral-500">
              You can change passwords or add additional logins later in Settings.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded transition-colors disabled:opacity-50"
            >
              {submitting ? 'Saving...' : 'Complete Setup & Sign In as Admin'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-neutral-800 mb-1.5">Role / Login</label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-100 rounded mb-2">
                <button
                  type="button"
                  onClick={() => setUsername('admin')}
                  className={`py-1.5 px-3 text-sm font-medium rounded transition-colors ${
                    username.trim().toLowerCase() === 'admin'
                      ? 'bg-white text-neutral-900 border border-neutral-200'
                      : 'text-neutral-600 hover:text-neutral-900'
                  }`}
                >
                  Admin
                </button>
                <button
                  type="button"
                  onClick={() => setUsername('salesman')}
                  className={`py-1.5 px-3 text-sm font-medium rounded transition-colors ${
                    username.trim().toLowerCase() === 'salesman'
                      ? 'bg-white text-neutral-900 border border-neutral-200'
                      : 'text-neutral-600 hover:text-neutral-900'
                  }`}
                >
                  Salesman
                </button>
              </div>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username (e.g. admin or salesman)"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-neutral-800 mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-neutral-900 hover:bg-neutral-800 rounded transition-colors disabled:opacity-50"
            >
              {submitting ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
