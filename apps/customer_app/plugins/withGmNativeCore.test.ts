import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("./withGmNativeCore.js") as {
  patchAppBuildGradle: (contents: string, version: string) => string;
  patchMainApplication: (src: string) => string;
  resolveRazorpayCoreVersion: (projectRoot: string) => string;
};

/** Expo SDK 54 prebuild template (what EAS generates for this app). */
const MAIN_APPLICATION_KT = `package com.gatimitra.customer

import expo.modules.ApplicationLifecycleDispatcher

class MainApplication : Application(), ReactApplication {

  override val reactNativeHost: ReactNativeHost = ReactNativeHostWrapper(
      this,
      object : DefaultReactNativeHost(this) {
        override fun getPackages(): List<ReactPackage> =
            PackageList(this).packages.apply {
              // Packages that cannot be autolinked yet can be added manually here, for example:
              // add(MyReactNativePackage())
            }
      }
  )

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
`;

const BUILD_GRADLE = `apply plugin: "com.android.application"

android {
    namespace 'com.gatimitra.customer'
}

dependencies {
    // The version of react-native is set by the React Native Gradle Plugin
    implementation("com.facebook.react:react-android")
}
`;

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("withGmNativeCore.patchMainApplication", () => {
  it("registers GmNativePackage inside PackageList and installs the crash recorder after Expo's onCreate", () => {
    const out = plugin.patchMainApplication(MAIN_APPLICATION_KT);
    assert.match(out, /packages\.apply \{\n\s+add\(com\.gatimitra\.customer\.gmnative\.GmNativePackage\(\)\)/);
    assert.match(
      out,
      /ApplicationLifecycleDispatcher\.onApplicationCreate\(this\)\n\s+com\.gatimitra\.customer\.gmnative\.GmCrashRecorder\.install\(this\)\n/
    );
    // The onConfigurationChanged super call is untouched.
    assert.equal(count(out, "GmCrashRecorder.install"), 1);
    assert.equal(count(out, "GmNativePackage()"), 1);
  });

  it("is idempotent (prebuild can run twice)", () => {
    const once = plugin.patchMainApplication(MAIN_APPLICATION_KT);
    assert.equal(plugin.patchMainApplication(once), once);
  });

  it("supports the Java template", () => {
    const java = `public class MainApplication extends Application {
  protected List<ReactPackage> getPackages() {
      List<ReactPackage> packages = new PackageList(this).getPackages();
      return packages;
  }
  public void onCreate() {
    super.onCreate();
  }
}`;
    const out = plugin.patchMainApplication(java);
    assert.match(out, /packages\.add\(new com\.gatimitra\.customer\.gmnative\.GmNativePackage\(\)\);/);
    assert.match(out, /super\.onCreate\(\);\n\s+com\.gatimitra\.customer\.gmnative\.GmCrashRecorder\.install\(this\);/);
  });

  it("fails the build loudly when the package list anchor is gone", () => {
    assert.throws(() => plugin.patchMainApplication("class MainApplication {}"), /PackageList anchor not found/);
  });
});

describe("withGmNativeCore.patchAppBuildGradle", () => {
  it("adds the Razorpay SDK dependency once", () => {
    const out = plugin.patchAppBuildGradle(BUILD_GRADLE, "1.7.1");
    assert.match(out, /dependencies \{\n\s+\/\/ withGmNativeCore[^\n]*\n\s+implementation\("com\.razorpay:standard-core:1\.7\.1"\)/);
    assert.equal(plugin.patchAppBuildGradle(out, "1.7.1"), out);
  });

  it("throws when there is no top-level dependencies block", () => {
    assert.throws(() => plugin.patchAppBuildGradle("android {}", "1.7.1"), /no dependencies/);
  });

  it("resolves the SDK version react-native-razorpay was built against", () => {
    const v = plugin.resolveRazorpayCoreVersion(process.cwd());
    assert.match(v, /^\d+\.\d+\.\d+/);
  });
});
