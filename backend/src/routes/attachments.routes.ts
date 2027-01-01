/**
 * GET /attachments/proxy?key=<r2_key>[&w=<width>][&q=<quality>][&f=webp|jpeg]
 *
 * Without resize params: 302 → short-lived signed R2 URL of the original object
 * (memory-safe: Node never buffers the body).
 *
 * CMS catalogue images (category rail, app static art, home grid, home ads)
 * and store-front photos (banner, gallery, logo, dishes) asked for WITHOUT a width
 * get a WebP instead of the 1–3 MB upload: no wider than 480 px for category tiles,
 * 800 px for store-front photos, 1080 px for the rest (see lib/attachment-display-cap.ts);
 * `original=1` still returns the upload.
 *
 * With resize params: serve a small, cache-forever WebP/JPEG DERIVATIVE at the
 * requested display width. Derivatives are generated once with sharp and written
 * back to R2 under a deterministic `_derivatives/...` key (cache-aside), so every
 * later request is an O(1) HEAD + redirect. This is what makes list/store cards
 * paint instantly and keeps bandwidth/R2-egress flat as the store count grows —
 * a 96px card fetches an ~8–20 KB WebP instead of the 1–4 MB original.
 *
 * FAIL-OPEN: if sharp is unavailable, resize errors, or the cold-resize
 * concurrency cap is hit, we fall back to the original 302 — never a broken image
 * and never a request that melts the event loop.
 *
 * ACCESS (lib/attachment-access-policy.ts): catalogue and store-front folders are public;
 * customer uploads with a UUID file name load by key; every other object (rider and merchant
 * KYC, bank proofs, agreements, delivery proofs, unknown folders) needs the `exp`+`sig` the API
 * adds to URLs it returns to someone allowed to see them. Malformed keys (traversal, encoded
 * traversal, control characters, backslashes, empty segments) → 400; unsigned private → 403.
 */
import type { FastifyInstance } from "fastify";
import { planDerivativeRedirect } from "../lib/r2-derivative-redirect.js";
import { defaultDisplayResize, displayCapSourceDecision } from "../lib/attachment-display-cap.js";
import {
  getR2SignedUrl,
  getObjectByKey,
  uploadToR2,
  objectExists,
} from "../services/r2/r2Service.js";
import { getEnv } from "../config/env.js";
import { decideAttachmentAccess } from "../lib/attachment-access-policy.js";
import { attachmentSigningKey } from "../lib/attachment-signing-key.js";

const CATEGORY_KEY_PREFIX = "user-app-categories/";
const SIGNED_URL_TTL_SEC = 3600;

/** Memoize signed URLs so home grids don't mint a new signature per chip. */
type SignedCacheEntry = { url: string; expiresAtMs: number };
const signedUrlLru = new Map<string, SignedCacheEntry>();
const SIGNED_URL_CACHE_MAX = 500;

// ── Derivative (resize) config ────────────────────────────────────────────
// A small fixed ladder of widths bounds how many derivatives can ever exist
// per image (≈ widths × qualities × formats), so the cache can't explode from
// arbitrary client widths. Requested widths snap UP to the next rung.
const WIDTH_LADDER = [64, 96, 128, 160, 200, 240, 320, 400, 480, 640, 800, 1080] as const;
const MAX_WIDTH = WIDTH_LADDER[WIDTH_LADDER.length - 1];
const QUALITY_LADDER = [60, 72, 82] as const;
const DEFAULT_QUALITY = 72;
const ORIGINAL_MAX_BYTES = 15 * 1024 * 1024; // cap the original we pull into sharp
// Cold (cache-miss) resizes are CPU/RAM heavy. Cap concurrency; over the cap we
// degrade gracefully to the original instead of queueing/OOMing.
const MAX_CONCURRENT_COLD_RESIZE = 6;
/** Prefer a small WebP over the multi-MB original when sharp finishes quickly. */
const FAST_DERIVATIVE_WAIT_MS = 900;
let coldResizeInFlight = 0;
// Collapse a burst of identical first-hits into one generate.
const generateInFlight = new Map<string, Promise<void>>();

function snapWidth(raw: number): number {
  const n = Math.round(raw);
  for (const w of WIDTH_LADDER) if (n <= w) return w;
  return MAX_WIDTH;
}
function snapQuality(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_QUALITY;
  let best = QUALITY_LADDER[0] as number;
  let bestDiff = Math.abs(raw - best);
  for (const q of QUALITY_LADDER) {
    const d = Math.abs(raw - q);
    if (d < bestDiff) {
      best = q;
      bestDiff = d;
    }
  }
  return best;
}

function cacheControlForKey(key: string): string {
  if (key.startsWith(CATEGORY_KEY_PREFIX)) {
    return "private, max-age=300";
  }
  return "private, max-age=300";
}

