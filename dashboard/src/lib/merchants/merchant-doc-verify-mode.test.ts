import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isElectronicVerifyMode,
  laterAddNumberFormatError,
  modeForLegalDocPrefix,
  normalizeLaterAddNumber,
  uploadAllowedForVerifyMode,
} from "./merchant-doc-verify-mode";

describe("merchant later-add verify modes", () => {
  it("maps Policy Center keys used by onboarding", () => {
    const modes = { pan: "hybrid", gstin: "auto", aadhaar_digilocker: "hybrid" };
    assert.equal(modeForLegalDocPrefix("pan", modes), "hybrid");
    assert.equal(modeForLegalDocPrefix("gst", modes), "auto");
    assert.equal(modeForLegalDocPrefix("aadhaar", modes), "hybrid");
    assert.equal(modeForLegalDocPrefix("fssai", modes), "manual");
  });

  it("hides upload until auto/hybrid falls back", () => {
    assert.equal(isElectronicVerifyMode("hybrid"), true);
    assert.equal(uploadAllowedForVerifyMode("manual", "idle"), true);
    assert.equal(uploadAllowedForVerifyMode("hybrid", "idle"), false);
    assert.equal(uploadAllowedForVerifyMode("hybrid", "failed"), true);
    assert.equal(uploadAllowedForVerifyMode("auto", "manual"), true);
    assert.equal(uploadAllowedForVerifyMode("hybrid", "verified"), false);
  });

  it("keeps Verify GSTIN disabled until the GSTIN format is valid", () => {
    assert.equal(laterAddNumberFormatError("gst", "29ABCDE1234F1Z5"), "");
    assert.match(laterAddNumberFormatError("gst", "29ABCD01234F1Z5"), /Invalid GSTIN/);
    assert.equal(normalizeLaterAddNumber("gst", "29 abcde1234f1z5"), "29ABCDE1234F1Z5");
  });
});
