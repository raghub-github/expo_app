/**
 * W14-01: the inbox's push/in_app twin window, rewritten as an index-bounded range, matches the
 * old `abs(extract(epoch from (i.queued_at - d.queued_at))) < 30` for every offset, including
 * the exact boundaries and NULLs, on real PostgreSQL. No table is read or written.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx/esm --test src/modules/notifications/inbox-twin-window.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { inboxTwinWindow } from "./inbox-twin-window.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

describe("inbox twin window (real PostgreSQL)", { skip }, () => {
  let sql: postgres.Sql;
  before(() => {
    sql = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
  });
  after(async () => {
    await sql?.end({ timeout: 2 });
  });

  test("the range form matches the old predicate at every offset, boundaries and NULLs included", async () => {
    // Offsets of the in_app row from the push row, in microseconds (timestamptz resolution).
    const offsetsUs = [
      -86_400_000_000, -30_000_001, -30_000_000, -29_999_999, -1, 0, 1, 29_999_999, 30_000_000, 30_000_001,
      86_400_000_000,
    ];
    const base = "2026-12-25T10:00:00.000000Z";
    let checked = 0;
    for (const us of offsetsUs) {
      for (const [dNull, iNull] of [[false, false], [true, false], [false, true]] as const) {
        const [r] = await sql`
          SELECT
            COALESCE((abs(extract(epoch from (i.queued_at - d.queued_at))) < 30), false) AS old_match,
            COALESCE((${inboxTwinWindow(sql)}), false) AS new_match
          FROM (SELECT CASE WHEN ${dNull} THEN NULL ELSE ${base}::timestamptz END AS queued_at) d,
               (SELECT CASE WHEN ${iNull} THEN NULL
                            ELSE ${base}::timestamptz + make_interval(secs => ${us}::numeric / 1000000) END AS queued_at) i
        `;
        assert.equal(r!.new_match, r!.old_match, `offset ${us} us, d null=${dNull}, i null=${iNull}`);
        checked++;
      }
    }
    assert.equal(checked, offsetsUs.length * 3);
  });

  test("inside the window matches; exactly 30 s apart does not (both forms are strict)", async () => {
    const at = async (us: number) => {
      const [r] = await sql`
        SELECT (${inboxTwinWindow(sql)}) AS m
        FROM (SELECT '2026-12-25T10:00:00Z'::timestamptz AS queued_at) d,
             (SELECT '2026-12-25T10:00:00Z'::timestamptz + make_interval(secs => ${us}::numeric / 1000000) AS queued_at) i
      `;
      return r!.m as boolean;
    };
    assert.equal(await at(29_999_999), true);
    assert.equal(await at(-29_999_999), true);
    assert.equal(await at(30_000_000), false);
    assert.equal(await at(-30_000_000), false);
  });
});
