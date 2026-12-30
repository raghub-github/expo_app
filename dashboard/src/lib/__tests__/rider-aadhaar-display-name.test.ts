import test from "node:test";
import assert from "node:assert/strict";
import {
  readAadhaarDocumentName,
  resolveRiderNameFromVerifiedAadhaar,
} from "../rider-aadhaar-display-name";

test("verified Aadhaar extracted name is used when profile name is blank", () => {
  const name = resolveRiderNameFromVerifiedAadhaar({
    profileName: null,
    documents: [
      {
        docType: "aadhaar",
        verified: true,
        verificationStatus: "auto_verified",
        extractedName: "Bhim Pratap",
      },
    ],
  });
  assert.equal(name, "Bhim Pratap");
});

test("unverified Aadhaar does not supply a list name", () => {
  const name = resolveRiderNameFromVerifiedAadhaar({
    profileName: "",
    documents: [
      {
        docType: "aadhaar",
        verified: false,
        verificationStatus: "pending",
        extractedName: "Pending Rider",
      },
    ],
  });
  assert.equal(name, null);
});

test("profile name stays authoritative when already present", () => {
  const name = resolveRiderNameFromVerifiedAadhaar({
    profileName: "Anuj",
    documents: [
      {
        docType: "aadhaar",
        verified: true,
        verificationStatus: "approved",
        extractedName: "Different Name",
      },
    ],
  });
  assert.equal(name, "Anuj");
});

test("DigiLocker summary name is read when extracted name is empty", () => {
  assert.equal(
    readAadhaarDocumentName({
      docType: "aadhaar",
      verified: true,
      verificationStatus: "auto_verified",
      extractedName: null,
      extractedDataSummary: { verifiedData: { name: "Sachin Kumar Singh" } },
    }),
    "Sachin Kumar Singh",
  );
});
