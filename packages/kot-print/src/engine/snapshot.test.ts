/** Snapshot validation: a device must refuse anything it cannot read completely. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KotSnapshotError, parseKotSnapshot } from "../index";

const here = dirname(fileURLToPath(import.meta.url));
const raw = () => JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8"));

test("the shared sample fixture is a valid v1 snapshot and round-trips", () => {
  const s = parseKotSnapshot(raw());
  assert.equal(s.v, 1);
  assert.equal(s.items.length, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), raw());
});

const broken: Array<[string, (o: any) => void]> = [
  ["unknown version", (o) => (o.v = 2)],
  ["missing order", (o) => delete o.order],
  ["order id not a string", (o) => (o.order.publicOrderId = 123)],
  ["core id zero", (o) => (o.order.ordersCoreId = 0)],
  ["quantity zero", (o) => (o.items[0].quantity = 0)],
  ["fractional quantity", (o) => (o.items[0].quantity = 1.5)],
  ["negative amount", (o) => (o.money.lines[0].amountPaise = -1)],
  ["amount not in paise", (o) => (o.money.totalPaise = 1924.5)],
  ["money line points past the items", (o) => (o.money.lines[0].itemIndex = 99)],
  ["wrong currency", (o) => (o.money.currency = "USD")],
  ["variants not a list", (o) => (o.items[0].variants = "Large")],
  ["missing money", (o) => delete o.money],
  ["not an object", (o) => Object.keys(o).forEach((k) => delete o[k])],
];

for (const [name, mutate] of broken) {
  test(`rejects: ${name}`, () => {
    const o = raw();
    mutate(o);
    assert.throws(() => parseKotSnapshot(o), KotSnapshotError);
  });
}

test("rejects null, arrays and more than 500 items", () => {
  assert.throws(() => parseKotSnapshot(null), KotSnapshotError);
  assert.throws(() => parseKotSnapshot([]), KotSnapshotError);
  const o = raw();
  o.items = Array.from({ length: 501 }, () => ({ name: "x", quantity: 1, variants: [], addons: [], notes: [] }));
  o.money.lines = [];
  assert.throws(() => parseKotSnapshot(o), /more than 500/);
});
