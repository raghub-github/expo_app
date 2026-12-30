/**
 * GmPrinter (Android): native transports for KOT thermal printers, injected on every prebuild /
 * EAS build.
 *
 *  - Copies plugins/android-src/gmprinter/*.java into the app (package com.gatimitra.partner.gmprinter)
 *    and registers GmPrinterPackage in MainApplication.
 *  - Bluetooth permissions: BLUETOOTH_CONNECT + BLUETOOTH_SCAN (neverForLocation) on Android 12+,
 *    BLUETOOTH / BLUETOOTH_ADMIN on Android 11 and older (where discovery also needs the location
 *    permission that library manifests already declare).
 *  - Bluetooth, BLE and USB host are declared as optional hardware, so phones without them can still
 *    install the app (the printer screen then shows that connection type as unavailable).
 *
 * The JS side (lib/kotPrint/native) finds the module with NativeModules.GmPrinter; binaries built
 * before this plugin simply do not offer Bluetooth / USB / network printers.
 */
const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod, withMainApplication } = require("@expo/config-plugins");

const JAVA_PACKAGE = "com.gatimitra.partner.gmprinter";
const SRC_DIR = path.join(__dirname, "android-src", "gmprinter");
const PACKAGE_MARKER = "GmPrinterPackage";
const TOOLS_NS = "http://schemas.android.com/tools";

function patchMainApplication(src) {
  if (src.includes(PACKAGE_MARKER)) return src;
  if (src.includes("PackageList(this).packages.apply {")) {
    return src.replace(
      "PackageList(this).packages.apply {",
      `PackageList(this).packages.apply {\n              add(${JAVA_PACKAGE}.GmPrinterPackage())`
    );
  }
  if (src.includes("List<ReactPackage> packages = new PackageList(this).getPackages();")) {
    return src.replace(
      "List<ReactPackage> packages = new PackageList(this).getPackages();",
      `List<ReactPackage> packages = new PackageList(this).getPackages();\n      packages.add(new ${JAVA_PACKAGE}.GmPrinterPackage());`
    );
  }
  throw new Error("[withGmPrinter] MainApplication: PackageList anchor not found");
}

function copyJavaSources(platformProjectRoot) {
  const destDir = path.join(platformProjectRoot, "app", "src", "main", "java", ...JAVA_PACKAGE.split("."));
  fs.mkdirSync(destDir, { recursive: true });
  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".java"));
  if (files.length === 0) throw new Error("[withGmPrinter] no Java sources in " + SRC_DIR);
  for (const file of files) fs.copyFileSync(path.join(SRC_DIR, file), path.join(destDir, file));
  return files;
}

/** Adds <uses-permission> unless one with that name exists (never changes an existing one). */
function addPermission(manifest, name, attrs = {}) {
  const list = (manifest["uses-permission"] = manifest["uses-permission"] || []);
  if (list.some((p) => p.$ && p.$["android:name"] === name)) return false;
  list.push({ $: { "android:name": name, ...attrs } });
  return true;
}

function addOptionalFeature(manifest, name) {
  const list = (manifest["uses-feature"] = manifest["uses-feature"] || []);
  if (list.some((f) => f.$ && f.$["android:name"] === name)) return;
  list.push({ $: { "android:name": name, "android:required": "false" } });
}

function patchManifest(manifest) {
  manifest.$ = manifest.$ || {};
  if (!manifest.$["xmlns:tools"]) manifest.$["xmlns:tools"] = TOOLS_NS;
  // Android 12+ (API 31): runtime "Nearby devices" permissions. Printers are not used for location.
  addPermission(manifest, "android.permission.BLUETOOTH_CONNECT");
  addPermission(manifest, "android.permission.BLUETOOTH_SCAN", {
    "android:usesPermissionFlags": "neverForLocation",
    "tools:targetApi": "s",
  });
  // Android 11 and older.
  addPermission(manifest, "android.permission.BLUETOOTH", { "android:maxSdkVersion": "30" });
  addPermission(manifest, "android.permission.BLUETOOTH_ADMIN", { "android:maxSdkVersion": "30" });
  // Discovery on Android 11 and older also needs location. Do NOT declare it here: library
  // manifests already declare ACCESS_FINE/COARSE_LOCATION, and an app-level entry with a
  // maxSdkVersion would cap theirs during manifest merge.
  addOptionalFeature(manifest, "android.hardware.bluetooth");
  addOptionalFeature(manifest, "android.hardware.bluetooth_le");
  addOptionalFeature(manifest, "android.hardware.usb.host");
  return manifest;
}

function withGmPrinter(config) {
  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      copyJavaSources(mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);
  config = withMainApplication(config, (mod) => {
    mod.modResults.contents = patchMainApplication(mod.modResults.contents);
    return mod;
  });
  config = withAndroidManifest(config, (mod) => {
    patchManifest(mod.modResults.manifest);
    return mod;
  });
  return config;
}

module.exports = withGmPrinter;
module.exports.patchMainApplication = patchMainApplication;
module.exports.patchManifest = patchManifest;
