/**
 * Client-IP resolution for a backend that only ever sits behind our own nginx.
 *
 * WHY THIS EXISTS (prod outage, Nov–Dec 2026): Fastify ran without
 * `trustProxy`, so `request.ip` was nginx's Docker address for EVERY public
 * request. `@fastify/rate-limit` keys on `request.ip`, which turned its
 * "600/min per client" into "600/min for the whole platform". One customer
 * phone loading the category rail (~450 image requests/min) exhausted it and
 * every rider, merchant and customer got errors for the rest of the minute.
 *
 * We trust ONLY loopback + private ranges as proxies. `proxy-addr` walks the
 * X-Forwarded-For chain right-to-left and stops at the first untrusted hop, and
 * nginx APPENDS the real peer (`$proxy_add_x_forwarded_for`). So a client that
 * forges `X-Forwarded-For: 10.0.0.1` still resolves to its real public address —
 * the forged private hop sits LEFT of it and is never reached. Trusting
 * everything (`trustProxy: true`) would instead return the client-controlled
 * left-most value and let anyone dodge the limiter by rotating that header.
 */

/** CIDRs whose X-Forwarded-For we believe: loopback + RFC1918 + ULA (Docker bridge lives in 172.16/12). */
export const TRUSTED_PROXY_CIDRS: readonly string[] = [
  "127.0.0.0/8",
  "::1/128",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
];

function ipv4Octets(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n >= 0 && n <= 255) ? o : null;
}

/**
 * True when `ip` (already resolved through the trusted-proxy chain) is a
 * loopback / private address — i.e. the caller is another container on the
 * Docker network or a local health probe, not a member of the public.
 *
 * Because public traffic always carries nginx's appended real peer, a resolved
 * private address can only come from a caller that connected directly
 * (dashboard → backend:3000, payment-worker, eta-worker, healthcheck).
 */
export function isInternalCallerIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  let v = ip.trim().toLowerCase();
  if (v.startsWith("::ffff:")) v = v.slice("::ffff:".length);
  const o = ipv4Octets(v);
  if (o) {
    const [a, b] = o;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (v === "::1") return true;
  // fc00::/7 — first byte 0xfc or 0xfd.
  return /^f[cd][0-9a-f]{0,2}:/.test(v);
}
