import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import React, { act, forwardRef, useEffect, useImperativeHandle } from "react";
type TestRoot = {
  update(el: React.ReactElement): void;
  unmount(): void;
  root: { findAllByType(t: unknown): unknown[] };
};
/** react-test-renderer ships no types and @types/react-test-renderer is not a dependency. */
let TestRenderer: { create(el: React.ReactElement): TestRoot };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;

const RIDER = { lat: 24.88671, lng: 85.54286 };
const STORE = { storeId: 1, name: "Store", lat: 24.887, lng: 85.543, isOpen: true };

type CameraProps = {
  centerCoordinate?: [number, number];
  defaultSettings?: { centerCoordinate?: [number, number]; zoomLevel?: number };
};
type MapProps = {
  children?: React.ReactNode;
  onDidFinishLoadingMap: () => void;
  onCameraChanged: (e: { properties: { zoom: number } }) => void;
};

/** Stand-in for the native view. With `openOnEquator`, a new map loses its latitude, as on Android. */
const native = {
  openOnEquator: false,
  mounts: 0,
  renders: 0,
  center: [0, 0] as [number, number],
  commands: 0,
  openings: [] as (CameraProps["centerCoordinate"] | undefined)[],
  map: null as MapProps | null,
  reset() {
    Object.assign(this, { openOnEquator: false, mounts: 0, renders: 0, commands: 0, openings: [], map: null });
  },
  load() {
    act(() => this.map!.onDidFinishLoadingMap());
  },
  zoom(zoom: number) {
    act(() => this.map!.onCameraChanged({ properties: { zoom } }));
  },
};

const Camera = forwardRef<unknown, CameraProps>(function Camera(props, ref) {
  const opening = props.centerCoordinate ?? props.defaultSettings?.centerCoordinate;
  native.openings.push(opening);
  useImperativeHandle(ref, () => ({
    setCamera(opts: { centerCoordinate: [number, number] }) {
      native.commands += 1;
      native.center = opts.centerCoordinate;
    },
  }));
  useEffect(() => {
    native.mounts += 1;
    native.center = opening ? [opening[0], native.openOnEquator ? 0 : opening[1]] : [0, 0];
  }, []);
  return null;
});

const Pass = (p: { children?: React.ReactNode }) => <>{p.children}</>;
const Nothing = () => null;
const StorePin = () => null;

const Mapbox = {
  MapView: (props: MapProps) => {
    native.map = props;
    native.renders += 1;
    return <>{props.children}</>;
  },
  Camera,
  MarkerView: Pass,
  ShapeSource: Nothing,
  FillLayer: Nothing,
  LineLayer: Nothing,
  CircleLayer: Nothing,
  SymbolLayer: Nothing,
};

let RiderMapView: React.ComponentType<Record<string, unknown>>;

before(async () => {
  ({ default: TestRenderer } = (await import("react-test-renderer" as string)) as {
    default: typeof TestRenderer;
  });
  mock.module("react-native", {
    namedExports: {
      Platform: { OS: "android" },
      StyleSheet: { create: (s: unknown) => s, absoluteFillObject: {} },
      Text: Nothing,
      View: Pass,
    },
  });
  mock.module("expo-constants", { defaultExport: { appOwnership: null } });
  const stubs: [string, Record<string, unknown>][] = [
    ["@/src/services/maps/mapbox", { getMapboxModule: () => Mapbox, isMapboxAvailable: () => true }],
    ["@/src/lib/mapbox-env", { resolveMapboxPublicToken: () => "pk.test" }],
    ["@/src/components/maps/MapboxUnavailablePanel", { MapboxUnavailablePanel: Nothing }],
    ["@/src/components/home/YouRiderMarker", { YouRiderMarker: Nothing }],
    ["@/src/components/home/StoreMapPin", { StoreMapPin: StorePin }],
    ["@/src/components/home/RiderRadarPulse", { RiderRadarPulse: Nothing }],
    ["@/src/theme", { colors: new Proxy({}, { get: () => new Proxy({}, { get: () => "#000" }) }) }],
    ["@/src/lib/map-assets", { MAPBOX_HOME_STYLE: "style", HOME_MAP_ZOOM: 15 }],
    ["@/src/lib/map-debug", { mapLog: () => {} }],
    // Native GPS, only reached by readLatestRiderGps(), which this component does not call.
    ["@/src/services/location/locationTracker", { getSharedLocationEngine: Nothing }],
    ["@/src/stores/riderLocationStore", { useRiderLocationStore: Nothing }],
  ];
  for (const [path, namedExports] of stubs) mock.module(path, { namedExports });
  ({ RiderMapView } = (await import("./RiderMapView")) as unknown as {
    RiderMapView: React.ComponentType<Record<string, unknown>>;
  });
});

