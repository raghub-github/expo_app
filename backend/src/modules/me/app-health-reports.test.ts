import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appHealthReportBodySchema, buildAppHealthRows } from "./app-health-reports.js";

const T = 1765700000000;

describe("buildAppHealthRows", () => {
  it("turns a Java crash + exit reasons into rows with stable dedupe keys", () => {
    const body = appHealthReportBodySchema.parse({
      appVersion: "1.0.1",
      buildVersion: "57",
      osVersion: "14",
      device: "samsung SM-A155F",
      javaCrash: {
        timestamp: T,
        thread: "main",
        exception: "java.lang.RuntimeException",
        message: "Unable to resume",
        rootException: "java.lang.NullPointerException",
        rootMessage: "Attempt to invoke virtual method on a null object reference",
        stack: "java.lang.RuntimeException: ...\n\tat com.razorpay.Checkout.createPaymentData",
      },
      exitReasons: [
        { timestamp: T, reason: 4, reasonName: "CRASH", importance: 100, description: "crash", pssKb: 412000.7, rssKb: 512000 },
        { timestamp: T - 60_000, reason: 3, reasonName: "LOW_MEMORY", importance: 400 },
        { timestamp: T - 120_000, reason: 10, reasonName: "USER_REQUESTED" },
        { timestamp: T - 180_000, reason: 6, reasonName: "ANR", importance: 100, trace: "\"main\" prio=5 ..." },
      ],
    });
    const rows = buildAppHealthRows("user-1", body);
    assert.equal(rows.length, 4, "USER_REQUESTED is not an app failure");
    const [crash, exitCrash, lowMem, anr] = rows;
    assert.equal(crash.kind, "java_crash");
    assert.equal(
      crash.summary,
      "java.lang.NullPointerException: Attempt to invoke virtual method on a null object reference",
      "root cause is the summary"
    );
    assert.equal(crash.occurredAt, new Date(T).toISOString());
    assert.equal(crash.dedupeKey, `customer:user-1:java_crash:${T}`);
    assert.equal(exitCrash.reason, "CRASH");
    assert.equal(exitCrash.importance, 100);
    assert.equal(exitCrash.pssKb, 412000);
    assert.equal(exitCrash.dedupeKey, `customer:user-1:exit:${T}:4`);
    assert.equal(lowMem.reason, "LOW_MEMORY");
    assert.equal(anr.detail, "\"main\" prio=5 ...");
    for (const r of rows) {
      assert.equal(r.appVersion, "1.0.1");
      assert.equal(r.device, "samsung SM-A155F");
    }
  });

  it("re-uploading the same events yields identical dedupe keys", () => {
    const body = appHealthReportBodySchema.parse({
      exitReasons: [{ timestamp: T, reason: 5, reasonName: "CRASH_NATIVE" }],
    });
    assert.deepEqual(
      buildAppHealthRows("u", body).map((r) => r.dedupeKey),
      buildAppHealthRows("u", body).map((r) => r.dedupeKey)
    );
  });

  it("clips oversized text and rejects oversized payloads at the schema", () => {
    const rows = buildAppHealthRows(
      null,
      appHealthReportBodySchema.parse({
        exitReasons: [{ timestamp: T, reason: 6, reasonName: "ANR", trace: "x".repeat(20_000) }],
      })
    );
    assert.equal(rows[0].detail.length, 16_000);
    assert.equal(rows[0].dedupeKey, `customer:anon:exit:${T}:6`);
    assert.equal(
      appHealthReportBodySchema.safeParse({
        exitReasons: Array.from({ length: 11 }, () => ({ timestamp: T, reason: 4, reasonName: "CRASH" })),
      }).success,
      false
    );
  });

  it("empty report stores nothing", () => {
    assert.deepEqual(buildAppHealthRows("u", appHealthReportBodySchema.parse({})), []);
  });

  it("JS errors become js_error rows; fatal flag sets the reason; keys are stable per error", () => {
    const body = appHealthReportBodySchema.parse({
      jsErrors: [
        { timestamp: T, source: "uncaught", message: "undefined is not a function", stack: "at Checkout (x.js:1)", fatal: true },
        { timestamp: T + 5, source: "app-root", message: "Cannot read property 'id' of null" },
      ],
    });
    const rows = buildAppHealthRows("user-1", body);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].kind, "js_error");
    assert.equal(rows[0].reason, "JS_FATAL");
    assert.equal(rows[0].summary, "uncaught: undefined is not a function");
    assert.equal(rows[0].detail, "at Checkout (x.js:1)");
    assert.equal(rows[1].reason, "JS_ERROR");
    assert.match(rows[0].dedupeKey, new RegExp(`^customer:user-1:js:${T}:[0-9a-f]{12}$`));
    assert.notEqual(rows[0].dedupeKey, rows[1].dedupeKey);
    assert.deepEqual(
      buildAppHealthRows("user-1", body).map((r) => r.dedupeKey),
      rows.map((r) => r.dedupeKey)
    );
  });

  it("reports from builds without jsErrors still parse (field is optional)", () => {
    const parsed = appHealthReportBodySchema.parse({ exitReasons: [] });
    assert.deepEqual(parsed.jsErrors, []);
    assert.equal(
      appHealthReportBodySchema.safeParse({
        jsErrors: Array.from({ length: 11 }, (_, i) => ({ timestamp: T + i, source: "uncaught", message: "x" })),
      }).success,
      false
    );
  });
});
