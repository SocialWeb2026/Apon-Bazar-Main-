/**
 * Authenticated API Fetch Helper
 * Always sends HTTP-only session cookies via credentials: 'include'
 * and attaches CSRF token header on state-changing requests.
 * Never attaches spoofable identity headers (x-user-id / x-user-role).
 */

export function getCsrfTokenFromCookie(): string {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const pairs = document.cookie.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === 'apon_csrf') {
      const rawVal = pair.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return '';
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const method = String(init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});

  headers.delete('x-user-id');
  headers.delete('x-user-role');
  headers.delete('x-user-name');
  headers.delete('x-company-id');

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers.set('X-Requested-With', 'XMLHttpRequest');
    const csrfToken = getCsrfTokenFromCookie();
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  const response = await fetch(input, {
    ...init,
    credentials: 'include',
    headers
  });

  if (response.status === 401 && typeof window !== 'undefined') {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (
      urlStr &&
      !urlStr.includes('/api/auth/login') &&
      !urlStr.includes('/api/auth/phone-otp-login') &&
      !urlStr.includes('/api/auth/register') &&
      !urlStr.includes('/api/auth/session')
    ) {
      window.dispatchEvent(new CustomEvent('apon:session-unauthorized', { detail: { url: urlStr } }));
    }
  }

  return response;
}
