import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkIdentityDocsVerified,
  decideRiderActivation,
  readVehicleChoiceFromDocs,
  strictVehicleDocsVerified,
  type ActivationDoc,
  type FilesByDocId,
} from "./rider-activation-rules.js";

const noFiles: FilesByDocId = new Map();
let nextId = 1;
const doc = (docType: string, verified: boolean, metadata?: unknown): ActivationDoc => ({
  id: nextId++,
  docType,
  verified,
  metadata,
});

const identity = () => [doc("aadhaar_front", true), doc("aadhaar_back", true), doc("selfie", true)];
const dlSides = () => [doc("dl_front", true), doc("dl_back", true)];
const selection = (vehicleChoice: string, skipped: string[] = []) =>
  doc("onboarding_vehicle_selection", false, {
    vehicleChoice,
    onboardingFlow: "dl_rc",
    vehicleDocsSubmittedFor: vehicleChoice,
    skippedOnboardingDocs: skipped,
  });
const BIKE_REQUIRED = ["dl", "rc"];
const EV_REQUIRED = ["rental_proof", "ev_proof"];

const strict = (docs: ActivationDoc[], vehicleType: string, requiredDocs: string[] | null, files = noFiles) =>
  strictVehicleDocsVerified({ docs, filesByDocId: files, vehicleType, requiredDocs });

describe("mandatory vehicle documents (activation)", () => {
  it("missing licence: verified RC alone is not enough", () => {
    assert.equal(strict([...identity(), doc("rc", true)], "bike", BIKE_REQUIRED), false);
  });

  it("skipped licence ('DL later') never counts as verified", () => {
    const docs = [...identity(), selection("bike", ["dl"]), doc("rc", true)];
    assert.equal(strict(docs, "bike", BIKE_REQUIRED), false);
  });

  it("uploaded but unverified licence is not enough", () => {
    const docs = [...identity(), doc("dl_front", false), doc("dl_back", false), doc("rc", true)];
    assert.equal(strict(docs, "bike", BIKE_REQUIRED), false);
  });

  it("licence needs both sides verified", () => {
    const docs = [...identity(), doc("dl_front", true), doc("dl_back", false), doc("rc", true)];
    assert.equal(strict(docs, "bike", BIKE_REQUIRED), false);
  });

  it("composite DL row: each uploaded side must be verified", () => {
    const dl = doc("dl", true, { sideVerification: { front: { verified: true }, back: { verified: false } } });
    const files: FilesByDocId = new Map([[dl.id, [{ side: "front" }, { side: "back" }]]]);
    assert.equal(strict([dl, doc("rc", true)], "bike", BIKE_REQUIRED, files), false);
    const dlOk = doc("dl", true, { sideVerification: { front: { verified: true }, back: { verificationStatus: "approved" } } });
    const filesOk: FilesByDocId = new Map([[dlOk.id, [{ side: "front" }, { side: "back" }]]]);
    assert.equal(strict([dlOk, doc("rc", true)], "bike", BIKE_REQUIRED, filesOk), true);
  });

  it("unverified RC and no rental proof is not enough", () => {
    assert.equal(strict([...dlSides(), doc("rc", false)], "bike", BIKE_REQUIRED), false);
  });

  it("verified licence + verified RC passes", () => {
    assert.equal(strict([...dlSides(), doc("rc", true)], "bike", BIKE_REQUIRED), true);
  });

  it("verified rental proof may stand in for the RC", () => {
    assert.equal(strict([...dlSides(), doc("rental_proof", true)], "scooter", BIKE_REQUIRED), true);
  });

  it("EV: incomplete rental / EV proof blocks activation", () => {
    // Catalog for EVs requires rental_proof + ev_proof; the licence is required as well.
    assert.equal(strict([...dlSides(), doc("rc", true)], "ev_bike", EV_REQUIRED), false);
    assert.equal(strict([...dlSides(), doc("rental_proof", true)], "ev_bike", EV_REQUIRED), false);
    assert.equal(strict([...dlSides(), doc("rental_proof", true), doc("ev_proof", false)], "ev_bike", EV_REQUIRED), false);
    assert.equal(strict([doc("rental_proof", true), doc("ev_proof", true)], "ev_bike", EV_REQUIRED), false);
  });

  it("EV: licence + verified rental and EV proof passes", () => {
    assert.equal(strict([...dlSides(), doc("rental_proof", true), doc("ev_proof", true)], "ev_bike", EV_REQUIRED), true);
  });

  it("an extra catalog-required document must be verified too", () => {
    const docs = [...dlSides(), doc("rc", true), doc("insurance", false)];
    assert.equal(strict(docs, "car_non_ac", ["dl", "rc", "insurance"]), false);
    assert.equal(strict([...dlSides(), doc("rc", true), doc("insurance", true)], "car_non_ac", ["dl", "rc", "insurance"]), true);
  });

  it("no catalog entry: the long-standing DL + RC/rental rule still applies", () => {
    assert.equal(strict([doc("rc", true)], "bike", null), false);
    assert.equal(strict([...dlSides(), doc("rc", true)], "bike", null), true);
  });
});

