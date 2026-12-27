/**
 * Input checks of the two discovery batch routes, with no database (the checks run
 * before any query, so the database URL points at a closed local port and is never
 * reached on these paths):
 *   - rank 13, GET /v1/merchants/:id/menu/full-configs?ids=: ids are trimmed, empty
 *     entries dropped and duplicates removed; more than MENU_FULL_CONFIG_BATCH_MAX
 *     distinct ids, or none, is a 400;
 *   - rank 14, GET /v1/offers/featured/batch?types=: TYPE or TYPE:limit, known types
 *     only, limit 1-12 (default 6, as /featured); a repeated type, an unknown type, a
 *     bad limit, a malformed entry or an empty list is a 400.
 * The answers themselves (each entry equal to the single-item / single-type route)
 * are pinned on real PostgreSQL in menu-full-config.pg.test.ts and
 * featured-offers.pg.test.ts.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";

describe("discovery batch routes: input checks (no database)", () => {
  let app: FastifyInstance;
  let R: typeof import("./merchant.routes.js");
  let O: typeof import("../offers/offers.routes.js");

  before(async () => {
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgres://unused:unused@127.0.0.1:9/unused",
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    const { default: Fastify } = await import("fastify");
    const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
    R = await import("./merchant.routes.js");
    O = await import("../offers/offers.routes.js");
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(R.merchantRoutes, { prefix: "/v1" });
    await app.register(O.offersRoutes, { prefix: "/v1/offers" });
    await app.ready();
  });

  after(async () => {
    await app?.close();
    try {
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 1 });
    } catch {
      /* never opened */
    }
    try {
      const Redis = await import("@gatimitra/redis");
      await Redis.closeRedis();
    } catch {
      /* not loaded */
    }
  });

  test("rank 13 ids: trimmed, empty entries dropped, duplicates removed (first wins)", () => {
    assert.deepEqual(R.parseFullConfigBatchIds(" b ,a,, b,c ,a "), ["b", "a", "c"]);
    assert.deepEqual(R.parseFullConfigBatchIds(" , ,"), []);
    assert.equal(R.MENU_FULL_CONFIG_BATCH_MAX, 24);
  });

  test("rank 13 route: more than MENU_FULL_CONFIG_BATCH_MAX distinct ids, or none, is a 400", async () => {
    const tooMany = Array.from({ length: R.MENU_FULL_CONFIG_BATCH_MAX + 1 }, (_, i) => `x${i}`).join(",");
    const r = await app.inject({ method: "GET", url: `/v1/merchants/GMX-input/menu/full-configs?ids=${tooMany}` });
    assert.equal(r.statusCode, 400, r.body);
    assert.deepEqual(r.json(), { error: `at most ${R.MENU_FULL_CONFIG_BATCH_MAX} ids per request` });
    const empty = await app.inject({ method: "GET", url: `/v1/merchants/GMX-input/menu/full-configs?ids=${encodeURIComponent(" , ,")}` });
    assert.equal(empty.statusCode, 400, empty.body);
    assert.deepEqual(empty.json(), { error: "ids is empty" });
  });

  test("rank 14 types: TYPE or TYPE:limit, case-insensitive, default limit 6", () => {
    assert.deepEqual(O.parseFeaturedBatchTypes("food:6, GROCERY:3,PARCEL:3,ride:10"), {
      ok: true,
      entries: [
        { serviceType: "FOOD", limit: 6 },
        { serviceType: "GROCERY", limit: 3 },
        { serviceType: "PARCEL", limit: 3 },
        { serviceType: "RIDE", limit: 10 },
      ],
    });
    assert.deepEqual(O.parseFeaturedBatchTypes("FOOD"), { ok: true, entries: [{ serviceType: "FOOD", limit: 6 }] });
    assert.deepEqual(O.parseFeaturedBatchTypes("RIDE:1,FOOD:12"), {
      ok: true,
      entries: [
        { serviceType: "RIDE", limit: 1 },
        { serviceType: "FOOD", limit: 12 },
      ],
    });
  });

  test("rank 14 types: a repeated, unknown or malformed entry, a bad limit or an empty list is refused", () => {
    const refused: Array<[string, RegExp]> = [
      ["FOOD,FOOD", /^repeated service type: FOOD$/],
      ["FOOD:3,food:6", /^repeated service type: FOOD$/],
      ["TAXI", /^unknown service type: TAXI$/],
      ["FOOD:0", /^limit must be 1-12/],
      ["FOOD:13", /^limit must be 1-12/],
      ["FOOD;RIDE", /^bad entry/],
      ["FOOD:-1", /^bad entry/],
      [" , ", /^types is empty$/],
    ];
    for (const [raw, error] of refused) {
      const r = O.parseFeaturedBatchTypes(raw);
      assert.equal(r.ok, false, `"${raw}" is refused`);
      if (!r.ok) assert.match(r.error, error, `"${raw}"`);
    }
  });

  test("rank 14 route: every refused input is a 400 with the reason", async () => {
    for (const bad of ["FOOD,FOOD", "FOOD:0", "FOOD:13", "TAXI", "FOOD;RIDE", " , "]) {
      const r = await app.inject({ method: "GET", url: `/v1/offers/featured/batch?types=${encodeURIComponent(bad)}` });
      assert.equal(r.statusCode, 400, `"${bad}": ${r.body}`);
      const parsed = O.parseFeaturedBatchTypes(bad);
      assert.deepEqual(r.json(), { error: parsed.ok ? "" : parsed.error }, `"${bad}"`);
    }
  });
});
