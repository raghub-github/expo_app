package com.gatimitra.partner.gmprinter;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.ParcelUuid;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

/**
 * GmPrinter: native transports for KOT thermal printers (Bluetooth Classic, BLE, USB OTG, Wi-Fi /
 * LAN) plus a text rasterizer for Indian scripts. Registered from MainApplication by
 * plugins/withGmPrinter.js. The JS side (lib/kotPrint/native) implements the KOT engine's
 * PrinterAdapter on top of this module; job logic, idempotency and the dispatch gate stay in JS.
 *
 * Every method resolves a result object instead of rejecting for transport failures, so a printer
 * problem is data (code + message + bytesWritten), never an unhandled promise rejection. Raw
 * Bluetooth addresses and IP addresses never leave the phone: JS stores them locally and the
 * server only sees a salted hash.
 */
@SuppressLint("MissingPermission") // every Bluetooth entry point checks the runtime permission first
public class GmPrinterModule extends ReactContextBaseJavaModule {
  public static final String NAME = "GmPrinter";
  private static final Pattern PRINTER_NAME = Pattern.compile(
      "(print|pos|thermal|receipt|kot|rpp|mtp|xp-|zj|gp-|tm-|pt-|bt-?p|58mm|80mm|label)", Pattern.CASE_INSENSITIVE);
  private static final byte[][] STATUS_QUERIES = {{0x10, 0x04, 0x01}, {0x10, 0x04, 0x02}, {0x10, 0x04, 0x04}};

  private static final class Conn {
    final String type;
    final String targetKey;
    final PrinterTransport transport;
    volatile String lastCode;
    volatile String lastMessage;
    volatile long lastOkAt;

    Conn(String type, String targetKey, PrinterTransport transport) {
      this.type = type;
      this.targetKey = targetKey;
      this.transport = transport;
    }
  }

  private final Context appContext;
  private final ExecutorService io = Executors.newCachedThreadPool();
  private final ConcurrentHashMap<String, ExecutorService> lanes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, Conn> conns = new ConcurrentHashMap<>();
  private final AtomicBoolean monitoring = new AtomicBoolean(false);

