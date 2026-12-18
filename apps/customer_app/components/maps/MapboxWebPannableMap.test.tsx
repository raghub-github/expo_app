import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import React, { act, createRef, forwardRef, useEffect, useImperativeHandle } from "react";
type TestRoot = {
  update(el: React.ReactElement): void;
  unmount(): void;
  root: { findAllByType(t: unknown): unknown[] };
};
/** react-test-renderer ships no types and @types/react-test-renderer is not a dependency. */
let TestRenderer: { create(el: React.ReactElement): TestRoot };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;

const NAWADA = { latitude: 24.88671, longitude: 85.54286 };

type Center = { latitude: number; longitude: number };
type CameraCall = { centerCoordinate: [number, number]; zoomLevel: number };

/** Stand-in for the native view. `openOn` is where the camera really ends up after mounting. */
const native = {
  openOn: null as Center | null,
  dropCommands: 0,
  center: { latitude: 0, longitude: 0 } as Center,
  calls: [] as CameraCall[],
  opening: [] as unknown[],
  map: null as null | Record<string, (e?: unknown) => void>,
  reset() {
    this.openOn = null;
    this.dropCommands = 0;
    this.calls = [];
    this.opening = [];
    this.map = null;
  },
  event(gesture = false) {
    return {
      properties: { center: [this.center.longitude, this.center.latitude], zoom: 15 },
      gestures: { isGestureActive: gesture },
    };
  },
  change(to: Center, gesture = false) {
    this.center = to;
    act(() => this.map!.onCameraChanged(this.event(gesture)));
  },
  idle() {
    act(() => this.map!.onMapIdle(this.event()));
  },
  loaded() {
    act(() => this.map!.onDidFinishLoadingMap());
  },
};

type CameraProps = {
  centerCoordinate?: [number, number];
  defaultSettings?: { centerCoordinate?: [number, number] };
};

const Camera = forwardRef<unknown, CameraProps>(function Camera(props, ref) {
  const opening = props.centerCoordinate ?? props.defaultSettings?.centerCoordinate ?? [0, 0];
  native.opening.push(opening);
  useImperativeHandle(ref, () => ({
    setCamera(opts: CameraCall) {
      native.calls.push(opts);
      if (native.dropCommands > 0) {
        native.dropCommands -= 1;
        return;
      }
      native.center = { latitude: opts.centerCoordinate[1], longitude: opts.centerCoordinate[0] };
    },
  }));
  useEffect(() => {
    native.center = native.openOn ?? {
      latitude: opening[1],
      longitude: opening[0],
    };
  }, []);
  return null;
});

const MapView = forwardRef<unknown, Record<string, never> & { children?: React.ReactNode }>(
  function MapView(props, ref) {
    native.map = props as never;
    useImperativeHandle(ref, () => ({
      getCenter: async () => [native.center.longitude, native.center.latitude],
    }));
    return <>{props.children}</>;
  }
);

const Nothing = () => null;

let MapboxWebPannableMap: typeof import("./MapboxWebPannableMap").MapboxWebPannableMap;

before(async () => {
  ({ default: TestRenderer } = (await import("react-test-renderer" as string)) as {
    default: typeof TestRenderer;
  });
  mock.module("react-native", {
    namedExports: {
      StyleSheet: { create: (s: unknown) => s },
      View: (p: { children?: React.ReactNode }) => <>{p.children}</>,
    },
  });
  mock.module("react-native-webview", { namedExports: { WebView: Nothing } });
  mock.module("@/config/env", { namedExports: { getConfig: () => ({ mapboxAccessToken: "pk.test" }) } });
  mock.module("@/lib/customer-map-assets", {
    namedExports: { MAPBOX_RIDE_STYLE: "style", MAPBOX_GL_VERSION: "0" },
  });
  mock.module("@/components/maps/CustomerMapUnavailable", {
    namedExports: { CustomerMapUnavailable: Nothing },
  });
  mock.module("@/components/maps/native-map-shared", {
    namedExports: {
      NATIVE_MAP_STYLE: "style",
      SnapDot: Nothing,
      circlePolygon: () => null,
      nativeMapUnavailableReason: () => null,
      renderNativeMarker: () => null,
      useCustomerNativeMapbox: () => ({
        MapView,
        Camera,
        ShapeSource: Nothing,
        FillLayer: Nothing,
        LineLayer: Nothing,
      }),
    },
  });
  ({ MapboxWebPannableMap } = await import("./MapboxWebPannableMap"));
});

