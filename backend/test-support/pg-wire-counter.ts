/**
 * Exact per-process statement counter for benchmarks on a SHARED local database.
 *
 * pg_stat_database counts every session in the database (other workstreams included) and
 * PostgreSQL 15+ flushes idle sessions' counters only every 10 s. This counter instead sits
 * between THIS process's pool and PostgreSQL as a TCP proxy and parses the frontend side of the
 * wire protocol: each `Execute` (extended protocol, one per postgres.js query) and each simple
 * `Query` message is one statement sent by this process. It also counts bytes in each direction.
 *
 *   const counter = await startPgWireCounter("127.0.0.1", 5433);
 *   process.env.DATABASE_URL = `postgres://user:pass@127.0.0.1:${counter.port}/db`;
 *   ... const before = counter.snapshot(); ...; const delta = counter.since(before);
 *
 * Plain TCP only (local development database without TLS). SSL/GSS requests are answered 'N' by
 * the server and passed through untouched.
 */
import net from "node:net";

export type WireCounts = {
  statements: number;
  /** Extended-protocol Execute messages. */
  executes: number;
  /** Simple-protocol Query messages. */
  simpleQueries: number;
  /** Bytes sent by this process to PostgreSQL / received from it. */
  bytesToServer: number;
  bytesFromServer: number;
  connections: number;
};

const zero = (): WireCounts => ({
  statements: 0,
  executes: 0,
  simpleQueries: 0,
  bytesToServer: 0,
  bytesFromServer: 0,
  connections: 0,
});

export type PgWireCounter = {
  port: number;
  snapshot(): WireCounts;
  since(prev: WireCounts): WireCounts;
  /** Resolves once no protocol message has passed for `quietMs` (max `maxMs`). */
  quiet(quietMs?: number, maxMs?: number): Promise<void>;
  close(): Promise<void>;
};

export async function startPgWireCounter(upstreamHost: string, upstreamPort: number): Promise<PgWireCounter> {
  const totals = zero();
  let lastActivity = Date.now();
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    totals.connections += 1;
    const upstream = net.connect(upstreamPort, upstreamHost);
    sockets.add(client);
    sockets.add(upstream);
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let startupDone = false;

    const parse = () => {
      for (;;) {
        if (!startupDone) {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const code = buf.readInt32BE(4);
          buf = buf.subarray(len);
          // 80877103 SSLRequest, 80877104 GSSENCRequest: another untyped startup message follows.
          if (code !== 80877103 && code !== 80877104) startupDone = true;
          continue;
        }
        if (buf.length < 5) return;
        const type = String.fromCharCode(buf[0]!);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        if (type === "E") {
          totals.executes += 1;
          totals.statements += 1;
        } else if (type === "Q") {
          totals.simpleQueries += 1;
          totals.statements += 1;
        }
        buf = buf.subarray(1 + len);
      }
    };

    client.on("data", (chunk: Buffer) => {
      lastActivity = Date.now();
      totals.bytesToServer += chunk.length;
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      parse();
      upstream.write(chunk);
    });
    upstream.on("data", (chunk: Buffer) => {
      lastActivity = Date.now();
      totals.bytesFromServer += chunk.length;
      client.write(chunk);
    });
    const end = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("close", end);
    upstream.on("close", end);
    client.on("error", end);
    upstream.on("error", end);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;

  return {
    port,
    snapshot: () => ({ ...totals }),
    since: (prev) => {
      const out = zero();
      for (const k of Object.keys(out) as Array<keyof WireCounts>) out[k] = totals[k] - prev[k];
      return out;
    },
    quiet: async (quietMs = 60, maxMs = 2_000) => {
      const start = Date.now();
      while (Date.now() - lastActivity < quietMs && Date.now() - start < maxMs) {
        await new Promise((r) => setTimeout(r, 10));
      }
    },
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
