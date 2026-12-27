import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { assertDatabaseIsolation, effectiveDatabaseHost, hostOf, isLocalHost } from "./env-isolation.js";

const REMOTE = "postgresql://postgres.abcdefgh:not-a-secret@aws-0-ap-south-1.pooler.example.com:6543/postgres";

const KEYS = ["ALLOW_REMOTE_DB_IN_DEV", "PGHOST"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("hostOf parses hosts, including bracketed IPv6, and tolerates garbage", () => {
  assert.equal(hostOf("postgres://u:p@LocalHost:5432/db"), "localhost");
  assert.equal(hostOf("postgres://u:p@[::1]:5432/db"), "::1");
  assert.equal(hostOf("not a url"), null);
});

test("local hosts are recognised", () => {
  for (const h of ["localhost", "127.0.0.1", "127.0.0.2", "::1", "0.0.0.0", "host.docker.internal", "postgres", "db", "pg.localhost"]) {
    assert.ok(isLocalHost(h), h);
  }
  for (const h of ["aws-0-ap-south-1.pooler.example.com", "10.0.0.5", "db.example.com", ""]) {
    assert.ok(!isLocalHost(h), h);
  }
});

test("outside production a remote database is refused", () => {
  assert.throws(() => assertDatabaseIsolation(REMOTE, "development"), /non-local database/);
  assert.throws(() => assertDatabaseIsolation(REMOTE, "test"), /non-local database/);
  assert.throws(() => assertDatabaseIsolation(REMOTE, undefined), /non-local database/);
});

test("production, local databases and the explicit opt-in are allowed", () => {
  assert.doesNotThrow(() => assertDatabaseIsolation(REMOTE, "production"));
  assert.doesNotThrow(() => assertDatabaseIsolation("postgres://user:password@localhost:5432/testdb", "development"));
  process.env.ALLOW_REMOTE_DB_IN_DEV = "true";
  assert.doesNotThrow(() => assertDatabaseIsolation(REMOTE, "development"));
});

test("the refusal never echoes the URL or its password", () => {
  assert.throws(
    () => assertDatabaseIsolation(REMOTE, "development"),
    (err: unknown) => err instanceof Error && !err.message.includes("not-a-secret") && !err.message.includes("pooler.example.com"),
  );
});

test("no URL means postgres.js dials PGHOST (default localhost): allowed only when that is local", () => {
  assert.equal(effectiveDatabaseHost(undefined), "localhost");
  assert.equal(effectiveDatabaseHost(""), "localhost");
  assert.doesNotThrow(() => assertDatabaseIsolation(undefined, "test"));
  process.env.PGHOST = "aws-0-ap-south-1.pooler.example.com";
  assert.equal(effectiveDatabaseHost(undefined), "aws-0-ap-south-1.pooler.example.com");
  assert.throws(() => assertDatabaseIsolation(undefined, "test"), /non-local database/);
});
