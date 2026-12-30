package com.gatimitra.partner.gmprinter;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import java.io.Closeable;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** Timers, permission checks and address validation shared by the transports. */
final class TransportUtil {
  private TransportUtil() {}

  private static final ScheduledExecutorService TIMER = Executors.newSingleThreadScheduledExecutor();

  /** Runs {@code onTimeout} after {@code ms} unless the returned future is cancelled first. */
  static ScheduledFuture<?> arm(int ms, Runnable onTimeout) {
    return TIMER.schedule(onTimeout, Math.max(1, ms), TimeUnit.MILLISECONDS);
  }

  static void closeQuietly(Closeable c) {
    if (c == null) return;
    try {
      c.close();
    } catch (Exception ignored) {
      // closing a broken link
    }
  }

  static void sleepQuietly(long ms) {
    if (ms <= 0) return;
    try {
      Thread.sleep(ms);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  static boolean granted(Context c, String permission) {
    return ContextCompat.checkSelfPermission(c, permission) == PackageManager.PERMISSION_GRANTED;
  }

  /** Bluetooth connect / bonded-device access (Android 12+: BLUETOOTH_CONNECT). */
  static boolean canConnectBluetooth(Context c) {
    if (Build.VERSION.SDK_INT >= 31) return granted(c, Manifest.permission.BLUETOOTH_CONNECT);
    return true;
  }

  /** Bluetooth discovery / BLE scanning (Android 12+: BLUETOOTH_SCAN; 11 and older: location). */
  static boolean canScanBluetooth(Context c) {
    if (Build.VERSION.SDK_INT >= 31) return granted(c, Manifest.permission.BLUETOOTH_SCAN);
    return granted(c, Manifest.permission.ACCESS_FINE_LOCATION) || granted(c, Manifest.permission.ACCESS_COARSE_LOCATION);
  }

  /**
   * Network printers: an IPv4 literal on a private or link-local network only (no host names, no
   * public, loopback, multicast or broadcast addresses), so a typed address cannot point the app
   * at an arbitrary internet host.
   */
  static boolean isAllowedPrinterHost(String host) {
    if (host == null) return false;
    String[] parts = host.trim().split("\\.", -1);
    if (parts.length != 4) return false;
    int[] o = new int[4];
    for (int i = 0; i < 4; i++) {
      String p = parts[i];
      if (p.isEmpty() || p.length() > 3) return false;
      for (int k = 0; k < p.length(); k++) {
        char ch = p.charAt(k);
        if (ch < '0' || ch > '9') return false;
      }
      if (p.length() > 1 && p.charAt(0) == '0') return false;
      o[i] = Integer.parseInt(p);
      if (o[i] > 255) return false;
    }
    if (o[3] == 0 || o[3] == 255) return false;
    if (o[0] == 10) return true;
    if (o[0] == 172 && o[1] >= 16 && o[1] <= 31) return true;
    if (o[0] == 192 && o[1] == 168) return true;
    return o[0] == 169 && o[1] == 254;
  }

  /** Raw printing ports: 9100 and the unprivileged range (no system service ports below 1024). */
  static boolean isAllowedPrinterPort(int port) {
    return port == 9100 || (port >= 1024 && port <= 65535);
  }
}
