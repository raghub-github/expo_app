/**
 * Super-admin celebration API: only validation messages reach the browser (a server
 * error never returns its raw text), and a full edit rejects bad schedule times
 * before it reaches the database.
 */
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const here = new URL(".", import.meta.url);
const mod = (rel: string) => new URL(rel, here).href;

let gateOk = true;
let nextError: Error | null = null;
const calls: Array<{ fn: string; args: unknown[] }> = [];

const op = (fn: string) => async (...args: unknown[]) => {
  calls.push({ fn, args });
  if (nextError) throw nextError;
  return fn === "createCelebrationBanner" ? { id: 1 } : fn === "listCelebrationBanners" ? [] : undefined;
};

mock.module(mod("../super-admin-api.ts"), {
  namedExports: {
    requireSuperAdminApi: async () =>
      gateOk
        ? { ok: true }
        : { ok: false, response: Response.json({ success: false, error: "Forbidden" }, { status: 403 }) },
  },
});
mock.module(mod("../auth/api-session.ts"), {
  namedExports: {
    getAuthenticatedApiUser: async () => ({ ok: true, user: { id: "u1", email: "staff@example.test" } }),
  },
});
mock.module(mod("../db/operations/celebration-banners.ts"), {
  namedExports: {
    createCelebrationBanner: op("createCelebrationBanner"),
    listCelebrationBanners: op("listCelebrationBanners"),
    deleteCelebrationBanner: op("deleteCelebrationBanner"),
    setCelebrationBannerActive: op("setCelebrationBannerActive"),
    updateCelebrationBanner: op("updateCelebrationBanner"),
    updateCelebrationBannerDetails: op("updateCelebrationBannerDetails"),
  },
});

const list = await import(mod("../../app/api/super-admin/celebrations/route.ts"));
const one = await import(mod("../../app/api/super-admin/celebrations/[id]/route.ts"));

type Ctx = { params: Promise<{ id: string }> };
const ctx: Ctx = { params: Promise.resolve({ id: "7" }) };
const jsonReq = (method: string, body: unknown) => {
  const u = new URL("https://control.example.test/api/super-admin/celebrations/7");
  return Object.assign(
    new Request(u, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    { nextUrl: u }
  );
};
const valid = {
  festivalName: "Diwali",
  message: "Happy Diwali",
  audience: "all",
  bgColor: "#3ECF8E",
  textColor: "#FFFFFF",
};

beforeEach(() => {
  gateOk = true;
  nextError = null;
  calls.length = 0;
});

test("non super-admins are refused", async () => {
  gateOk = false;
  const res = await list.POST(jsonReq("POST", valid));
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test("POST: a database error returns a generic message, never its raw text", async () => {
  nextError = new Error('duplicate key value violates unique constraint "celebration_banners_pkey"');
  const res = await list.POST(jsonReq("POST", valid));
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "Could not save celebration.");
  assert.doesNotMatch(body.error, /constraint|duplicate/);
});

test("POST: a validation message from the operation still reaches the user", async () => {
  nextError = new Error("Pick at least one system user.");
  const res = await list.POST(jsonReq("POST", { ...valid, audience: "selected" }));
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "Pick at least one system user.");
});

test("PATCH full edit: invalid or reversed times are rejected before the database", async () => {
  for (const [startsAt, endsAt, expected] of [
    ["not-a-date", null, "Choose a valid start time."],
    [null, "31/31/2026", "Choose a valid end time."],
    ["2026-12-25T10:00:00.000Z", "2026-12-25T09:00:00.000Z", "End time must be after start time."],
  ] as const) {
    calls.length = 0;
    const res = await one.PATCH(jsonReq("PATCH", { ...valid, startsAt, endsAt }), ctx);
    assert.equal(res.status, 400, String(startsAt) + " " + String(endsAt));
    assert.equal(((await res.json()) as { error: string }).error, expected);
    assert.equal(calls.length, 0, "no database call for an invalid schedule");
  }
});

test("PATCH full edit: a valid schedule is saved", async () => {
  const res = await one.PATCH(
    jsonReq("PATCH", { ...valid, startsAt: "2026-12-25T09:00:00.000Z", endsAt: "2026-12-25T21:00:00.000Z" }),
    ctx
  );
  assert.equal(res.status, 200);
  assert.equal(calls[0]?.fn, "updateCelebrationBannerDetails");
});

test("PATCH and DELETE: database errors are generic; not found stays 404", async () => {
  nextError = new Error('relation "celebration_banners" does not exist');
  let res = await one.PATCH(jsonReq("PATCH", valid), ctx);
  assert.equal(res.status, 500);
  assert.equal(((await res.json()) as { error: string }).error, "Could not update celebration.");

  res = await one.PATCH(jsonReq("PATCH", { message: "New message" }), ctx);
  assert.equal(res.status, 500);
  assert.equal(((await res.json()) as { error: string }).error, "Could not update celebration.");

  res = await one.DELETE(jsonReq("DELETE", {}), ctx);
  assert.equal(res.status, 500);
  assert.equal(((await res.json()) as { error: string }).error, "Could not remove celebration.");

  nextError = new Error("Celebration not found.");
  res = await one.DELETE(jsonReq("DELETE", {}), ctx);
  assert.equal(res.status, 404);
});
