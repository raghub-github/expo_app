import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  JS_ERROR_QUEUE_KEY,
  JS_ERROR_QUEUE_MAX,
  createJsErrorQueue,
  type KeyValueStorage,
} from "./jsErrorQueue";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: KeyValueStorage = {
    getItem: async (k) => {
      await new Promise((r) => setTimeout(r, 1)); // async like AsyncStorage
      return data.has(k) ? data.get(k)! : null;
    },
    setItem: async (k, v) => {
      await new Promise((r) => setTimeout(r, 1));
      data.set(k, v);
    },
  };
  return { storage, data };
}

describe("jsErrorQueue", () => {
  it("keeps every error when several arrive at once (serialised writes)", async () => {
    const { storage } = memoryStorage();
    const q = createJsErrorQueue(storage);
    await Promise.all([
      q.enqueue({ timestamp: 1, source: "uncaught", message: "a" }),
      q.enqueue({ timestamp: 2, source: "uncaught", message: "b" }),
      q.enqueue({ timestamp: 3, source: "app-root", message: "c" }),
    ]);
    assert.deepEqual(
      (await q.snapshot()).map((e) => e.message),
      ["a", "b", "c"]
    );
  });

  it("suppresses the same error repeating within 60s (render loops)", async () => {
    const q = createJsErrorQueue(memoryStorage().storage);
    await q.enqueue({ timestamp: 1_000, source: "uncaught", message: "loop" });
    await q.enqueue({ timestamp: 2_000, source: "uncaught", message: "loop" });
    await q.enqueue({ timestamp: 70_000, source: "uncaught", message: "loop" });
    assert.equal((await q.snapshot()).length, 2);
  });

  it(`caps the queue at ${JS_ERROR_QUEUE_MAX}, keeping the newest`, async () => {
    const q = createJsErrorQueue(memoryStorage().storage);
    for (let i = 0; i < 14; i++) {
      await q.enqueue({ timestamp: i, source: "uncaught", message: `m${i}` });
    }
    const list = await q.snapshot();
    assert.equal(list.length, JS_ERROR_QUEUE_MAX);
    assert.equal(list[0].message, "m4");
    assert.equal(list[list.length - 1].message, "m13");
  });

  it("ack removes only what was uploaded; errors queued meanwhile stay", async () => {
    const q = createJsErrorQueue(memoryStorage().storage);
    await q.enqueue({ timestamp: 1, source: "uncaught", message: "old" });
    const sent = await q.snapshot();
    await q.enqueue({ timestamp: 2, source: "uncaught", message: "new" });
    await q.ack(sent);
    assert.deepEqual(
      (await q.snapshot()).map((e) => e.message),
      ["new"]
    );
  });

  it("clips fields and fills blanks", async () => {
    const q = createJsErrorQueue(memoryStorage().storage);
    await q.enqueue({ timestamp: 5.7, source: "s".repeat(200), message: "", stack: "x".repeat(20_000), fatal: true });
    const [e] = await q.snapshot();
    assert.equal(e.timestamp, 5);
    assert.equal(e.source.length, 80);
    assert.equal(e.message, "(no message)");
    assert.equal(e.stack?.length, 8_000);
    assert.equal(e.fatal, true);
  });

  it("survives corrupt storage and failing storage without throwing", async () => {
    const corrupt = createJsErrorQueue(memoryStorage({ [JS_ERROR_QUEUE_KEY]: "{not json" }).storage);
    assert.deepEqual(await corrupt.snapshot(), []);
    await corrupt.enqueue({ timestamp: 1, source: "uncaught", message: "after corrupt" });
    assert.equal((await corrupt.snapshot()).length, 1);

    const broken = createJsErrorQueue({
      getItem: async () => {
        throw new Error("disk");
      },
      setItem: async () => {
        throw new Error("disk");
      },
    });
    await broken.enqueue({ timestamp: 1, source: "uncaught", message: "x" });
    assert.deepEqual(await broken.snapshot(), []);
    await broken.ack([{ timestamp: 1, source: "uncaught", message: "x" }]);
  });

  it("drops malformed stored entries", async () => {
    const q = createJsErrorQueue(
      memoryStorage({
        [JS_ERROR_QUEUE_KEY]: JSON.stringify([{ timestamp: 1, source: "a", message: "ok" }, { foo: 1 }, null]),
      }).storage
    );
    assert.deepEqual(
      (await q.snapshot()).map((e) => e.message),
      ["ok"]
    );
  });
});
