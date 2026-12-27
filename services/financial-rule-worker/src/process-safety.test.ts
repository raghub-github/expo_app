/**
 * process-safety.ts without a database: error classification, backoff, the
 * deadline helper, the poll loop and the unhandled-rejection policy. The
 * real-database fault tests (refused, stalled, terminated, restart, the
 * postgres.js type-fetch rejection) are in process-safety.pg.test.ts.
 *
 *   node --import tsx --test src/process-safety.test.ts
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  backoffDelayMs,
  DeadlineExceededError,
  installProcessSafetyNet,
  isTransientDatabaseError,
  PollLoop,
  postgresJsPatchApplied,
  settlesWithin,
  timeoutSetting,
  withDeadline,
} from "./process-safety.js";

const here = dirname(fileURLToPath(import.meta.url));
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The code under test unrefs its timers (they must never keep a worker alive on their own).
// A pending deadline then leaves nothing holding the event loop, and node:test (Node 22)
// cancels the test with "Promise resolution is still pending but the event loop has already
// resolved". One interval holds the loop for this file's tests, as the worker's pool does.
const keepAlive = setInterval(() => undefined, 1_000);
after(() => clearInterval(keepAlive));
const err = (code: string, cause = false) => {
  const e = new Error(`synthetic ${code}`) as Error & { code?: string; cause?: unknown };
  if (cause) e.cause = { code };
  else e.code = code;
  return e;
};

describe("process-safety is shared verbatim", () => {
  test("outbox-relay carries the identical file", () => {
    const a = readFileSync(join(here, "process-safety.ts"), "utf8").replace(/\r\n/g, "\n");
    const b = readFileSync(join(here, "..", "..", "outbox-relay", "src", "process-safety.ts"), "utf8").replace(/\r\n/g, "\n");
    assert.equal(b, a, "services/outbox-relay/src/process-safety.ts differs: copy the file over");
  });
});

describe("transient database errors", () => {
  test("connection loss, timeouts and contention are transient; others are not", () => {
    for (const c of ["CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED", "CONNECT_TIMEOUT", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57014", "57P01", "57P03", "53300", "55P03", "40001", "40P01", "08006", "08001"]) {
      assert.equal(isTransientDatabaseError(err(c)), true, c);
    }
    assert.equal(isTransientDatabaseError(err("08006", true)), true, "code on .cause (drizzle wraps pg errors)");
    for (const c of ["23505", "42P01", "22P02", "UNDEFINED_VALUE", "MAX_PARAMETERS_EXCEEDED", ""]) {
      assert.equal(isTransientDatabaseError(err(c)), false, c || "(none)");
    }
    assert.equal(isTransientDatabaseError(new TypeError("x is not a function")), false);
    assert.equal(isTransientDatabaseError(undefined), false);
    assert.equal(isTransientDatabaseError("CONNECTION_CLOSED"), false, "a bare string is not an error");
  });
});

describe("backoff", () => {
  test("healthy delay, then exponential with equal jitter, capped", () => {
    assert.equal(backoffDelayMs(0, 2_000, 30_000), 2_000);
    assert.equal(backoffDelayMs(1, 2_000, 30_000, () => 0), 2_000, "4 s window, lower half");
    assert.equal(backoffDelayMs(1, 2_000, 30_000, () => 1), 4_000);
    assert.equal(backoffDelayMs(3, 2_000, 30_000, () => 0), 8_000);
    assert.equal(backoffDelayMs(4, 2_000, 30_000, () => 1), 30_000, "capped");
    assert.equal(backoffDelayMs(500, 2_000, 30_000, () => 0.5), 22_500, "no overflow at large counts");
    for (let i = 0; i < 200; i++) {
      const d = backoffDelayMs(5, 2_000, 30_000);
      assert.ok(d >= 15_000 && d <= 30_000, `${d}`);
    }
  });

  test("timeoutSetting accepts only positive integers", () => {
    assert.equal(timeoutSetting(1500.7), "1500ms");
    assert.throws(() => timeoutSetting(0));
    assert.throws(() => timeoutSetting(Number.NaN));
  });
});

describe("deadlines", () => {
  test("withDeadline returns the value, rethrows the error, or rejects at the deadline", async () => {
    assert.equal(await withDeadline(Promise.resolve(7), 50, "x"), 7);
    await assert.rejects(withDeadline(Promise.reject(err("57014")), 50, "x"), /synthetic 57014/);
    const never = new Promise<never>(() => undefined);
    await assert.rejects(withDeadline(never, 30, "batch"), (e: unknown) => e instanceof DeadlineExceededError);
  });

  test("settlesWithin: true on resolve or reject, false while pending", async () => {
    assert.equal(await settlesWithin(Promise.reject(new Error("x")), 50), true);
    assert.equal(await settlesWithin(sleep(5), 200), true);
    assert.equal(await settlesWithin(new Promise(() => undefined), 30), false);
  });
});

describe("poll loop", () => {
  test("backs off after failures, resets after a success, writes a heartbeat", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gm-loop-"));
    const heartbeatFile = join(dir, "hb.json");
    try {
      const script = [err("ECONNREFUSED"), err("ECONNREFUSED"), err("57P01"), null, null];
      const failuresSeen: number[] = [];
      let n = 0;
      let loop!: PollLoop;
      loop = new PollLoop(
        async () => {
          failuresSeen.push(loop.consecutiveFailures);
          const e = script[n++];
          if (n >= script.length) void loop.stop(1_000);
          if (e) throw e;
        },
        { intervalMs: 1, maxBackoffMs: 8, batchDeadlineMs: 1_000, settleGraceMs: 100, heartbeatFile, log: quiet, random: () => 0 },
      );
      await loop.start();
      assert.deepEqual(failuresSeen, [0, 1, 2, 3, 0]);
      assert.equal(loop.consecutiveFailures, 0);
      assert.equal(loop.iterations, 5);
      const hb = JSON.parse(readFileSync(heartbeatFile, "utf8"));
      assert.equal(hb.consecutiveFailures, 0);
      assert.equal(hb.iterations, 5);
      assert.ok(hb.lastSuccessAt, "last success recorded");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a missed deadline replaces the pool, waits for the old batch, and never overlaps batches", async () => {
    let active = 0;
    let maxActive = 0;
    let stalls = 0;
    let release: (() => void) | null = null;
    let calls = 0;
    const loop = new PollLoop(
      async () => {
        calls++;
        active++;
        maxActive = Math.max(maxActive, active);
        try {
          if (calls === 1) await new Promise<void>((r) => (release = r)); // stalls until onStall
          if (calls === 3) void loop.stop(1_000);
        } finally {
          active--;
        }
      },
      {
        intervalMs: 1,
        maxBackoffMs: 5,
        batchDeadlineMs: 40,
        settleGraceMs: 500,
        log: quiet,
        onStall: () => {
          stalls++;
          release?.(); // destroying the pool ends the stalled batch
        },
        onAbandon: () => assert.fail("abandoned although the batch settled"),
      },
    );
    await loop.start();
    assert.equal(stalls, 1);
    assert.equal(maxActive, 1, "never two batches at once");
    assert.equal(calls, 3);
    assert.equal(loop.consecutiveFailures, 0);
  });

  test("a batch that does not finish after onStall abandons the process (default exit 1)", async () => {
    let abandoned = 0;
    let calls = 0;
    const loop = new PollLoop(
      async () => {
        calls++;
        await new Promise(() => undefined);
      },
      { intervalMs: 1, maxBackoffMs: 5, batchDeadlineMs: 20, settleGraceMs: 20, log: quiet, onAbandon: () => abandoned++ },
    );
    await loop.start();
    assert.equal(abandoned, 1);
    assert.equal(calls, 1, "no second batch while the first may still be writing");
  });

  test("stop() waits for the batch in flight and wakes a sleeping loop", async () => {
    let finished = false;
    const loop = new PollLoop(
      async () => {
        await sleep(80);
        finished = true;
      },
      { intervalMs: 60_000, maxBackoffMs: 60_000, batchDeadlineMs: 5_000, settleGraceMs: 100, log: quiet },
    );
    void loop.start();
    await sleep(10);
    const t = Date.now();
    assert.equal(await loop.stop(2_000), true);
    assert.equal(finished, true, "stop resolved only after the batch finished");
    assert.ok(Date.now() - t < 1_000, "the 60 s sleep was cut short");
  });
});

// node:test listens for unhandledRejection itself (and fails the running test);
// its listeners are detached while a synthetic event is emitted.
function withOnlyOurListeners(fn: () => void) {
  const others = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  try {
    fn();
  } finally {
    for (const l of others) process.on("unhandledRejection", l);
  }
}

describe("unhandled rejections", () => {
  test("transient database rejections are logged and survived; anything else exits 1", () => {
    const exits: number[] = [];
    const warns: unknown[] = [];
    const errors: unknown[] = [];
    const stats = { transientRejections: 0, fatalRejections: 0 };
    withOnlyOurListeners(() => {
    const uninstall = installProcessSafetyNet(
      { warn: (...a) => warns.push(a), error: (...a) => errors.push(a) },
      { exit: (c) => exits.push(c), stats },
    );
    try {
      const p = Promise.resolve();
      process.emit("unhandledRejection", err("CONNECTION_CLOSED"), p);
      process.emit("unhandledRejection", err("57014"), p);
      assert.deepEqual(exits, []);
      assert.equal(warns.length, 2);
      process.emit("unhandledRejection", new TypeError("boom"), p);
      assert.deepEqual(exits, [1]);
      assert.deepEqual(stats, { transientRejections: 2, fatalRejections: 1 });
      const logged = JSON.stringify(errors);
      assert.ok(logged.includes("boom"));
    } finally {
      uninstall();
    }
    });
  });

  test("log lines carry no connection string", () => {
    const lines: string[] = [];
    withOnlyOurListeners(() => {
    const uninstall = installProcessSafetyNet(
      { warn: (...a) => lines.push(JSON.stringify(a)), error: (...a) => lines.push(JSON.stringify(a)) },
      { exit: () => undefined },
    );
    try {
      const e = err("ECONNREFUSED");
      (e as unknown as { address: string }).address = "127.0.0.1";
      // Built at run time: a synthetic value, never a literal a secret scanner reads as a credential.
      const planted = ["synthetic", "value", String(process.pid), String(Date.now())].join("-");
      (e as unknown as { options: unknown }).options = { password: planted };
      process.emit("unhandledRejection", e, Promise.resolve());
      assert.ok(!lines.join("").includes(planted));
    } finally {
      uninstall();
    }
    });
  });
});

describe("postgres.js patch check (U-31 / U-33)", () => {
  // A fake package tree: <root>/node_modules/postgres with the files the check reads.
  const fake = (marks: { conn: string; index: string } | null) => {
    const root = mkdtempSync(join(tmpdir(), "pgjs-check-"));
    if (marks) {
      const pkg = join(root, "node_modules", "postgres");
      for (const dir of ["src", "cjs/src"]) mkdirSync(join(pkg, dir), { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "postgres", version: "3.4.9", main: "cjs/src/index.js" }));
      for (const dir of ["src", "cjs/src"]) {
        writeFileSync(join(pkg, dir, "index.js"), `module.exports = 1 // ${marks.index}\n`);
        writeFileSync(join(pkg, dir, "connection.js"), `// ${marks.conn}\n`);
      }
    }
    return { root, from: pathToFileURL(join(root, "caller.js")).href };
  };

  test("patched files pass; unpatched, half-patched or missing fail", () => {
    const cases: Array<[string, { conn: string; index: string } | null, boolean]> = [
      ["fully patched", { conn: "gatimitra U-31r2 gatimitra U-33", index: "gatimitra U-31" }, true],
      ["unpatched", { conn: "", index: "" }, false],
      ["U-31 only (no reserve fix)", { conn: "gatimitra U-31r2", index: "gatimitra U-31" }, false],
      ["connection.js only", { conn: "gatimitra U-31r2 gatimitra U-33", index: "" }, false],
      // Revision 1 of the execute() guard moved a closed connection out of the pool.
      ["execute() guard revision 1", { conn: "gatimitra U-31: gatimitra U-33", index: "gatimitra U-31" }, false],
      ["no postgres.js installed", null, false],
    ];
    for (const [name, marks, expected] of cases) {
      const { root, from } = fake(marks);
      try {
        assert.equal(postgresJsPatchApplied(from), expected, name);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
