import type { Role } from './types';

let authToken: string | null = null;
let currentRole: Role = 'admin';

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setActiveRole(role: Role) {
  currentRole = role;
}

export function getActiveRole(): Role {
  return currentRole;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Gosi-Role', currentRole);
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(url, { ...options, cache: 'no-store', headers });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'Unexpected response' };
  }

  if (!res.ok) {
    const errMsg = (data as { error?: string })?.error || `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  const method = (options.method || 'GET').toUpperCase();
  if (
    typeof window !== 'undefined' &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    !url.startsWith('/api/auth/') &&
    !url.startsWith('/api/sync/') &&
    !url.includes('/preview')
  ) {
    window.dispatchEvent(new CustomEvent('gosi:data-mutated', { detail: { url, method } }));
  }

  return data as T;
}

export async function downloadAuthFile(url: string, filename: string) {
  const headers = new Headers();
  headers.set('X-Gosi-Role', currentRole);
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(url, { cache: 'no-store', headers });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(msg || 'Download failed');
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}
