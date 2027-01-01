import { test } from "node:test";
import assert from "node:assert/strict";
import { printHtmlDocument } from "./printHtmlDocument";

/** Just enough DOM: a frame whose print() opens a "window" that the test closes. */
function fakeDom() {
  const log: string[] = [];
  const closers: Array<() => void> = [];
  const frames = new Set<object>();
  const g = globalThis as Record<string, unknown>;
  g.document = {
    createElement: () => {
      const listeners: Array<() => void> = [];
      const frame = {
        style: {},
        setAttribute: () => undefined,
        remove: () => void frames.delete(frame),
        contentWindow: {
          document: { open: () => undefined, close: () => undefined, write: (h: string) => log.push(`write ${h}`) },
          addEventListener: (_: string, fn: () => void) => listeners.push(fn),
          focus: () => undefined,
          print: () => {
            log.push("print");
            closers.push(() => listeners.forEach((fn) => fn()));
          },
        },
      };
      return frame;
    },
    body: { appendChild: (f: object) => frames.add(f) },
  };
  return { log, closers, frames };
}

test("two rapid orders open one print window at a time, each once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = fakeDom();
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  let finished = 0;
  const queue = (async () => {
    for (const order of ["A", "B"]) {
      await printHtmlDocument(order);
      finished++;
    }
  })();
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(dom.log, ["write A", "print"]);
  assert.equal(finished, 0, "B waits while A's window is open");
  dom.closers[0]!();
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(dom.log, ["write A", "print", "write B", "print"]);
  dom.closers[1]!();
  await queue;
  assert.equal(finished, 2);
  assert.equal(dom.frames.size, 0);
});

test("a browser that never says the window closed does not block the next order for ever", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fakeDom();
  const p = printHtmlDocument("A");
  t.mock.timers.tick(1000);
  t.mock.timers.tick(60_000);
  await p;
});
