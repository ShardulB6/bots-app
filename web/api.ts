export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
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
    throw new ApiError(res.status, body?.error ?? "Could not reach the local server.");
  }
  return res.headers.get("content-type")?.includes("application/json") ? res.json() : (undefined as T);
}
