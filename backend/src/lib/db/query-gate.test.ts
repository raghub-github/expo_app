import assert from "node:assert/strict";
import net from "node:net";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql as dsql } from "drizzle-orm";
import { createQueryGate, DbQueueTimeoutError, gateSql, isDbQueueTimeoutError } from "./query-gate.js";

// The code under test unrefs its timers (they must never hold a server process
// open). A test process has nothing else keeping its event loop alive, so on
// some Node versions (CI: 22.24) the loop drains while a test still awaits such
// a timer and node:test cancels it ("Promise resolution is still pending but the
// event loop has already resolved"). Hold the loop open for this file's tests,
// as a server's listening socket does.
const keepAlive = setInterval(() => undefined, 60_000);
after(() => clearInterval(keepAlive));

/* ------------------------------------------------------------------------------------ */
/* Fake Postgres server: just enough of the v3 protocol for postgres.js, plus a pooler-  */
/* like quirk. With `stallPipelined`, a query batch that arrives while the previous one  */
/* on the same socket is still running is only processed when more bytes arrive — the   */
/* behaviour that makes pipelined queries hang behind the transaction pooler.            */
/* ------------------------------------------------------------------------------------ */

type FakeServer = {
  port: number;
  pipelined: number;
  maxConcurrent: number;
  executed: string[];
  stallPipelined: boolean;
  close(): Promise<void>;
  reset(): void;
};

