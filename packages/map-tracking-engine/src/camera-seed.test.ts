import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createPinCameraTracker,
  isCollapsedCoordinate,
  openingCameraProps,
  type PinCameraDecision,
} from "./camera-seed";
import { haversineMeters, type LatLng } from "./geo";

const NAWADA = { latitude: 24.88671, longitude: 85.54286 };

/**
 * The parts of the Android camera that matter here, as written in the sources:
 * - Mapbox SDK 11.16.2 CameraAnimatorsFactory.getFlyTo + CameraAnimationsPluginImpl.commitChanges:
 *   a zero-duration flight commits the centre, then the zoom, as two separate setCamera calls;
 * - gl-native TransformState::constrain: no off-world area on the Y axis;
 * - rnmapbox RNMBXCamera.addToMap: defaultSettings, then min/max zoom, then the `stop` props.
 */
class AndroidCamera {
  zoom = 0;
  center: LatLng = { latitude: 0, longitude: 0 };
  constructor(private heightDp: number) {}

  private constrain() {
    const tile = 512;
    const scale = Math.max(2 ** this.zoom, this.heightDp / tile);
    this.zoom = Math.max(this.zoom, Math.log2(scale));
    const world = tile * scale;
    const rad = (this.center.latitude * Math.PI) / 180;
    const y = (Math.log(Math.tan(Math.PI / 4 + rad / 2)) / (2 * Math.PI)) * world;
    const maxY = Math.max(0, (world - this.heightDp) / 2);
    const clamped = Math.max(-maxY, Math.min(y, maxY));
    if (clamped !== y) {
      const lat = 2 * Math.atan(Math.exp((clamped / world) * 2 * Math.PI)) - Math.PI / 2;
      this.center = { ...this.center, latitude: (lat * 180) / Math.PI };
    }
  }

  commit(next: { center?: [number, number]; zoom?: number }) {
    if (next.center) {
      this.center = { longitude: next.center[0], latitude: next.center[1] };
      this.constrain();
    }
    if (next.zoom != null) {
      this.zoom = next.zoom;
      this.constrain();
    }
  }

  attach(
    props: {
      defaultSettings?: { centerCoordinate?: [number, number]; zoomLevel?: number };
      centerCoordinate?: [number, number];
    },
    minZoom?: number
  ) {
    this.commit({
      center: props.defaultSettings?.centerCoordinate,
      zoom: props.defaultSettings?.zoomLevel,
    });
    if (minZoom != null && this.zoom < minZoom) this.commit({ zoom: minZoom });
    if (props.centerCoordinate) this.commit({ center: props.centerCoordinate });
  }
}

const PHONE_HEIGHT_DP = 615;

describe("openingCameraProps", () => {
  it("reproduces the recorded bug with the old props: latitude 0, longitude kept", () => {
    const cam = new AndroidCamera(PHONE_HEIGHT_DP);
    cam.attach(
      { defaultSettings: { centerCoordinate: [NAWADA.longitude, NAWADA.latitude], zoomLevel: 15.5 } },
      8
    );
    assert.equal(cam.center.latitude.toFixed(5), "0.00000");
    assert.equal(cam.center.longitude.toFixed(5), "85.54286");
    assert.equal(cam.zoom, 15.5);
  });

  it("the old props were fine when the view had no size yet, which is why it was intermittent", () => {
    const cam = new AndroidCamera(24);
    cam.attach({
      defaultSettings: { centerCoordinate: [NAWADA.longitude, NAWADA.latitude], zoomLevel: 15.5 },
    });
    assert.equal(cam.center.latitude.toFixed(5), "24.88671");
  });

  for (const height of [24, 400, 512, PHONE_HEIGHT_DP, 900, 1400]) {
    it(`opens on the target with a ${height}dp tall view`, () => {
      const cam = new AndroidCamera(height);
      cam.attach(openingCameraProps({ ...NAWADA, zoomLevel: 15.5 }), 8);
      assert.equal(cam.center.latitude.toFixed(5), "24.88671");
      assert.equal(cam.center.longitude.toFixed(5), "85.54286");
      assert.equal(cam.zoom, 15.5);
    });
  }

  it("keeps padding with the zoom and never puts a centre in defaultSettings", () => {
    const props = openingCameraProps({ ...NAWADA, zoomLevel: 14, padding: { paddingBottom: 90 } });
    assert.deepEqual(props.defaultSettings, { zoomLevel: 14, padding: { paddingBottom: 90 } });
    assert.equal(props.animationDuration, 0);
  });
});

describe("isCollapsedCoordinate", () => {
  it("rejects a zeroed axis and accepts real places", () => {
    assert.equal(isCollapsedCoordinate(0, 85.54286), true);
    assert.equal(isCollapsedCoordinate(0.0007, 85.54286), true);
    assert.equal(isCollapsedCoordinate(24.88, 0), true);
    assert.equal(isCollapsedCoordinate(8.08, 77.55), false);
    assert.equal(isCollapsedCoordinate(NAWADA.latitude, NAWADA.longitude), false);
  });
});

