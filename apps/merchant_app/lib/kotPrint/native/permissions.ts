/**
 * Android runtime permissions for printers.
 *   Android 12+ (API 31): "Nearby devices" — BLUETOOTH_CONNECT (talk to a paired printer) and
 *   BLUETOOTH_SCAN (search; declared neverForLocation, so no location access is involved).
 *   Android 11 and older: Bluetooth itself needs no runtime permission, but searching for devices
 *   needs location permission (and Location switched on), a platform rule.
 * USB access is asked per device by the system dialog (see gmPrinter.requestUsbPermission).
 */
import { Linking, PermissionsAndroid, Platform, type Permission } from "react-native";

export type PermissionOutcome = "granted" | "denied" | "blocked";

function needed(purpose: "scan" | "connect"): Permission[] {
  if (Platform.OS !== "android") return [];
  const api = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  if (api >= 31) {
    const list: Permission[] = [PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT];
    if (purpose === "scan") list.push(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN);
    return list;
  }
  return purpose === "scan" ? [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] : [];
}

export async function bluetoothPermissionGranted(purpose: "scan" | "connect"): Promise<boolean> {
  for (const p of needed(purpose)) if (!(await PermissionsAndroid.check(p))) return false;
  return true;
}

export async function ensureBluetoothPermission(purpose: "scan" | "connect"): Promise<PermissionOutcome> {
  const list = needed(purpose);
  if (list.length === 0) return "granted";
  const missing: Permission[] = [];
  for (const p of list) if (!(await PermissionsAndroid.check(p))) missing.push(p);
  if (missing.length === 0) return "granted";
  const res = await PermissionsAndroid.requestMultiple(missing);
  const values = missing.map((p) => res[p]);
  if (values.every((v) => v === PermissionsAndroid.RESULTS.GRANTED)) return "granted";
  return values.some((v) => v === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) ? "blocked" : "denied";
}

export const openAppSettings = () => Linking.openSettings().catch(() => undefined);

/** Words for the permission step, per Android version. */
export function permissionExplanation(purpose: "scan" | "connect"): string {
  const api = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  if (api >= 31) return "Allow “Nearby devices” so GatiMitra Partner can find and talk to Bluetooth printers.";
  return purpose === "scan"
    ? "Android needs location permission (and Location switched on) to search for Bluetooth devices. GatiMitra Partner does not use your location for this."
    : "No permission is needed to use a paired printer.";
}
