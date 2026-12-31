import type { AuthTokens } from '../types/api';

const ACCESS_KEY = 'ariesforge_access_token';
const REFRESH_KEY = 'ariesforge_refresh_token';
const API_BASE = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export class ApiError extends Error {
  readonly status: number;
  readonly data: unknown;

  constructor(message: string, status: number, data: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function getAccessToken(): string {
  try {
    return window.sessionStorage.getItem(ACCESS_KEY) || '';
  } catch {
    return '';
  }
}

export function getRefreshToken(): string {
  try {
    return window.sessionStorage.getItem(REFRESH_KEY) || '';
  } catch {
    return '';
  }
}

export function setTokens(tokens: AuthTokens | null): void {
  try {
    if (!tokens) {
      window.sessionStorage.removeItem(ACCESS_KEY);
      window.sessionStorage.removeItem(REFRESH_KEY);
      return;
    }
    if (tokens.accessToken) {
      window.sessionStorage.setItem(ACCESS_KEY, tokens.accessToken);
    }
    if (tokens.refreshToken) {
      window.sessionStorage.setItem(REFRESH_KEY, tokens.refreshToken);
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function extractMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'message' in data) {
    const msg = (data as { message?: unknown }).message;
    if (Array.isArray(msg)) return msg.join(', ');
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

export function unwrapList<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as T[];
    if (Array.isArray(obj.data)) return obj.data as T[];
    if (Array.isArray(obj.rows)) return obj.rows as T[];
  }
  return [];
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
}

async function rawRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getAccessToken();
  if (opts.auth !== false && token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError('Could not reach the AriesForge backend API.', 0);
  }

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    throw new ApiError(extractMessage(data, `Request failed (${response.status})`), response.status, data);
  }
  return data as T;
}

// Single in-flight refresh so parallel 401s do not burn a rotated refresh token.
let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  const rt = getRefreshToken();
  if (!rt) return false;

  refreshInFlight = rawRequest<AuthTokens>('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: rt },
    auth: false,
  })
    .then((tokens) => {
      if (tokens?.accessToken) {
        setTokens(tokens);
        return true;
      }
      setTokens(null);
      return false;
    })
    .catch(() => {
      setTokens(null);
      return false;
    })
    .finally(() => {
      refreshInFlight = null;
    });

  return refreshInFlight;
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  try {
    return await rawRequest<T>(path, opts);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && opts.auth !== false) {
      const renewed = await refreshSession();
      if (renewed) {
        return rawRequest<T>(path, opts);
      }
    }
    throw err;
  }
}