async function signedUrlCached(key: string): Promise<string> {
  const now = Date.now();
  const hit = signedUrlLru.get(key);
  // Refresh 5 minutes before expiry.
  if (hit && hit.expiresAtMs - now > 5 * 60_000) {
    signedUrlLru.delete(key);
    signedUrlLru.set(key, hit);
    return hit.url;
  }
  const url = await getR2SignedUrl(key, SIGNED_URL_TTL_SEC);
  signedUrlLru.set(key, { url, expiresAtMs: now + SIGNED_URL_TTL_SEC * 1000 });
  while (signedUrlLru.size > SIGNED_URL_CACHE_MAX) {
    const oldest = signedUrlLru.keys().next().value;
    if (oldest == null) break;
    signedUrlLru.delete(oldest);
  }
  return url;
}

/** Lazy, cached sharp import — null (once) if the native module is unavailable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SharpFactory = (input?: Buffer, opts?: Record<string, unknown>) => any;
let sharpModule: SharpFactory | null | undefined;
async function loadSharp(): Promise<SharpFactory | null> {
  if (sharpModule !== undefined) return sharpModule;
  try {
    const mod = (await import("sharp")) as unknown as { default?: SharpFactory } & SharpFactory;
    sharpModule = (mod.default ?? mod) as SharpFactory;
  } catch {
    sharpModule = null;
  }
  return sharpModule;
}

let warnedUnusablePublicBase = false;

/**
 * Redirect target + cache policy for a derivative. A permanent public URL only when the
 * configured base really serves objects without a signature; R2's S3 API endpoint does not
 * (unsigned GET → 400 InvalidArgument), so it, a malformed base or no base → signed URL with a
 * cache lifetime inside the signature's validity.
 */
async function derivativeRedirect(
  key: string,
  log?: { warn: (obj: unknown, msg: string) => void },
  opts?: { privateObject?: boolean },
): Promise<{ url: string; cacheControl: string }> {
  const pub = getEnv().R2_PUBLIC_BASE_URL;
  const plan = planDerivativeRedirect(pub, key);
  // A derivative of a private object is never handed out as a permanent public URL.
  if (opts?.privateObject) return { url: await signedUrlCached(key), cacheControl: "private, no-store" };
  if (plan.kind === "public") return { url: plan.url, cacheControl: plan.cacheControl };
  if (pub && !warnedUnusablePublicBase) {
    warnedUnusablePublicBase = true;
    log?.warn({}, "attachments/proxy: R2_PUBLIC_BASE_URL is not a public bucket domain; serving signed derivative URLs");
  }
  return { url: await signedUrlCached(key), cacheControl: plan.cacheControl };
}

function derivativeKeyFor(originalKey: string, width: number, quality: number, fmt: "webp" | "jpeg"): string {
  const ext = fmt === "jpeg" ? "jpg" : "webp";
  const clean = originalKey.replace(/^\/+/, "");
  return `_derivatives/v1/w${width}q${quality}/${clean}.${ext}`;
}

/** Generate one derivative and write it back to R2. Throws on any failure. */
async function generateDerivative(args: {
  originalKey: string;
  derivativeKey: string;
  width: number;
  quality: number;
  fmt: "webp" | "jpeg";
  /** Display-capped request (no `w`): never flatten an animated original. */
  preserveAnimation?: boolean;
}): Promise<void> {
  const sharp = await loadSharp();
  if (!sharp) throw new Error("sharp_unavailable");
  const original = await getObjectByKey(args.originalKey, { maxBytes: ORIGINAL_MAX_BYTES });
  if (!original) throw new Error("original_missing");

  if (args.preserveAnimation) {
    const info = await sharp(original.buffer, { failOn: "none" })
      .metadata()
      .catch(() => null);
    const decision = displayCapSourceDecision(info);
    if (decision === "copy-original") {
      await uploadToR2(original.buffer, args.derivativeKey, "image/webp");
      return;
    }
    if (decision === "serve-original") throw new Error("animated_original");
  }

  let pipeline = sharp(original.buffer, { failOn: "none" })
    .rotate() // honour EXIF orientation
    .resize({ width: args.width, withoutEnlargement: true });
  pipeline =
    args.fmt === "jpeg"
      ? pipeline.jpeg({ quality: args.quality, mozjpeg: true })
      : pipeline.webp({ quality: args.quality });
  const out: Buffer = await pipeline.toBuffer();
  await uploadToR2(out, args.derivativeKey, args.fmt === "jpeg" ? "image/jpeg" : "image/webp");
}

