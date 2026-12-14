package com.gatimitra.customer.gmnative;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.util.Log;
import android.view.View;
import android.view.Window;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.util.List;

/**
 * App health for the customer app:
 *  - getPendingReports(): why recent processes died (Android 11+ exit reasons:
 *    Java crash, native crash, ANR, low-memory kill, ...) plus the last Java
 *    crash stack written by GmCrashRecorder. JS uploads these once.
 *  - releaseLaunchBackground(): drops the full-bleed 1284x2778 splash bitmap
 *    (~14 MB decoded + a GPU texture) that withBrandedNativeSplash leaves as the
 *    window AND content background for the whole session, once Home has painted.
 *
 * Every method is best-effort and must never throw into React Native.
 */
public class GmAppHealthModule extends ReactContextBaseJavaModule {
  public static final String NAME = "GmAppHealth";
  private static final String TAG = "GmAppHealth";
  private static final int MAX_EXIT_REASONS = 8;
  private static final int MAX_TRACE_BYTES = 16 * 1024;
  private static final int MAX_DESCRIPTION_CHARS = 2000;

  public GmAppHealthModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  public String getName() {
    return NAME;
  }

  @ReactMethod
  public void getPendingReports(double sinceMs, Promise promise) {
    try {
      ReactApplicationContext ctx = getReactApplicationContext();
      WritableMap out = Arguments.createMap();
      String crash = GmCrashRecorder.readLastCrash(ctx);
      if (crash != null) out.putString("javaCrash", crash);
      else out.putNull("javaCrash");

      WritableArray exits = Arguments.createArray();
      if (Build.VERSION.SDK_INT >= 30) {
        collectExitReasons(ctx, (long) sinceMs, exits);
      }
      out.putArray("exitReasons", exits);
      out.putInt("sdkInt", Build.VERSION.SDK_INT);
      out.putString("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "");
      out.putString("model", Build.MODEL != null ? Build.MODEL : "");
      promise.resolve(out);
    } catch (Throwable t) {
      Log.w(TAG, "getPendingReports failed", t);
      try {
        promise.resolve(null);
      } catch (Throwable ignored) {
        // nothing else to do
      }
    }
  }

  @TargetApi(30)
  private static void collectExitReasons(Context ctx, long sinceMs, WritableArray exits) {
    try {
      ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
      if (am == null) return;
      List<ApplicationExitInfo> list =
          am.getHistoricalProcessExitReasons(ctx.getPackageName(), 0, MAX_EXIT_REASONS);
      if (list == null) return;
      for (ApplicationExitInfo info : list) {
        if (info == null || info.getTimestamp() <= sinceMs) continue;
        WritableMap m = Arguments.createMap();
        int reason = info.getReason();
        m.putDouble("timestamp", (double) info.getTimestamp());
        m.putInt("reason", reason);
        m.putString("reasonName", reasonName(reason));
        m.putInt("status", info.getStatus());
        m.putInt("importance", info.getImportance());
        m.putDouble("pssKb", (double) info.getPss());
        m.putDouble("rssKb", (double) info.getRss());
        String desc = info.getDescription();
        if (desc != null && desc.length() > MAX_DESCRIPTION_CHARS) {
          desc = desc.substring(0, MAX_DESCRIPTION_CHARS);
        }
        m.putString("description", desc != null ? desc : "");
        String proc = info.getProcessName();
        m.putString("processName", proc != null ? proc : "");
        // ANR traces are text (all thread stacks). Native-crash traces are a
        // binary tombstone proto on Android 12+, so they are not read.
        if (reason == ApplicationExitInfo.REASON_ANR) {
          m.putString("trace", readTrace(info));
        }
        exits.pushMap(m);
      }
    } catch (Throwable t) {
      Log.w(TAG, "exit reasons failed", t);
    }
  }

  @TargetApi(30)
  private static String readTrace(ApplicationExitInfo info) {
    InputStream in = null;
    try {
      in = info.getTraceInputStream();
      if (in == null) return "";
      ByteArrayOutputStream buf = new ByteArrayOutputStream();
      byte[] chunk = new byte[4096];
      int total = 0;
      int n;
      while ((n = in.read(chunk)) > 0 && total < MAX_TRACE_BYTES) {
        int take = Math.min(n, MAX_TRACE_BYTES - total);
        buf.write(chunk, 0, take);
        total += take;
      }
      return new String(buf.toByteArray(), Charset.forName("UTF-8"));
    } catch (Throwable t) {
      return "";
    } finally {
      if (in != null) {
        try {
          in.close();
        } catch (Throwable ignored) {
          // ignore
        }
      }
    }
  }

  private static String reasonName(int reason) {
    switch (reason) {
      case 1:
        return "EXIT_SELF";
      case 2:
        return "SIGNALED";
      case 3:
        return "LOW_MEMORY";
      case 4:
        return "CRASH";
      case 5:
        return "CRASH_NATIVE";
      case 6:
        return "ANR";
      case 7:
        return "INITIALIZATION_FAILURE";
      case 8:
        return "PERMISSION_CHANGE";
      case 9:
        return "EXCESSIVE_RESOURCE_USAGE";
      case 10:
        return "USER_REQUESTED";
      case 11:
        return "USER_STOPPED";
      case 12:
        return "DEPENDENCY_DIED";
      case 13:
        return "OTHER";
      case 14:
        return "FREEZER";
      case 15:
        return "PACKAGE_STATE_CHANGE";
      case 16:
        return "PACKAGE_UPDATED";
      default:
        return "UNKNOWN";
    }
  }

  /** Call after the JS upload succeeded so the same Java crash is not re-sent. */
  @ReactMethod
  public void clearJavaCrash() {
    GmCrashRecorder.clear(getReactApplicationContext());
  }

  /**
   * Replace the splash bitmap window/content background with a plain colour.
   * Safe to call more than once; no-op without a current activity.
   */
  @ReactMethod
  public void releaseLaunchBackground(final String colorHex) {
    final Activity activity = getReactApplicationContext().getCurrentActivity();
    if (activity == null) return;
    activity.runOnUiThread(
        new Runnable() {
          @Override
          public void run() {
            try {
              if (activity.isFinishing()) return;
              int color = Color.WHITE;
              if (colorHex != null && colorHex.length() > 0) {
                try {
                  color = Color.parseColor(colorHex);
                } catch (Throwable ignored) {
                  color = Color.WHITE;
                }
              }
              Window window = activity.getWindow();
              if (window != null) {
                window.setBackgroundDrawable(new ColorDrawable(color));
              }
              View content = activity.findViewById(android.R.id.content);
              if (content != null) {
                content.setBackground(null);
              }
            } catch (Throwable t) {
              Log.w(TAG, "releaseLaunchBackground failed", t);
            }
          }
        });
  }
}