describe("createPinCameraTracker", () => {
  const at = (latitude: number, longitude: number, gestureActive = false) => ({
    latitude,
    longitude,
    gestureActive,
  });
  const type = (d: PinCameraDecision) => d.type;

  it("re-aims a map that opened on the equator and never reports the sea", () => {
    const t = createPinCameraTracker(NAWADA);
    const first = t.observe(at(0, 85.54286), "change", 0);
    assert.deepEqual(first, { type: "reaim", target: NAWADA });
    assert.equal(type(t.observe(at(0, 85.54286), "complete", 50)), "ignore");
    assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude), "change", 90)), "ignore");
    assert.equal(t.isSettled(), true);
    assert.deepEqual(t.center(), NAWADA);
  });

  it("keeps trying when a re-aim is lost, then stops without reporting anything", () => {
    const t = createPinCameraTracker(NAWADA);
    const seen: string[] = [];
    for (let ms = 0; ms < 5_000; ms += 100) seen.push(type(t.observe(at(0, 85.54286), "complete", ms)));
    assert.equal(seen.filter((x) => x === "reaim").length, 6);
    assert.equal(seen.includes("report"), false);
    assert.deepEqual(t.center(), NAWADA);
  });

  it("stays silent when the map goes idle on the same pin over and over", () => {
    const t = createPinCameraTracker(NAWADA);
    for (let ms = 0; ms < 10_000; ms += 200) {
      assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude), "change", ms)), "ignore");
      assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", ms + 5)), "ignore");
    }
  });

  it("reports a drag, its fling, and one final position", () => {
    const t = createPinCameraTracker(NAWADA);
    t.observe(at(NAWADA.latitude, NAWADA.longitude), "change", 0);
    assert.equal(type(t.observe(at(24.8872, 85.5432, true), "change", 100)), "report");
    assert.equal(type(t.observe(at(24.8879, 85.5439), "change", 200)), "report");
    const done = t.observe(at(24.888, 85.544), "complete", 400);
    assert.deepEqual(done, { type: "report", phase: "complete", center: { latitude: 24.888, longitude: 85.544 } });
    assert.equal(type(t.observe(at(24.888, 85.544), "complete", 600)), "ignore");
  });

  it("reports a double-tap zoom, which moves the pin with no gesture flag", () => {
    const t = createPinCameraTracker(NAWADA);
    t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 0);
    assert.equal(type(t.observe(at(24.8899, 85.5461), "change", 100)), "report");
    assert.equal(type(t.observe(at(24.89, 85.5462), "complete", 300)), "report");
  });

  it("still closes a drag that ends where it started", () => {
    const t = createPinCameraTracker(NAWADA);
    t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 0);
    assert.equal(type(t.observe(at(24.889, 85.545, true), "change", 100)), "report");
    assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude, true), "change", 200)), "report");
    assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 300)), "report");
    assert.equal(type(t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 400)), "ignore");
  });

  it("does not echo the app's own moves back, even across the country", () => {
    const t = createPinCameraTracker(NAWADA);
    t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 0);
    const delhi = { latitude: 28.6139, longitude: 77.209 };
    t.moveTo(delhi, 1_000);
    assert.equal(type(t.observe(at(26.5, 81.5), "change", 1_100)), "ignore");
    assert.equal(type(t.observe(at(delhi.latitude, delhi.longitude), "change", 1_330)), "ignore");
    assert.equal(type(t.observe(at(delhi.latitude, delhi.longitude), "complete", 1_900)), "ignore");
    assert.deepEqual(t.center(), delhi);
    assert.equal(type(t.observe(at(28.6145, 77.2097, true), "change", 2_500)), "report");
  });

  it("lets the user grab the map in the middle of an app move", () => {
    const t = createPinCameraTracker(NAWADA);
    t.moveTo({ latitude: 25.6, longitude: 85.1 }, 0);
    assert.equal(type(t.observe(at(25.2, 85.3, true), "change", 100)), "report");
    assert.equal(type(t.observe(at(25.2001, 85.3001), "complete", 300)), "report");
  });

  it("finishes an app move that was dropped because the map was not ready", () => {
    const t = createPinCameraTracker(NAWADA);
    const patna = { latitude: 25.5941, longitude: 85.1376 };
    t.moveTo(patna, 0);
    assert.deepEqual(t.observe(at(NAWADA.latitude, NAWADA.longitude), "complete", 900), {
      type: "reaim",
      target: patna,
    });
  });

  it("undoes a camera reset after the map was in use", () => {
    const t = createPinCameraTracker(NAWADA);
    t.observe(at(24.888, 85.544, true), "change", 0);
    t.observe(at(24.888, 85.544), "complete", 200);
    const d = t.observe(at(0, 85.544), "change", 5_000);
    assert.deepEqual(d, { type: "reaim", target: { latitude: 24.888, longitude: 85.544 } });
    assert.equal(type(t.observe(at(Number.NaN, 85.5), "change", 6_000)), "reaim");
  });

  it("recovers end to end against the Android camera model", () => {
    const cam = new AndroidCamera(PHONE_HEIGHT_DP);
    cam.attach({ defaultSettings: { centerCoordinate: [NAWADA.longitude, NAWADA.latitude], zoomLevel: 15.5 } }, 8);
    const t = createPinCameraTracker(NAWADA);
    for (let ms = 0; ms < 1_000 && !t.isSettled(); ms += 150) {
      const d = t.observe(cam.center, "complete", ms);
      if (d.type === "reaim") cam.commit({ center: [d.target.longitude, d.target.latitude], zoom: 15.5 });
    }
    assert.equal(t.isSettled(), true);
    assert.ok(
      haversineMeters(cam.center.latitude, cam.center.longitude, NAWADA.latitude, NAWADA.longitude) < 1
    );
  });
});
