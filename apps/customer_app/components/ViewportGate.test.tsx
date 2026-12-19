import { afterEach, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";

type TestRoot = { update(el: React.ReactElement): void; unmount(): void };
/** react-test-renderer ships no types and @types/react-test-renderer is not a dependency. */
let TestRenderer: { create(el: React.ReactElement): TestRoot };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
/** tsx compiles JSX with the classic runtime; the app bundler uses the automatic one. */
(globalThis as unknown as { React: typeof React }).React = React;

/** Window-relative Y every host reports; the screen is 800px tall. */
const screen = { hostY: 5000 };

class FakeView extends React.Component<{ children?: React.ReactNode }> {
  measureInWindow(cb: (x: number, y: number, w: number, h: number) => void) {
    cb(0, screen.hostY, 100, 50);
  }
  render() {
    return React.createElement(React.Fragment, null, this.props.children);
  }
}

mock.module("react-native", {
  namedExports: {
    View: FakeView,
    Dimensions: { get: () => ({ width: 400, height: 800 }) },
  },
});

let gate: typeof import("./ViewportGate");

before(async () => {
  ({ default: TestRenderer } = (await import("react-test-renderer" as string)) as {
    default: typeof TestRenderer;
  });
  gate = await import("./ViewportGate");
});

const intervals = { created: 0, cleared: 0 };

function trackTimers() {
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  mock.method(globalThis, "setInterval", ((fn: () => void, ms?: number) => {
    intervals.created += 1;
    return realSet(fn, ms);
  }) as typeof setInterval);
  mock.method(globalThis, "clearInterval", ((id: ReturnType<typeof setInterval>) => {
    intervals.cleared += 1;
    return realClear(id);
  }) as typeof clearInterval);
}

afterEach(() => {
  mock.restoreAll();
  intervals.created = 0;
  intervals.cleared = 0;
  screen.hostY = 5000;
});

function renderGates(count: number, mounted: string[]) {
  const children = Array.from({ length: count }, (_, i) =>
    React.createElement(gate.ViewportGate, {
      key: i,
      placeholderHeight: 50,
      onVisible: () => mounted.push(`gate-${i}`),
      children: `content-${i}`,
    })
  );
  let root!: TestRoot;
  act(() => {
    root = TestRenderer.create(React.createElement(React.Fragment, null, children));
  });
  return root;
}

describe("ViewportGate shared ticker", () => {
  it("runs one timer for many pending gates and mounts them once they scroll into view", async () => {
    trackTimers();
    const mounted: string[] = [];
    const root = renderGates(12, mounted);
    try {
      assert.equal(gate.__pendingViewportCheckCount(), 12, "every off-screen gate is waiting");
      assert.equal(intervals.created, 1, "one shared timer, not one per gate");
      assert.deepEqual(mounted, []);

      screen.hostY = 300; // scrolled into view
      await act(async () => {
        await new Promise((r) => setTimeout(r, gate.VIEWPORT_GATE_POLL_MS + 80));
      });

      assert.equal(mounted.length, 12, "every gate mounted on the next shared tick");
      assert.equal(gate.__pendingViewportCheckCount(), 0);
      assert.equal(intervals.cleared, 1, "timer stops once nothing is waiting");
    } finally {
      // Unmount even when an assertion fails, so no gate timer keeps the run alive.
      act(() => root.unmount());
    }
  });

  it("releases the timer when pending gates unmount before becoming visible", () => {
    trackTimers();
    const mounted: string[] = [];
    const root = renderGates(5, mounted);
    try {
      assert.equal(gate.__pendingViewportCheckCount(), 5);
    } finally {
      act(() => root.unmount());
    }
    assert.equal(gate.__pendingViewportCheckCount(), 0);
    assert.equal(intervals.created, 1);
    assert.equal(intervals.cleared, 1);
    assert.deepEqual(mounted, []);
  });

  it("eager gates never join the ticker", () => {
    trackTimers();
    let root!: TestRoot;
    act(() => {
      root = TestRenderer.create(
        React.createElement(gate.ViewportGate, { eager: true, children: "hero" })
      );
    });
    assert.equal(gate.__pendingViewportCheckCount(), 0);
    assert.equal(intervals.created, 0);
    act(() => root.unmount());
  });
});
