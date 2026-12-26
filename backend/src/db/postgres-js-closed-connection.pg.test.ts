/**
 * U-31 on REAL PostgreSQL (local database only): a connection dropped inside a
 * drizzle transaction (postgres.js sql.begin underneath), with the backend's
 * client options. Unpatched postgres.js 3.4.9 then writes ROLLBACK to the
 * closed connection and throws an UNCAUGHT TypeError, which makes the backend
 * shut down. With scripts/patches/apply-postgres-js-patch.mjs applied (the
 * images and CI run it after `npm ci`):
 *   - the caller gets CONNECTION_CLOSED, nothing is thrown out of band;
 *   - the same pool works afterwards (the slot is not wedged);
 *   - a query queued behind the transaction runs on the reconnected slot.
 * Each scenario runs in a child process (an uncaught exception there must not
 * take this runner down), through a TCP proxy that drops every connection.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx/esm --test src/db/postgres-js-closed-connection.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const child = path.join(backendDir, "test-support", "u31-tx-drop-child.ts");

/** Forward to the database; dropAll() destroys every open connection both ways. */
class DropProxy {
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  port = 0;
  constructor(
    private readonly host: string,
    private readonly targetPort: number,
  ) {}
  async start(): Promise<void> {
    const server = net.createServer((client) => {
      const upstream = net.connect(this.targetPort, this.host);
      this.sockets.add(client).add(upstream);
      const drop = () => {
        client.destroy();
        upstream.destroy();
        this.sockets.delete(client);
        this.sockets.delete(upstream);
      };
      client.pipe(upstream);
      upstream.pipe(client);
      client.on("error", drop).on("close", drop);
      upstream.on("error", drop).on("close", drop);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.port = (server.address() as net.AddressInfo).port;
    this.server = server;
  }
  dropAll(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }
  async stop(): Promise<void> {
    this.dropAll();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  urlFor(databaseUrl: string): string {
    const u = new URL(databaseUrl);
    u.hostname = "127.0.0.1";
    u.port = String(this.port);
    return u.toString();
  }
}

function runScenario(proxy: DropProxy, scenario: "drizzle" | "queued" | "between") {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx/esm", child, proxy.urlFor(URL_), scenario], {
      cwd: backendDir,
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => p.kill(), 300_000); // a starved local host needs minutes to start tsx
    p.stdout.on("data", (d: Buffer) => {
      const text = d.toString();
      out += text;
      if (/^IN-TX$/m.test(text)) setTimeout(() => proxy.dropAll(), 200);
    });
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, out, err });
    });
  });
}

describe("U-31: connection dropped inside a drizzle transaction (real PostgreSQL)", { skip }, () => {
  let proxy: DropProxy;

  before(async () => {
    const direct = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
    try {
      const [m] = await direct`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
      assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    } finally {
      await direct.end({ timeout: 2 });
    }
    const u = new URL(URL_);
    proxy = new DropProxy(u.hostname, Number(u.port || 5432));
    await proxy.start();
  });

  after(async () => {
    await proxy?.stop();
  });

  test("the caller gets CONNECTION_CLOSED, nothing is thrown out of band, and the pool works afterwards", async () => {
    const r = await runScenario(proxy, "drizzle");
    const all = `${r.out}\n${r.err}`;
    assert.match(r.out, /IN-TX/, all);
    assert.ok(!r.out.includes("UNCAUGHT"), `uncaught exception (is postgres.js patched? run scripts/patches/apply-postgres-js-patch.mjs):\n${all}`);
    assert.match(r.out, /TX failed (CONNECTION_CLOSED|ECONNRESET)/, all);
    assert.ok(!r.out.includes("TX committed"), all);
    assert.match(r.out, /AFTER ok 2/, all);
    assert.equal(r.status, 0, all);
  });

  test("a query queued behind the transaction runs on the reconnected slot", async () => {
    const r = await runScenario(proxy, "queued");
    const all = `${r.out}\n${r.err}`;
    assert.match(r.out, /IN-TX/, all);
    assert.ok(!r.out.includes("UNCAUGHT"), all);
    assert.match(r.out, /TX failed (CONNECTION_CLOSED|ECONNRESET)/, all);
    assert.match(r.out, /QUEUED ok 3/, all);
    assert.match(r.out, /AFTER ok 2/, all);
    assert.equal(r.status, 0, all);
  });

  test("dropped between two statements: the next one gets CONNECTION_CLOSED and the slot is not lost", async () => {
    const r = await runScenario(proxy, "between");
    const all = `${r.out}\n${r.err}`;
    assert.match(r.out, /IN-TX/, all);
    assert.ok(!r.out.includes("UNCAUGHT"), all);
    assert.match(r.out, /TX failed (CONNECTION_CLOSED|ECONNRESET)/, all);
    assert.match(r.out, /LATE failed CONNECTION_CLOSED/, all);
    assert.ok(!r.out.includes("AFTER timeout"), `the pool lost its only slot (execute() guard revision 1?):\n${all}`);
    assert.match(r.out, /AFTER ok 2/, all);
    assert.equal(r.status, 0, all);
  });
});