function msg(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const cstr = (s: string) => Buffer.from(s + "\0", "utf8");
const i16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const i32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const rowDescription = () =>
  msg("T", Buffer.concat([i16(1), cstr("x"), i32(0), i16(0), i32(23), i16(4), i32(-1), i16(0)]));
const dataRow = (v: string) => msg("D", Buffer.concat([i16(1), i32(Buffer.byteLength(v)), Buffer.from(v)]));
const ready = (status: string) => msg("Z", Buffer.from(status, "latin1"));

async function startFakeServer(): Promise<FakeServer> {
  const state = {
    pipelined: 0,
    maxConcurrent: 0,
    concurrent: 0,
    executed: [] as string[],
    stallPipelined: false,
  };
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    let started = false;
    let inTx = false;
    let busy = false; // the server loop is processing messages
    let inflight = 0; // batches received whose ReadyForQuery has not been sent yet
    const pending: Array<{ type: string; body: Buffer }> = [];
    let query = "";

    const take = () => {
      for (;;) {
        if (!started) {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          buf = buf.subarray(len);
          started = true;
          socket.write(
            Buffer.concat([msg("R", i32(0)), msg("K", Buffer.concat([i32(1), i32(2)])), ready("I")]),
          );
          continue;
        }
        if (buf.length < 5) return;
        const len = buf.readInt32BE(1);
        if (buf.length < len + 1) return;
        const type = buf.toString("latin1", 0, 1);
        if (type === "P" || type === "Q") {
          if (inflight > 0) state.pipelined++; // sent before the previous query finished
          inflight++;
        }
        pending.push({ type, body: buf.subarray(5, len + 1) });
        buf = buf.subarray(len + 1);
      }
    };

    const respond = async (q: string) => {
      const lower = q.toLowerCase();
      const sleep = /sleep:(\d+)/.exec(lower);
      if (sleep) await new Promise((r) => setTimeout(r, Number(sleep[1])));
      state.executed.push(q);
      if (lower.includes("force_error")) {
        socket.write(
          msg("E", Buffer.concat([cstr("SERROR"), cstr("CXX000"), cstr("Mforced failure"), Buffer.from([0])])),
        );
        return false;
      }
      if (/^begin\b/.test(lower)) {
        inTx = true;
        socket.write(msg("C", cstr("BEGIN")));
      } else if (/^(commit|rollback)\b/.test(lower)) {
        inTx = false;
        socket.write(msg("C", cstr(lower.startsWith("commit") ? "COMMIT" : "ROLLBACK")));
      } else if (lower.includes("pg_type")) {
        socket.write(msg("C", cstr("SELECT 0")));
      } else {
        const v = /value:(\d+)/.exec(lower)?.[1] ?? "1";
        socket.write(Buffer.concat([dataRow(v), msg("C", cstr("SELECT 1"))]));
      }
      return true;
    };
    const finishBatch = () => {
      state.concurrent--;
      inflight--;
      socket.write(ready(inTx ? "T" : "I"));
      // Pooler quirk: a batch parked behind this one is not looked at until new bytes arrive.
      return state.stallPipelined && pending.length > 0;
    };

    const run = async () => {
      if (busy) return;
      busy = true;
      while (pending.length) {
        const { type, body } = pending.shift()!;
        if (type === "P") {
          const nameEnd = body.indexOf(0);
          query = body.toString("utf8", nameEnd + 1, body.indexOf(0, nameEnd + 1)).trim();
          state.concurrent++;
          state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
          socket.write(msg("1", Buffer.alloc(0)));
        } else if (type === "D") {
          const lower = query.toLowerCase();
          const isTxCmd = /^(begin|commit|rollback)\b/.test(lower);
          socket.write(
            Buffer.concat([msg("t", i16(0)), isTxCmd ? msg("n", Buffer.alloc(0)) : rowDescription()]),
          );
        } else if (type === "B") {
          socket.write(msg("2", Buffer.alloc(0)));
        } else if (type === "E") {
          await respond(query);
        } else if (type === "Q") {
          query = body.toString("utf8", 0, body.length - 1).trim();
          state.concurrent++;
          state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
          const isTxCmd = /^(begin|commit|rollback)\b/i.test(query);
          if (!isTxCmd && !/pg_type/i.test(query) && !/force_error/i.test(query)) socket.write(rowDescription());
          await respond(query);
          if (finishBatch()) {
            busy = false;
            return;
          }
        } else if (type === "S") {
          if (finishBatch()) {
            busy = false;
            return;
          }
        } else if (type === "X") {
          socket.end();
        }
      }
      busy = false;
    };

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      take();
      void run();
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const fake: FakeServer = {
    port,
    get pipelined() {
      return state.pipelined;
    },
    get maxConcurrent() {
      return state.maxConcurrent;
    },
    get executed() {
      return state.executed;
    },
    get stallPipelined() {
      return state.stallPipelined;
    },
    set stallPipelined(v: boolean) {
      state.stallPipelined = v;
    },
    reset() {
      state.pipelined = 0;
      state.maxConcurrent = 0;
      state.executed = [];
    },
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  } as FakeServer;
  return fake;
}

/** A broken gate must fail a test, never hang the run. */
const LIMIT = { timeout: 10_000 };

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<"TIMEOUT">((r) => setTimeout(() => r("TIMEOUT"), ms))]);

/* ------------------------------------------------------------------------------------ */
/* Pure gate                                                                             */
/* ------------------------------------------------------------------------------------ */

