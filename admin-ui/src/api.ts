export class ApiError extends Error {
  status: number;
  data: { code?: string; findings?: unknown; field?: string };
  constructor(status: number, message: string, data: { code?: string; findings?: unknown; field?: string } = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Same-origin calls to the existing admin API (cookie session, path /admin).
export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/admin/api${path}`, {
    credentials: 'same-origin',
    ...init,
    // The server refuses changes without X-Requested-With.
    headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json' },
  });
  if (res.status === 401) {
    window.location.assign('/admin/');
    throw new ApiError(401, 'Sign in first.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error || res.statusText, body as ApiError['data']);
  return body as T;
}
