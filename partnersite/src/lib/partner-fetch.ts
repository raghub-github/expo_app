/**
 * Partner browser fetch that retries one transient 503.
 * Auth-gate misses during compile / JWKS settle recover on the second try,
 * so polls should not surface SERVICE_UNAVAILABLE to the merchant.
 */
export async function fetchPartnerApi(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const first = await fetch(input, init);
  if (first.status !== 503) return first;
  await new Promise((resolve) => setTimeout(resolve, 220));
  return fetch(input, init);
}
