/**
 * Reproduces the prod wedge with a REAL postgres.js client against a fake
 * server that completes the startup handshake and then never answers a query
 * (what the stuck Supabase pooler sessions did). Proves the two facts the
 * self-heal relies on:
 *   1. a wedged pool queues every later query forever (no client timeout);
 *   2. `sql.end({ timeout })` force-closes the stuck sockets, rejecting the
 *      hung queries, so a rebuilt pool can take over.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import postgres from "postgres";
import { createPoolWatchdog } from "./pool-watchdog";

function startSilentPg(): Promise<{ port: number; open: () => number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let handshaken = false;
    socket.on("data", () => {
      if (handshaken) return; // swallow every query: the wedge
      handshaken = true;
      const authOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]); // 'R' AuthenticationOk
      const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]); // 'Z' ReadyForQuery (idle)
      socket.write(Buffer.concat([authOk, ready]));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({
        port,
        open: () => sockets.size,
        close: () =>
          new Promise<void>((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      });
    });
  });
}

const settle = <T>(p: Promise<T>, ms: number) =>
  Promise.race([
    p.then(
      () => "resolved" as const,
      () => "rejected" as const
    ),
    new Promise<"pending">((r) => setTimeout(() => r("pending"), ms)),
  ]);

describe("wedged postgres.js pool (integration)", () => {
  const cleanups: Array<() => Promise<void>> = [];
  after(async () => {
    for (const c of cleanups) await c();
  });

  it("hangs forever on its own, and end({timeout}) frees the stuck sockets", async () => {
    const pg = await startSilentPg();
    cleanups.push(pg.close);
    const sql = postgres({
      host: "127.0.0.1",
      port: pg.port,
      user: "u",
      database: "d",
      max: 2,
      prepare: false,
      fetch_types: false,
      connect_timeout: 2,
      onnotice: () => {},
    });

    const q1 = sql`select 1`;
    const q2 = sql`select 2`;
    const q3 = sql`select 3`; // queued behind the two wedged slots
    assert.equal(await settle(q1, 400), "pending");
    assert.equal(await settle(q3, 50), "pending");
    assert.equal(pg.open(), 2, "both pool slots are held by unanswered queries");

    const ended = sql.end({ timeout: 0.2 });
    assert.equal(await settle(q1, 2000), "rejected", "stuck in-flight query is rejected");
    assert.equal(await settle(q2, 500), "rejected");
    assert.equal(await settle(q3, 500), "rejected", "queued query is released too");
    await ended;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(pg.open(), 0, "stuck sockets were force-closed");
  });

  it("the watchdog detects the wedge through the pool queue and rebuilds", async () => {
    const pg = await startSilentPg();
    cleanups.push(pg.close);
    const make = () =>
      postgres({
        host: "127.0.0.1",
        port: pg.port,
        user: "u",
        database: "d",
        max: 1,
        prepare: false,
        fetch_types: false,
        connect_timeout: 2,
        onnotice: () => {},
      });
    let current: ReturnType<typeof postgres> | null = make();
    let rebuilds = 0;
    const wd = createPoolWatchdog({
      probe: async () => {
        if (!current) return false;
        await current`select 1`;
        return true;
      },
      rebuild: async () => {
        const old = current;
        current = null;
        rebuilds++;
        await old?.end({ timeout: 0.2 });
      },
      probeTimeoutMs: 150,
      failuresBeforeRebuild: 2,
      minRebuildGapMs: 0,
      log: () => {},
    });

    const userQuery = current!`select 'user request'`;
    assert.equal(await wd.tick(), "failed");
    assert.equal(await wd.tick(), "rebuilt");
    assert.equal(rebuilds, 1);
    assert.equal(await settle(userQuery, 1000), "rejected", "hung user request is released, not left hanging");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(pg.open(), 0);
    assert.equal(await wd.tick(), "idle", "no pool until the next request builds a fresh one");
  });
});
