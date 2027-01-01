/**
 * Printer options (copies, darkness, feed, server-saved profile), the kitchen ticket's privacy and
 * the two-ticket print document used by the browser and phone print dialogs. Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KotJobRunner,
  MemoryLedger,
  SimulatedPrinter,
  buildKitchenTicket,
  buildKotHtml,
  buildKotTicketsHtml,
  copiesOf,
  defaultEscPosCapabilities,
  defaultPrinterProfile,
  effectivePrinterProfile,
  encodeCut,
  encodeDensity,
  parseKotSnapshot,
  renderEscPosBundle,
  renderTicketText,
  runDocumentJob,
  toKitchenTicketInput,
  type ClaimedJob,
  type DeviceReport,
  type KotDeviceApi,
  type KotPrintPayload,
} from "../index";

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8"));
const snap = () => parseKotSnapshot(structuredClone(raw));
const AT = "2026-12-29T14:05:12.000Z";
const latin = (b: Uint8Array) => Buffer.from(b).toString("latin1");
const count = (s: string, needle: string) => s.split(needle).length - 1;

test("kitchen ticket: everything needed to cook, nothing about the customer", () => {
  const s = snap();
  const t = renderTicketText(buildKitchenTicket(toKitchenTicketInput(s), { printedAt: AT }), 48);
  assert.ok(s.order.customerName, "the fixture has a customer name to leak");
  assert.ok(!t.includes(s.order.customerName!));
  assert.doesNotMatch(t, /customer/i);
  assert.ok(!("customerName" in toKitchenTicketInput(s).order));
  assert.ok(t.includes(s.order.publicOrderId));
  for (const i of s.items) for (const a of [...i.variants, ...i.addons.map((x) => x.name)]) if (/^[\x20-\x7e]+$/.test(a)) assert.ok(t.replace(/\s+/g, " ").includes(a), a);
});

test("copies: each ticket repeated inside its own payload, with a cut between copies and one initialise", () => {
  const caps = defaultEscPosCapabilities(80);
  const one = renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], { printedAt: AT, caps });
  const many = renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], { printedAt: AT, caps, copies: { MANAGER: 2, KITCHEN: 3 } });
  assert.deepEqual(many.map((p) => p.ticket), ["MANAGER", "KITCHEN"], "still one payload per ticket");
  assert.equal(count(latin(many[0]!.bytes), "MANAGER COPY"), 2);
  assert.equal(count(latin(many[1]!.bytes), "KITCHEN COPY"), 3);
  assert.equal(count(latin(many[0]!.bytes), "\x1b@"), 1);
  assert.equal(count(latin(many[1]!.bytes), "\x1dVB"), 3, "a cut after every kitchen copy");
  assert.deepEqual(renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], { printedAt: AT, caps, copies: {} }), one);
  for (const bad of [0, 4, 1.5, Number.NaN, "2" as unknown as number]) assert.equal(copiesOf({ KITCHEN: bad }, "KITCHEN"), 1);
});

test("darkness and feed: no command unless changed; values stay inside the command's range", () => {
  assert.equal(encodeDensity({}).length, 0);
  assert.equal(encodeDensity({ density: 0, densityCommand: "ESC_7" }).length, 0);
  assert.deepEqual([...encodeDensity({ density: 2 })], [0x1d, 0x28, 0x4b, 2, 0, 0x31, 4]);
  assert.deepEqual([...encodeDensity({ density: -1 })], [0x1d, 0x28, 0x4b, 2, 0, 0x31, 254]);
  assert.deepEqual([...encodeDensity({ density: 99, densityCommand: "ESC_7" })], [0x1b, 0x37, 7, 155, 2]);
  const caps = defaultEscPosCapabilities(80);
  assert.deepEqual([...encodeCut(caps)], [0x1b, 0x64, 3, 0x1d, 0x56, 0x42, 0], "default feed unchanged");
  assert.deepEqual([...encodeCut({ ...caps, feedLines: 0 })], [0x1b, 0x64, 0, 0x1d, 0x56, 0x42, 0]);
  assert.deepEqual([...encodeCut({ ...caps, cut: "none", feedLines: 40 })], [0x1b, 0x64, 12]);
  const withDensity = renderEscPosBundle(snap(), ["KITCHEN"], { printedAt: AT, caps: { ...caps, density: 1 } });
  assert.ok(latin(withDensity[0]!.bytes).startsWith("\x1b@\x1d(K"), "sent once, right after initialise");
});

test("server-saved profile wins over this device's copy; a profile for the other paper width is ignored", () => {
  const local = { ...defaultPrinterProfile(80), columns: 42, dotsPerLine: 512 };
  assert.equal(effectivePrinterProfile({ profile: { ...defaultPrinterProfile(80), density: 3 } }, local, 80).density, 3);
  assert.equal(effectivePrinterProfile({ profile: { ...defaultPrinterProfile(80), density: 3 } }, local, 80).columns, 48);
  assert.equal(effectivePrinterProfile({}, local, 80).columns, 42);
  assert.equal(effectivePrinterProfile(null, local, 80).columns, 42);
  assert.deepEqual(effectivePrinterProfile({ profile: defaultPrinterProfile(80) }, local, 58), defaultPrinterProfile(58));
});

function oneJobApi(over: Partial<ClaimedJob>, reports: DeviceReport[]): KotDeviceApi {
  return {
    claim: async (jobId) => ({
      jobId, claimGeneration: 1, tickets: ["MANAGER", "KITCHEN"], pendingTickets: ["MANAGER", "KITCHEN"],
      snapshot: structuredClone(raw), reprint: false, printerLocalKey: "sim-printer-0001", ...over,
    }),
    report: async (_j, _g, r) => {
      reports.push(r);
      return { ok: true, status: r.type };
    },
  };
}

test("runner: copies from the claimed job are printed; a break in the middle of the copies is an unknown outcome", async () => {
  const ok = new SimulatedPrinter({ localKey: "sim-printer-0001" });
  const reports: DeviceReport[] = [];
  await new KotJobRunner({ api: oneJobApi({ copies: { MANAGER: 1, KITCHEN: 2 } }, reports), printer: ok, ledger: new MemoryLedger(), caps: defaultEscPosCapabilities(80) }).run("1");
  assert.equal(count(latin(ok.allBytes()), "KITCHEN COPY"), 2);
  assert.equal(reports.filter((r) => r.type === "TICKET_WRITTEN").length, 2, "one report per ticket, not per copy");

  const broken = new SimulatedPrinter({ localKey: "sim-printer-0001", fault: "disconnect_mid_write", faultOnWrite: 1 });
  const r = await new KotJobRunner({ api: oneJobApi({ tickets: ["KITCHEN"], pendingTickets: ["KITCHEN"], copies: { KITCHEN: 3 } }, []), printer: broken, ledger: new MemoryLedger(), caps: defaultEscPosCapabilities(80) }).run("2");
  assert.equal(r.result === "FINISHED" && r.outcome, "OUTCOME_UNKNOWN");
});

test("print-dialog path: copies become extra pages of one document", async () => {
  let html = "";
  await runDocumentJob({ api: oneJobApi({ copies: { KITCHEN: 2 } }, []), ledger: new MemoryLedger(), paperWidthMm: 80, printer: { printDocument: async (d) => ((html = d.html), { sent: true }) } }, "3");
  assert.equal(count(html, 'data-ticket="MANAGER"'), 1);
  assert.equal(count(html, 'data-ticket="KITCHEN"'), 2);
});

const payload: KotPrintPayload = {
  kotNumber: "K-0042", orderId: "GMF900001", crn: "0001", internalReferenceId: 987654, restaurantName: "Synthetic Kitchen",
  restaurantAddress: "12 Synthetic Lane", customerName: "Synthetic Person", customerPhone: "9000000001", orderCreatedAt: AT, printTimestamp: AT,
  orderType: "delivery", paymentMode: "cod", pickupToken: "synthetic-token-123", pickupOtp: "4821",
  items: [{ name: "Paneer Roll", quantity: 2, variantName: "Large", specialInstructions: "Less spicy", customizationLines: [{ kind: "addon", name: "Cheese" }] }],
  specialInstructions: ["Ring the bell twice"], packagingInstructions: "Don't send cutlery", printerWidthMm: 80,
};

test("two tickets in one print document: the merchant copy is today's KOT unchanged, the kitchen copy has no private data", () => {
  const both = buildKotTicketsHtml(payload, ["MERCHANT", "KITCHEN"]);
  const merchant = buildKotHtml(payload);
  assert.equal(buildKotTicketsHtml(payload, ["MERCHANT"]), merchant);
  assert.ok(both.startsWith(merchant.slice(0, merchant.lastIndexOf("</body>"))), "merchant copy is byte for byte the existing KOT");
  assert.equal(count(both, "<html>"), 1);
  assert.equal(count(both, "<body>"), 1);
  const kitchenPage = both.slice(both.indexOf('data-ticket="KITCHEN"'));
  assert.match(kitchenPage, /page-break-before:always/);
  const kitchenOnly = buildKotTicketsHtml(payload, ["KITCHEN"]);
  for (const html of [kitchenPage, kitchenOnly]) {
    const visible = html.slice(Math.max(0, html.indexOf("<body>")));
    for (const secret of ["Synthetic Person", "9000000001", "90000 00001", "4821", "synthetic-token-123", "12 Synthetic Lane", "987654", "Payment", "CUSTOMER", "PICKUP OTP", "Pickup QR", "SCAN QR"]) {
      assert.ok(!visible.includes(secret), `kitchen copy shows ${secret}`);
    }
    for (const need of ["KITCHEN COPY", "K-0042", "GMF900001", "2 x PANEER ROLL", "Large", "Cheese", "Less spicy", "Ring the bell twice", "Don't send cutlery", "Order Time"]) {
      assert.ok(visible.includes(need), `kitchen copy is missing ${need}`);
    }
  }
});