describe("identity documents (activation)", () => {
  it("needs Aadhaar and selfie verified", () => {
    assert.equal(checkIdentityDocsVerified([doc("aadhaar_front", true), doc("aadhaar_back", true)], noFiles), false);
    assert.equal(checkIdentityDocsVerified(identity(), noFiles), true);
  });

  it("an uploaded PAN must be verified", () => {
    assert.equal(checkIdentityDocsVerified([...identity(), doc("pan", false)], noFiles), false);
  });
});

describe("activation decision", () => {
  const ok = {
    status: "INACTIVE",
    identityVerified: true,
    vehicleDocsVerified: true,
    enforceEligibility: false,
    eligibilityGate: null,
    manualReviewPending: false,
    paymentCompleted: true,
  } as const;

  it("activates only when every check passes", () => {
    assert.deepEqual(decideRiderActivation(ok), { action: "activate" });
  });

  it("missing or unverified vehicle documents: no activation, no state change", () => {
    assert.deepEqual(decideRiderActivation({ ...ok, vehicleDocsVerified: false }), {
      action: "none",
      reason: "vehicle_docs_unverified",
    });
  });

  it("unverified identity: no activation", () => {
    assert.deepEqual(decideRiderActivation({ ...ok, identityVerified: false }), {
      action: "none",
      reason: "identity_unverified",
    });
  });

  it("incomplete payment: parked at PAYMENT, not activated", () => {
    assert.deepEqual(decideRiderActivation({ ...ok, paymentCompleted: false }), { action: "await_payment" });
  });

  it("documents still in manual review: APPROVAL when paid, PAYMENT when not", () => {
    assert.deepEqual(decideRiderActivation({ ...ok, manualReviewPending: true }), {
      action: "manual_review",
      onboardingStage: "APPROVAL",
    });
    assert.deepEqual(decideRiderActivation({ ...ok, manualReviewPending: true, paymentCompleted: false }), {
      action: "manual_review",
      onboardingStage: "PAYMENT",
    });
  });

  it("enforce mode: a failed eligibility gate blocks even with all documents", () => {
    assert.deepEqual(decideRiderActivation({ ...ok, enforceEligibility: true, eligibilityGate: false }), {
      action: "none",
      reason: "not_eligible",
    });
  });

  it("enforce mode: eligibility never replaces the document rule", () => {
    assert.deepEqual(
      decideRiderActivation({ ...ok, enforceEligibility: true, eligibilityGate: true, vehicleDocsVerified: false }),
      { action: "none", reason: "vehicle_docs_unverified" },
    );
  });

  it("blocked and banned riders are never activated", () => {
    assert.equal(decideRiderActivation({ ...ok, status: "BLOCKED" }).action, "none");
    assert.equal(decideRiderActivation({ ...ok, status: "banned" }).action, "none");
  });
});

describe("vehicle choice", () => {
  it("reads the onboarding vehicle selection", () => {
    assert.equal(readVehicleChoiceFromDocs([selection("scooter")]), "scooter");
    assert.equal(readVehicleChoiceFromDocs([doc("rc", true)]), null);
  });
});
