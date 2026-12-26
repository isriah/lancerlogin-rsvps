// Requests to this plugin's routes: like the SDK's `dashboardApi`, but keeping the `field` of a refusal so a form can point at it.
import { dashboardApiBaseUrl } from "@lancerlogin/module-sdk/dashboard";

export const root = "/admin/rsvps";

export class RequestError extends Error {
  readonly status: number; readonly code: string | undefined; readonly field: string | undefined;
  constructor(message: string, status: number, code?: string, field?: string) {
    super(message);
    this.name = "RequestError"; this.status = status; this.code = code; this.field = field;
  }
}
export const errorText = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
export async function request<T>(path: string, method: "GET" | "POST" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${dashboardApiBaseUrl}${path}`, { method, credentials: "include", headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch { throw new RequestError("The server could not be reached. Check your connection and try again.", 0); }
  const parsed = await response.json().catch(() => ({})) as T & { error?: string; code?: string; field?: string };
  if (!response.ok) throw new RequestError(parsed.error ?? "That did not work. Try again.", response.status, parsed.code, parsed.field);
  return parsed;
}
