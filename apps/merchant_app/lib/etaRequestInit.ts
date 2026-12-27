/**
 * Request options for the backend ETA routes (/v1/eta/*): every call carries the signed-in
 * session token, so the backend can serve the merchant's own store orders.
 */
export function etaRequestInit(token: string | null | undefined): RequestInit {
  const bearer = typeof token === "string" ? token.trim() : "";
  return {
    headers: bearer
      ? { Accept: "application/json", Authorization: `Bearer ${bearer}` }
      : { Accept: "application/json" },
  };
}
