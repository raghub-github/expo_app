package com.gatimitra.partner.gmprinter;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.content.Context;
import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Bluetooth Low Energy printer. There is no standard BLE printing profile: each vendor exposes a
 * "serial" service with a write characteristic (and sometimes a notify characteristic for
 * replies). The characteristic is chosen from a list of services common on thermal printers, or
 * the one the merchant picked after inspecting the printer, or the first writable characteristic
 * of a non-standard service. ESC/POS over BLE is confirmed only when the printer answers a
 * status query or a test print comes out.
 *
 * Writes are split to the negotiated MTU and paced on onCharacteristicWrite (Android reports it
 * for writes without response too), plus an optional delay for printers with small buffers.
 */
@SuppressLint("MissingPermission") // every entry point checks the runtime permission first
final class BleTransport implements PrinterTransport {
  private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

  /** {service, write characteristic, notify characteristic or null} seen on thermal printers. */
  private static final String[][] KNOWN = {
    {"000018f0-0000-1000-8000-00805f9b34fb", "00002af1-0000-1000-8000-00805f9b34fb", "00002af0-0000-1000-8000-00805f9b34fb"},
    {"49535343-fe7d-4ae5-8fa9-9fafd205e455", "49535343-8841-43f4-a8d4-ecbe34729bb3", "49535343-1e4d-4bd9-ba61-23c647249616"},
    {"e7810a71-73ae-499d-8c15-faa9aef0c3f2", "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f", "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f"},
    {"0000ff00-0000-1000-8000-00805f9b34fb", "0000ff02-0000-1000-8000-00805f9b34fb", "0000ff01-0000-1000-8000-00805f9b34fb"},
    {"0000fff0-0000-1000-8000-00805f9b34fb", "0000fff2-0000-1000-8000-00805f9b34fb", "0000fff1-0000-1000-8000-00805f9b34fb"},
    {"0000ffe0-0000-1000-8000-00805f9b34fb", "0000ffe1-0000-1000-8000-00805f9b34fb", "0000ffe1-0000-1000-8000-00805f9b34fb"},
  };

  /** Standard services that never carry printer data. */
  private static final String[] STANDARD = {"00001800-", "00001801-", "0000180a-", "0000180f-", "0000180d-"};

  private final Context ctx;
  private final BluetoothAdapter adapter;
  private final String address;
  private final String wantService;
  private final String wantCharacteristic;
  private final int chunkOverride;
  private final int chunkDelayMs;

  private volatile BluetoothGatt gatt;
  private volatile boolean connected;
  private volatile int mtu = 23;
  private volatile int lastWriteStatus = BluetoothGatt.GATT_SUCCESS;
  private volatile CountDownLatch connectLatch;
  private volatile CountDownLatch servicesLatch;
  private volatile CountDownLatch mtuLatch;
  private volatile CountDownLatch descriptorLatch;
  private final Semaphore writeDone = new Semaphore(0);
  private final ByteArrayOutputStream rx = new ByteArrayOutputStream();
  private BluetoothGattCharacteristic writeChar;
  private BluetoothGattCharacteristic notifyChar;
  private boolean withoutResponse;

  BleTransport(Context ctx, BluetoothAdapter adapter, String address, String service, String characteristic, int chunk, int chunkDelayMs) {
    this.ctx = ctx;
    this.adapter = adapter;
    this.address = address == null ? "" : address.trim().toUpperCase(Locale.ROOT);
    this.wantService = service == null ? "" : service.trim().toLowerCase(Locale.ROOT);
    this.wantCharacteristic = characteristic == null ? "" : characteristic.trim().toLowerCase(Locale.ROOT);
    this.chunkOverride = chunk;
    this.chunkDelayMs = chunkDelayMs < 0 ? -1 : Math.min(chunkDelayMs, 500);
  }

  String address() {
    return address;
  }

  private final BluetoothGattCallback callback = new BluetoothGattCallback() {
    @Override
    public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
      connected = newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS;
      CountDownLatch l = connectLatch;
      if (l != null) l.countDown();
      if (!connected) writeDone.release(); // wake a waiting writer: it sees the link is gone
    }

    @Override
    public void onServicesDiscovered(BluetoothGatt g, int status) {
      CountDownLatch l = servicesLatch;
      if (l != null) l.countDown();
    }

