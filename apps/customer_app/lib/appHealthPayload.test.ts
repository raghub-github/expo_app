import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAppHealthPayload, normalizeExitReason, parseJavaCrash } from "./appHealthPayload";

const META = { appVersion: "1.4.0", buildVersion: "142", osVersion: "34" };

function crashJson(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    timestamp: 1765700000000,
    thread: "main",
    exception: "java.lang.NullPointerException",
    message: "Attempt to invoke virtual method on a null object reference",
    rootException: "java.lang.NullPointerException",
    rootMessage: "Attempt to invoke virtual method on a null object reference",
    stack: "java.lang.NullPointerException\n\tat com.razorpay.Checkout.a(Unknown Source)",
    sdkInt: 34,
    ...overrides,
  });
}

describe("buildAppHealthPayload", () => {
  it("nothing to send → null", () => {
    assert.equal(buildAppHealthPayload(null, META), null);
    assert.equal(buildAppHealthPayload(undefined, META), null);
    assert.equal(buildAppHealthPayload({ javaCrash: null, exitReasons: [] }, META), null);
    assert.equal(buildAppHealthPayload({ javaCrash: "not json", exitReasons: [{}] }, META), null);
  });

  it("java crash + exit reasons, newest first, with device + versions", () => {
    const built = buildAppHealthPayload(
      {
        javaCrash: crashJson(),
        exitReasons: [
          { timestamp: 100, reason: 3, reasonName: "LOW_MEMORY", importance: 400, pssKb: 1, rssKb: 2 },
          { timestamp: 300, reason: 4, reasonName: "CRASH", description: "crash" },
          { timestamp: 200, reason: 6, reasonName: "ANR", trace: "\"main\" prio=5" },
        ],
        manufacturer: "Xiaomi",
        model: "Redmi 9A",
      },
      META
    );
    assert.ok(built);
    assert.equal(built.maxExitTs, 300);
    assert.equal(built.body.app, "customer");
    assert.equal(built.body.device, "Xiaomi Redmi 9A");
    assert.equal(built.body.appVersion, "1.4.0");
    assert.deepEqual(
      built.body.exitReasons.map((e) => e.reasonName),
      ["CRASH", "ANR", "LOW_MEMORY"]
    );
    assert.equal(built.body.javaCrash?.exception, "java.lang.NullPointerException");
    assert.equal(built.body.javaCrash?.timestamp, 1765700000000);
  });

  it("clips every field to the backend limits so one huge field never 400s the report", () => {
    const built = buildAppHealthPayload(
      {
        javaCrash: crashJson({ message: "m".repeat(9000), stack: "s".repeat(50_000), thread: "t".repeat(500) }),
        exitReasons: [
          {
            timestamp: 1,
            reason: 6,
            reasonName: "R".repeat(100),
            description: "d".repeat(9000),
            processName: "p".repeat(900),
            trace: "x".repeat(40_000),
          },
        ],
        manufacturer: "M".repeat(200),
        model: "X",
      },
      { appVersion: "v".repeat(100) }
    );
    assert.ok(built);
    const c = built.body.javaCrash!;
    assert.equal(c.message?.length, 4_000);
    assert.equal(c.stack?.length, 20_000);
    assert.equal(c.thread?.length, 200);
    const e = built.body.exitReasons[0];
    assert.equal(e.reasonName.length, 40);
    assert.equal(e.description?.length, 4_000);
    assert.equal(e.processName?.length, 200);
    assert.equal(e.trace?.length, 20_000);
    assert.equal(built.body.device?.length, 160);
    assert.equal(built.body.appVersion?.length, 40);
  });

  it("at most 10 exit reasons", () => {
    const exitReasons = Array.from({ length: 14 }, (_, i) => ({ timestamp: i + 1, reason: 13, reasonName: "OTHER" }));
    const built = buildAppHealthPayload({ exitReasons }, META);
    assert.ok(built);
    assert.equal(built.body.exitReasons.length, 10);
    assert.equal(built.maxExitTs, 14);
  });

  it("JS errors alone are enough to send (works without the native module)", () => {
    const built = buildAppHealthPayload(null, META, [
      { timestamp: 10, source: "uncaught", message: "boom", stack: "at x", fatal: true },
      { timestamp: 11, source: "app-root", message: "render failed" },
      { nope: true },
      null,
    ]);
    assert.ok(built);
    assert.equal(built.maxExitTs, 0);
    assert.deepEqual(built.body.exitReasons, []);
    assert.equal(built.body.javaCrash, null);
    assert.deepEqual(built.body.jsErrors, [
      { timestamp: 10, source: "uncaught", message: "boom", stack: "at x", fatal: true },
      { timestamp: 11, source: "app-root", message: "render failed" },
    ]);
    assert.equal(buildAppHealthPayload(null, META, []), null);
  });

  it("JS errors are clipped to the backend limits and capped at 10", () => {
    const many = Array.from({ length: 13 }, (_, i) => ({
      timestamp: i + 1,
      source: "s".repeat(120),
      message: "m".repeat(3_000),
      stack: "k".repeat(9_000),
    }));
    const built = buildAppHealthPayload(null, META, many);
    assert.ok(built);
    assert.equal(built.body.jsErrors.length, 10);
    assert.equal(built.body.jsErrors[0].timestamp, 4);
    assert.equal(built.body.jsErrors[0].source.length, 80);
    assert.equal(built.body.jsErrors[0].message.length, 2_000);
    assert.equal(built.body.jsErrors[0].stack?.length, 8_000);
  });

  it("only a java crash → maxExitTs 0 (exit cursor does not move)", () => {
    const built = buildAppHealthPayload({ javaCrash: crashJson(), exitReasons: [] }, META);
    assert.ok(built);
    assert.equal(built.maxExitTs, 0);
  });
});

describe("parseJavaCrash / normalizeExitReason", () => {
  it("rejects bad crash JSON and missing timestamps", () => {
    assert.equal(parseJavaCrash(""), null);
    assert.equal(parseJavaCrash("[]"), null);
    assert.equal(parseJavaCrash("{\"exception\":\"x\"}"), null);
    assert.equal(parseJavaCrash(crashJson({ timestamp: -5 })), null);
    assert.equal(parseJavaCrash(123), null);
  });

  it("rejects exit reasons without a timestamp or reason; ints are truncated", () => {
    assert.equal(normalizeExitReason(null), null);
    assert.equal(normalizeExitReason({ reason: 4 }), null);
    assert.equal(normalizeExitReason({ timestamp: 5 }), null);
    const e = normalizeExitReason({ timestamp: 5, reason: 4.0, importance: 100.7 });
    assert.equal(e?.reasonName, "UNKNOWN");
    assert.equal(e?.importance, 100);
  });
});
