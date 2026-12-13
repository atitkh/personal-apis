export class ApiError extends Error {
  status: number;
  data: { code?: string; findings?: unknown; field?: string };
  constructor(status: number, message: string, data: { code?: string; findings?: unknown; field?: string } = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// The sign-in gate (shell/AuthGate.tsx) listens here: any 401 outside sign-in means the session is gone.
let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

// Same-origin calls to the existing admin API (cookie session, path /admin).
export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/admin/api${path}`, {
      credentials: 'same-origin',
      ...init,
      // The server refuses changes without X-Requested-With.
      // Callers may override Content-Type (the wardrobe photo upload sends raw image bytes).
      headers: { 'X-Requested-With': 'hub-admin', 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new ApiError(0, 'The hub did not answer. Check the connection and that the service is running, then try again.');
  }
  if (res.status === 401 && path !== '/login') {
    onUnauthorized();
    throw new ApiError(401, 'Your session ended. Sign in again.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error || `The request failed (${res.status}).`, body as ApiError['data']);
  return body as T;
}
