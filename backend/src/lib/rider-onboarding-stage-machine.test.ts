import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isAllowedClientStageTransition,
  resolveRiderOnboardingStageTransition,
} from "./rider-onboarding-stage-machine.js";

describe("resolveRiderOnboardingStageTransition", () => {
  it("does not set ACTIVE or KYC APPROVED while vehicle docs still need review", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "PAYMENT",
      currentKyc: "PENDING",
      currentStatus: "INACTIVE",
      identitySubmitted: true,
      identityVerified: true,
      vehicleReady: true,
      vehicleVerified: false,
      paymentCompleted: true,
    });
    assert.equal(next.onboardingStage, "APPROVAL");
    assert.equal(next.kycStatus, "REVIEW");
    assert.equal(next.status, "INACTIVE");
  });

  it("demotes wrongly ACTIVE riders when onboarding docs are still pending", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "ACTIVE",
      currentKyc: "APPROVED",
      currentStatus: "ACTIVE",
      identitySubmitted: true,
      identityVerified: true,
      vehicleReady: true,
      vehicleVerified: false,
      paymentCompleted: true,
    });
    assert.equal(next.onboardingStage, "APPROVAL");
    assert.equal(next.kycStatus, "REVIEW");
    assert.equal(next.status, "INACTIVE");
    assert.equal(next.changed, true);
  });

  it("activates only when payment is done and all docs are verified", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "APPROVAL",
      currentKyc: "REVIEW",
      currentStatus: "INACTIVE",
      identitySubmitted: true,
      identityVerified: true,
      vehicleReady: true,
      vehicleVerified: true,
      paymentCompleted: true,
    });
    assert.equal(next.onboardingStage, "ACTIVE");
    assert.equal(next.kycStatus, "APPROVED");
    assert.equal(next.status, "ACTIVE");
  });

  it("keeps ACTIVE when docs are fully verified", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "ACTIVE",
      currentKyc: "APPROVED",
      currentStatus: "ACTIVE",
      identitySubmitted: true,
      identityVerified: true,
      vehicleReady: true,
      vehicleVerified: true,
      paymentCompleted: true,
    });
    assert.equal(next.onboardingStage, "ACTIVE");
    assert.equal(next.kycStatus, "APPROVED");
    assert.equal(next.status, "ACTIVE");
    assert.equal(next.changed, false);
  });
});

describe("isAllowedClientStageTransition (direct API bypass attempts)", () => {
  const stages = ["MOBILE_VERIFIED", "KYC", "PAYMENT", "APPROVAL", "ACTIVE"];

  it("never lets a client request APPROVAL or ACTIVE, from any stage", () => {
    for (const from of stages) {
      for (const to of ["APPROVAL", "ACTIVE"]) {
        assert.equal(isAllowedClientStageTransition(from, to), false, `${from} -> ${to}`);
        assert.equal(isAllowedClientStageTransition(from, to, { docsReadyForPayment: true }), false, `${from} -> ${to}`);
      }
    }
  });

  it("KYC -> PAYMENT only once the server says documents are ready", () => {
    assert.equal(isAllowedClientStageTransition("KYC", "PAYMENT"), false);
    assert.equal(isAllowedClientStageTransition("KYC", "PAYMENT", { docsReadyForPayment: false }), false);
    assert.equal(isAllowedClientStageTransition("KYC", "PAYMENT", { docsReadyForPayment: true }), true);
  });

  it("refuses skipping ahead from MOBILE_VERIFIED straight to PAYMENT", () => {
    assert.equal(isAllowedClientStageTransition("MOBILE_VERIFIED", "PAYMENT", { docsReadyForPayment: true }), false);
  });
});

describe("resolveRiderOnboardingStageTransition (payment and documents gate)", () => {
  it("does not activate an unpaid rider even with every document verified", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "APPROVAL",
      currentKyc: "REVIEW",
      currentStatus: "INACTIVE",
      identitySubmitted: true,
      identityVerified: true,
      vehicleReady: true,
      vehicleVerified: true,
      paymentCompleted: false,
    });
    assert.notEqual(next.onboardingStage, "ACTIVE");
    assert.notEqual(next.status, "ACTIVE");
  });

  it("does not activate a paid rider whose identity is unverified", () => {
    const next = resolveRiderOnboardingStageTransition({
      currentStage: "APPROVAL",
      currentKyc: "REVIEW",
      currentStatus: "INACTIVE",
      identitySubmitted: true,
      identityVerified: false,
      vehicleReady: true,
      vehicleVerified: true,
      paymentCompleted: true,
    });
    assert.notEqual(next.onboardingStage, "ACTIVE");
    assert.notEqual(next.status, "ACTIVE");
  });
});
