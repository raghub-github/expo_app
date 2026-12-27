/**
 * Value codec for getOrLoad entries.
 *
 *   byte 0      format: 'J' (0x4a) JSON, 'B' (0x42) brotli-compressed JSON
 *   bytes 1..   UTF-8 JSON of { s: schemaVersion, d: value }
 *
 * Payloads larger than BROTLI_THRESHOLD_BYTES are compressed (a production
 * menu response: 118.7 KB → 7.7 KB). Compression runs on the libuv thread
 * pool (async), never on the event loop.
 *
 * Decoding never throws: an unknown header, corrupt bytes or a different
 * schema version is reported as a miss, and the loader rebuilds the value.
 */
import { brotliCompress, brotliDecompress, constants as zlibConstants } from "node:zlib";
import { promisify } from "node:util";

const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);

const FORMAT_JSON = 0x4a;
const FORMAT_BROTLI = 0x42;
export const BROTLI_THRESHOLD_BYTES = 2_048;

/** Sentinel stored for "the loader found nothing" (negative caching). */
export const NEGATIVE = Symbol("gatimitra.redis.negative");

export async function encodeValue(value: unknown, schema: number): Promise<Buffer> {
  const body = value === NEGATIVE ? { s: schema, n: 1 } : { s: schema, d: value };
  const json = Buffer.from(JSON.stringify(body), "utf8");
  if (json.length <= BROTLI_THRESHOLD_BYTES) {
    return Buffer.concat([Buffer.from([FORMAT_JSON]), json]);
  }
  const packed = await compress(json, {
    params: {
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      // Quality 5: ~90 % of the size win of quality 11 at a fraction of the CPU.
      [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: json.length,
    },
  });
  return Buffer.concat([Buffer.from([FORMAT_BROTLI]), packed]);
}

export type Decoded<T> = { ok: true; negative: false; value: T } | { ok: true; negative: true } | { ok: false };

export async function decodeValue<T>(raw: Buffer | null, schema: number): Promise<Decoded<T>> {
  if (!raw || raw.length < 2) return { ok: false };
  try {
    let json: Buffer;
    if (raw[0] === FORMAT_JSON) {
      json = raw.subarray(1);
    } else if (raw[0] === FORMAT_BROTLI) {
      json = await decompress(raw.subarray(1));
    } else {
      return { ok: false };
    }
    const body = JSON.parse(json.toString("utf8")) as { s?: unknown; d?: unknown; n?: unknown };
    if (!body || typeof body !== "object" || body.s !== schema) return { ok: false };
    if (body.n === 1) return { ok: true, negative: true };
    if (!("d" in body)) return { ok: false };
    return { ok: true, negative: false, value: body.d as T };
  } catch {
    return { ok: false };
  }
}
