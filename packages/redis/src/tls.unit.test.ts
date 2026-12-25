/**
 * redisTlsOptions: option building (pure) and real TLS handshakes against a
 * local TLS server that speaks just enough RESP for PING. The handshake cases
 * need the openssl CLI to mint a throwaway CA; they skip when it is missing.
 *
 *   node --import tsx --test src/tls.unit.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:tls";
import type { AddressInfo } from "node:net";
import * as IORedisNs from "ioredis";
import type { Redis as RedisInstance, RedisOptions } from "ioredis";
import { parsePemCertificates, redisTlsOptions, RedisTlsConfigError } from "./tls.js";

const RedisCtor = (IORedisNs as unknown as { default: new (url: string, o?: RedisOptions) => RedisInstance }).default;

const SECRET = "pw-must-not-leak";
const CERT = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
const noFile = () => {
  throw new Error("no file reads expected");
};

test("redis:// gets no TLS options", () => {
  assert.deepEqual(redisTlsOptions(`redis://default:${SECRET}@cache.example.com:6379`, {}, noFile), {});
});

test("REDIS_TLS_REQUIRED refuses a plaintext URL without echoing it", () => {
  for (const url of [`redis://default:${SECRET}@cache.example.com:6379`, `not a url ${SECRET}`]) {
    assert.throws(
      () => redisTlsOptions(url, { REDIS_TLS_REQUIRED: "true" }, noFile),
      (err: unknown) => err instanceof RedisTlsConfigError && !String((err as Error).message).includes(SECRET),
    );
  }
});

test("an unparseable URL is left to ioredis when TLS is not required", () => {
  assert.deepEqual(redisTlsOptions("127.0.0.1:6379", {}, noFile), {});
});

test("rediss:// always verifies, TLS 1.2+, SNI from the URL host", () => {
  const { tls } = redisTlsOptions(`rediss://default:${SECRET}@cache.example.com:12345`, {}, noFile);
  assert.deepEqual(tls, { rejectUnauthorized: true, minVersion: "TLSv1.2", servername: "cache.example.com" });
});

test("no servername for an IP host unless REDIS_TLS_SERVERNAME is set", () => {
  assert.equal(redisTlsOptions("rediss://10.0.0.5:6379", {}, noFile).tls?.servername, undefined);
  assert.equal(redisTlsOptions("rediss://[::1]:6379", {}, noFile).tls?.servername, undefined);
  assert.equal(
    redisTlsOptions("rediss://10.0.0.5:6379", { REDIS_TLS_SERVERNAME: "cache.example.com" }, noFile).tls?.servername,
    "cache.example.com",
  );
});

test("CA bundle from a file: only the listed certificates are trusted", () => {
  const bundle = CERT("QUFB") + "junk between\r\n" + CERT("QkJC");
  const { tls } = redisTlsOptions("rediss://cache.example.com:1", { REDIS_TLS_CA_FILE: "/run/secrets/redis_ca.pem" }, (p) => {
    assert.equal(p, "/run/secrets/redis_ca.pem");
    return bundle;
  });
  assert.equal(tls?.ca?.length, 2);
  assert.ok(tls?.ca?.every((c) => c.startsWith("-----BEGIN CERTIFICATE-----") && c.endsWith("-----END CERTIFICATE-----")));
});

test("CA bundle inline with \\n escapes", () => {
  const inline = CERT("QUFB").replace(/\n/g, "\\n");
  assert.equal(redisTlsOptions("rediss://h.example:1", { REDIS_TLS_CA_PEM: inline }, noFile).tls?.ca?.length, 1);
  assert.equal(parsePemCertificates(inline)[0], CERT("QUFB").trimEnd());
});

test("CA misconfiguration fails closed", () => {
  const url = `rediss://default:${SECRET}@h.example:1`;
  const cases: Array<[Record<string, string>, (p: string) => string]> = [
    [{ REDIS_TLS_CA_FILE: "/x", REDIS_TLS_CA_PEM: CERT("QUFB") }, noFile],
    [{ REDIS_TLS_CA_FILE: "/missing" }, () => { throw new Error("ENOENT"); }],
    [{ REDIS_TLS_CA_FILE: "/empty" }, () => "not a certificate"],
    [{ REDIS_TLS_CA_PEM: "-----BEGIN CERTIFICATE-----" }, noFile],
  ];
  for (const [env, read] of cases) {
    assert.throws(
      () => redisTlsOptions(url, env, read),
      (err: unknown) => err instanceof RedisTlsConfigError && !String((err as Error).message).includes(SECRET),
    );
  }
});

test("the four copies of the TLS helper are identical", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const canonical = read("./tls.ts");
  for (const rel of [
    "../../../dashboard/src/lib/redis-tls.ts",
    "../../../partnersite/src/lib/redis-tls.ts",
    "../../../cxsite/lib/server/redis-tls.ts",
  ]) {
    assert.equal(read(rel), canonical, `${rel} differs from packages/redis/src/tls.ts`);
  }
});

// ---------- real handshakes ----------

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

type Pki = { dir: string; ca: string; otherCa: string; key: string; cert: string };

function mintPki(): Pki {
  const dir = mkdtempSync(join(tmpdir(), "gm-redis-tls-"));
  const p = (n: string) => join(dir, n);
  const run = (args: string[]) => execFileSync("openssl", args, { stdio: "ignore", cwd: dir });
  // Explicit config files: the platform default config may add its own CA
  // extensions, and a duplicated extension makes the CA unusable.
  const caConfig = (cn: string) =>
    `[req]\ndistinguished_name = dn\nx509_extensions = ext\nprompt = no\n[dn]\nCN = ${cn}\n` +
    "[ext]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign,cRLSign\nsubjectKeyIdentifier = hash\n";
  writeFileSync(p("ca.cnf"), caConfig("gm-test-ca"));
  writeFileSync(p("other.cnf"), caConfig("gm-other-ca"));
  writeFileSync(p("server.cnf"), "[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = localhost\n");
  writeFileSync(p("ext.cnf"), "subjectAltName = DNS:localhost\nbasicConstraints = CA:FALSE\nauthorityKeyIdentifier = keyid\n");
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", p("ca.key"), "-out", p("ca.pem"), "-days", "2", "-config", p("ca.cnf")]);
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", p("other.key"), "-out", p("other.pem"), "-days", "2", "-config", p("other.cnf")]);
  run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", p("server.key"), "-out", p("server.csr"), "-config", p("server.cnf")]);
  run(["x509", "-req", "-in", p("server.csr"), "-CA", p("ca.pem"), "-CAkey", p("ca.key"), "-CAcreateserial", "-out", p("server.pem"), "-days", "2", "-extfile", p("ext.cnf")]);
  return { dir, ca: p("ca.pem"), otherCa: p("other.pem"), key: p("server.key"), cert: p("server.pem") };
}

/** One complete RESP array command at the start of `buf`, or null if incomplete. */
function takeRespCommand(buf: string): { name: string; consumed: number } | null {
  const lineEnd = (from: number) => buf.indexOf("\r\n", from);
  if (!buf.startsWith("*")) return null;
  let at = lineEnd(0);
  if (at < 0) return null;
  const count = Number(buf.slice(1, at));
  let pos = at + 2;
  let name = "";
  for (let i = 0; i < count; i++) {
    at = lineEnd(pos);
    if (at < 0 || buf[pos] !== "$") return null;
    const len = Number(buf.slice(pos + 1, at));
    const start = at + 2;
    if (buf.length < start + len + 2) return null;
    if (i === 0) name = buf.slice(start, start + len).toUpperCase();
    pos = start + len + 2;
  }
  return { name, consumed: pos };
}

