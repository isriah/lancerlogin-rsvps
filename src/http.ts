// Small helpers shared by the route files and the job. Every refusal has the same shape: { error, code, ...details }.
export const installationId = "primary";

export type Statement = { bind(...values: unknown[]): Statement; first<T>(): Promise<T | null>; all<T>(): Promise<{ results?: T[] }>; run(): Promise<{ meta?: { changes?: number } }> };
export type Database = { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<{ results?: unknown[]; meta?: { changes?: number } }[]> };

export const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
export const refuse = (status: number, code: string, error: string, extra: Record<string, unknown> = {}) => json({ error, code, ...extra }, status);

/** A stored JSON list. A damaged value reads as empty rather than stopping the job. */
export function list<T = string>(value: unknown): T[] {
  try { const parsed: unknown = JSON.parse(String(value ?? "[]")); return Array.isArray(parsed) ? parsed as T[] : []; } catch { return []; }
}
