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
 * It also parses the server side for CommandComplete: `writes()` sums the rows each INSERT,
 * UPDATE and DELETE reported, keyed "<COMMAND> <table>" (the table is read from the statement
 * text bound to that Execute). Data-modifying CTEs report as SELECT and are not counted.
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

/** Rows written by this process, keyed "UPDATE merchant_stores", "INSERT orders_core", ... */
export type WriteCounts = Record<string, number>;

function cstring(buf: Buffer, at: number): { value: string; next: number } {
  const end = buf.indexOf(0, at);
  const stop = end < 0 ? buf.length : end;
  return { value: buf.toString("utf8", at, stop), next: stop + 1 };
}

const WRITE_TAG = /^(INSERT|UPDATE|DELETE|MERGE)\b(?:.*\s)?(\d+)$/;
const WRITE_TARGET = /\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\s+(?:ONLY\s+)?("?[\w$]+"?(?:\."?[\w$]+"?)?)/i;

/** Table a write statement targets ("public." and quotes dropped), or "?" when not found. */
export function writeTargetTable(statement: string): string {
  const m = WRITE_TARGET.exec(statement);
  return m ? m[1]!.replace(/"/g, "").replace(/^public\./i, "") : "?";
}

export type PgWireCounter = {
  port: number;
  snapshot(): WireCounts;
  since(prev: WireCounts): WireCounts;
  /** Rows written so far by INSERT/UPDATE/DELETE, per command and table. */
  writes(): WriteCounts;
  /** Rows written since an earlier `writes()` snapshot (keys with 0 rows omitted). */
  writesSince(prev: WriteCounts): WriteCounts;
  /** Resolves once no protocol message has passed for `quietMs` (max `maxMs`). */
  quiet(quietMs?: number, maxMs?: number): Promise<void>;
  close(): Promise<void>;
};

export async function startPgWireCounter(upstreamHost: string, upstreamPort: number): Promise<PgWireCounter> {
  const totals = zero();
  const written: WriteCounts = {};
  let lastActivity = Date.now();
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    totals.connections += 1;
    const upstream = net.connect(upstreamPort, upstreamHost);
    sockets.add(client);
    sockets.add(upstream);
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let startupDone = false;
    // Statement text per prepared name (unnamed = ""), the text bound by the last Bind, the
    // Executes since the last Sync, and the Sync groups still waiting for ReadyForQuery.
    const statements = new Map<string, string>();
    let bound = "";
    let pendingExecutes: string[] = [];
    const groups: Array<{ texts: string[]; next: number; simple: boolean }> = [];
    let serverBuf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let sslAnswerPending = false;

    const record = (tag: string, text: string) => {
      const m = WRITE_TAG.exec(tag);
      if (!m) return;
      const rows = Number(m[2]);
      if (!rows) return;
      const key = `${m[1]} ${writeTargetTable(text)}`;
      written[key] = (written[key] ?? 0) + rows;
    };

    const parseServer = () => {
      for (;;) {
        if (sslAnswerPending) {
          if (serverBuf.length < 1) return;
          serverBuf = serverBuf.subarray(1);
          sslAnswerPending = false;
          continue;
        }
        if (serverBuf.length < 5) return;
        const type = String.fromCharCode(serverBuf[0]!);
        const len = serverBuf.readInt32BE(1);
        if (serverBuf.length < 1 + len) return;
        const body = serverBuf.subarray(5, 1 + len);
        const group = groups[0];
        if (type === "C") {
          const text = group ? (group.simple ? group.texts[0] : group.texts[group.next++]) ?? "" : "";
          record(cstring(body, 0).value, text);
        } else if (type === "E" || type === "I") {
          if (group && !group.simple) group.next += 1;
        } else if (type === "Z") {
          groups.shift();
        }
        serverBuf = serverBuf.subarray(1 + len);
      }
    };

    const parse = () => {
      for (;;) {
        if (!startupDone) {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const code = buf.readInt32BE(4);
          buf = buf.subarray(len);
          // 80877103 SSLRequest, 80877104 GSSENCRequest: another untyped startup message follows,
          // and the server answers with one untyped byte first.
          if (code !== 80877103 && code !== 80877104) startupDone = true;
          else sslAnswerPending = true;
          continue;
        }
        if (buf.length < 5) return;
        const type = String.fromCharCode(buf[0]!);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        const body = buf.subarray(5, 1 + len);
        if (type === "E") {
          totals.executes += 1;
          totals.statements += 1;
          pendingExecutes.push(bound);
        } else if (type === "Q") {
          totals.simpleQueries += 1;
          totals.statements += 1;
          groups.push({ texts: [cstring(body, 0).value], next: 0, simple: true });
        } else if (type === "P") {
          const name = cstring(body, 0);
          statements.set(name.value, cstring(body, name.next).value);
        } else if (type === "B") {
          const portal = cstring(body, 0);
          bound = statements.get(cstring(body, portal.next).value) ?? "";
        } else if (type === "S") {
          groups.push({ texts: pendingExecutes, next: 0, simple: false });
          pendingExecutes = [];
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
      serverBuf = serverBuf.length ? Buffer.concat([serverBuf, chunk]) : chunk;
      parseServer();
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
    writes: () => ({ ...written }),
    writesSince: (prev) => {
      const out: WriteCounts = {};
      for (const [k, v] of Object.entries(written)) {
        const d = v - (prev[k] ?? 0);
        if (d) out[k] = d;
      }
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
