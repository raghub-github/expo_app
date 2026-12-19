import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { promisify } from "node:util";
import zlib from "node:zlib";

/**
 * Response compression + server timing.
 *
 * - Compresses JSON/text responses of at least MIN_BYTES with Brotli (when the client accepts
 *   it) or gzip. Android's HTTP stack (OkHttp) asks for gzip and decompresses transparently;
 *   iOS accepts br. Clients that send no Accept-Encoding get the identity body, as before.
 *   Neither nginx nor the API compressed before (store menus were sent as ~120 KB of JSON).
 * - Adds `Server-Timing: app;dur=<ms>` so the time spent in the API can be told apart from
 *   network time when measuring from a client.
 *
 * Streams, already-encoded bodies, non-text content (images, PDFs), HEAD requests and
 * 204/304 responses are left alone.
 */

const MIN_BYTES = 1024;
const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);

const COMPRESSIBLE_TYPE = /^(application\/(json|javascript|xml|problem\+json)|text\/|image\/svg\+xml)/i;

type Encoding = "br" | "gzip" | null;

/** Pick br over gzip when both are acceptable; honours `;q=0`. Exported for tests. */
export function pickEncoding(acceptEncoding: string | string[] | undefined): Encoding {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding;
  if (!raw) return null;
  const accepted = new Map<string, number>();
  for (const part of raw.split(",")) {
    const [nameRaw, ...params] = part.trim().split(";");
    const name = nameRaw.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const [k, v] = p.trim().split("=");
      if (k?.trim().toLowerCase() === "q") {
        const n = Number(v);
        q = Number.isFinite(n) ? n : 0;
      }
    }
    accepted.set(name, q);
  }
  const ok = (name: string) => {
    const q = accepted.get(name) ?? accepted.get("*");
    return q != null && q > 0;
  };
  if (ok("br")) return "br";
  if (ok("gzip")) return "gzip";
  return null;
}

function appendVary(reply: FastifyReply, value: string): void {
  const existing = reply.getHeader("vary");
  if (!existing) {
    reply.header("vary", value);
    return;
  }
  const list = String(existing)
    .split(",")
    .map((v) => v.trim().toLowerCase());
  if (list.includes("*") || list.includes(value.toLowerCase())) return;
  reply.header("vary", `${String(existing)}, ${value}`);
}

function serverTimingMs(request: FastifyRequest): number | null {
  const start = (request as unknown as { __startHrTime?: bigint }).__startHrTime;
  if (typeof start !== "bigint") return null;
  return Number(process.hrtime.bigint() - start) / 1e6;
}

async function responseCompressionPlugin(app: FastifyInstance) {
  app.addHook("onRequest", async (request) => {
    const r = request as unknown as { __startHrTime?: bigint };
    if (typeof r.__startHrTime !== "bigint") r.__startHrTime = process.hrtime.bigint();
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const ms = serverTimingMs(request);
    if (ms != null && !reply.getHeader("server-timing")) {
      reply.header("server-timing", `app;dur=${ms.toFixed(1)}`);
    }

    if (request.method === "HEAD") return payload;
    const status = reply.statusCode;
    if (status === 204 || status === 304 || status < 200) return payload;
    if (reply.getHeader("content-encoding")) return payload;
    if (typeof payload !== "string" && !Buffer.isBuffer(payload)) return payload; // streams, null
    const type = String(reply.getHeader("content-type") ?? "");
    if (!COMPRESSIBLE_TYPE.test(type)) return payload;

    // The body differs by Accept-Encoding even when we decide not to compress this one.
    appendVary(reply, "Accept-Encoding");

    const size = typeof payload === "string" ? Buffer.byteLength(payload) : payload.length;
    if (size < MIN_BYTES) return payload;
    const encoding = pickEncoding(request.headers["accept-encoding"]);
    if (!encoding) return payload;

    const input = typeof payload === "string" ? Buffer.from(payload) : payload;
    try {
      const compressed =
        encoding === "br"
          ? await brotli(input, {
              params: {
                // Quality 4: most of the size win at a few ms of CPU for ~100 KB of JSON.
                [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length,
              },
            })
          : await gzip(input, { level: 6 });
      reply.header("content-encoding", encoding);
      reply.removeHeader("content-length");
      return compressed;
    } catch {
      return payload; // never fail a response because compression failed
    }
  });
}

export const responseCompression = fp(responseCompressionPlugin, { name: "responseCompression" });