    @Override
    public void onMtuChanged(BluetoothGatt g, int newMtu, int status) {
      if (status == BluetoothGatt.GATT_SUCCESS && newMtu >= 23) mtu = newMtu;
      CountDownLatch l = mtuLatch;
      if (l != null) l.countDown();
    }

    @Override
    public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
      lastWriteStatus = status;
      writeDone.release();
    }

    @Override
    public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
      CountDownLatch l = descriptorLatch;
      if (l != null) l.countDown();
    }

    // Android 12 and older.
    @Override
    @SuppressWarnings("deprecation")
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
      appendRx(c.getValue());
    }

    // Android 13+.
    @Override
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
      appendRx(value);
    }
  };

  private void appendRx(byte[] value) {
    if (value == null || value.length == 0) return;
    synchronized (rx) {
      if (rx.size() < 4096) rx.write(value, 0, value.length);
    }
  }

  private static boolean await(CountDownLatch l, long ms) {
    try {
      return l.await(Math.max(1, ms), TimeUnit.MILLISECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  /** Connects and discovers services; does not pick a characteristic (used by inspect too). */
  void openLink(int timeoutMs) throws TransportException {
    close();
    if (adapter == null) throw new TransportException("UNSUPPORTED", "This phone has no Bluetooth");
    if (!TransportUtil.canConnectBluetooth(ctx)) throw new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner");
    if (!adapter.isEnabled()) throw new TransportException("BLUETOOTH_OFF", "Bluetooth is off");
    if (!BluetoothAdapter.checkBluetoothAddress(address)) throw new TransportException("INVALID_TARGET", "Unknown printer address");
    long deadline = System.currentTimeMillis() + Math.max(3000, timeoutMs);
    BluetoothDevice device;
    try {
      device = adapter.getRemoteDevice(address);
    } catch (IllegalArgumentException e) {
      throw new TransportException("INVALID_TARGET", "Unknown printer address", 0, e);
    }
    connectLatch = new CountDownLatch(1);
    connected = false;
    BluetoothGatt g;
    try {
      g = device.connectGatt(ctx, false, callback, BluetoothDevice.TRANSPORT_LE);
    } catch (SecurityException e) {
      throw new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner", 0, e);
    }
    if (g == null) throw new TransportException("CONNECT_FAILED", "Could not start a Bluetooth LE connection");
    gatt = g;
    if (!await(connectLatch, deadline - System.currentTimeMillis()) || !connected) {
      close();
      throw new TransportException("CONNECT_TIMEOUT", "The printer did not answer (switched off or out of range?)");
    }
    mtuLatch = new CountDownLatch(1);
    try {
      if (g.requestMtu(247)) await(mtuLatch, Math.min(3000, deadline - System.currentTimeMillis()));
    } catch (SecurityException ignored) {
      // keep the default MTU
    }
    servicesLatch = new CountDownLatch(1);
    boolean started;
    try {
      started = g.discoverServices();
    } catch (SecurityException e) {
      close();
      throw new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner", 0, e);
    }
    if (!started || !await(servicesLatch, Math.max(1000, deadline - System.currentTimeMillis())) || !connected) {
      close();
      throw new TransportException("CONNECT_FAILED", "Could not read the printer's Bluetooth services");
    }
  }

  @Override
  public void open(int timeoutMs) throws TransportException {
    openLink(timeoutMs);
    BluetoothGatt g = gatt;
    if (!pickCharacteristics(g.getServices())) {
      close();
      throw new TransportException("UNSUPPORTED", "No printer data channel found on this Bluetooth LE device");
    }
    if (notifyChar != null) {
      try {
        if (g.setCharacteristicNotification(notifyChar, true)) {
          BluetoothGattDescriptor d = notifyChar.getDescriptor(CCCD);
          if (d != null) {
            byte[] value = (notifyChar.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
            descriptorLatch = new CountDownLatch(1);
            boolean ok = writeDescriptor(g, d, value);
            if (!ok || !await(descriptorLatch, 2000)) notifyChar = null;
          } else {
            notifyChar = null;
          }
        } else {
          notifyChar = null;
        }
      } catch (SecurityException e) {
        notifyChar = null;
      }
    }
  }

  @SuppressWarnings("deprecation")
  private static boolean writeDescriptor(BluetoothGatt g, BluetoothGattDescriptor d, byte[] value) {
    if (Build.VERSION.SDK_INT >= 33) return g.writeDescriptor(d, value) == BluetoothStatusCodes.SUCCESS;
    d.setValue(value);
    return g.writeDescriptor(d);
  }

  private static boolean isStandard(UUID uuid) {
    String s = uuid.toString().toLowerCase(Locale.ROOT);
    for (String p : STANDARD) if (s.startsWith(p)) return true;
    return false;
  }

  private static boolean writable(BluetoothGattCharacteristic c) {
    int p = c.getProperties();
    return (p & (BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE)) != 0;
  }

  private static boolean notifiable(BluetoothGattCharacteristic c) {
    int p = c.getProperties();
    return (p & (BluetoothGattCharacteristic.PROPERTY_NOTIFY | BluetoothGattCharacteristic.PROPERTY_INDICATE)) != 0;
  }

  private boolean pickCharacteristics(List<BluetoothGattService> services) {
    writeChar = null;
    notifyChar = null;
    // 1. The characteristic the merchant chose after inspecting the printer.
    if (!wantService.isEmpty() && !wantCharacteristic.isEmpty()) {
      for (BluetoothGattService s : services) {
        if (!s.getUuid().toString().equalsIgnoreCase(wantService)) continue;
        for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
          if (c.getUuid().toString().equalsIgnoreCase(wantCharacteristic) && writable(c)) writeChar = c;
        }
        if (writeChar != null) {
          for (BluetoothGattCharacteristic c : s.getCharacteristics()) if (notifiable(c)) { notifyChar = c; break; }
          break;
        }
      }
      if (writeChar == null) return false; // the chosen channel is gone: never guess another one
    }
    // 2. Services common on thermal printers.
    if (writeChar == null) {
      for (String[] k : KNOWN) {
        for (BluetoothGattService s : services) {
          if (!s.getUuid().toString().equalsIgnoreCase(k[0])) continue;
          for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
            String u = c.getUuid().toString();
            if (u.equalsIgnoreCase(k[1]) && writable(c)) writeChar = c;
            if (k[2] != null && u.equalsIgnoreCase(k[2]) && notifiable(c)) notifyChar = c;
          }
          if (writeChar != null) break;
          notifyChar = null;
        }
        if (writeChar != null) break;
      }
    }
    // 3. First writable characteristic of a non-standard service.
    if (writeChar == null) {
      for (BluetoothGattService s : services) {
        if (isStandard(s.getUuid())) continue;
        for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
          if (writeChar == null && writable(c)) writeChar = c;
        }
        if (writeChar != null) {
          for (BluetoothGattCharacteristic c : s.getCharacteristics()) if (notifiable(c)) { notifyChar = c; break; }
          break;
        }
      }
    }
    if (writeChar == null) return false;
    withoutResponse = (writeChar.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
    return true;
  }

  /** Services and characteristics, for the "Inspect printer" screen. Needs openLink() first. */
  List<String[]> listCharacteristics() {
    List<String[]> out = new ArrayList<>();
    BluetoothGatt g = gatt;
    if (g == null) return out;
    for (BluetoothGattService s : g.getServices()) {
      for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
        int p = c.getProperties();
        String props = ((p & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0 ? "write " : "")
            + ((p & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0 ? "writeNoResponse " : "")
            + ((p & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0 ? "notify " : "")
            + ((p & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0 ? "indicate " : "")
            + ((p & BluetoothGattCharacteristic.PROPERTY_READ) != 0 ? "read " : "");
        out.add(new String[] {s.getUuid().toString(), c.getUuid().toString(), props.trim(), isStandard(s.getUuid()) ? "standard" : "custom"});
      }
    }
    return out;
  }

  /** After openLink(): {service, write characteristic, notify characteristic or "", write type}, or null. */
  String[] suggestion() {
    BluetoothGatt g = gatt;
    if (g == null || !pickCharacteristics(g.getServices())) return null;
    return new String[] {
      writeChar.getService().getUuid().toString(),
      writeChar.getUuid().toString(),
      notifyChar != null ? notifyChar.getUuid().toString() : "",
      withoutResponse ? "writeNoResponse" : "write"
    };
  }

  String chosenService() {
    return writeChar == null ? null : writeChar.getService().getUuid().toString();
  }

  String chosenCharacteristic() {
    return writeChar == null ? null : writeChar.getUuid().toString();
  }

  int mtu() {
    return mtu;
  }

  @SuppressWarnings("deprecation")
  private boolean issueWrite(BluetoothGatt g, byte[] chunk) {
    int type = withoutResponse ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
    if (Build.VERSION.SDK_INT >= 33) return g.writeCharacteristic(writeChar, chunk, type) == BluetoothStatusCodes.SUCCESS;
    writeChar.setWriteType(type);
    writeChar.setValue(chunk);
    return g.writeCharacteristic(writeChar);
  }

  @Override
  public int write(byte[] data, int timeoutMs) throws TransportException {
    BluetoothGatt g = gatt;
    if (g == null || !connected || writeChar == null) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    int size = maxChunk();
    int delay = chunkDelayMs >= 0 ? chunkDelayMs : (withoutResponse ? 10 : 0);
    long deadline = System.currentTimeMillis() + Math.max(1, timeoutMs);
    int accepted = 0;
    writeDone.drainPermits();
    try {
      while (accepted < data.length) {
        int n = Math.min(size, data.length - accepted);
        byte[] chunk = new byte[n];
        System.arraycopy(data, accepted, chunk, 0, n);
        // The stack refuses a write while the previous one is still queued: retry until the deadline.
        boolean issued = false;
        while (!issued) {
          if (!connected) throw new TransportException("DISCONNECTED", "The Bluetooth LE link to the printer broke", accepted > 0 ? accepted : 0);
          if (System.currentTimeMillis() >= deadline) {
            throw new TransportException("WRITE_TIMEOUT", "The printer stopped taking data", accepted > 0 ? accepted : 0);
          }
          issued = issueWrite(g, chunk);
          if (!issued) TransportUtil.sleepQuietly(10);
        }
        boolean done;
        try {
          done = writeDone.tryAcquire(Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
          Thread.currentThread().interrupt();
          done = false;
        }
        // From here the chunk was handed to the stack: its fate is unknown unless confirmed.
        if (!connected) throw new TransportException("DISCONNECTED", "The Bluetooth LE link to the printer broke", accepted > 0 ? accepted : -1);
        if (!done) throw new TransportException("WRITE_TIMEOUT", "The printer stopped taking data", accepted > 0 ? accepted : -1);
        if (lastWriteStatus != BluetoothGatt.GATT_SUCCESS) {
          throw new TransportException("WRITE_FAILED", "The printer refused the data", accepted > 0 ? accepted : -1);
        }
        accepted += n;
        if (delay > 0 && accepted < data.length) TransportUtil.sleepQuietly(delay);
      }
      return accepted;
    } catch (SecurityException e) {
      throw new TransportException("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner", accepted > 0 ? accepted : -1, e);
    }
  }

  @Override
  public byte[] read(int max, int timeoutMs) throws TransportException {
    if (notifyChar == null) throw new TransportException("UNSUPPORTED", "This printer does not send replies over Bluetooth LE");
    long deadline = System.currentTimeMillis() + Math.max(1, timeoutMs);
    while (System.currentTimeMillis() < deadline) {
      synchronized (rx) {
        if (rx.size() > 0) {
          byte[] all = rx.toByteArray();
          int n = Math.min(Math.max(1, max), all.length);
          byte[] out = new byte[n];
          System.arraycopy(all, 0, out, 0, n);
          rx.reset();
          if (all.length > n) rx.write(all, n, all.length - n);
          return out;
        }
      }
      if (!connected) throw new TransportException("DISCONNECTED", "The Bluetooth LE link to the printer broke", 0);
      TransportUtil.sleepQuietly(15);
    }
    return new byte[0];
  }

  @Override
  public void drainInput() {
    synchronized (rx) {
      rx.reset();
    }
  }

  @Override
  public boolean twoWay() {
    return notifyChar != null;
  }

  @Override
  public int maxChunk() {
    int byMtu = Math.max(20, Math.min(mtu - 3, 512));
    return chunkOverride > 0 ? Math.max(20, Math.min(chunkOverride, byMtu)) : byMtu;
  }

  @Override
  public boolean isOpen() {
    return gatt != null && connected;
  }

  @Override
  public void close() {
    BluetoothGatt g = gatt;
    gatt = null;
    connected = false;
    writeDone.release();
    if (g == null) return;
    try {
      g.disconnect();
    } catch (Exception ignored) {
      // already gone
    }
    try {
      g.close();
    } catch (Exception ignored) {
      // already gone
    }
  }

  @Override
  public String describe() {
    return "Bluetooth LE, mtu " + mtu + (withoutResponse ? ", write without response" : ", write with response")
        + (notifyChar != null ? ", replies on" : ", no replies");
  }
}
