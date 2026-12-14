export async function api<T = void>(path: string, data?: object): Promise<T> {
  const res = await fetch(
    "/api/" + path,
    data && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? "Could not reach the local server.");
  }
  return res.headers.get("content-type")?.includes("application/json") ? res.json() : (undefined as T);
}