describe("createQueryGate", () => {
  it("admits up to the limit, then hands slots over in arrival order", LIMIT, async () => {
    const gate = createQueryGate(2, 0);
    const r1 = await gate.acquire();
    const r2 = await gate.acquire();
    const order: number[] = [];
    const w3 = gate.acquire().then((r) => (order.push(3), r));
    const w4 = gate.acquire().then((r) => (order.push(4), r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(gate.stats().waiting, 2);
    r1();
    const r3 = await w3;
    assert.deepEqual(order, [3]);
    assert.equal(gate.stats().active, 2, "slot handed over, never freed in between");
    r2();
    const r4 = await w4;
    assert.deepEqual(order, [3, 4]);
    r3();
    r4();
    assert.deepEqual({ active: gate.stats().active, waiting: gate.stats().waiting }, { active: 0, waiting: 0 });
  });

  it("release is idempotent", LIMIT, async () => {
    const gate = createQueryGate(1, 0);
    const r = await gate.acquire();
    r();
    r();
    r();
    assert.equal(gate.stats().active, 0);
    const again = await gate.acquire();
    assert.equal(gate.stats().active, 1);
    again();
  });

  it("a late arrival cannot overtake queued waiters", LIMIT, async () => {
    const gate = createQueryGate(1, 0);
    const r1 = await gate.acquire();
    const order: string[] = [];
    const queued = gate.acquire().then((r) => (order.push("queued"), r));
    r1(); // slot goes to the queued waiter, not to the next caller
    const late = gate.acquire().then((r) => (order.push("late"), r));
    (await queued)();
    (await late)();
    assert.deepEqual(order, ["queued", "late"]);
  });

  it("times out waiters with DbQueueTimeoutError and skips them on hand-off", LIMIT, async () => {
    const gate = createQueryGate(1, 50);
    const r1 = await gate.acquire();
    const timedOut = gate.acquire();
    await assert.rejects(timedOut, (e: unknown) => e instanceof DbQueueTimeoutError && isDbQueueTimeoutError(e));
    assert.equal(gate.stats().timeouts, 1);
    assert.equal(gate.stats().waiting, 0);
    const next = gate.acquire();
    r1();
    (await next)();
    assert.equal(gate.stats().active, 0);
    assert.match(new DbQueueTimeoutError(5).message, /database_slot_timeout/, "keeps the 503 mapping");
  });

  it("priority callers go ahead of the queue and may use the headroom; normal callers may not", LIMIT, async () => {
    const gate = createQueryGate(1, 0, 1);
    const r1 = await gate.acquire();
    const order: string[] = [];
    const n1 = gate.acquire().then((r) => (order.push("normal"), r));
    // The slot is taken and a normal caller waits, yet a priority caller gets the headroom.
    const p1 = await gate.acquire(true);
    assert.equal(gate.stats().active, 2);
    const p2 = gate.acquire(true).then((r) => (order.push("priority"), r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(order, [], "headroom is full, both wait");
    p1(); // frees the headroom slot: only a priority caller may take it
    const rp2 = await p2;
    assert.deepEqual(order, ["priority"]);
    rp2();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(order, ["priority"], "normal caller still waits: the base slot is still taken");
    r1();
    (await n1)();
    assert.deepEqual(order, ["priority", "normal"]);
    assert.deepEqual({ active: gate.stats().active, waiting: gate.stats().waiting }, { active: 0, waiting: 0 });
  });

  it("a waiting priority caller is served before earlier normal waiters", LIMIT, async () => {
    const gate = createQueryGate(1, 0, 0);
    const r1 = await gate.acquire();
    const order: string[] = [];
    const n = gate.acquire().then((r) => (order.push("normal"), r));
    const p = gate.acquire(true).then((r) => (order.push("priority"), r));
    r1();
    (await p)();
    (await n)();
    assert.deepEqual(order, ["priority", "normal"]);
  });
});

/* ------------------------------------------------------------------------------------ */
/* Against the wire protocol                                                             */
/* ------------------------------------------------------------------------------------ */

describe("gateSql with postgres.js", () => {
  // A fresh server per test, so sockets parked by one test cannot leak work into the next.
  let fake: FakeServer;
  beforeEach(async () => {
    fake = await startFakeServer();
  });
  afterEach(async () => {
    await fake.close();
  });

  const open = (max: number) =>
    postgres(`postgres://u:p@127.0.0.1:${fake.port}/db`, {
      max,
      prepare: false,
      fetch_types: true,
      ssl: false,
      idle_timeout: 5,
      connect_timeout: 5,
      onnotice: () => undefined,
    });

  it("reproduces the stall without the gate (harness check)", LIMIT, async () => {
    fake.reset();
    fake.stallPipelined = true;
    const raw = open(3);
    try {
      await raw`select 1 as x`; // warm one connection
      const burst = Promise.all(Array.from({ length: 12 }, () => raw`select 1 as x /* sleep:30 */`));
      const res = await withTimeout(burst, 1500);
      assert.ok(fake.pipelined > 0, "postgres.js pipelined onto busy connections");
      assert.equal(res, "TIMEOUT", "pipelined queries stalled behind the pooler quirk");
    } finally {
      fake.stallPipelined = false;
      await raw.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("never pipelines with the gate and finishes the same burst", LIMIT, async () => {
    fake.reset();
    fake.stallPipelined = true;
    const gate = createQueryGate(3 - 1, 5000);
    const sql = gateSql(open(3), gate);
    try {
      const rows = await withTimeout(
        Promise.all(Array.from({ length: 40 }, (_, i) => sql.unsafe(`select ${i} as x /* sleep:5 value:${i} */`))),
        5000,
      );
      assert.notEqual(rows, "TIMEOUT", "burst completed");
      assert.equal(fake.pipelined, 0, "no query was sent to a busy connection");
      assert.ok(fake.maxConcurrent <= 2, `in-flight on the server ≤ gate limit (saw ${fake.maxConcurrent})`);
      assert.deepEqual(
        (rows as Array<Array<{ x: number }>>).map((r) => r[0]!.x),
        Array.from({ length: 40 }, (_, i) => i),
        "each caller got its own result",
      );
      assert.deepEqual({ active: gate.stats().active, waiting: gate.stats().waiting }, { active: 0, waiting: 0 });
    } finally {
      fake.stallPipelined = false;
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("tagged templates, fragments and helpers keep working; fragments take no slot", LIMIT, async () => {
    fake.reset();
    const gate = createQueryGate(2, 5000);
    const sql = gateSql(open(3), gate);
    try {
      const fragment = sql`where true`;
      assert.equal(gate.stats().active, 0, "creating a fragment does not acquire");
      const [row] = await sql`select 7 as x /* value:7 */ ${fragment}`;
      assert.equal(row!.x, 7);
      assert.equal(typeof sql.json, "function");
      assert.equal(typeof sql.array, "function");
      assert.ok(sql.options && typeof sql.options === "object");
      assert.equal(gate.stats().active, 0);
      assert.ok(fake.executed.some((q) => q.includes("where true")), "fragment embedded in the parent query");
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("releases the slot when a query fails", LIMIT, async () => {
    fake.reset();
    const gate = createQueryGate(1, 5000);
    const sql = gateSql(open(2), gate);
    try {
      await assert.rejects(sql`select force_error`, /forced failure/);
      assert.equal(gate.stats().active, 0);
      const [row] = await sql`select 1 as x`;
      assert.equal(row!.x, 1, "pool still usable after the error");
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("a transaction holds one slot for its whole run; outside queries queue behind it, none pipelined", LIMIT, async () => {
    fake.reset();
    fake.stallPipelined = true;
    const gate = createQueryGate(1, 5000);
    const sql = gateSql(open(2), gate);
    try {
      let outsideDone = false;
      const tx = sql.begin(async (t) => {
        assert.equal(gate.stats().active, 1, "transaction holds the slot");
        const a = await t`select 2 as x /* value:2 sleep:20 */`;
        const b = await t`select 3 as x /* value:3 */`;
        assert.equal(outsideDone, false, "outside query waited for the slot");
        return [a[0]!.x, b[0]!.x];
      });
      const outside = sql`select 4 as x /* value:4 */`.then((r) => {
        outsideDone = true;
        return r[0]!.x;
      });
      assert.deepEqual(await tx, [2, 3]);
      assert.equal(await outside, 4);
      assert.equal(fake.pipelined, 0);
      assert.equal(gate.stats().active, 0);
      assert.ok(fake.executed.some((q) => /^begin/i.test(q)) && fake.executed.some((q) => /^commit/i.test(q)));
    } finally {
      fake.stallPipelined = false;
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("a transaction that throws rolls back and frees its slot", LIMIT, async () => {
    fake.reset();
    const gate = createQueryGate(1, 5000);
    const sql = gateSql(open(2), gate);
    try {
      await assert.rejects(
        sql.begin(async (t) => {
          await t`select 1 as x`;
          throw new Error("boom");
        }),
        /boom/,
      );
      assert.ok(fake.executed.some((q) => /^rollback/i.test(q)));
      assert.equal(gate.stats().active, 0);
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("queue timeout rejects with the busy error and leaks nothing", LIMIT, async () => {
    fake.reset();
    const gate = createQueryGate(1, 80);
    const sql = gateSql(open(2), gate);
    try {
      // postgres.js queries are lazy: execute() starts this one now so it takes the only slot.
      const slow = sql`select 1 as x /* sleep:300 */`.execute();
      const starved = sql`select 2 as x`;
      await assert.rejects(starved, (e: unknown) => isDbQueueTimeoutError(e));
      await slow;
      assert.equal(gate.stats().active, 0);
      assert.equal(gate.stats().timeouts, 1);
      assert.ok(!fake.executed.some((q) => q === "select 2 as x"), "timed-out query was never sent");
      const [row] = await sql`select 5 as x /* value:5 */`;
      assert.equal(row!.x, 5);
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("drizzle queries and transactions run through the gate", LIMIT, async () => {
    fake.reset();
    fake.stallPipelined = true;
    const gate = createQueryGate(2, 5000);
    const sql = gateSql(open(3), gate);
    const db = drizzle(sql);
    try {
      const results = await withTimeout(
        Promise.all([
          ...Array.from({ length: 10 }, () => db.execute(dsql`select 1 as x /* sleep:5 */`)),
          db.transaction(async (tx) => {
            await tx.execute(dsql`select 1 as x /* sleep:5 */`);
            return "tx-ok";
          }),
        ]),
        5000,
      );
      assert.notEqual(results, "TIMEOUT");
      assert.equal((results as unknown[])[10], "tx-ok");
      assert.equal(fake.pipelined, 0);
      assert.equal(gate.stats().active, 0);
    } finally {
      fake.stallPipelined = false;
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });
  it("a transaction that queries the shared client still finishes when every slot is taken", LIMIT, async () => {
    fake.stallPipelined = true;
    // Pool of 2 = 1 gate slot + 1 headroom, as client.ts sizes it.
    const gate = createQueryGate(1, 800, 1);
    const sql = gateSql(open(2), gate);
    try {
      const queued = Array.from({ length: 5 }, (_, i) => sql`select ${i} as x /* sleep:5 */`.execute());
      const tx = sql.begin(async (t) => {
        await t`select 1 as x`;
        // Same mistake as helpers that call getDb()/getSql() inside a transaction.
        const [inner] = await sql`select 9 as x /* value:9 */`;
        return inner!.x;
      });
      const result = await withTimeout(tx, 3000);
      assert.equal(result, 9, "inner query ran on the headroom slot, no deadlock");
      await withTimeout(Promise.all(queued), 3000);
      assert.equal(fake.pipelined, 0);
      assert.equal(gate.stats().timeouts, 0);
      assert.equal(gate.stats().active, 0);
    } finally {
      fake.stallPipelined = false;
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });

  it("drizzle transaction using the shared db inside the callback finishes under load", LIMIT, async () => {
    const gate = createQueryGate(1, 800, 1);
    const sql = gateSql(open(2), gate);
    const db = drizzle(sql);
    try {
      const load = Array.from({ length: 8 }, () => db.execute(dsql`select 1 as x /* sleep:5 */`));
      const tx = db.transaction(async (t) => {
        await t.execute(dsql`select 1 as x`);
        await db.execute(dsql`select 2 as x /* value:2 */`);
        return "done";
      });
      assert.equal(await withTimeout(tx, 3000), "done");
      await withTimeout(Promise.all(load), 3000);
      assert.equal(gate.stats().timeouts, 0);
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  });
});