  private final BroadcastReceiver linkMonitor = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      String action = intent.getAction();
      if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
        UsbDevice d = usbDeviceExtra(intent);
        if (d == null) return;
        for (Conn c : conns.values()) {
          if (c.transport instanceof UsbTransport && ((UsbTransport) c.transport).deviceName().equals(d.getDeviceName())) {
            c.lastCode = "DISCONNECTED";
            c.lastMessage = "The USB printer was unplugged";
            c.transport.close();
          }
        }
      } else if (BluetoothDevice.ACTION_ACL_DISCONNECTED.equals(action)) {
        BluetoothDevice d = bluetoothDeviceExtra(intent);
        if (d == null) return;
        String address = d.getAddress();
        for (Conn c : conns.values()) {
          if (c.transport instanceof ClassicTransport && ((ClassicTransport) c.transport).address().equalsIgnoreCase(address)) {
            c.lastCode = "DISCONNECTED";
            c.lastMessage = "The Bluetooth link to the printer dropped";
            c.transport.close();
          }
        }
      }
    }
  };

  public GmPrinterModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.appContext = reactContext.getApplicationContext();
  }

  @Override
  public String getName() {
    return NAME;
  }

  @Override
  public void invalidate() {
    for (Conn c : conns.values()) c.transport.close();
    conns.clear();
    if (monitoring.getAndSet(false)) {
      try {
        appContext.unregisterReceiver(linkMonitor);
      } catch (Exception ignored) {
        // not registered
      }
    }
    for (ExecutorService e : lanes.values()) e.shutdownNow();
    io.shutdownNow();
    super.invalidate();
  }

  // -- helpers ------------------------------------------------------------------

  private void ensureMonitoring() {
    if (monitoring.getAndSet(true)) return;
    IntentFilter f = new IntentFilter();
    f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
    f.addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED);
    ContextCompat.registerReceiver(appContext, linkMonitor, f, ContextCompat.RECEIVER_EXPORTED);
  }

  /** Connections are looked up by the id JS chose; a missing id never throws. */
  private Conn conn(String id) {
    return id == null ? null : conns.get(id);
  }

  /** One single-thread lane per connection id, so calls for one printer never interleave. */
  private ExecutorService lane(String id) {
    if (id == null) return io;
    for (;;) {
      ExecutorService e = lanes.get(id);
      if (e != null && !e.isShutdown()) return e;
      ExecutorService created = Executors.newSingleThreadExecutor();
      boolean installed = e == null ? lanes.putIfAbsent(id, created) == null : lanes.replace(id, e, created);
      if (installed) return created;
      created.shutdown();
    }
  }

  /** Runs on the id's lane; a lane retired by a concurrent disconnect falls back to the shared pool. */
  private void onLane(String id, Runnable task) {
    try {
      lane(id).execute(task);
    } catch (RejectedExecutionException e) {
      io.execute(task);
    }
  }

  private BluetoothAdapter adapter() {
    BluetoothManager bm = (BluetoothManager) appContext.getSystemService(Context.BLUETOOTH_SERVICE);
    return bm == null ? null : bm.getAdapter();
  }

  private UsbManager usb() {
    return (UsbManager) appContext.getSystemService(Context.USB_SERVICE);
  }

  @SuppressWarnings("deprecation")
  private static BluetoothDevice bluetoothDeviceExtra(Intent intent) {
    if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice.class);
    return intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
  }

  @SuppressWarnings("deprecation")
  private static UsbDevice usbDeviceExtra(Intent intent) {
    if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class);
    return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
  }

  private static WritableMap failure(String code, String message) {
    WritableMap m = Arguments.createMap();
    m.putBoolean("ok", false);
    m.putString("code", code);
    m.putString("message", message == null ? code : message);
    return m;
  }

  private static String str(ReadableMap m, String key) {
    return m != null && m.hasKey(key) && !m.isNull(key) ? m.getString(key) : null;
  }

  private static int num(ReadableMap m, String key, int fallback) {
    if (m == null || !m.hasKey(key) || m.isNull(key)) return fallback;
    try {
      return (int) Math.round(m.getDouble(key));
    } catch (Exception e) {
      return fallback;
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

  private static boolean likelyPrinter(String name, int major) {
    if (major == BluetoothClass.Device.Major.IMAGING) return true;
    return name != null && PRINTER_NAME.matcher(name).find();
  }

  private static String safeName(BluetoothDevice d) {
    try {
      return d.getName();
    } catch (SecurityException e) {
      return null;
    }
  }

  private static int majorClass(BluetoothDevice d) {
    try {
      BluetoothClass c = d.getBluetoothClass();
      return c == null ? -1 : c.getMajorDeviceClass();
    } catch (SecurityException e) {
      return -1;
    }
  }

  private static String typeName(BluetoothDevice d) {
    try {
      switch (d.getType()) {
        case BluetoothDevice.DEVICE_TYPE_CLASSIC:
          return "classic";
        case BluetoothDevice.DEVICE_TYPE_LE:
          return "le";
        case BluetoothDevice.DEVICE_TYPE_DUAL:
          return "dual";
        default:
          return "unknown";
      }
    } catch (SecurityException e) {
      return "unknown";
    }
  }

  private PrinterTransport createTransport(String type, ReadableMap target) throws TransportException {
    int chunk = num(target, "chunkSize", 0);
    int delay = num(target, "chunkDelayMs", -1);
    switch (type) {
      case "BLUETOOTH_CLASSIC":
        return new ClassicTransport(appContext, adapter(), str(target, "address"), chunk, Math.max(0, delay));
      case "BLE":
        return new BleTransport(appContext, adapter(), str(target, "address"), str(target, "service"), str(target, "characteristic"), chunk, delay);
      case "USB":
        return new UsbTransport(usb(), str(target, "deviceName"), chunk, Math.max(0, delay));
      case "NETWORK":
        return new TcpTransport(str(target, "host"), num(target, "port", 9100), chunk, Math.max(0, delay));
      default:
        throw new TransportException("UNSUPPORTED", "Unknown printer connection type");
    }
  }

  private static String targetKey(String type, ReadableMap t) {
    return type + "|" + str(t, "address") + "|" + str(t, "service") + "|" + str(t, "characteristic") + "|"
        + str(t, "deviceName") + "|" + str(t, "host") + "|" + num(t, "port", 0) + "|" + num(t, "chunkSize", 0) + "|" + num(t, "chunkDelayMs", -1);
  }

  // -- environment & discovery --------------------------------------------------

  @ReactMethod
  public void getEnvironment(Promise promise) {
    WritableMap m = Arguments.createMap();
    BluetoothAdapter a = adapter();
    PackageManager pm = appContext.getPackageManager();
    m.putInt("sdkInt", Build.VERSION.SDK_INT);
    m.putBoolean("bluetooth", a != null);
    boolean enabled = false;
    try {
      enabled = a != null && a.isEnabled();
    } catch (SecurityException ignored) {
      // treated as off
    }
    m.putBoolean("bluetoothEnabled", enabled);
    m.putBoolean("ble", pm.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE));
    m.putBoolean("usbHost", pm.hasSystemFeature(PackageManager.FEATURE_USB_HOST));
    m.putBoolean("network", true);
    m.putBoolean("canConnectBluetooth", TransportUtil.canConnectBluetooth(appContext));
    m.putBoolean("canScanBluetooth", TransportUtil.canScanBluetooth(appContext));
    promise.resolve(m);
  }

  @ReactMethod
  public void listBondedDevices(Promise promise) {
    io.execute(() -> {
      BluetoothAdapter a = adapter();
      if (a == null) {
        promise.resolve(failure("UNSUPPORTED", "This phone has no Bluetooth"));
        return;
      }
      if (!TransportUtil.canConnectBluetooth(appContext)) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner"));
        return;
      }
      try {
        if (!a.isEnabled()) {
          promise.resolve(failure("BLUETOOTH_OFF", "Bluetooth is off"));
          return;
        }
        WritableArray list = Arguments.createArray();
        Set<BluetoothDevice> bonded = a.getBondedDevices();
        if (bonded != null) {
          for (BluetoothDevice d : bonded) {
            WritableMap x = Arguments.createMap();
            String name = safeName(d);
            int major = majorClass(d);
            x.putString("address", d.getAddress());
            x.putString("name", name);
            x.putString("type", typeName(d));
            x.putInt("majorClass", major);
            x.putBoolean("bonded", true);
            x.putBoolean("likelyPrinter", likelyPrinter(name, major));
            list.pushMap(x);
          }
        }
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putArray("devices", list);
        promise.resolve(m);
      } catch (SecurityException e) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner"));
      } catch (Throwable t) {
        promise.resolve(failure("UNKNOWN", t.getClass().getSimpleName()));
      }
    });
  }

  @ReactMethod
  public void discoverClassic(double timeoutMs, Promise promise) {
    io.execute(() -> {
      BluetoothAdapter a = adapter();
      if (a == null) {
        promise.resolve(failure("UNSUPPORTED", "This phone has no Bluetooth"));
        return;
      }
      if (!TransportUtil.canScanBluetooth(appContext) || !TransportUtil.canConnectBluetooth(appContext)) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) to search for printers"));
        return;
      }
      final Map<String, Object[]> found = new LinkedHashMap<>();
      final CountDownLatch finished = new CountDownLatch(1);
      BroadcastReceiver r = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
          if (BluetoothDevice.ACTION_FOUND.equals(intent.getAction())) {
            BluetoothDevice d = bluetoothDeviceExtra(intent);
            if (d == null) return;
            String name = intent.getStringExtra(BluetoothDevice.EXTRA_NAME);
            if (name == null) name = safeName(d);
            short rssi = intent.getShortExtra(BluetoothDevice.EXTRA_RSSI, Short.MIN_VALUE);
            boolean bonded;
            try {
              bonded = d.getBondState() == BluetoothDevice.BOND_BONDED;
            } catch (SecurityException e) {
              bonded = false;
            }
            synchronized (found) {
              found.put(d.getAddress(), new Object[] {name, (int) rssi, typeName(d), majorClass(d), bonded});
            }
          } else if (BluetoothAdapter.ACTION_DISCOVERY_FINISHED.equals(intent.getAction())) {
            finished.countDown();
          }
        }
      };
      IntentFilter f = new IntentFilter();
      f.addAction(BluetoothDevice.ACTION_FOUND);
      f.addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED);
      ContextCompat.registerReceiver(appContext, r, f, ContextCompat.RECEIVER_EXPORTED);
      try {
        if (!a.isEnabled()) {
          promise.resolve(failure("BLUETOOTH_OFF", "Bluetooth is off"));
          return;
        }
        if (a.isDiscovering()) a.cancelDiscovery();
        if (!a.startDiscovery()) {
          promise.resolve(failure("SCAN_FAILED", "Could not start searching (is Location on?)"));
          return;
        }
        await(finished, Math.max(3000, Math.min((long) timeoutMs, 30000)));
        a.cancelDiscovery();
        WritableArray list = Arguments.createArray();
        synchronized (found) {
          for (Map.Entry<String, Object[]> e : found.entrySet()) {
            Object[] v = e.getValue();
            WritableMap x = Arguments.createMap();
            x.putString("address", e.getKey());
            x.putString("name", (String) v[0]);
            x.putInt("rssi", (Integer) v[1]);
            x.putString("type", (String) v[2]);
            x.putInt("majorClass", (Integer) v[3]);
            x.putBoolean("bonded", (Boolean) v[4]);
            x.putBoolean("likelyPrinter", likelyPrinter((String) v[0], (Integer) v[3]));
            list.pushMap(x);
          }
        }
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putArray("devices", list);
        promise.resolve(m);
      } catch (SecurityException e) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) to search for printers"));
      } catch (Throwable t) {
        promise.resolve(failure("UNKNOWN", t.getClass().getSimpleName()));
      } finally {
        try {
          appContext.unregisterReceiver(r);
        } catch (Exception ignored) {
          // already gone
        }
      }
    });
  }

  @ReactMethod
  public void pairClassic(String address, double timeoutMs, Promise promise) {
    io.execute(() -> {
      BluetoothAdapter a = adapter();
      if (a == null) {
        promise.resolve(failure("UNSUPPORTED", "This phone has no Bluetooth"));
        return;
      }
      if (!TransportUtil.canConnectBluetooth(appContext)) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner"));
        return;
      }
      if (address == null || !BluetoothAdapter.checkBluetoothAddress(address.toUpperCase(Locale.ROOT))) {
        promise.resolve(failure("INVALID_TARGET", "Unknown printer address"));
        return;
      }
      final String addr = address.toUpperCase(Locale.ROOT);
      final AtomicInteger state = new AtomicInteger(BluetoothDevice.BOND_NONE);
      final CountDownLatch done = new CountDownLatch(1);
      BroadcastReceiver r = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
          BluetoothDevice d = bluetoothDeviceExtra(intent);
          if (d == null || !addr.equalsIgnoreCase(d.getAddress())) return;
          int now = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.BOND_NONE);
          int before = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, BluetoothDevice.BOND_NONE);
          state.set(now);
          if (now == BluetoothDevice.BOND_BONDED || (now == BluetoothDevice.BOND_NONE && before == BluetoothDevice.BOND_BONDING)) {
            done.countDown();
          }
        }
      };
      ContextCompat.registerReceiver(appContext, r, new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED), ContextCompat.RECEIVER_EXPORTED);
      try {
        BluetoothDevice d = a.getRemoteDevice(addr);
        if (d.getBondState() == BluetoothDevice.BOND_BONDED) {
          WritableMap m = Arguments.createMap();
          m.putBoolean("ok", true);
          m.putBoolean("bonded", true);
          promise.resolve(m);
          return;
        }
        if (TransportUtil.canScanBluetooth(appContext) && a.isDiscovering()) a.cancelDiscovery();
        if (!d.createBond()) {
          promise.resolve(failure("PAIRING_FAILED", "Pairing could not start"));
          return;
        }
        await(done, Math.max(5000, Math.min((long) timeoutMs, 120000)));
        boolean bonded = state.get() == BluetoothDevice.BOND_BONDED;
        if (!bonded) {
          promise.resolve(failure("PAIRING_FAILED", "Pairing was not completed (wrong PIN, cancelled or timed out)"));
          return;
        }
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putBoolean("bonded", true);
        promise.resolve(m);
      } catch (SecurityException e) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) for GatiMitra Partner"));
      } catch (Throwable t) {
        promise.resolve(failure("UNKNOWN", t.getClass().getSimpleName()));
      } finally {
        try {
          appContext.unregisterReceiver(r);
        } catch (Exception ignored) {
          // already gone
        }
      }
    });
  }

  @ReactMethod
  public void scanBle(double timeoutMs, Promise promise) {
    io.execute(() -> {
      BluetoothAdapter a = adapter();
      if (a == null || !appContext.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
        promise.resolve(failure("UNSUPPORTED", "This phone has no Bluetooth LE"));
        return;
      }
      if (!TransportUtil.canScanBluetooth(appContext) || !TransportUtil.canConnectBluetooth(appContext)) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) to search for printers"));
        return;
      }
      final Map<String, Object[]> found = new LinkedHashMap<>();
      final AtomicInteger failed = new AtomicInteger(0);
      ScanCallback cb = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
          add(result);
        }

        @Override
        public void onBatchScanResults(List<ScanResult> results) {
          for (ScanResult r : results) add(r);
        }

        @Override
        public void onScanFailed(int errorCode) {
          failed.set(errorCode == 0 ? -1 : errorCode);
        }

        private void add(ScanResult r) {
          BluetoothDevice d = r.getDevice();
          if (d == null) return;
          ScanRecord rec = r.getScanRecord();
          String name = rec != null ? rec.getDeviceName() : null;
          if (name == null) name = safeName(d);
          List<String> uuids = new ArrayList<>();
          if (rec != null && rec.getServiceUuids() != null) {
            for (ParcelUuid u : rec.getServiceUuids()) uuids.add(u.getUuid().toString());
          }
          boolean connectable = Build.VERSION.SDK_INT < 26 || r.isConnectable();
          synchronized (found) {
            found.put(d.getAddress(), new Object[] {name, r.getRssi(), uuids, connectable});
          }
        }
      };
      try {
        if (!a.isEnabled()) {
          promise.resolve(failure("BLUETOOTH_OFF", "Bluetooth is off"));
          return;
        }
        BluetoothLeScanner scanner = a.getBluetoothLeScanner();
        if (scanner == null) {
          promise.resolve(failure("BLUETOOTH_OFF", "Bluetooth is off"));
          return;
        }
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
        scanner.startScan(null, settings, cb);
        TransportUtil.sleepQuietly(Math.max(2000, Math.min((long) timeoutMs, 20000)));
        try {
          scanner.stopScan(cb);
        } catch (Exception ignored) {
          // Bluetooth turned off meanwhile
        }
        if (failed.get() != 0 && found.isEmpty()) {
          promise.resolve(failure("SCAN_FAILED", "Bluetooth LE search failed (code " + failed.get() + ")"));
          return;
        }
        WritableArray list = Arguments.createArray();
        synchronized (found) {
          for (Map.Entry<String, Object[]> e : found.entrySet()) {
            Object[] v = e.getValue();
            String name = (String) v[0];
            @SuppressWarnings("unchecked")
            List<String> uuids = (List<String>) v[2];
            WritableMap x = Arguments.createMap();
            x.putString("address", e.getKey());
            x.putString("name", name);
            x.putInt("rssi", (Integer) v[1]);
            x.putBoolean("connectable", (Boolean) v[3]);
            WritableArray u = Arguments.createArray();
            for (String s : uuids) u.pushString(s);
            x.putArray("serviceUuids", u);
            x.putBoolean("likelyPrinter", likelyPrinter(name, -1));
            list.pushMap(x);
          }
        }
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putArray("devices", list);
        promise.resolve(m);
      } catch (SecurityException e) {
        promise.resolve(failure("PERMISSION_DENIED", "Allow Nearby devices (Bluetooth) to search for printers"));
      } catch (Throwable t) {
        promise.resolve(failure("UNKNOWN", t.getClass().getSimpleName()));
      }
    });
  }

  @ReactMethod
  public void inspectBle(String address, double timeoutMs, Promise promise) {
    io.execute(() -> {
      BleTransport t = new BleTransport(appContext, adapter(), address, null, null, 0, -1);
      try {
        t.openLink((int) Math.max(3000, Math.min(timeoutMs, 30000)));
        WritableArray chars = Arguments.createArray();
        for (String[] c : t.listCharacteristics()) {
          WritableMap x = Arguments.createMap();
          x.putString("service", c[0]);
          x.putString("characteristic", c[1]);
          x.putString("properties", c[2]);
          x.putString("kind", c[3]);
          chars.pushMap(x);
        }
        String[] s = t.suggestion();
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putInt("mtu", t.mtu());
        m.putArray("characteristics", chars);
        if (s != null) {
          WritableMap sug = Arguments.createMap();
          sug.putString("service", s[0]);
          sug.putString("characteristic", s[1]);
          sug.putString("notify", s[2]);
          sug.putString("writeType", s[3]);
          m.putMap("suggested", sug);
        }
        promise.resolve(m);
      } catch (TransportException e) {
        promise.resolve(failure(e.code, e.getMessage()));
      } catch (Throwable e) {
        promise.resolve(failure("UNKNOWN", e.getClass().getSimpleName()));
      } finally {
        t.close();
      }
    });
  }

  @ReactMethod
  public void listUsbDevices(Promise promise) {
    UsbManager m = usb();
    if (m == null || !appContext.getPackageManager().hasSystemFeature(PackageManager.FEATURE_USB_HOST)) {
      promise.resolve(failure("UNSUPPORTED", "This phone cannot use USB devices (no USB host / OTG support)"));
      return;
    }
    WritableArray list = Arguments.createArray();
    for (UsbDevice d : m.getDeviceList().values()) {
      UsbTransport.Picked p = UsbTransport.pick(d);
      WritableMap x = Arguments.createMap();
      x.putString("deviceName", d.getDeviceName());
      x.putInt("vendorId", d.getVendorId());
      x.putInt("productId", d.getProductId());
      x.putBoolean("printerClass", p != null && p.printerClass);
      x.putBoolean("usable", p != null);
      x.putBoolean("twoWay", p != null && p.in != null);
      x.putBoolean("hasPermission", m.hasPermission(d));
      String product = null;
      String maker = null;
      try {
        product = d.getProductName();
        maker = d.getManufacturerName();
      } catch (SecurityException ignored) {
        // names need permission on some Android versions
      }
      x.putString("productName", product);
      x.putString("manufacturerName", maker);
      list.pushMap(x);
    }
    WritableMap out = Arguments.createMap();
    out.putBoolean("ok", true);
    out.putArray("devices", list);
    promise.resolve(out);
  }

  @ReactMethod
  public void requestUsbPermission(String deviceName, double timeoutMs, Promise promise) {
    io.execute(() -> {
      UsbManager m = usb();
      UsbDevice d = m == null ? null : m.getDeviceList().get(deviceName);
      if (d == null) {
        promise.resolve(failure("NOT_FOUND", "The USB printer is not connected"));
        return;
      }
      if (m.hasPermission(d)) {
        WritableMap ok = Arguments.createMap();
        ok.putBoolean("ok", true);
        ok.putBoolean("granted", true);
        promise.resolve(ok);
        return;
      }
      final String action = appContext.getPackageName() + ".GM_USB_PERMISSION";
      final AtomicBoolean granted = new AtomicBoolean(false);
      final CountDownLatch answered = new CountDownLatch(1);
      BroadcastReceiver r = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
          if (!action.equals(intent.getAction())) return;
          granted.set(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false));
          answered.countDown();
        }
      };
      ContextCompat.registerReceiver(appContext, r, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);
      try {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE; // the system adds EXTRA_PERMISSION_GRANTED
        Intent intent = new Intent(action).setPackage(appContext.getPackageName());
        PendingIntent pi = PendingIntent.getBroadcast(appContext, 7101, intent, flags);
        m.requestPermission(d, pi);
        await(answered, Math.max(5000, Math.min((long) timeoutMs, 120000)));
        boolean g = granted.get() || m.hasPermission(d);
        if (!g) {
          promise.resolve(failure("PERMISSION_DENIED", "USB permission was not given"));
          return;
        }
        WritableMap ok = Arguments.createMap();
        ok.putBoolean("ok", true);
        ok.putBoolean("granted", true);
        promise.resolve(ok);
      } catch (Throwable t) {
        promise.resolve(failure("UNKNOWN", t.getClass().getSimpleName()));
      } finally {
        try {
          appContext.unregisterReceiver(r);
        } catch (Exception ignored) {
          // already gone
        }
      }
    });
  }

  // -- connections --------------------------------------------------------------

  @ReactMethod
  public void connect(String id, String type, ReadableMap target, double timeoutMs, Promise promise) {
    if (id == null || id.isEmpty()) {
      promise.resolve(failure("INVALID_TARGET", "Missing connection id"));
      return;
    }
    ensureMonitoring();
    final String key = targetKey(type, target);
    final int timeout = (int) Math.max(1000, Math.min(timeoutMs, 60000));
    onLane(id, () -> {
      try {
        Conn existing = conn(id);
        if (existing != null && existing.targetKey.equals(key) && existing.transport.isOpen()) {
          promise.resolve(connected(existing));
          return;
        }
        if (existing != null) {
          existing.transport.close();
          conns.remove(id);
        }
        PrinterTransport t = createTransport(type, target);
        t.open(timeout);
        Conn c = new Conn(type, key, t);
        c.lastOkAt = System.currentTimeMillis();
        conns.put(id, c);
        promise.resolve(connected(c));
      } catch (TransportException e) {
        promise.resolve(failure(e.code, e.getMessage()));
      } catch (Throwable e) {
        promise.resolve(failure("UNKNOWN", e.getClass().getSimpleName()));
      }
    });
  }

  private static WritableMap connected(Conn c) {
    WritableMap m = Arguments.createMap();
    m.putBoolean("ok", true);
    m.putBoolean("twoWay", c.transport.twoWay());
    m.putInt("maxChunk", c.transport.maxChunk());
    m.putString("detail", c.transport.describe());
    return m;
  }

  @ReactMethod
  public void write(String id, String base64, double timeoutMs, Promise promise) {
    final int timeout = (int) Math.max(1000, Math.min(timeoutMs, 120000));
    onLane(id, () -> {
      Conn c = conn(id);
      if (c == null || !c.transport.isOpen()) {
        WritableMap m = failure("DISCONNECTED", "Printer not connected");
        m.putInt("bytesWritten", 0);
        promise.resolve(m);
        return;
      }
      byte[] data;
      try {
        data = Base64.decode(base64, Base64.DEFAULT);
      } catch (IllegalArgumentException e) {
        WritableMap m = failure("INVALID_DATA", "Print data could not be decoded");
        m.putInt("bytesWritten", 0);
        promise.resolve(m);
        return;
      }
      try {
        int n = c.transport.write(data, timeout);
        c.lastOkAt = System.currentTimeMillis();
        c.lastCode = null;
        c.lastMessage = null;
        WritableMap m = Arguments.createMap();
        m.putBoolean("ok", true);
        m.putInt("bytesWritten", n);
        promise.resolve(m);
      } catch (TransportException e) {
        c.lastCode = e.code;
        c.lastMessage = e.getMessage();
        WritableMap m = failure(e.code, e.getMessage());
        m.putInt("bytesWritten", e.bytesWritten);
        promise.resolve(m);
      } catch (Throwable e) {
        c.lastCode = "UNKNOWN";
        WritableMap m = failure("UNKNOWN", e.getClass().getSimpleName());
        m.putInt("bytesWritten", -1);
        promise.resolve(m);
      }
    });
  }

  /**
   * ESC/POS real-time status: DLE EOT 1 (printer), 2 (offline cause), 4 (paper sensor). Replies
   * are returned raw (-1 = no reply) and decoded in JS. A printer that never answers is one-way
   * in practice: status unknown, which is not an error.
   */
  @ReactMethod
  public void queryStatus(String id, double timeoutMs, Promise promise) {
    final int perQuery = (int) Math.max(200, Math.min(timeoutMs, 3000));
    onLane(id, () -> {
      Conn c = conn(id);
      if (c == null || !c.transport.isOpen()) {
        promise.resolve(failure("DISCONNECTED", "Printer not connected"));
        return;
      }
      WritableMap m = Arguments.createMap();
      m.putBoolean("ok", true);
      if (!c.transport.twoWay()) {
        m.putBoolean("supported", false);
        promise.resolve(m);
        return;
      }
      WritableArray raw = Arguments.createArray();
      try {
        c.transport.drainInput();
        boolean answered = true;
        for (byte[] q : STATUS_QUERIES) {
          if (!answered) {
            raw.pushInt(-1);
            continue;
          }
          c.transport.write(q, 2000);
          byte[] reply = c.transport.read(1, perQuery);
          if (reply.length == 0) {
            answered = false;
            raw.pushInt(-1);
          } else {
            raw.pushInt(reply[0] & 0xff);
          }
        }
        c.lastOkAt = System.currentTimeMillis();
        m.putBoolean("supported", true);
        m.putArray("raw", raw);
        promise.resolve(m);
      } catch (TransportException e) {
        c.lastCode = e.code;
        c.lastMessage = e.getMessage();
        if ("UNSUPPORTED".equals(e.code)) {
          WritableMap u = Arguments.createMap();
          u.putBoolean("ok", true);
          u.putBoolean("supported", false);
          promise.resolve(u);
          return;
        }
        promise.resolve(failure(e.code, e.getMessage()));
      } catch (Throwable e) {
        promise.resolve(failure("UNKNOWN", e.getClass().getSimpleName()));
      }
    });
  }

  @ReactMethod
  public void connectionState(String id, Promise promise) {
    Conn c = conn(id);
    WritableMap m = Arguments.createMap();
    m.putBoolean("exists", c != null);
    m.putBoolean("open", c != null && c.transport.isOpen());
    if (c != null) {
      m.putString("type", c.type);
      m.putString("lastCode", c.lastCode);
      m.putString("lastMessage", c.lastMessage);
      m.putDouble("lastOkAt", (double) c.lastOkAt);
      m.putString("detail", c.transport.describe());
    }
    promise.resolve(m);
  }

  @ReactMethod
  public void disconnect(String id, Promise promise) {
    onLane(id, () -> {
      Conn c = id == null ? null : conns.remove(id);
      if (c != null) c.transport.close();
      // Retire this id's lane (throw-away probe / sample ids would otherwise leave a thread each).
      ExecutorService retired = id == null ? null : lanes.remove(id);
      if (retired != null) retired.shutdown();
      promise.resolve(true);
    });
  }

  @ReactMethod
  public void disconnectAll(Promise promise) {
    for (Map.Entry<String, Conn> e : conns.entrySet()) {
      Conn c = e.getValue();
      conns.remove(e.getKey());
      c.transport.close();
    }
    promise.resolve(true);
  }

  // -- text rasterizer (synchronous: the ESC/POS encoder calls it while building bytes) --

  @ReactMethod(isBlockingSynchronousMethod = true)
  public WritableMap rasterizeText(String text, boolean bold, boolean big, double maxWidth, double cellDots) {
    try {
      TextRaster.Result r = TextRaster.render(text, bold, big, (int) maxWidth, (int) cellDots);
      if (r == null) return null;
      WritableMap m = Arguments.createMap();
      m.putInt("width", r.width);
      m.putInt("height", r.height);
      m.putString("data", Base64.encodeToString(r.data, Base64.NO_WRAP));
      return m;
    } catch (Throwable t) {
      return null;
    }
  }
}
