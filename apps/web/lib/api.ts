export class ApiError extends Error {
  /** A machine-readable reason, when the backend gives one. */
  constructor(readonly status: number, message: string, readonly reason?: string) {
    super(message);
  }
}

type Options = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown };

/** Calls the backend through this origin's /api proxy. */
export async function api<T = void>(path: string, { method = "GET", body }: Options = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    // The backend requires JSON on every write (CSRF defence), even with no body.
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });

  if (response.status === 401 && !path.startsWith("/auth/")) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.assign(`/login?next=${next}`);
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string; reason?: string };
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status})`, data.reason);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
