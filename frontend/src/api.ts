export async function api<T>(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; data?: T; error?: string; status: number }> {
  const hasBody = init?.body != null;
  const headers: HeadersInit = { ...init?.headers };
  if (hasBody && !(init?.headers as Record<string, string> | undefined)?.["Content-Type"]) {
    (headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: text };
  }
  const o = body as { error?: string };
  return {
    ok: res.ok,
    status: res.status,
    data: res.ok ? (body as T) : undefined,
    error: res.ok ? undefined : o?.error || res.statusText,
  };
}