function startRespServer(pki: Pki): Promise<{ server: Server; port: number; sockets: Set<import("node:net").Socket> }> {
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer({ key: readFileSync(pki.key), cert: readFileSync(pki.cert) }, (socket) => {
    // Answers every RESP command in order (ioredis sends CLIENT SETINFO on connect): PING -> PONG, else OK.
    let pending = "";
    socket.on("data", (buf) => {
      pending += buf.toString("latin1");
      for (;;) {
        const command = takeRespCommand(pending);
        if (!command) break;
        pending = pending.slice(command.consumed);
        socket.write(command.name === "PING" ? "+PONG\r\n" : "+OK\r\n");
      }
    });
    socket.on("error", () => undefined);
  });
  server.on("connection", (raw) => {
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
  });
  server.on("tlsClientError", () => undefined);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port, sockets })));
}

async function tryPing(url: string, env: Record<string, string>): Promise<{ ok: true } | { ok: false; code: string }> {
  const client = new RedisCtor(url, {
    lazyConnect: true,
    enableReadyCheck: false,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    connectTimeout: 3000,
    commandTimeout: 3000,
    ...redisTlsOptions(url, env),
  });
  let lastError: (Error & { code?: string }) | null = null;
  client.on("error", (e: Error & { code?: string }) => {
    lastError = e;
  });
  try {
    await client.connect();
    assert.equal(await client.ping(), "PONG");
    return { ok: true };
  } catch (e) {
    const err = (lastError ?? e) as Error & { code?: string };
    return { ok: false, code: err.code ?? err.message };
  } finally {
    client.disconnect();
  }
}

test("handshakes: the configured CA verifies; anything else is refused", { skip: !hasOpenssl() && "openssl CLI not found" }, async () => {
  const pki = mintPki();
  const { server, port, sockets } = await startRespServer(pki);
  const url = `rediss://127.0.0.1:${port}`;
  const savedNodeTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    // 1. The CA bundle + the certificate's host name: connects.
    assert.deepEqual(await tryPing(url, { REDIS_TLS_CA_FILE: pki.ca, REDIS_TLS_SERVERNAME: "localhost" }), { ok: true });

    // 2. Node's default CA store does not know the private CA: refused.
    const noCa = await tryPing(url, { REDIS_TLS_SERVERNAME: "localhost" });
    assert.equal(noCa.ok, false);

    // 3. A different CA: refused.
    const wrongCa = await tryPing(url, { REDIS_TLS_CA_FILE: pki.otherCa, REDIS_TLS_SERVERNAME: "localhost" });
    assert.equal(wrongCa.ok, false);

    // 4. Right CA, wrong host name: refused.
    const wrongHost = await tryPing(url, { REDIS_TLS_CA_FILE: pki.ca, REDIS_TLS_SERVERNAME: "cache.example.com" });
    assert.deepEqual(wrongHost, { ok: false, code: "ERR_TLS_CERT_ALTNAME_INVALID" });

    // 5. NODE_TLS_REJECT_UNAUTHORIZED=0 does not switch verification off.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    const globalOff = await tryPing(url, { REDIS_TLS_SERVERNAME: "localhost" });
    assert.equal(globalOff.ok, false);
  } finally {
    if (savedNodeTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = savedNodeTls;
    for (const sock of sockets) sock.destroy();
    await new Promise((r) => server.close(r));
    rmSync(pki.dir, { recursive: true, force: true });
  }
});
