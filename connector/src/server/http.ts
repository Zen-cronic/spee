// Small response helpers. Every response carries no-store and nosniff; text pages also carry a CSP
// that allows nothing (there is no script, style or form on any page this server sends).
const BASE: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE, "content-type": "application/json", ...headers } });
}

export function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...BASE, "content-type": "text/plain; charset=utf-8", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", ...headers } });
}

export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { ...BASE, location } });
}

export const oauthError = (status: number, error: string, description: string, headers: Record<string, string> = {}) => json(status, { error, error_description: description }, headers);

// Form or JSON body, bounded.
export async function readParams(req: Request, maxBytes = 16 * 1024): Promise<URLSearchParams> {
  const raw = await readBody(req, maxBytes);
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const p = new URLSearchParams();
    const o = JSON.parse(raw || "{}") as Record<string, unknown>;
    for (const [k, v] of Object.entries(o)) if (typeof v === "string") p.set(k, v);
    return p;
  }
  return new URLSearchParams(raw);
}

export class BodyTooLarge extends Error {}

export async function readBody(req: Request, maxBytes: number): Promise<string> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new BodyTooLarge();
  const raw = await req.text();
  if (Buffer.byteLength(raw) > maxBytes) throw new BodyTooLarge();
  return raw;
}
