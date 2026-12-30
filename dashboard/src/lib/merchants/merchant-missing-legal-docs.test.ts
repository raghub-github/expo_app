import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  catalogCodeToLegalDocPrefix,
  listMissingLegalDocs,
  merchantDocRequiresExpiry,
} from "./merchant-missing-legal-docs";

describe("merchant missing legal docs", () => {
  it("maps catalog codes used during onboarding", () => {
    assert.equal(catalogCodeToLegalDocPrefix("SHOP_ACT"), "shop_establishment");
    assert.equal(catalogCodeToLegalDocPrefix("AADHAR"), "aadhaar");
    assert.equal(catalogCodeToLegalDocPrefix("BANK_PROOF"), null);
  });

  it("lists optional docs skipped during restaurant onboarding", () => {
    const missing = listMissingLegalDocs({
      storeType: "RESTAURANT",
      documents: {
        pan_document_number: "ABCDE1234F",
        fssai_document_number: "12345678901234",
      },
    });
    const prefixes = missing.map((d) => d.prefix);
    assert.equal(prefixes.includes("pan"), false);
    assert.equal(prefixes.includes("fssai"), false);
    assert.equal(prefixes.includes("gst"), true);
    assert.equal(prefixes.includes("aadhaar"), true);
    assert.equal(prefixes.includes("trade_license"), true);
    assert.equal(missing.find((d) => d.prefix === "gst")?.optional, true);
  });

  it("requires expiry only for licence-style documents", () => {
    assert.equal(merchantDocRequiresExpiry("fssai"), true);
    assert.equal(merchantDocRequiresExpiry("pan"), false);
    assert.equal(merchantDocRequiresExpiry("gst"), false);
  });
});
