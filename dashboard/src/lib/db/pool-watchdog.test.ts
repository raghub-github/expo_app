import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPoolWatchdog } from "./pool-watchdog";

const never = () => new Promise<boolean>(() => {});

function harness(probe: () => Promise<boolean>, extra: Partial<Parameters<typeof createPoolWatchdog>[0]> = {}) {
  let t = 0;
  const rebuilds: string[] = [];
  const wd = createPoolWatchdog({
    probe,
    rebuild: (reason) => {
      rebuilds.push(reason);
    },
    probeTimeoutMs: 20,
    failuresBeforeRebuild: 2,
    minRebuildGapMs: 1000,
    now: () => t,
    log: () => {},
    ...extra,
  });
  return { wd, rebuilds, advance: (ms: number) => (t += ms) };
}

describe("createPoolWatchdog", () => {
  it("rebuilds a wedged pool after consecutive probe timeouts (the prod hang)", async () => {
    const { wd, rebuilds } = harness(never);
    assert.equal(await wd.tick(), "failed");
    assert.equal(rebuilds.length, 0, "one slow probe must not nuke the pool");
    assert.equal(await wd.tick(), "rebuilt");
    assert.equal(rebuilds.length, 1);
    assert.match(rebuilds[0], /2 consecutive probes exceeded 20ms/);
  });

  it("treats a rejected probe (pool error) as a failure too", async () => {
    const { wd, rebuilds } = harness(() => Promise.reject(new Error("CONNECTION_DESTROYED")));
    await wd.tick();
    assert.equal(await wd.tick(), "rebuilt");
    assert.equal(rebuilds.length, 1);
  });

  it("a healthy probe resets the failure streak", async () => {
    let healthy = false;
    const { wd, rebuilds } = harness(() => (healthy ? Promise.resolve(true) : never()));
    assert.equal(await wd.tick(), "failed");
    healthy = true;
    assert.equal(await wd.tick(), "ok");
    healthy = false;
    assert.equal(await wd.tick(), "failed");
    assert.equal(rebuilds.length, 0);
  });

  it("does nothing when no pool exists yet (idle process holds no connection)", async () => {
    const { wd, rebuilds } = harness(() => Promise.resolve(false));
    assert.equal(await wd.tick(), "idle");
    assert.equal(await wd.tick(), "idle");
    assert.equal(rebuilds.length, 0);
  });

  it("rate-limits rebuilds while the database is genuinely down", async () => {
    const { wd, rebuilds, advance } = harness(never);
    await wd.tick();
    assert.equal(await wd.tick(), "rebuilt");
    await wd.tick();
    assert.equal(await wd.tick(), "failed", "inside minRebuildGapMs → no second rebuild");
    advance(1000);
    assert.equal(await wd.tick(), "rebuilt");
    assert.equal(rebuilds.length, 2);
  });

  it("overlapping ticks share one probe", async () => {
    let calls = 0;
    const { wd } = harness(() => {
      calls++;
      return Promise.resolve(true);
    });
    await Promise.all([wd.tick(), wd.tick(), wd.tick()]);
    assert.equal(calls, 1);
  });

  it("a throwing rebuild never escapes the tick", async () => {
    const { wd } = harness(never, {
      rebuild: () => {
        throw new Error("boom");
      },
    });
    await wd.tick();
    assert.equal(await wd.tick(), "rebuilt");
  });
});
