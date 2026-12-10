/** Thin JSON client for the game API. Errors surface the server's message. */
export async function api<T = any>(path: string, body?: Record<string, unknown>, method?: "GET" | "POST" | "PATCH"): Promise<T> {
  const useMethod = method ?? (body ? "POST" : "GET");
  const res = await fetch(path, {
    method: useMethod,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = new Error(data?.error ?? `Request failed (${res.status})`);
    throw e;
  }
  return data as T;
}
