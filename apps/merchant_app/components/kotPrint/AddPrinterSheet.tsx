/**
 * Add a Bluetooth, Bluetooth LE, USB or Wi-Fi / LAN thermal printer to THIS phone.
 *
 *   type → find (permission, list / search / pair, BLE characteristic, USB access, IP + port)
 *        → configure (name, paper profile, Indian languages, keep connected)
 *        → optional Test connection / Print sample → Save.
 *
 * Saved printers: connection details stay on this phone (localPrinters); the store's server gets
 * a salted key, the name, the paper width and the capability report. "Print sample" prints a local
 * test ticket (no order data, no print job). A successful send only means the printer accepted the
 * bytes — the screen says to check the paper.
 */
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "@/components/AppText";
import { GatiMitraMerchant } from "@/constants/theme";
import { PRINTER_PROFILE_PRESETS, isAllowedPrinterHost, isAllowedPrinterPort, normalisePrinterProfile, type PrinterProfile } from "@gatimitra/kot-print";
import { kotPrintApi, KotPrintApiError } from "@/services/kotPrintApi";
import { kotPrintAgent } from "@/lib/kotPrint/printAgent";
import {
  gmPrinter,
  type BleCharacteristic,
  type BleDevice,
  type ClassicDevice,
  type NativeEnvironment,
  type NativeTarget,
  type NativeTransportType,
  type UsbDeviceInfo,
} from "@/lib/kotPrint/native/gmPrinter";
import { localKeyFor, localPrinters, nativeTargetOf, publicCapabilities, type LocalPrinter, type LocalTarget } from "@/lib/kotPrint/native/localPrinters";
import { describePrinterError, testTarget, writeToTarget } from "@/lib/kotPrint/native/nativeAdapter";
import { ensureBluetoothPermission, openAppSettings, permissionExplanation } from "@/lib/kotPrint/native/permissions";
import { encodeSampleTicket } from "@/lib/kotPrint/native/sampleTicket";

type Props = {
  visible: boolean;
  onClose: () => void;
  storeId: number;
  token: string;
  storePaperWidthMm: 58 | 80;
  makeDefault: boolean;
  onAdded: () => void;
};

/** The states the brief asks the screen to show, in the merchant's words. */
export type PrinterUiState =
  | "SEARCHING"
  | "PERMISSION_REQUIRED"
  | "FOUND"
  | "CONNECTING"
  | "CONNECTED"
  | "DISCONNECTED"
  | "UNAVAILABLE"
  | "PRINTING"
  | "SENT"
  | "OUTCOME_UNKNOWN"
  | "CONNECT_FAILED";

export const PRINTER_STATE_LABEL: Record<PrinterUiState, string> = {
  SEARCHING: "Searching…",
  PERMISSION_REQUIRED: "Permission required",
  FOUND: "Printer found",
  CONNECTING: "Connecting…",
  CONNECTED: "Connected",
  DISCONNECTED: "Disconnected",
  UNAVAILABLE: "Printer unavailable",
  PRINTING: "Printing…",
  SENT: "Print transmission complete — check the paper",
  OUTCOME_UNKNOWN: "Print outcome unknown — check the paper",
  CONNECT_FAILED: "Connection failed",
};

const TYPE_LABEL: Record<NativeTransportType, string> = {
  BLUETOOTH_CLASSIC: "Bluetooth",
  BLE: "Bluetooth LE",
  USB: "USB (OTG cable)",
  NETWORK: "Wi-Fi / LAN",
};

type Candidate = { target: LocalTarget; name: string; manufacturer?: string | null };

