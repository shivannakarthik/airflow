// Server-only. What every data route shares: who is calling, cross-site refusal, JSON in and out.
import { requireIdentity } from "../cursor/identity.js";

/** An error whose message is safe to show to the caller. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Every answer depends on the viewer, so nothing may be cached or shared between viewers.
const PRIVATE = { "cache-control": "private, no-store" };

export function json(status, body) {
  return Response.json(body, { status, headers: PRIVATE });
}

export function text(status, body, headers = {}) {
  return new Response(body, { status, headers: { ...PRIVATE, ...headers } });
}

// A page on another site must not be able to make a signed-in viewer's browser change anything.
// Browsers say where a request came from in Sec-Fetch-Site; scripts and API-key callers send no
// such header and carry no browser session to abuse. Bodies must also be JSON (see readJson),
// which a cross-site form cannot send.
function refuseCrossSite(request) {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "This request did not come from the design page itself.");
  }
}

// A preview build shares the live database. It may read, but must not change what people see live.
function refusePreview(identity) {
  if (identity.stage === "preview") {
    throw new HttpError(403, "This is a preview build. It is read-only, so it cannot change the live document or comments.");
  }
}

export async function readJson(request, maxBytes) {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Send the request body as application/json.");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new HttpError(413, `The request body is limited to ${maxBytes} bytes.`);
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) throw new HttpError(413, `The request body is limited to ${maxBytes} bytes.`);
  let fields;
  try {
    fields = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.");
  }
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) {
    throw new HttpError(400, "The request body must be a JSON object.");
  }
  return fields;
}

/**
 * Run a route for a verified caller. Without one the answer is the identity helper's 401.
 * `write` marks a route that changes data.
 */
export async function handle(request, { write = false }, route) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  try {
    if (write) {
      refuseCrossSite(request);
      refusePreview(identity);
    }
    return await route(identity);
  } catch (error) {
    if (error instanceof HttpError) return json(error.status, { error: error.message });
    // Database errors can carry row contents; record only what kind of failure it was.
    console.error("design-site: request failed:", error?.code ?? error?.name ?? "unknown error");
    return json(500, { error: "The server could not complete the request." });
  }
}
