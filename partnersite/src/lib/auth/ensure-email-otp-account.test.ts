/**
 * Run: node --import tsx --test partnersite/src/lib/auth/ensure-email-otp-account.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSlidingWindowLimiter,
  ensureEmailOtpAccount,
  maskEmail,
  normalizeRegistrationEmail,
  type EmailAuthAccount,
  type EnsureEmailOtpAccountDeps,
} from "./ensure-email-otp-account";

function fakeAuth(initial: Record<string, EmailAuthAccount> = {}, opts: { raceOnCreate?: boolean } = {}) {
  const accounts = new Map(Object.entries(initial));
  const calls = { create: 0, confirm: [] as string[] };
  const deps: EnsureEmailOtpAccountDeps = {
    async findByEmail(email) {
      return accounts.get(email) ?? null;
    },
    async createConfirmed(email) {
      calls.create += 1;
      if (opts.raceOnCreate) {
        // Another request created it (unconfirmed) a moment earlier.
        accounts.set(email, { id: "raced", confirmed: false });
        return { ok: false, alreadyExists: true, message: "A user with this email address has already been registered" };
      }
      if (accounts.has(email)) return { ok: false, alreadyExists: true, message: "exists" };
      accounts.set(email, { id: `new-${email}`, confirmed: true });
      return { ok: true };
    },
    async confirm(id) {
      calls.confirm.push(id);
      for (const [k, v] of accounts) if (v.id === id) accounts.set(k, { ...v, confirmed: true });
    },
  };
  return { deps, accounts, calls };
}

test("brand-new email: account is created already confirmed (so Supabase sends the OTP mail)", async () => {
  const { deps, accounts, calls } = fakeAuth();
  assert.equal(await ensureEmailOtpAccount("new@shop.in", deps), "created");
  assert.equal(calls.create, 1);
  assert.deepEqual(accounts.get("new@shop.in"), { id: "new-new@shop.in", confirmed: true });
});

test("merchant already stuck on an unconfirmed account gets it confirmed", async () => {
  const { deps, calls } = fakeAuth({ "stuck@shop.in": { id: "u1", confirmed: false } });
  assert.equal(await ensureEmailOtpAccount("stuck@shop.in", deps), "confirmed_existing");
  assert.deepEqual(calls.confirm, ["u1"]);
  assert.equal(calls.create, 0);
});

test("existing confirmed account (old users) is left untouched", async () => {
  const { deps, calls } = fakeAuth({ "old@shop.in": { id: "u2", confirmed: true } });
  assert.equal(await ensureEmailOtpAccount("old@shop.in", deps), "already_confirmed");
  assert.equal(calls.create, 0);
  assert.deepEqual(calls.confirm, []);
});

test("race: account appeared between lookup and create → confirm it instead of failing", async () => {
  const { deps, calls, accounts } = fakeAuth({}, { raceOnCreate: true });
  assert.equal(await ensureEmailOtpAccount("race@shop.in", deps), "confirmed_existing");
  assert.deepEqual(calls.confirm, ["raced"]);
  assert.equal(accounts.get("race@shop.in")?.confirmed, true);
});

test("a real create failure surfaces (route answers 503, client still requests OTP)", async () => {
  const deps: EnsureEmailOtpAccountDeps = {
    findByEmail: async () => null,
    createConfirmed: async () => ({ ok: false, alreadyExists: false, message: "gotrue down" }),
    confirm: async () => undefined,
  };
  await assert.rejects(() => ensureEmailOtpAccount("x@shop.in", deps), /gotrue down/);
});

test("normalizeRegistrationEmail lower-cases, trims and rejects junk", () => {
  assert.equal(normalizeRegistrationEmail("  Owner@Shop.IN "), "owner@shop.in");
  assert.equal(normalizeRegistrationEmail("no-at-sign"), null);
  assert.equal(normalizeRegistrationEmail("a@b"), null);
  assert.equal(normalizeRegistrationEmail(42), null);
  assert.equal(normalizeRegistrationEmail(`${"a".repeat(250)}@x.in`), null);
});

test("maskEmail hides the local part", () => {
  assert.equal(maskEmail("rahul@gmail.com"), "r***@gmail.com");
});

test("limiter allows max per window, then reports retry-after, then frees up", () => {
  const lim = createSlidingWindowLimiter({ max: 2, windowMs: 60_000 });
  assert.deepEqual(lim.check("k", 0), { allowed: true });
  assert.deepEqual(lim.check("k", 1_000), { allowed: true });
  const blocked = lim.check("k", 2_000);
  assert.equal(blocked.allowed, false);
  assert.equal((blocked as { retryAfterSec: number }).retryAfterSec, 58);
  assert.deepEqual(lim.check("other", 2_000), { allowed: true });
  assert.deepEqual(lim.check("k", 60_001), { allowed: true });
});
