/**
 * Customer-app native core (Android), injected on every prebuild / EAS build:
 *
 *  - GmRazorpayCheckout: crash-safe bridge to Razorpay Standard Checkout (the
 *    native Android payment sheet). See GmRazorpayModule.java for the three
 *    react-native-razorpay 2.3.1 defects it replaces (null-activity NPE on the
 *    payment result, Toast(null) on emit failure, silent hang on open).
 *  - GmAppHealth: reports why the previous process died (Android exit reasons
 *    + last Java crash stack) and releases the splash bitmap after Home paints.
 *  - GmCrashRecorder: installed in MainApplication.onCreate; writes the fatal
 *    stack to a private file before the default handler runs.
 *
 * react-native-razorpay stays installed: its AAR brings CheckoutActivity and
 * its manifest entries, and JS falls back to it on binaries built before this
 * plugin existed. The app module needs Razorpay's SDK on its OWN compile
 * classpath (the library declares it `implementation`), pinned to the exact
 * version react-native-razorpay uses so Gradle never resolves two.
 */
const fs = require("fs");
const path = require("path");
const { withAppBuildGradle, withDangerousMod, withMainApplication } = require("@expo/config-plugins");

const JAVA_PACKAGE = "com.gatimitra.customer.gmnative";
const SRC_DIR = path.join(__dirname, "android-src", "gmnative");
const PACKAGE_MARKER = "GmNativePackage";
const RECORDER_MARKER = "GmCrashRecorder.install";
const FALLBACK_RAZORPAY_CORE = "1.7.1";

function resolveRazorpayCoreVersion(projectRoot) {
  try {
    const pkgJson = require.resolve("react-native-razorpay/package.json", { paths: [projectRoot] });
    const gradle = fs.readFileSync(path.join(path.dirname(pkgJson), "android", "build.gradle"), "utf8");
    const m = gradle.match(/com\.razorpay:standard-core:([0-9][0-9A-Za-z.\-]*)/);
    if (m) return m[1];
  } catch {
    // fall through
  }
  return FALLBACK_RAZORPAY_CORE;
}

function patchAppBuildGradle(contents, version) {
  if (/com\.razorpay:standard-core/.test(contents)) return contents;
  const m = contents.match(/\ndependencies\s*\{/);
  if (!m || m.index == null) {
    throw new Error("[withGmNativeCore] app/build.gradle has no dependencies { } block");
  }
  const at = m.index + m[0].length;
  const dep = `\n    // withGmNativeCore: GmRazorpayCheckout compiles against the Razorpay SDK\n    implementation("com.razorpay:standard-core:${version}")`;
  return `${contents.slice(0, at)}${dep}${contents.slice(at)}`;
}

function patchMainApplication(src) {
  let out = src;
  if (!out.includes(PACKAGE_MARKER)) {
    if (out.includes("PackageList(this).packages.apply {")) {
      out = out.replace(
        "PackageList(this).packages.apply {",
        `PackageList(this).packages.apply {\n              add(${JAVA_PACKAGE}.GmNativePackage())`
      );
    } else if (out.includes("List<ReactPackage> packages = new PackageList(this).getPackages();")) {
      out = out.replace(
        "List<ReactPackage> packages = new PackageList(this).getPackages();",
        `List<ReactPackage> packages = new PackageList(this).getPackages();\n      packages.add(new ${JAVA_PACKAGE}.GmNativePackage());`
      );
    } else {
      throw new Error("[withGmNativeCore] MainApplication: PackageList anchor not found");
    }
  }
  if (!out.includes(RECORDER_MARKER)) {
    const kotlinAnchor = "ApplicationLifecycleDispatcher.onApplicationCreate(this)";
    if (out.includes(`${kotlinAnchor};`)) {
      out = out.replace(
        `${kotlinAnchor};`,
        `${kotlinAnchor};\n    ${JAVA_PACKAGE}.GmCrashRecorder.install(this);`
      );
    } else if (out.includes(kotlinAnchor)) {
      out = out.replace(kotlinAnchor, `${kotlinAnchor}\n    ${JAVA_PACKAGE}.GmCrashRecorder.install(this)`);
    } else if (out.includes("super.onCreate();")) {
      out = out.replace("super.onCreate();", `super.onCreate();\n    ${JAVA_PACKAGE}.GmCrashRecorder.install(this);`);
    } else if (out.includes("super.onCreate()")) {
      out = out.replace("super.onCreate()", `super.onCreate()\n    ${JAVA_PACKAGE}.GmCrashRecorder.install(this)`);
    } else {
      console.warn("[withGmNativeCore] MainApplication.onCreate anchor not found — crash recorder not installed");
    }
  }
  return out;
}

function copyJavaSources(platformProjectRoot) {
  const destDir = path.join(platformProjectRoot, "app", "src", "main", "java", ...JAVA_PACKAGE.split("."));
  fs.mkdirSync(destDir, { recursive: true });
  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".java"));
  if (files.length === 0) throw new Error("[withGmNativeCore] no Java sources in " + SRC_DIR);
  for (const file of files) {
    fs.copyFileSync(path.join(SRC_DIR, file), path.join(destDir, file));
  }
  return files;
}

function withGmNativeCore(config) {
  config = withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      throw new Error("[withGmNativeCore] expected a Groovy app/build.gradle");
    }
    const version = resolveRazorpayCoreVersion(mod.modRequest.projectRoot);
    mod.modResults.contents = patchAppBuildGradle(mod.modResults.contents, version);
    return mod;
  });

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

  return config;
}

module.exports = withGmNativeCore;
module.exports.patchAppBuildGradle = patchAppBuildGradle;
module.exports.patchMainApplication = patchMainApplication;
module.exports.resolveRazorpayCoreVersion = resolveRazorpayCoreVersion;