describe("RiderMapView", () => {
  let root: {
    update(el: React.ReactElement): void;
    unmount(): void;
    root: { findAllByType(t: unknown): unknown[] };
  };
  const orders: never[] = [];
  const stores = [STORE];
  const show = (props: Record<string, unknown> = {}) => {
    const el = <RiderMapView riderLocation={RIDER} orders={orders} nearbyStores={stores} {...props} />;
    act(() => {
      if (root) root.update(el);
      else root = TestRenderer.create(el) as typeof root;
    });
  };
  const riderCenter = [RIDER.lng, RIDER.lat];

  beforeEach(() => native.reset());
  afterEach(() => {
    act(() => root.unmount());
    root = undefined as never;
  });

  // First in the file: later tests leave a remembered centre behind.
  it("goes to the rider once the first fix arrives late", () => {
    show({ riderLocation: undefined });
    native.load();
    assert.deepEqual([native.openings[0], native.commands], [undefined, 0]);
    show();
    assert.deepEqual(native.center, riderCenter);
  });

  it("ends on the rider even when the native map opened on the equator", () => {
    native.openOnEquator = true;
    show();
    assert.equal(native.center[1], 0);
    native.load();
    assert.deepEqual(native.center, riderCenter);
  });

  it("does the same for the new map built when the rider returns to the Home tab", () => {
    show();
    native.load();
    show({ paused: true });
    native.openOnEquator = true;
    show({ paused: false });
    assert.equal(native.mounts, 2);
    assert.equal(native.center[1], 0);
    native.load();
    assert.deepEqual(native.center, riderCenter);
  });

  it("opens the returning map where the rider is now, not where they left", () => {
    show();
    native.load();
    show({ paused: true });
    const moved = { lat: 24.95, lng: 85.6 };
    show({ paused: false, riderLocation: moved });
    assert.deepEqual(native.center, [moved.lng, moved.lat]);
  });

  it("leaves the camera to the rider while GPS keeps ticking", () => {
    show();
    native.load();
    native.center = [85.7, 25.1];
    const before = native.commands;
    const opening = native.openings[0];
    for (let i = 1; i <= 20; i++) show({ riderLocation: { lat: RIDER.lat + i * 1e-4, lng: RIDER.lng } });
    assert.deepEqual(native.center, [85.7, 25.1]);
    assert.equal(native.commands, before);
    assert.ok(native.openings.every((o) => o === opening));
  });

  it("does not redraw for heading and speed, which it does not show", () => {
    show();
    native.load();
    const before = native.renders;
    for (let i = 1; i <= 20; i++) show({ riderLocation: { ...RIDER, heading: i * 9, speedMps: i } });
    assert.equal(native.renders, before);
  });

  it("does not flicker store pins while the zoom rests on the threshold", () => {
    show();
    native.load();
    const pins = () => root.root.findAllByType(StorePin).length;
    assert.equal(pins(), 1);
    const before = native.renders;
    for (const z of [12.51, 12.49, 12.52, 12.4, 12.5, 12.3]) {
      native.zoom(z);
      assert.equal(pins(), 1, `zoom ${z}`);
    }
    assert.equal(native.renders, before);
    native.zoom(12.1);
    assert.equal(pins(), 0);
    native.zoom(12.4);
    assert.equal(pins(), 0);
    native.zoom(12.6);
    assert.equal(pins(), 1);
  });
});
