package com.gatimitra.partner.gmprinter;

import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;

import java.util.Arrays;

/**
 * USB / USB-OTG printer: bulk OUT endpoint of the printer-class interface (class 7), or a
 * vendor-specific / CDC data interface with a bulk OUT endpoint (printers that present as a
 * serial device). Two-way only when the interface also has a bulk IN endpoint.
 */
final class UsbTransport implements PrinterTransport {
  private static final int DEFAULT_CHUNK = 4096;

  /** The interface and endpoints a printer would be driven through. */
  static final class Picked {
    final UsbInterface intf;
    final UsbEndpoint out;
    final UsbEndpoint in;
    final boolean printerClass;

    Picked(UsbInterface intf, UsbEndpoint out, UsbEndpoint in, boolean printerClass) {
      this.intf = intf;
      this.out = out;
      this.in = in;
      this.printerClass = printerClass;
    }
  }

  /** Best interface for printing, or null when the device has nothing a printer could use. */
  static Picked pick(UsbDevice device) {
    Picked fallback = null;
    for (int i = 0; i < device.getInterfaceCount(); i++) {
      UsbInterface intf = device.getInterface(i);
      int cls = intf.getInterfaceClass();
      UsbEndpoint out = null;
      UsbEndpoint in = null;
      for (int e = 0; e < intf.getEndpointCount(); e++) {
        UsbEndpoint ep = intf.getEndpoint(e);
        if (ep.getType() != UsbConstants.USB_ENDPOINT_XFER_BULK) continue;
        if (ep.getDirection() == UsbConstants.USB_DIR_OUT && out == null) out = ep;
        if (ep.getDirection() == UsbConstants.USB_DIR_IN && in == null) in = ep;
      }
      if (out == null) continue;
      if (cls == UsbConstants.USB_CLASS_PRINTER) return new Picked(intf, out, in, true);
      boolean usable = cls == UsbConstants.USB_CLASS_VENDOR_SPEC || cls == UsbConstants.USB_CLASS_CDC_DATA;
      if (usable && fallback == null) fallback = new Picked(intf, out, in, false);
    }
    return fallback;
  }

  private final UsbManager manager;
  private final String deviceName;
  private final int chunk;
  private final int chunkDelayMs;
  private volatile UsbDeviceConnection connection;
  private Picked picked;

  UsbTransport(UsbManager manager, String deviceName, int chunk, int chunkDelayMs) {
    this.manager = manager;
    this.deviceName = deviceName == null ? "" : deviceName;
    this.chunk = chunk > 0 ? Math.min(chunk, 16384) : DEFAULT_CHUNK;
    this.chunkDelayMs = Math.max(0, Math.min(chunkDelayMs, 500));
  }

  String deviceName() {
    return deviceName;
  }

  @Override
  public void open(int timeoutMs) throws TransportException {
    close();
    if (manager == null) throw new TransportException("UNSUPPORTED", "This phone cannot use USB printers");
    UsbDevice device = manager.getDeviceList().get(deviceName);
    if (device == null) throw new TransportException("NOT_FOUND", "The USB printer is not connected (check the cable and OTG adapter)");
    if (!manager.hasPermission(device)) throw new TransportException("PERMISSION_DENIED", "Allow GatiMitra Partner to use the USB printer");
    Picked p = pick(device);
    if (p == null) throw new TransportException("UNSUPPORTED", "This USB device is not a printer this app can drive");
    UsbDeviceConnection c = manager.openDevice(device);
    if (c == null) throw new TransportException("CONNECT_FAILED", "Could not open the USB printer");
    if (!c.claimInterface(p.intf, true)) {
      c.close();
      throw new TransportException("BUSY", "The USB printer is in use by another app");
    }
    picked = p;
    connection = c;
  }

  @Override
  public int write(byte[] data, int timeoutMs) throws TransportException {
    UsbDeviceConnection c = connection;
    Picked p = picked;
    if (c == null || p == null) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    long deadline = System.currentTimeMillis() + Math.max(1, timeoutMs);
    int accepted = 0;
    while (accepted < data.length) {
      int left = (int) (deadline - System.currentTimeMillis());
      if (left <= 0) {
        throw new TransportException("WRITE_TIMEOUT", "The printer stopped taking data", accepted > 0 ? accepted : -1);
      }
      int n = Math.min(chunk, data.length - accepted);
      int sent = c.bulkTransfer(p.out, data, accepted, n, Math.min(left, 5000));
      if (sent < 0) {
        boolean attached = manager.getDeviceList().containsKey(deviceName);
        close();
        // A failed bulk transfer may have moved part of the chunk: unknown unless nothing went before.
        int known = accepted > 0 ? accepted : -1;
        if (!attached) throw new TransportException("DISCONNECTED", "The USB printer was unplugged", known);
        throw new TransportException("WRITE_FAILED", "The USB printer did not take the data", known);
      }
      accepted += sent;
      if (chunkDelayMs > 0 && accepted < data.length) TransportUtil.sleepQuietly(chunkDelayMs);
    }
    return accepted;
  }

  @Override
  public byte[] read(int max, int timeoutMs) throws TransportException {
    UsbDeviceConnection c = connection;
    Picked p = picked;
    if (c == null || p == null) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    if (p.in == null) throw new TransportException("UNSUPPORTED", "This USB printer cannot answer status queries");
    int size = Math.max(Math.max(1, max), p.in.getMaxPacketSize());
    byte[] buf = new byte[size];
    int n = c.bulkTransfer(p.in, buf, size, Math.max(1, timeoutMs));
    if (n <= 0) return new byte[0];
    return Arrays.copyOf(buf, Math.min(n, Math.max(1, max)));
  }

  @Override
  public void drainInput() {
    UsbDeviceConnection c = connection;
    Picked p = picked;
    if (c == null || p == null || p.in == null) return;
    byte[] buf = new byte[Math.max(64, p.in.getMaxPacketSize())];
    for (int i = 0; i < 8; i++) {
      if (c.bulkTransfer(p.in, buf, buf.length, 20) <= 0) return;
    }
  }

  @Override
  public boolean twoWay() {
    Picked p = picked;
    return p != null && p.in != null;
  }

  @Override
  public int maxChunk() {
    return chunk;
  }

  @Override
  public boolean isOpen() {
    return connection != null && manager != null && manager.getDeviceList().containsKey(deviceName);
  }

  @Override
  public void close() {
    UsbDeviceConnection c = connection;
    Picked p = picked;
    connection = null;
    picked = null;
    if (c == null) return;
    try {
      if (p != null) c.releaseInterface(p.intf);
    } catch (Exception ignored) {
      // device already gone
    }
    try {
      c.close();
    } catch (Exception ignored) {
      // device already gone
    }
  }

  @Override
  public String describe() {
    Picked p = picked;
    if (p == null) return "USB";
    return "USB " + (p.printerClass ? "printer class" : "vendor interface") + (p.in != null ? ", two-way" : ", one-way");
  }
}
