package com.gatimitra.customer.gmnative;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.Charset;

import org.json.JSONObject;

/**
 * Records the last fatal Java/Kotlin exception to a small private file so the
 * next launch can report WHY the app "closed by itself".
 *
 * The customer app had no crash reporter at all: release builds die with no
 * trace anywhere we can read. This keeps the default behaviour (the previous
 * handler still runs and the process still dies) and only adds a best-effort
 * write first. Every step is wrapped — the recorder must never be the crash.
 */
public final class GmCrashRecorder {
  private static final String TAG = "GmCrashRecorder";
  private static final String FILE_NAME = "gm_last_crash.json";
  private static final int MAX_STACK_CHARS = 12000;
  private static final int MAX_READ_BYTES = 32 * 1024;
  private static volatile boolean installed = false;

  private GmCrashRecorder() {}

  public static void install(Context context) {
    try {
      if (installed || context == null) return;
      installed = true;
      Context appContext = context.getApplicationContext();
      final Context ctx = appContext != null ? appContext : context;
      final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
      Thread.setDefaultUncaughtExceptionHandler(
          new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread thread, Throwable error) {
              try {
                write(ctx, thread, error);
              } catch (Throwable ignored) {
                // never mask the original crash
              }
              if (previous != null) {
                previous.uncaughtException(thread, error);
              } else {
                android.os.Process.killProcess(android.os.Process.myPid());
                System.exit(10);
              }
            }
          });
    } catch (Throwable t) {
      Log.w(TAG, "install failed", t);
    }
  }

  private static void write(Context ctx, Thread thread, Throwable error) throws Exception {
    StringWriter sw = new StringWriter();
    PrintWriter pw = new PrintWriter(sw);
    if (error != null) error.printStackTrace(pw);
    pw.flush();
    String stack = sw.toString();
    if (stack.length() > MAX_STACK_CHARS) stack = stack.substring(0, MAX_STACK_CHARS);

    Throwable root = error;
    int guard = 0;
    while (root != null && root.getCause() != null && root.getCause() != root && guard++ < 16) {
      root = root.getCause();
    }

    JSONObject json = new JSONObject();
    json.put("timestamp", System.currentTimeMillis());
    json.put("thread", thread != null ? thread.getName() : "");
    json.put("exception", error != null ? error.getClass().getName() : "");
    json.put("message", error != null && error.getMessage() != null ? error.getMessage() : "");
    json.put("rootException", root != null ? root.getClass().getName() : "");
    json.put("rootMessage", root != null && root.getMessage() != null ? root.getMessage() : "");
    json.put("stack", stack);
    json.put("sdkInt", Build.VERSION.SDK_INT);

    File file = new File(ctx.getFilesDir(), FILE_NAME);
    FileOutputStream out = new FileOutputStream(file, false);
    try {
      out.write(json.toString().getBytes(Charset.forName("UTF-8")));
      out.flush();
    } finally {
      out.close();
    }
  }

  /** JSON string of the last recorded crash, or null. */
  public static String readLastCrash(Context ctx) {
    try {
      if (ctx == null) return null;
      File file = new File(ctx.getFilesDir(), FILE_NAME);
      if (!file.exists() || file.length() <= 0) return null;
      FileInputStream in = new FileInputStream(file);
      try {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int total = 0;
        int n;
        while ((n = in.read(chunk)) > 0 && total < MAX_READ_BYTES) {
          int take = Math.min(n, MAX_READ_BYTES - total);
          buf.write(chunk, 0, take);
          total += take;
        }
        return new String(buf.toByteArray(), Charset.forName("UTF-8"));
      } finally {
        in.close();
      }
    } catch (Throwable t) {
      Log.w(TAG, "read failed", t);
      return null;
    }
  }

  public static void clear(Context ctx) {
    try {
      if (ctx == null) return;
      File file = new File(ctx.getFilesDir(), FILE_NAME);
      if (file.exists()) {
        //noinspection ResultOfMethodCallIgnored
        file.delete();
      }
    } catch (Throwable t) {
      Log.w(TAG, "clear failed", t);
    }
  }
}
