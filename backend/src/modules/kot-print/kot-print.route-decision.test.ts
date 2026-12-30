/**
 * The pure routing rule (decideRoute): which status a job gets for a given printer, device and
 * approval state. No database.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { decideRoute } from "./kot-print.service.js";

const printer = (over: Partial<{ deviceRevoked: boolean; removed: boolean; deviceFresh: boolean }> = {}) => ({
  id: 7,
  devicePk: 3,
  deviceId: "device-host-0001",
  deviceRevoked: false,
  removed: false,
  deviceFresh: true,
  ...over,
});
const base = { jobKind: "AUTO_ACCEPT", acceptedOnDeviceId: "device-host-0001", hasGrant: false, approvedOnce: false };

describe("decideRoute", () => {
  test("no printer, removed printer, revoked host: waiting for a printer", () => {
    assert.deepEqual(decideRoute({ ...base, printer: null }), { status: "WAITING_FOR_PRINTER", printerId: null, devicePk: null, reason: "NO_DEFAULT_PRINTER" });
    assert.equal(decideRoute({ ...base, printer: printer({ removed: true }) }).reason, "PRINTER_UNAVAILABLE");
    assert.equal(decideRoute({ ...base, printer: printer({ deviceRevoked: true }) }).reason, "PRINTER_UNAVAILABLE");
  });

  test("accepted on the host device: prints; host away: waits for the device", () => {
    assert.deepEqual(decideRoute({ ...base, printer: printer() }), { status: "CREATED", printerId: 7, devicePk: 3, reason: null });
    assert.deepEqual(decideRoute({ ...base, printer: printer({ deviceFresh: false }) }), {
      status: "WAITING_FOR_DEVICE",
      printerId: 7,
      devicePk: 3,
      reason: "PRINTER_DEVICE_OFFLINE",
    });
  });

  test("accepted elsewhere (or by the website / auto-accept): approval unless granted or approved once", () => {
    const remote = { ...base, acceptedOnDeviceId: null, printer: printer() };
    assert.equal(decideRoute(remote).reason, "REMOTE_PRINT_NOT_ALLOWED");
    assert.equal(decideRoute({ ...remote, acceptedOnDeviceId: "another-phone-0002" }).reason, "REMOTE_PRINT_NOT_ALLOWED");
    assert.equal(decideRoute({ ...remote, hasGrant: true }).status, "CREATED");
    assert.equal(decideRoute({ ...remote, approvedOnce: true }).status, "CREATED");
  });

  test("an automatic job outside its print window never prints on its own, even on the host or with a grant", () => {
    for (const extra of [{}, { hasGrant: true }, { approvedOnce: true }, { acceptedOnDeviceId: null, hasGrant: true }]) {
      assert.deepEqual(decideRoute({ ...base, ...extra, printer: printer(), autoWindowPassed: true }), {
        status: "WAITING_FOR_APPROVAL",
        printerId: 7,
        devicePk: 3,
        reason: "AUTO_PRINT_WINDOW_PASSED",
      });
    }
    // No usable printer still says so first: a person has nothing to approve yet.
    assert.equal(decideRoute({ ...base, printer: null, autoWindowPassed: true }).reason, "NO_DEFAULT_PRINTER");
  });

  test("manual and test prints were asked for by a person: no approval, no print window", () => {
    for (const jobKind of ["MANUAL_REPRINT", "TEST_PRINT"]) {
      assert.equal(decideRoute({ ...base, jobKind, acceptedOnDeviceId: null, printer: printer(), autoWindowPassed: true }).status, "CREATED");
    }
  });
});
