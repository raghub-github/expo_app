import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildHourlyOrdersWorkbook, type AgentOrderEvent } from "./hourly-orders-workbook.ts";

const event = (at: string, agentKey: string, coreOrderId: number): AgentOrderEvent => ({
  at: Date.parse(at),
  agentKey,
  agentName: `Agent ${agentKey}`,
  email: `${agentKey}@x.in`,
  systemUserId: `EMP${agentKey}`,
  coreOrderId,
  orderId: `GMF${coreOrderId}`,
  action: "Added remark",
});

test("export groups by IST day and hour, survives an xlsx round trip", () => {
  const wb = buildHourlyOrdersWorkbook(
    [
      event("2026-12-23T00:10:00+05:30", "1", 10),
      event("2026-12-23T00:20:00+05:30", "1", 10), // same order, same hour: counted once
      event("2026-12-23T00:30:00+05:30", "1", 11),
      event("2026-12-23T00:40:00+05:30", "2", 10),
      event("2026-12-23T23:59:59+05:30", "1", 10),
      event("2026-12-24T00:00:00+05:30", "1", 12),
    ],
    { period: "p", users: "All users" }
  );
  const file = XLSX.read(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }), { type: "buffer" });
  assert.deepEqual(file.SheetNames, ["Hourly Report", "Agent Summary", "Order Details"]);

  const rows = (name: string) =>
    XLSX.utils.sheet_to_json<Array<string | number>>(file.Sheets[name], { header: 1, raw: true });
  const hourly = rows("Hourly Report");
  const header = hourly.findIndex((r) => r[0] === "Date");
  const [day1a, day1b, day2, total, avg] = hourly.slice(header + 1);
  assert.deepEqual([day1a[1], day1a[4], day1a[27], day1a[28]], ["Agent 1", 2, 1, 3]);
  assert.deepEqual([day1b[1], day1b[4], day1b[28]], ["Agent 2", 1, 1]);
  assert.equal(day2[0], Number(day1a[0]) + 1);
  assert.deepEqual([total[4], total[27], total[28]], [4, 1, 5]);
  assert.equal(avg[4], 1.3);

  const summary = rows("Agent Summary");
  assert.deepEqual(summary[1].slice(3), [3, 4, 5, 3, 1.3]);

  assert.equal(rows("Order Details").length, 7);
  const first = file.Sheets["Order Details"].A2 as XLSX.CellObject;
  assert.equal(first.t, "n");
  assert.equal(first.w, "23-Dec-2026 00:10:00");
});
