/**
 * Commission source of the item options sheet (menu-full-config-commission.ts), with the
 * commission resolver stubbed: by default the display resolver, as before this wave;
 * MENU_FULL_CONFIG_COMMISSION=menu uses the menu's own authoritative percent and asks
 * the resolver nothing. Owner question Q2 in docs/redis-integration/WAVE3_DISCOVERY.md §9.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

function setup(t: TestContext) {
  const calls: Array<{ storeId: number; opts: unknown }> = [];
  t.mock.module("../commission/commission.resolver.js", {
    namedExports: {
      resolveStoreCommission: async (storeId: number, opts?: unknown) => {
        calls.push({ storeId, opts });
        return { percent: 12.5 };
      },
    },
  });
  return calls;
}

function withEnv(t: TestContext, value: string | undefined) {
  const before = process.env.MENU_FULL_CONFIG_COMMISSION;
  if (value === undefined) delete process.env.MENU_FULL_CONFIG_COMMISSION;
  else process.env.MENU_FULL_CONFIG_COMMISSION = value;
  t.after(() => {
    if (before === undefined) delete process.env.MENU_FULL_CONFIG_COMMISSION;
    else process.env.MENU_FULL_CONFIG_COMMISSION = before;
  });
}

for (const value of [undefined, "", "display", "authoritative", "MENU-ish"]) {
  test(`MENU_FULL_CONFIG_COMMISSION=${JSON.stringify(value)}: the display resolver, as before`, async (t) => {
    const calls = setup(t);
    withEnv(t, value);
    const m = await import(`./menu-full-config-commission.js?d=${Math.random()}`);
    assert.equal(m.fullConfigCommissionSource(), "display");
    assert.equal(await m.fullConfigCommissionPercent(42, 20), 12.5);
    assert.deepEqual(calls, [{ storeId: 42, opts: undefined }], "one display lookup, not the authoritative one");
  });
}

for (const value of ["menu", " MENU "]) {
  test(`MENU_FULL_CONFIG_COMMISSION=${JSON.stringify(value)}: the menu's own percent, no resolver call`, async (t) => {
    const calls = setup(t);
    withEnv(t, value);
    const m = await import(`./menu-full-config-commission.js?m=${Math.random()}`);
    assert.equal(m.fullConfigCommissionSource(), "menu");
    assert.equal(await m.fullConfigCommissionPercent(42, 20), 20);
    assert.equal(calls.length, 0);
  });
}
