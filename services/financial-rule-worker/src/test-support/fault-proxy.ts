/**
 * TCP proxy in front of a LOCAL PostgreSQL for fault-injection tests.
 *
 * Modes (switchable at any time; they apply to open connections too):
 *   pass       forward both ways
 *   blackhole  accept and read, forward nothing (a silent pooler / stalled network)
 *   killOnTypeFetch  forward until the client sends postgres.js's array-type
 *              lookup, then reset the connection (the U-28 trigger)
 * Plus: killAll() drops every open connection (terminated connections), and
 * stop()/start() close and reopen the listening port (refused, then restarted).
 */
import net from "node:net";

export type ProxyMode = "pass" | "blackhole" | "killOnTypeFetch";

export class FaultProxy {
  mode: ProxyMode = "pass";
  port = 0;
  accepted = 0;
  killedOnTypeFetch = 0;
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();

  constructor(
    private readonly targetHost: string,
    private readonly targetPort: number,
  ) {}

  /** Listen (on a fixed port after the first start, so clients reconnect to the same address). */
  async start(): Promise<number> {
    const server = net.createServer((client) => this.onClient(client));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", () => resolve());
    });
    this.port = (server.address() as net.AddressInfo).port;
    this.server = server;
    return this.port;
  }

  /** Close the listener and every connection: new connections are refused. */
  async stop(): Promise<void> {
    this.killAll();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  killAll(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  urlFor(databaseUrl: string): string {
    const u = new URL(databaseUrl);
    u.hostname = "127.0.0.1";
    u.port = String(this.port);
    return u.toString();
  }

  private onClient(client: net.Socket) {
    this.accepted++;
    const upstream = net.connect(this.targetPort, this.targetHost);
    this.sockets.add(client);
    this.sockets.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      this.sockets.delete(client);
      this.sockets.delete(upstream);
    };
    client.on("data", (chunk) => {
      if (this.mode === "blackhole") return;
      if (this.mode === "killOnTypeFetch" && chunk.includes("typarray")) {
        this.killedOnTypeFetch++;
        // RESET, as a pooler or network fault does (ECONNRESET at the client).
        // A clean FIN here takes postgres.js's `if (initial) return reconnect()`
        // branch instead: the lookup promise is orphaned (never settles) and the
        // client reconnects with no delay for as long as every lookup is cut.
        client.resetAndDestroy();
        drop();
        return;
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      if (this.mode === "blackhole") return;
      client.write(chunk);
    });
    client.on("error", drop);
    upstream.on("error", drop);
    client.on("close", drop);
    upstream.on("close", drop);
  }
}