export async function attachmentsRoutes(app: FastifyInstance) {
  app.get<{
    Querystring: { key?: string; w?: string; q?: string; f?: string; original?: string; exp?: string; sig?: string };
  }>(
    "/attachments/proxy",
    {
      // Own bucket, separate from the global API limit. A customer home screen
      // fans out to hundreds of image redirects per minute (category rail ×
      // sizes); counting those against the API budget is what tipped one phone
      // into throttling everyone. Each hit is a memoised-signature 302 (cold
      // resizes are separately capped by MAX_CONCURRENT_COLD_RESIZE).
      config: { rateLimit: { max: 3000, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const access = decideAttachmentAccess({
        rawKey: req.query?.key,
        exp: req.query?.exp,
        sig: req.query?.sig,
        signingKey: attachmentSigningKey(),
        nowMs: Date.now(),
      });
      if (!access.allow) {
        reply.header("Cache-Control", "no-store");
        if (access.status === 400) {
          return reply
            .code(400)
            .send({ error: access.reason === "missing" ? "Missing key parameter" : "Invalid key parameter" });
        }
        return reply.code(403).send({ error: "Forbidden" });
      }
      // The exact key that was classified is the key read from storage.
      const decodedKey = access.key;
      const privateObject = access.keyClass !== "public";
      const originalCacheControl = privateObject ? "private, no-store" : cacheControlForKey(decodedKey);

      // Never resize a derivative (guards against accidental recursion).
      const explicitResize =
        req.query?.w != null &&
        String(req.query.w).trim() !== "" &&
        !decodedKey.startsWith("_derivatives/");
      // No width asked for: CMS catalogue art still gets a display-sized WebP.
      const displayCap = explicitResize ? null : defaultDisplayResize(decodedKey, req.query ?? {});
      const wantsResize = explicitResize || displayCap != null;

      // ── Original passthrough (unchanged legacy behaviour) ──────────────
      if (!wantsResize) {
        try {
          const signed = await signedUrlCached(decodedKey);
          return reply.header("Cache-Control", originalCacheControl).redirect(signed, 302);
        } catch (e) {
          req.log.error(e, "attachments/proxy");
          return reply.code(500).send({ error: "Failed to load file" });
        }
      }

      // ── Resized derivative (cache-aside) ───────────────────────────────
      const width = displayCap ? displayCap.width : snapWidth(Number(req.query?.w));
      const quality = displayCap
        ? displayCap.quality
        : snapQuality(req.query?.q != null ? Number(req.query.q) : DEFAULT_QUALITY);
      const fmt: "webp" | "jpeg" = displayCap
        ? displayCap.fmt
        : String(req.query?.f ?? "webp").toLowerCase() === "jpeg" ||
            String(req.query?.f ?? "").toLowerCase() === "jpg"
          ? "jpeg"
          : "webp";
      const derivativeKey = derivativeKeyFor(decodedKey, width, quality, fmt);

      const fallbackToOriginal = async () => {
        try {
          const signed = await signedUrlCached(decodedKey);
          return reply.header("Cache-Control", originalCacheControl).redirect(signed, 302);
        } catch (e) {
          req.log.error(e, "attachments/proxy fallback");
          return reply.code(500).send({ error: "Failed to load file" });
        }
      };

      try {
        // 1) Already generated? Cheap HEAD → redirect.
        if (await objectExists(derivativeKey)) {
          const target = await derivativeRedirect(derivativeKey, req.log, { privateObject });
          return reply.header("Cache-Control", target.cacheControl).redirect(target.url, 302);
        }

        // 2) Cold miss — start sharp, but wait briefly for the small file.
        // A ~20 KB WebP paints the card; falling straight through to the
        // 1–4 MB original is what left banners blank for seconds.
        let gen = generateInFlight.get(derivativeKey);
        if (!gen && coldResizeInFlight < MAX_CONCURRENT_COLD_RESIZE) {
          coldResizeInFlight += 1;
          gen = generateDerivative({
            originalKey: decodedKey,
            derivativeKey,
            width,
            quality,
            fmt,
            preserveAnimation: displayCap != null,
          })
            .catch((err) => {
              req.log.warn({ err, derivativeKey }, "attachments/proxy background resize failed");
            })
            .finally(() => {
              coldResizeInFlight -= 1;
              generateInFlight.delete(derivativeKey);
            });
          generateInFlight.set(derivativeKey, gen);
        }
        if (gen) {
          const ready = await Promise.race([
            gen.then(() => true, () => false),
            new Promise<boolean>((resolve) => {
              setTimeout(() => resolve(false), FAST_DERIVATIVE_WAIT_MS);
            }),
          ]);
          if (ready && (await objectExists(derivativeKey))) {
            const target = await derivativeRedirect(derivativeKey, req.log, { privateObject });
            return reply.header("Cache-Control", target.cacheControl).redirect(target.url, 302);
          }
        }
        return fallbackToOriginal();
      } catch (e) {
        // sharp missing / decode failure / R2 hiccup → original, never broken.
        req.log.warn({ err: e, derivativeKey }, "attachments/proxy resize fell back to original");
        return fallbackToOriginal();
      }
    }
  );
}
