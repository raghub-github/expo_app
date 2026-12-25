/**
 * Worker liveness heartbeat (read by the worker containers' HEALTHCHECK).
 * Needs no Redis: connection objects are stand-ins with a `status` field.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { workerHealthFile, writeWorkerHeartbeat } from "./worker.js";

let dir = "";
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "gm-heartbeat-"));
  process.env.WORKER_HEALTH_FILE = path.join(dir, "worker-health.json");
});
after(async () => {
  delete process.env.WORKER_HEALTH_FILE;
  await rm(dir, { recursive: true, force: true });
});

test("the health file path defaults to /tmp and can be overridden", () => {
  const saved = process.env.WORKER_HEALTH_FILE;
  delete process.env.WORKER_HEALTH_FILE;
  assert.equal(workerHealthFile(), "/tmp/worker-health.json");
  process.env.WORKER_HEALTH_FILE = saved;
  assert.equal(workerHealthFile(), saved);
});

test("a beat writes a fresh JSON file with the connection state", async () => {
  const ok = await writeWorkerHeartbeat([{ status: "ready" }]);
  assert.equal(ok, true);
  const body = JSON.parse(await readFile(workerHealthFile(), "utf8")) as { ts: number; pid: number; redis: string };
  assert.equal(body.redis, "ready");
  assert.equal(body.pid, process.pid);
  assert.ok(Date.now() - body.ts < 5_000);
  const age = Date.now() - (await stat(workerHealthFile())).mtimeMs;
  assert.ok(age < 5_000, `mtime age ${age} ms`); // what the HEALTHCHECK reads
});

test("transient reconnects still beat (ioredis recovers by itself)", async () => {
  assert.equal(await writeWorkerHeartbeat([{ status: "reconnecting" }]), true);
  assert.equal(await writeWorkerHeartbeat([{ status: "connecting" }, { status: "ready" }]), true);
});

test("a worker connection in the terminal 'end' state stops the heartbeat", async () => {
  await writeWorkerHeartbeat([{ status: "ready" }]);
  const before = (await stat(workerHealthFile())).mtimeMs;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await writeWorkerHeartbeat([{ status: "ready" }, { status: "end" }]), false);
  const afterMs = (await stat(workerHealthFile())).mtimeMs;
  assert.equal(afterMs, before, "file not touched, so it goes stale");
});

test("an unwritable path reports false instead of throwing", async () => {
  const saved = process.env.WORKER_HEALTH_FILE;
  process.env.WORKER_HEALTH_FILE = path.join(dir, "missing-dir", "x", "hb.json");
  try {
    assert.equal(await writeWorkerHeartbeat([{ status: "ready" }]), false);
  } finally {
    process.env.WORKER_HEALTH_FILE = saved;
  }
});
