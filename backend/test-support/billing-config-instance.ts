/**
 * One "backend instance" for multi-process billing configuration tests: the
 * real loadBillingQuoteConfig with its own process memory (snapshots). Driven
 * over IPC by billingQuoteConfig.pg.test.ts. Not part of the build.
 */
const { loadBillingQuoteConfig } = await import("../src/modules/billing/billingQuoteConfig.js");
const { getDb, getSql } = await import("../src/db/client.js");

type Msg = { id: number; op: string; args?: { storeId?: number; serviceType?: string } };

process.on("message", async (m: Msg) => {
  try {
    let result: unknown = null;
    if (m.op === "quote") {
      const r = await loadBillingQuoteConfig(getDb(), {
        merchantStoreId: Number(m.args?.storeId ?? 0),
        couponCode: null,
        serviceType: String(m.args?.serviceType ?? "FOOD"),
        feeGates: true,
      });
      result = {
        source: r.source,
        rules: r.dataset.rules.map((x) => ({ id: x.id, value: x.valueNumeric })),
        merchantOffers: r.dataset.merchantOffers.map((x) => ({ id: x.id, pct: x.discountPercentage })),
        deliveryChargeEnabled: r.deliveryChargeEnabled,
      };
    } else if (m.op === "exit") {
      await getSql().end({ timeout: 2 }).catch(() => undefined);
      setTimeout(() => process.exit(0), 10);
    } else {
      throw new Error(`unknown op ${m.op}`);
    }
    process.send?.({ id: m.id, ok: true, result });
  } catch (e) {
    process.send?.({ id: m.id, ok: false, error: String((e as Error)?.message ?? e) });
  }
});
process.send?.({ ready: true });