describe("MapboxWebPannableMap", () => {
  let root: { update(el: React.ReactElement): void; unmount(): void };
  let changes: Center[];
  let completes: Center[];
  const region = { ...NAWADA, latitudeDelta: 0.008, longitudeDelta: 0.008 };
  const mapRef = createRef<{ animateToRegion?: (r: typeof region) => void }>();

  const element = () => (
    <MapboxWebPannableMap
      ref={mapRef as never}
      // A fresh object each render, as ride-map.tsx passes it.
      initialRegion={{ ...region }}
      onRegionChange={(r) => changes.push(r)}
      onRegionChangeComplete={(r) => completes.push(r)}
    />
  );
  const mount = () => act(() => void (root = TestRenderer.create(element())));
  const wait = async (ms: number) => {
    await act(async () => {
      mock.timers.tick(ms);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  };

  beforeEach(() => {
    native.reset();
    changes = [];
    completes = [];
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  });
  afterEach(() => {
    act(() => root.unmount());
    mock.timers.reset();
  });

  it("brings a map that opened on the equator home, and tells the screen nothing about it", async () => {
    native.openOn = { latitude: 0, longitude: NAWADA.longitude };
    mount();
    native.change(native.center);
    assert.equal(native.calls.length, 1);
    assert.deepEqual(native.calls[0]!.centerCoordinate, [NAWADA.longitude, NAWADA.latitude]);
    await wait(200);
    native.loaded();
    native.idle();
    await wait(1_000);
    assert.deepEqual(native.center, NAWADA);
    assert.equal(native.calls.length, 1);
    assert.deepEqual([changes, completes], [[], []]);
  });

  it("keeps repairing when the first commands never reach the map", async () => {
    native.openOn = { latitude: 0, longitude: NAWADA.longitude };
    native.dropCommands = 2;
    mount();
    native.change(native.center);
    // No further camera events: only the map's own re-check can notice.
    for (let i = 0; i < 5; i++) await wait(200);
    assert.deepEqual(native.center, NAWADA);
    assert.equal(native.calls.length, 3);
    assert.deepEqual(completes, []);
  });

  it("repairs on load even if no camera event ever arrived", async () => {
    native.openOn = { latitude: 0, longitude: NAWADA.longitude };
    mount();
    native.loaded();
    await wait(0);
    assert.deepEqual(native.center, NAWADA);
  });

  it("does not answer a resize, so a panel that reacts to lookups cannot loop", async () => {
    mount();
    native.change(native.center);
    native.loaded();
    for (let i = 0; i < 50; i++) {
      native.change(native.center);
      native.idle();
      await wait(200);
    }
    assert.deepEqual([changes, completes, native.calls], [[], [], []]);
  });

  it("reports a real drag once it settles", async () => {
    mount();
    native.change(native.center);
    native.loaded();
    native.change({ latitude: 24.888, longitude: 85.545 }, true);
    native.change({ latitude: 24.8885, longitude: 85.5455 });
    native.idle();
    native.idle();
    assert.equal(changes.length, 2);
    assert.deepEqual(completes, [{ latitude: 24.8885, longitude: 85.5455 }]);
    assert.equal(native.calls.length, 0);
  });

  it("moves where the app asks, without echoing it back as a user move", async () => {
    mount();
    native.change(native.center);
    native.loaded();
    const patna = { latitude: 25.5941, longitude: 85.1376 };
    act(() => mapRef.current!.animateToRegion!({ ...region, ...patna }));
    native.change(patna);
    await wait(600);
    native.idle();
    assert.deepEqual(native.center, patna);
    assert.deepEqual([changes, completes], [[], []]);
  });

  it("honours a move that was asked for before the map could take it", async () => {
    native.dropCommands = 1;
    mount();
    const patna = { latitude: 25.5941, longitude: 85.1376 };
    act(() => mapRef.current!.animateToRegion!({ ...region, ...patna }));
    await wait(900);
    native.loaded();
    await wait(200);
    assert.deepEqual(native.center, patna);
    assert.deepEqual(completes, []);
  });

  it("never rebuilds the camera prop on re-render, which would fight the user's pan", () => {
    mount();
    const first = native.opening[0];
    for (let i = 0; i < 5; i++) act(() => root.update(element()));
    assert.ok(native.opening.length >= 1);
    assert.ok(native.opening.every((c) => c === first));
  });
});
