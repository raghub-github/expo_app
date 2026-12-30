import test from "node:test";
import assert from "node:assert/strict";
import {
  areVehicleDocsSubmitted,
  areVehicleDocsVerified,
  buildDashboardOnboardingProgress,
} from "../rider-vehicle-onboarding-docs";

const skipDlSelection = {
  docType: "onboarding_vehicle_selection",
  metadata: {
    vehicleChoice: "bike",
    onboardingFlow: "dl_rc",
    vehicleDocsSubmittedFor: "bike",
    skippedOnboardingDocs: ["dl"],
  },
};

const verifiedRc = {
  docType: "rc",
  verified: true,
  verificationStatus: "approved",
  fileUrl: "https://example.com/rc.jpg",
};
const verifiedDl = {
  docType: "dl",
  verified: true,
  verificationStatus: "approved",
  fileUrl: "https://example.com/dl.jpg",
};

// A soft-skipped DL ("DL later") lets the rider continue onboarding (submitted), but it is
// not a verified licence, so it must not satisfy the activation gate.
test("skipped DL + verified RC is submitted but not vehicle verified", () => {
  const docs = [skipDlSelection, verifiedRc];
  assert.equal(areVehicleDocsSubmitted(docs), true);
  assert.equal(areVehicleDocsVerified(docs, "bike"), false);
});

test("verified DL + verified RC is vehicle verified", () => {
  const docs = [skipDlSelection, verifiedDl, verifiedRc];
  assert.equal(areVehicleDocsVerified(docs, "bike"), true);
});

test("verified DL + verified rental proof is vehicle verified", () => {
  const docs = [
    verifiedDl,
    { docType: "rental_proof", verified: true, verificationStatus: "approved", fileUrl: "https://example.com/r.jpg" },
  ];
  assert.equal(areVehicleDocsVerified(docs, "bike"), true);
});

test("payment flow with no vehicle documents is submitted but not vehicle verified", () => {
  const docs = [
    {
      docType: "onboarding_vehicle_selection",
      metadata: { vehicleChoice: "bike", onboardingFlow: "payment", vehicleDocsSubmittedFor: "bike" },
    },
  ];
  assert.equal(areVehicleDocsSubmitted(docs), true);
  assert.equal(areVehicleDocsVerified(docs, "bike"), false);
});

test("EV needs an EV or rental proof on top of DL + RC", () => {
  assert.equal(areVehicleDocsVerified([verifiedDl, verifiedRc], "ev"), false);
  const evProof = { docType: "ev_proof", verified: true, verificationStatus: "approved", fileUrl: "https://example.com/ev.jpg" };
  assert.equal(areVehicleDocsVerified([verifiedDl, verifiedRc, evProof], "ev"), true);
  assert.equal(areVehicleDocsVerified([verifiedRc, evProof], "ev"), false);
});

test("skipped DL still requires RC verification", () => {
  const docs = [
    skipDlSelection,
    {
      docType: "rc",
      verified: false,
      verificationStatus: "pending",
      fileUrl: "https://example.com/rc.jpg",
    },
  ];
  assert.equal(areVehicleDocsSubmitted(docs), true);
  assert.equal(areVehicleDocsVerified(docs, "bike"), false);
});

test("verified PAN is completed in dashboard progress", () => {
  const progress = buildDashboardOnboardingProgress({
    aadhaarVerified: true,
    aadhaarPresent: true,
    selfieVerified: true,
    selfiePresent: true,
    panVerified: true,
    panPresent: true,
    panSkipOverride: false,
    vehicleReady: true,
    vehicleVerified: true,
    paymentCompleted: true,
    onboardingStage: "ACTIVE",
  });
  assert.equal(progress.pan, "completed");
  assert.equal(progress.vehicle, "completed");
  assert.equal(progress.approval, "completed");
});
