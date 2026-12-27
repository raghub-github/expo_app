/**
 * The ETA proxies (/api/orders/:orderId/eta and /eta/history) serve staff with Orders access
 * only, and call the backend with the internal secret (fetchBackendInternal).
 */
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const here = new URL(".", import.meta.url);
const mod = (rel: string) => new URL(rel, here).href;

type AuthResult =
  | { ok: true; user: { id: string } }
  | { ok: false; status: number; body: Record<string, unknown> };

let authResult: AuthResult = { ok: false, status: 401, body: { success: false, code: "SESSION_REQUIRED" } };
const authCalls: unknown[][] = [];
const backendCalls: Array<{ path: string; init: Record<string, unknown> }> = [];

mock.module(mod("../auth/require-order-api-auth.ts"), {
  namedExports: {
    requireOrderApiAuth: async (...args: unknown[]) => {
      authCalls.push(args);
      return authResult;
    },
    orderAuthFailureResponse: (failure: { status: number; body: Record<string, unknown> }) =>
      Response.json(failure.body, { status: failure.status }),
  },
});
mock.module(mod("../backend-internal.ts"), {
  namedExports: {
    fetchBackendInternal: async (path: string, init: Record<string, unknown>) => {
      backendCalls.push({ path, init });
      return {
        response: new Response("{}", { status: 200 }),
        data: { ok: true, orderIdText: "GMTEST1", entries: [] },
      };
    },
  },
});

const eta = await import(mod("../../app/api/orders/[orderId]/eta/route.ts"));
const history = await import(mod("../../app/api/orders/[orderId]/eta/history/route.ts"));

type Handler = (req: unknown, ctx: { params: Promise<{ orderId: string }> }) => Promise<Response>;
const call = (handler: Handler, url: string) => {
  const u = new URL(url);
  const req = Object.assign(new Request(u), { nextUrl: u });
  return handler(req, { params: Promise.resolve({ orderId: "GMTEST1" }) });
};
const routes: Array<[string, Handler, string]> = [
  ["eta", eta.GET as Handler, "http://dash.local/api/orders/GMTEST1/eta"],
  ["history", history.GET as Handler, "http://dash.local/api/orders/GMTEST1/eta/history?audience=admin"],
];

beforeEach(() => {
  authCalls.length = 0;
  backendCalls.length = 0;
});

test("no session: refused, the backend is not called", async () => {
  authResult = { ok: false, status: 401, body: { success: false, code: "SESSION_REQUIRED" } };
  for (const [name, handler, url] of routes) {
    const res = await call(handler, url);
    assert.equal(res.status, 401, name);
  }
  assert.equal(backendCalls.length, 0);
});

test("signed in without Orders access: 403, the backend is not called", async () => {
  authResult = { ok: false, status: 403, body: { success: false, code: "FORBIDDEN" } };
  for (const [name, handler, url] of routes) {
    const res = await call(handler, url);
    assert.equal(res.status, 403, name);
    assert.equal(((await res.json()) as { code?: string }).code, "FORBIDDEN", name);
  }
  assert.equal(backendCalls.length, 0);
});

test("Orders access: the backend is called with the internal secret helper and the actor", async () => {
  authResult = { ok: true, user: { id: "staff-user-1" } };
  for (const [name, handler, url] of routes) {
    const res = await call(handler, url);
    assert.equal(res.status, 200, name);
    assert.equal(((await res.json()) as { success?: boolean }).success, true, name);
  }
  assert.deepEqual(
    backendCalls.map((c) => c.path),
    ["/v1/eta/orders/GMTEST1", "/v1/eta/orders/GMTEST1/history?audience=admin&order=desc"],
  );
  for (const c of backendCalls) {
    assert.equal(c.init.actorRole, "admin");
    assert.equal((c.init.headers as Record<string, string>)["X-Actor-Sub"], "staff-user-1");
  }
  // The default Orders check (any of the Orders dashboards, or super admin).
  for (const args of authCalls) assert.equal(args[1], undefined);
});
