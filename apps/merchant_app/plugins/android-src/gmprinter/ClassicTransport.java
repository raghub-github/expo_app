package com.gatimitra.partner.gmprinter;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Bluetooth Classic printer over the Serial Port Profile (RFCOMM). Most 58 / 80 mm portable and
 * counter thermal printers. Two-way: printers that implement DLE EOT answer status queries.
 * Pairing happens in the system pairing dialog (see GmPrinterModule.pairClassic).
 */
@SuppressLint("MissingPermission") // every entry point checks the runtime permission first
final class ClassicTransport implements PrinterTransport {
  static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
  private static final int DEFAULT_CHUNK = 512;

  private final Context ctx;
  private final BluetoothAdapter adapter;
  private final String address;
  private final int chunk;
  private final int chunkDelayMs;
  private volatile BluetoothSocket socket;
  private OutputStream out;
  private InputStream in;

  ClassicTransport(Context ctx, BluetoothAdapter adapter, String address, int chunk, int chunkDelayMs) {
    this.ctx = ctx;
    this.adapter = adapter;
    this.address = address == null ? "" : address.trim().toUpperCase();
    this.chunk = chunk > 0 ? Math.min(chunk, 4096) : DEFAULT_CHUNK;
    this.chunkDelayMs = Math.max(0, Math.min(chunkDelayMs, 500));
  }

  String address() {
    return address;
  }

  @Override
  public void open(int timeoutMs) throws TransportException {
    close();
    if (adapter == null) throw new TransportException("UNSUPPORTED", "This phone has no Bluetooth");
    if (!TransportUtil.canConnectBluetooth(ctx)) throw new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner");
    if (!adapter.isEnabled()) throw new TransportException("BLUETOOTH_OFF", "Bluetooth is off");
    if (!BluetoothAdapter.checkBluetoothAddress(address)) throw new TransportException("INVALID_TARGET", "Unknown printer address");
    BluetoothDevice device;
    try {
      device = adapter.getRemoteDevice(address);
    } catch (IllegalArgumentException e) {
      throw new TransportException("INVALID_TARGET", "Unknown printer address", 0, e);
    }
    // Discovery slows connections down a lot; stop it when we are allowed to.
    if (TransportUtil.canScanBluetooth(ctx)) {
      try {
        adapter.cancelDiscovery();
      } catch (SecurityException ignored) {
        // not allowed: connect anyway
      }
    }
    long deadline = System.currentTimeMillis() + Math.max(2000, timeoutMs);
    TransportException first = connectOnce(device, true, timeoutMs);
    if (first == null) return;
    if ("PERMISSION_DENIED".equals(first.code)) throw first;
    // Some printers only accept an insecure RFCOMM channel: one more try with the time left.
    int left = (int) (deadline - System.currentTimeMillis());
    if (left > 1000) {
      TransportException second = connectOnce(device, false, left);
      if (second == null) return;
    }
    boolean bonded;
    try {
      bonded = device.getBondState() == BluetoothDevice.BOND_BONDED;
    } catch (SecurityException e) {
      bonded = true;
    }
    if (!bonded) throw new TransportException("NOT_PAIRED", "Pair the printer with this phone first", 0, first);
    throw first;
  }

  /** null on success; the failure otherwise. */
  private TransportException connectOnce(BluetoothDevice device, boolean secure, int timeoutMs) {
    final BluetoothSocket s;
    try {
      s = secure ? device.createRfcommSocketToServiceRecord(SPP) : device.createInsecureRfcommSocketToServiceRecord(SPP);
    } catch (SecurityException e) {
      return new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner", 0, e);
    } catch (IOException e) {
      return new TransportException("CONNECT_FAILED", "Could not open a Bluetooth channel to the printer", 0, e);
    }
    final AtomicBoolean timedOut = new AtomicBoolean(false);
    ScheduledFuture<?> watchdog = TransportUtil.arm(Math.max(2000, timeoutMs), () -> {
      timedOut.set(true);
      TransportUtil.closeQuietly(s);
    });
    try {
      s.connect();
      out = s.getOutputStream();
      in = s.getInputStream();
      socket = s;
      return null;
    } catch (SecurityException e) {
      TransportUtil.closeQuietly(s);
      return new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner", 0, e);
    } catch (IOException e) {
      TransportUtil.closeQuietly(s);
      if (timedOut.get()) {
        return new TransportException("CONNECT_TIMEOUT", "The printer did not answer (switched off or out of range?)", 0, e);
      }
      return new TransportException("CONNECT_FAILED", "Could not connect. Is the printer on and near this phone?", 0, e);
    } finally {
      watchdog.cancel(false);
    }
  }

  @Override
  public int write(byte[] data, int timeoutMs) throws TransportException {
    final BluetoothSocket s = socket;
    if (s == null) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    final AtomicBoolean timedOut = new AtomicBoolean(false);
    ScheduledFuture<?> watchdog = TransportUtil.arm(timeoutMs, () -> {
      timedOut.set(true);
      TransportUtil.closeQuietly(s);
    });
    int accepted = 0;
    try {
      while (accepted < data.length) {
        int n = Math.min(chunk, data.length - accepted);
        out.write(data, accepted, n);
        out.flush();
        accepted += n;
        if (chunkDelayMs > 0 && accepted < data.length) TransportUtil.sleepQuietly(chunkDelayMs);
      }
      return accepted;
    } catch (IOException e) {
      socket = null;
      TransportUtil.closeQuietly(s);
      int known = accepted > 0 ? accepted : -1;
      if (timedOut.get()) throw new TransportException("WRITE_TIMEOUT", "The printer stopped taking data", known, e);
      throw new TransportException("WRITE_FAILED", "The Bluetooth link to the printer broke", known, e);
    } finally {
      watchdog.cancel(false);
    }
  }

  @Override
  public byte[] read(int max, int timeoutMs) throws TransportException {
    BluetoothSocket s = socket;
    if (s == null) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    long deadline = System.currentTimeMillis() + Math.max(1, timeoutMs);
    try {
      // BluetoothInputStream.read() has no timeout: wait for available() instead.
      while (System.currentTimeMillis() < deadline) {
        int avail = in.available();
        if (avail > 0) {
          byte[] buf = new byte[Math.min(Math.max(1, max), avail)];
          int n = in.read(buf);
          if (n < 0) throw new TransportException("DISCONNECTED", "The printer closed the connection", 0);
          if (n == buf.length) return buf;
          byte[] part = new byte[n];
          System.arraycopy(buf, 0, part, 0, n);
          return part;
        }
        TransportUtil.sleepQuietly(15);
      }
      return new byte[0];
    } catch (IOException e) {
      close();
      throw new TransportException("DISCONNECTED", "The Bluetooth link to the printer broke", 0, e);
    }
  }

  @Override
  public void drainInput() {
    try {
      InputStream i = in;
      if (i == null) return;
      int avail = i.available();
      while (avail > 0) {
        long skipped = i.skip(avail);
        if (skipped <= 0) break;
        avail = i.available();
      }
    } catch (IOException ignored) {
      // nothing to drain
    }
  }

  @Override
  public boolean twoWay() {
    return true;
  }

  @Override
  public int maxChunk() {
    return chunk;
  }

  @Override
  public boolean isOpen() {
    BluetoothSocket s = socket;
    return s != null && s.isConnected();
  }

  @Override
  public void close() {
    BluetoothSocket s = socket;
    socket = null;
    TransportUtil.closeQuietly(s);
  }

  @Override
  public String describe() {
    return "Bluetooth (serial port profile)";
  }
}
