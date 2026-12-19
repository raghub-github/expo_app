/**
 * Bounded, concurrency-limited image prefetch.
 *
 * The prefetch helpers used to fan out one `Image.prefetch` per URI with no cap:
 * a 50-merchant home response with 3-5 banners each issued 150-250 simultaneous
 * downloads, and a large menu issued one per item. Two consequences, both of
 * which the app was hitting:
 *
 *   - every completed download is decoded into the memory cache at once, which
 *     is a plausible native OOM kill on a 2-3 GB device, and
 *   - the burst saturates the connection, so the images actually on screen queue
 *     behind hundreds the user may never scroll to.
 *
 * Prefetching is a latency optimisation, not a correctness requirement, so this
 * caps both how many URIs are ever queued and how many are in flight at once.
 */

import { Image } from "expo-image";
import { markHeroMediaSessionReady } from "@/lib/prefetchGridFirstHeroMedia";
import { getAdaptiveImagePolicy, getNetworkTier } from "@/lib/networkQuality";

function maxInFlight(): number {
  return getAdaptiveImagePolicy().prefetchInFlight;
}

/**
 * Cap on the dedupe set. Without this, a long browsing session accumulates every
 * URI the user has ever passed near — small per entry, but unbounded.
 */
const MAX_TRACKED_URIS = 600;

const requested = new Set<string>();
const completed = new Set<string>();
const queue: string[] = [];
let inFlight = 0;

function trackRequested(uri: string): boolean {
  if (requested.has(uri)) return false;
  if (requested.size >= MAX_TRACKED_URIS) {
    // Drop the oldest third rather than clearing outright, so the working set
    // for the current screen survives the trim.
    const drop = Math.floor(MAX_TRACKED_URIS / 3);
    let n = 0;
    for (const old of requested) {
      requested.delete(old);
      completed.delete(old);
      if (++n >= drop) break;
    }
  }
  requested.add(uri);
  return true;
}

function pump(): void {
  // Drop below-fold work on the weakest links so on-screen tiles win the pipe.
  if (getNetworkTier() === "offline") {
    queue.length = 0;
    return;
  }
  const cap = maxInFlight();
  while (inFlight < cap && queue.length > 0) {
    const uri = queue.shift()!;
    inFlight += 1;
    Image.prefetch(uri, { cachePolicy: "memory-disk" })
      .then(() => {
        completed.add(uri);
        markHeroMediaSessionReady(uri);
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight -= 1;
        pump();
      });
  }
}

/**
 * Queues up to `limit` not-yet-requested URIs. Returns how many were enqueued.
 * Never throws and never blocks the caller.
 */
export function enqueueImagePrefetch(uris: readonly string[], limit: number): number {
  if (getNetworkTier() === "offline") return 0;
  const policyLimit = getAdaptiveImagePolicy().prefetchBatchLimit;
  const effectiveLimit = Math.min(limit, policyLimit);
  let added = 0;
  for (const raw of uris) {
    if (added >= effectiveLimit) break;
    const uri = raw?.trim();
    if (!uri) continue;
    if (!trackRequested(uri)) continue;
    queue.push(uri);
    added += 1;
  }
  if (added > 0) pump();
  return added;
}

/**
 * Jump the queue — for tiles/banners the user is about to see.
 * Already-completed URIs are skipped; in-progress downloads are left alone.
 */
export function enqueueImagePrefetchFront(uris: readonly string[], limit: number): number {
  const front: string[] = [];
  for (const raw of uris) {
    if (front.length >= limit) break;
    const uri = raw?.trim();
    if (!uri || completed.has(uri)) continue;
    requested.add(uri);
    const idx = queue.indexOf(uri);
    if (idx >= 0) queue.splice(idx, 1);
    if (!front.includes(uri)) front.push(uri);
  }
  if (front.length === 0) return 0;
  queue.unshift(...front);
  pump();
  return front.length;
}

/** True when this URI has already been queued or fetched this session. */
export function isImagePrefetchRequested(uri: string | null | undefined): boolean {
  const trimmed = uri?.trim();
  return trimmed ? requested.has(trimmed) : false;
}

/** True when prefetch finished successfully (disk/memory warm). */
export function isImagePrefetchCompleted(uri: string | null | undefined): boolean {
  const trimmed = uri?.trim();
  return trimmed ? completed.has(trimmed) : false;
}

/** Awaits a small, explicitly-sized batch — for genuinely above-the-fold media. */
export async function prefetchImagesNow(uris: readonly string[], limit: number): Promise<void> {
  const batch: string[] = [];
  for (const raw of uris) {
    if (batch.length >= limit) break;
    const uri = raw?.trim();
    if (!uri) continue;
    if (completed.has(uri)) continue;
    trackRequested(uri);
    batch.push(uri);
  }
  if (batch.length === 0) return;
  await Promise.all(
    batch.map((uri) =>
      Image.prefetch(uri, { cachePolicy: "memory-disk" })
        .then(() => {
          completed.add(uri);
          markHeroMediaSessionReady(uri);
        })
        .catch(() => undefined)
    )
  );
}

/** Immediate single-URI warm for an on-screen menu/category row. */
export async function prefetchImageUriNow(uri: string | null | undefined): Promise<void> {
  const trimmed = uri?.trim();
  if (!trimmed) return;
  if (completed.has(trimmed)) return;
  trackRequested(trimmed);
  try {
    await Image.prefetch(trimmed, { cachePolicy: "memory-disk" });
    completed.add(trimmed);
    markHeroMediaSessionReady(trimmed);
  } catch {
    // non-blocking
  }
}

/** Drops queued work — call when leaving a surface whose prefetches no longer matter. */
export function cancelPendingImagePrefetch(): void {
  queue.length = 0;
}