export function AddPrinterSheet(props: Props) {
  const [env, setEnv] = useState<NativeEnvironment | null>(null);
  const [type, setType] = useState<NativeTransportType | null>(null);
  const [ui, setUi] = useState<PrinterUiState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [classic, setClassic] = useState<ClassicDevice[]>([]);
  const [ble, setBle] = useState<BleDevice[]>([]);
  const [bleChars, setBleChars] = useState<{ address: string; name: string | null; list: BleCharacteristic[]; suggested: { service: string; characteristic: string } | null } | null>(null);
  const [usb, setUsb] = useState<UsbDeviceInfo[]>([]);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9100");
  const [chosen, setChosen] = useState<Candidate | null>(null);
  const [name, setName] = useState("");
  const [profile, setProfile] = useState<PrinterProfile>(() => normalisePrinterProfile(null, props.storePaperWidthMm));
  const [twoWay, setTwoWay] = useState<boolean | null>(null);
  const [tested, setTested] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!props.visible) return;
    setType(null);
    setChosen(null);
    setUi(null);
    setNote(null);
    setBlocked(false);
    setTested(false);
    setTwoWay(null);
    setProfile(normalisePrinterProfile(null, props.storePaperWidthMm));
    void gmPrinter?.environment().then(setEnv);
  }, [props.visible, props.storePaperWidthMm]);

  const presets = useMemo(() => PRINTER_PROFILE_PRESETS, []);

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      setUi("CONNECT_FAILED");
      setNote(String((e as Error)?.message ?? e).slice(0, 200));
    } finally {
      setBusy(null);
    }
  };

  const needPermission = async (purpose: "scan" | "connect") => {
    const r = await ensureBluetoothPermission(purpose);
    if (r === "granted") {
      setBlocked(false);
      return true;
    }
    setUi("PERMISSION_REQUIRED");
    setNote(permissionExplanation(purpose));
    setBlocked(r === "blocked");
    return false;
  };

  const loadPaired = () =>
    run("paired", async () => {
      if (!gmPrinter || !(await needPermission("connect"))) return;
      const r = await gmPrinter.listBonded();
      if (!r.ok) {
        setUi(r.code === "PERMISSION_DENIED" ? "PERMISSION_REQUIRED" : "UNAVAILABLE");
        setNote(describePrinterError(r.code, r.message));
        return;
      }
      const list = [...r.devices].sort((a, b) => Number(b.likelyPrinter) - Number(a.likelyPrinter));
      setClassic(list);
      setUi(list.length ? "FOUND" : null);
      setNote(list.length ? null : "No paired devices. Search for the printer below, or pair it in Android Bluetooth settings (PIN is often 0000 or 1234).");
    });

  const searchClassic = () =>
    run("search", async () => {
      if (!gmPrinter || !(await needPermission("scan"))) return;
      setUi("SEARCHING");
      setNote("Keep the printer switched on and close to the phone.");
      const r = await gmPrinter.discoverClassic(12_000);
      if (!r.ok) {
        setUi(r.code === "PERMISSION_DENIED" ? "PERMISSION_REQUIRED" : "UNAVAILABLE");
        setNote(describePrinterError(r.code, r.message));
        return;
      }
      const seen = new Map(classic.map((d) => [d.address, d]));
      for (const d of r.devices) seen.set(d.address, { ...seen.get(d.address), ...d });
      const list = [...seen.values()].sort((a, b) => Number(b.likelyPrinter) - Number(a.likelyPrinter) || Number(b.bonded) - Number(a.bonded));
      setClassic(list);
      setUi(list.length ? "FOUND" : null);
      setNote(list.length ? null : "No Bluetooth devices found. Is the printer on and not connected to another phone?");
    });

  const pickClassic = (d: ClassicDevice) =>
    run(`pick-${d.address}`, async () => {
      if (!gmPrinter) return;
      if (!d.bonded) {
        setUi("CONNECTING");
        setNote("Pairing… Android may ask for the printer's PIN (often 0000 or 1234).");
        const r = await gmPrinter.pairClassic(d.address, 60_000);
        if (!r.ok) {
          setUi("CONNECT_FAILED");
          setNote(describePrinterError(r.code, r.message));
          return;
        }
      }
      choose({ target: { kind: "BLUETOOTH_CLASSIC", address: d.address }, name: d.name ?? "Bluetooth printer" });
    });

  const scanBle = () =>
    run("ble", async () => {
      if (!gmPrinter || !(await needPermission("scan"))) return;
      setUi("SEARCHING");
      setNote(null);
      setBleChars(null);
      const r = await gmPrinter.scanBle(8_000);
      if (!r.ok) {
        setUi(r.code === "PERMISSION_DENIED" ? "PERMISSION_REQUIRED" : "UNAVAILABLE");
        setNote(describePrinterError(r.code, r.message));
        return;
      }
      const list = r.devices.filter((d) => d.connectable).sort((a, b) => Number(b.likelyPrinter) - Number(a.likelyPrinter) || b.rssi - a.rssi);
      setBle(list);
      setUi(list.length ? "FOUND" : null);
      setNote(list.length ? null : "No Bluetooth LE devices found nearby.");
    });

  const inspectBle = (d: BleDevice) =>
    run(`inspect-${d.address}`, async () => {
      if (!gmPrinter) return;
      setUi("CONNECTING");
      setNote("Reading the printer's services…");
      const r = await gmPrinter.inspectBle(d.address, 12_000);
      if (!r.ok) {
        setUi("CONNECT_FAILED");
        setNote(describePrinterError(r.code, r.message));
        return;
      }
      const writable = r.characteristics.filter((c) => /write/.test(c.properties) && c.kind !== "standard");
      setBleChars({ address: d.address, name: d.name, list: writable, suggested: r.suggested ? { service: r.suggested.service, characteristic: r.suggested.characteristic } : null });
      if (!writable.length) {
        setUi("UNAVAILABLE");
        setNote("This device has no characteristic a printer could receive data on. It may not be a BLE printer — try Bluetooth instead.");
        return;
      }
      setUi("FOUND");
      setNote(r.suggested ? "The recommended channel is marked. Change it only if the sample does not print." : "Choose the channel the printer receives data on.");
    });

  const loadUsb = () =>
    run("usb", async () => {
      if (!gmPrinter) return;
      const r = await gmPrinter.listUsb();
      if (!r.ok) {
        setUi("UNAVAILABLE");
        setNote(describePrinterError(r.code, r.message));
        return;
      }
      setUsb(r.devices);
      setUi(r.devices.some((d) => d.usable) ? "FOUND" : null);
      setNote(r.devices.length ? null : "No USB device. Connect the printer with an OTG cable and switch it on.");
    });

  const pickUsb = (d: UsbDeviceInfo) =>
    run(`usb-${d.deviceName}`, async () => {
      if (!gmPrinter) return;
      if (!d.hasPermission) {
        setUi("PERMISSION_REQUIRED");
        setNote("Allow GatiMitra Partner to use the USB printer in the Android dialog.");
        const r = await gmPrinter.requestUsbPermission(d.deviceName, 60_000);
        if (!r.ok) {
          setNote(describePrinterError(r.code, r.message));
          return;
        }
      }
      const label = [d.manufacturerName, d.productName].filter(Boolean).join(" ") || `USB printer ${d.vendorId.toString(16)}:${d.productId.toString(16)}`;
      choose({ target: { kind: "USB", vendorId: d.vendorId, productId: d.productId, productName: d.productName }, name: label, manufacturer: d.manufacturerName });
    });

  const pickNetwork = () => {
    const h = host.trim();
    const p = Number(port);
    if (!isAllowedPrinterHost(h)) {
      setUi("CONNECT_FAILED");
      setNote("Enter the printer's IP address on your shop network, for example 192.168.1.100 (printed on the printer's self-test page).");
      return;
    }
    if (!isAllowedPrinterPort(p)) {
      setUi("CONNECT_FAILED");
      setNote("Port must be 9100 (most printers) or a number from 1024 to 65535.");
      return;
    }
    choose({ target: { kind: "NETWORK", host: h, port: p }, name: `Network printer ${h}` });
  };

  const choose = (c: Candidate) => {
    setChosen(c);
    setName(c.name.slice(0, 80));
    setTested(false);
    setTwoWay(null);
    setUi("FOUND");
    setNote(null);
  };

  const nativeTarget = async (): Promise<NativeTarget | null> => {
    if (!chosen || !gmPrinter) return null;
    if (chosen.target.kind !== "USB") return nativeTargetOf({ target: chosen.target, profile });
    const r = await gmPrinter.listUsb();
    const d = r.ok ? r.devices.find((x) => chosen.target.kind === "USB" && x.vendorId === chosen.target.vendorId && x.productId === chosen.target.productId) : undefined;
    if (!d) {
      setUi("UNAVAILABLE");
      setNote("The USB printer is not plugged in.");
      return null;
    }
    return nativeTargetOf({ target: chosen.target, profile }, d.deviceName);
  };

  const testConnection = () =>
    run("test", async () => {
      if (!type) return;
      const t = await nativeTarget();
      if (!t) return;
      setUi("CONNECTING");
      setNote(null);
      const r = await testTarget(type, t, 10_000);
      if (!r.ok) {
        setUi(r.code === "PERMISSION_DENIED" ? "PERMISSION_REQUIRED" : "CONNECT_FAILED");
        setNote(r.message);
        return;
      }
      setTested(true);
      setTwoWay(r.twoWay);
      const st = r.status;
      setUi(st.paperOut || st.coverOpen || st.state === "ERROR" ? "UNAVAILABLE" : "CONNECTED");
      setNote(
        st.paperOut
          ? "Connected, but the printer reports it is out of paper."
          : st.coverOpen
            ? "Connected, but the printer cover is open."
            : st.state === "ERROR"
              ? `Connected, but ${st.detail ?? "the printer reports an error"}.`
              : r.twoWay
                ? "Connected. The printer answers status checks (paper / cover)."
                : "Connected. This printer does not report paper or cover status — check the paper after printing.",
      );
    });

  const printSample = () =>
    run("sample", async () => {
      if (!type) return;
      const t = await nativeTarget();
      if (!t) return;
      setUi("PRINTING");
      setNote(null);
      const { bytes, warnings, unencodable } = encodeSampleTicket(name || "Printer", profile);
      const r = await writeToTarget(type, t, bytes, 30_000);
      if (!r.ok) {
        setUi(r.bytesWritten === 0 ? "CONNECT_FAILED" : "OUTCOME_UNKNOWN");
        setNote(r.message);
        return;
      }
      setTested(true);
      setUi("SENT");
      setNote(
        [
          "The printer accepted the sample. Check that English, Bengali, Hindi, the ₹ sign and the QR code printed clearly.",
          unencodable.length ? `Not printable in text mode: ${unencodable.slice(0, 6).join(" ")} (turn on Indian languages).` : null,
          warnings.includes("RASTERIZER_FAILED") ? "Indian-language lines could not be drawn on this phone." : null,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });

  const save = () =>
    run("save", async () => {
      if (!chosen || !type) return;
      const displayName = name.trim().slice(0, 80) || TYPE_LABEL[type];
      const localKey = await localKeyFor(chosen.target);
      const existing = await localPrinters.get(localKey);
      const record: LocalPrinter = {
        localKey,
        connectionType: type,
        name: displayName,
        target: chosen.target,
        profile,
        twoWay: tested ? twoWay : existing?.twoWay ?? null,
        servers: existing?.servers ?? {},
        addedAt: existing?.addedAt ?? new Date().toISOString(),
        lastOkAt: existing?.lastOkAt ?? null,
        lastError: null,
      };
      await localPrinters.save(record);
      try {
        const { printerId } = await kotPrintApi.addPrinter(props.storeId, props.token, {
          localKey,
          displayName,
          connectionType: type,
          paperWidthMm: profile.paperWidthMm,
          protocol: "ESC_POS",
          manufacturer: chosen.manufacturer ?? null,
          capabilities: publicCapabilities(record),
          status: tested && (ui === "CONNECTED" || ui === "SENT") ? "CONNECTED" : "UNKNOWN",
        });
        await localPrinters.linkServer(localKey, props.storeId, printerId);
        if (props.makeDefault) await kotPrintApi.updateSettings(props.storeId, props.token, { defaultPrinterId: printerId });
      } catch (e) {
        setUi("CONNECT_FAILED");
        setNote(e instanceof KotPrintApiError ? `Could not save the printer (${e.code}).` : "Network problem — the printer was not saved. Try again.");
        return;
      }
      kotPrintAgent.refresh();
      props.onAdded();
      props.onClose();
    });

  const available = (t: NativeTransportType) =>
    !!gmPrinter && (t === "NETWORK" ? true : t === "USB" ? !!env?.usbHost : t === "BLE" ? !!env?.ble : !!env?.bluetooth);

  return (
    <Modal visible={props.visible} animationType="slide" transparent onRequestClose={props.onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{chosen ? "Printer settings" : type ? `Add ${TYPE_LABEL[type]} printer` : "Add a printer"}</Text>
            <Pressable onPress={props.onClose} hitSlop={12}>
              <Text style={styles.close}>Close</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
            {!gmPrinter ? (
              <Text style={styles.hint}>
                {Platform.OS === "ios"
                  ? "Bluetooth, USB and Wi-Fi printers are not supported on iPhone yet. Use the system print dialog, or a printer connected to an Android phone or the website."
                  : "This app version cannot connect to Bluetooth, USB or Wi-Fi printers. Update GatiMitra Partner."}
              </Text>
            ) : null}

            {ui ? (
              <View style={[styles.state, stateTone(ui)]}>
                <Text style={styles.stateText}>{PRINTER_STATE_LABEL[ui]}</Text>
                {note ? <Text style={styles.stateNote}>{note}</Text> : null}
                {ui === "PERMISSION_REQUIRED" && blocked ? <Btn label="Open app settings" small onPress={() => void openAppSettings()} /> : null}
              </View>
            ) : note ? (
              <Text style={styles.hint}>{note}</Text>
            ) : null}

            {/* 1. Connection type */}
            {gmPrinter && !type ? (
              <View>
                <Text style={styles.hint}>How is the printer connected to this phone?</Text>
                {(["BLUETOOTH_CLASSIC", "BLE", "USB", "NETWORK"] as const).map((t) => (
                  <Pressable
                    key={t}
                    disabled={!available(t)}
                    onPress={() => {
                      setType(t);
                      setUi(null);
                      setNote(null);
                      if (t === "BLUETOOTH_CLASSIC") void loadPaired();
                      if (t === "USB") void loadUsb();
                    }}
                    style={[styles.option, !available(t) && { opacity: 0.45 }]}
                  >
                    <Text style={styles.optionTitle}>{TYPE_LABEL[t]}</Text>
                    <Text style={styles.optionHint}>
                      {!available(t)
                        ? "Not available on this phone"
                        : t === "BLUETOOTH_CLASSIC"
                          ? "Most portable and counter thermal printers"
                          : t === "BLE"
                            ? "Printers that only show up as Bluetooth LE"
                            : t === "USB"
                              ? "Printer cable + OTG adapter"
                              : "Printer on the shop Wi-Fi or LAN (IP address)"}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {/* 2. Find */}
            {type === "BLUETOOTH_CLASSIC" && !chosen ? (
              <View>
                <View style={styles.rowWrap}>
                  <Btn label="Search for printers" small busy={busy === "search"} onPress={searchClassic} />
                  <Btn label="Refresh paired list" small busy={busy === "paired"} onPress={loadPaired} />
                </View>
                {classic.map((d) => (
                  <Pressable key={d.address} style={styles.option} onPress={() => pickClassic(d)} disabled={!!busy}>
                    <Text style={styles.optionTitle}>
                      {d.name ?? "Unnamed device"}
                      {d.likelyPrinter ? " · printer" : ""}
                    </Text>
                    <Text style={styles.optionHint}>
                      {d.bonded ? "Paired" : "Not paired — tap to pair"}
                      {busy === `pick-${d.address}` ? " · working…" : ""}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {type === "BLE" && !chosen ? (
              <View>
                <Btn label={ble.length ? "Search again" : "Search for BLE printers"} small busy={busy === "ble"} onPress={scanBle} />
                {bleChars ? (
                  <View style={{ marginTop: 8 }}>
                    <Text style={styles.label}>{bleChars.name ?? "BLE device"}: data channel</Text>
                    {bleChars.list.map((c) => {
                      const rec = bleChars.suggested?.characteristic === c.characteristic;
                      return (
                        <Pressable
                          key={`${c.service}/${c.characteristic}`}
                          style={styles.option}
                          onPress={() =>
                            choose({ target: { kind: "BLE", address: bleChars.address, service: c.service, characteristic: c.characteristic }, name: bleChars.name ?? "BLE printer" })
                          }
                        >
                          <Text style={styles.optionTitle}>
                            {rec ? "Recommended · " : ""}
                            {c.characteristic.slice(0, 8)}…
                          </Text>
                          <Text style={styles.optionHint}>
                            service {c.service.slice(0, 8)}… · {c.properties}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  ble.map((d) => (
                    <Pressable key={d.address} style={styles.option} onPress={() => inspectBle(d)} disabled={!!busy}>
                      <Text style={styles.optionTitle}>
                        {d.name ?? "Unnamed BLE device"}
                        {d.likelyPrinter ? " · printer" : ""}
                      </Text>
                      <Text style={styles.optionHint}>
                        Signal {d.rssi} dBm{busy === `inspect-${d.address}` ? " · reading…" : ""}
                      </Text>
                    </Pressable>
                  ))
                )}
              </View>
            ) : null}

            {type === "USB" && !chosen ? (
              <View>
                <Btn label="Check USB again" small busy={busy === "usb"} onPress={loadUsb} />
                {usb.map((d) => (
                  <Pressable key={d.deviceName} style={[styles.option, !d.usable && { opacity: 0.45 }]} disabled={!d.usable || !!busy} onPress={() => pickUsb(d)}>
                    <Text style={styles.optionTitle}>{[d.manufacturerName, d.productName].filter(Boolean).join(" ") || "USB device"}</Text>
                    <Text style={styles.optionHint}>
                      {d.usable ? (d.printerClass ? "USB printer" : "Possible printer (vendor interface)") : "Not a printer"}
                      {d.usable && !d.hasPermission ? " · tap to allow access" : ""}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {type === "NETWORK" && !chosen ? (
              <View>
                <Text style={styles.label}>Printer IP address</Text>
                <TextInput value={host} onChangeText={setHost} placeholder="192.168.1.100" keyboardType="numeric" autoCapitalize="none" autoCorrect={false} style={styles.input} />
                <Text style={styles.label}>Port</Text>
                <TextInput value={port} onChangeText={setPort} placeholder="9100" keyboardType="number-pad" style={styles.input} />
                <Text style={styles.note}>
                  Only addresses on your shop network (10.x, 172.16–31.x, 192.168.x, 169.254.x) are accepted. The phone must be on the same Wi-Fi as the
                  printer.
                </Text>
                <Btn label="Continue" onPress={pickNetwork} />
              </View>
            ) : null}

            {/* 3. Configure, test, save */}
            {chosen && type ? (
              <View>
                <Text style={styles.label}>Name</Text>
                <TextInput value={name} onChangeText={setName} maxLength={80} style={styles.input} />
                <Text style={styles.label}>Paper and printer type</Text>
                {presets.map((p) => {
                  const on = p.profile.paperWidthMm === profile.paperWidthMm && p.profile.columns === profile.columns && p.profile.cut === profile.cut && p.profile.chunkSize === profile.chunkSize;
                  return (
                    <Pressable
                      key={p.id}
                      style={[styles.option, on && styles.optionOn]}
                      onPress={() => setProfile({ ...p.profile, unicodeRaster: profile.unicodeRaster, keepConnected: profile.keepConnected })}
                    >
                      <Text style={styles.optionTitle}>{p.label}</Text>
                    </Pressable>
                  );
                })}
                <ToggleRow
                  label="Print Bengali, Hindi and other Indian languages"
                  hint="Printed as images (slower). Off: only English letters, others print as ?"
                  value={profile.unicodeRaster}
                  onChange={(v) => setProfile({ ...profile, unicodeRaster: v })}
                />
                <ToggleRow
                  label="Keep connected between KOTs"
                  hint="Faster for printers on mains power. Off saves a portable printer's battery."
                  value={profile.keepConnected}
                  onChange={(v) => setProfile({ ...profile, keepConnected: v })}
                />
                <View style={styles.rowWrap}>
                  <Btn label="Test connection" small busy={busy === "test"} onPress={testConnection} />
                  <Btn label="Print sample" small busy={busy === "sample"} onPress={printSample} />
                </View>
                <Text style={styles.note}>
                  The sample has no order details. GatiMitra cannot see the paper: “transmission complete” means the printer received the data.
                </Text>
                <Btn label={busy === "save" ? "Saving…" : "Save printer"} onPress={save} busy={busy === "save"} />
                <Pressable onPress={() => setChosen(null)} style={{ marginTop: 10 }}>
                  <Text style={styles.link}>Choose a different printer</Text>
                </Pressable>
              </View>
            ) : null}

            {type && !chosen ? (
              <Pressable
                onPress={() => {
                  setType(null);
                  setUi(null);
                  setNote(null);
                  setBleChars(null);
                }}
                style={{ marginTop: 14 }}
              >
                <Text style={styles.link}>Back to connection types</Text>
              </Pressable>
            ) : null}
            {busy && !["save"].includes(busy) ? <ActivityIndicator color={GatiMitraMerchant.primary} style={{ marginTop: 12 }} /> : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function stateTone(s: PrinterUiState) {
  if (s === "CONNECTED" || s === "SENT" || s === "FOUND") return styles.stateOk;
  if (s === "CONNECT_FAILED" || s === "UNAVAILABLE" || s === "OUTCOME_UNKNOWN" || s === "PERMISSION_REQUIRED" || s === "DISCONNECTED") return styles.stateWarn;
  return styles.stateInfo;
}

function ToggleRow(props: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.optionTitle}>{props.label}</Text>
        {props.hint ? <Text style={styles.optionHint}>{props.hint}</Text> : null}
      </View>
      <Switch value={props.value} onValueChange={props.onChange} trackColor={{ true: GatiMitraMerchant.primary }} />
    </View>
  );
}

function Btn(props: { label: string; onPress: () => void; busy?: boolean; small?: boolean }) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.busy}
      style={({ pressed }) => [styles.btn, props.small && styles.btnSmall, (pressed || props.busy) && { opacity: 0.7 }]}
    >
      <Text style={styles.btnText}>{props.busy ? "…" : props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "flex-end" },
  sheet: { maxHeight: "92%", backgroundColor: "#fff", borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  title: { fontSize: 17, fontWeight: "800", color: GatiMitraMerchant.textPrimary },
  close: { fontSize: 14, fontWeight: "700", color: GatiMitraMerchant.primary },
  hint: { fontSize: 13, color: GatiMitraMerchant.textSecondary, marginVertical: 8 },
  note: { marginTop: 6, marginBottom: 8, fontSize: 12, color: GatiMitraMerchant.textTertiary },
  label: { marginTop: 12, marginBottom: 4, fontSize: 13, fontWeight: "700", color: GatiMitraMerchant.textPrimary },
  input: {
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: GatiMitraMerchant.textPrimary,
  },
  option: { marginTop: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: GatiMitraMerchant.border },
  optionOn: { borderColor: GatiMitraMerchant.primary, borderWidth: 2 },
  optionTitle: { fontSize: 14, fontWeight: "700", color: GatiMitraMerchant.textPrimary },
  optionHint: { marginTop: 2, fontSize: 12, color: GatiMitraMerchant.textSecondary },
  state: { marginVertical: 8, borderRadius: 12, padding: 12, gap: 6 },
  stateOk: { backgroundColor: "#DCFCE7" },
  stateWarn: { backgroundColor: "#FEF3C7" },
  stateInfo: { backgroundColor: GatiMitraMerchant.surfaceSubtle },
  stateText: { fontSize: 14, fontWeight: "800", color: GatiMitraMerchant.textPrimary },
  stateNote: { fontSize: 13, color: GatiMitraMerchant.textPrimary },
  rowWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  btn: { marginTop: 12, backgroundColor: GatiMitraMerchant.primary, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, alignItems: "center" },
  btnSmall: { marginTop: 0, paddingVertical: 8, paddingHorizontal: 12 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 13 },
  link: { fontSize: 13, fontWeight: "700", color: GatiMitraMerchant.primary },
});
