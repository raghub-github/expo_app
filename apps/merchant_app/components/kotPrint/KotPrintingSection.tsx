/**
 * Printing & KOT (automatic KOT printing engine). Shown inside Printer settings.
 *
 * Every accepted order prints a merchant ticket, then a kitchen ticket (no customer, payment or
 * price), on the printer the store chose; with none chosen, on the printer connected most recently. Accepting
 * orders never waits for printing: with no printer, jobs queue and are never lost.
 *
 * Hidden entirely while the backend has the engine switched off.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from "react-native";
import * as Device from "expo-device";
import Constants from "expo-constants";
import { AppText as Text } from "@/components/AppText";
import { GatiMitraMerchant } from "@/constants/theme";
import {
  KotPrintApiError,
  isEngineDisabled,
  kotPrintApi,
  type KotJobSummary,
  type KotOverview,
  type KotPrinter,
} from "@/services/kotPrintApi";
import { kotPrintAgent, type AgentSnapshot, type HostedPrinterState } from "@/lib/kotPrint/printAgent";
import { getOrCreateMerchantDeviceId } from "@/lib/merchantDeviceId";
import {
  COPY_CHOICES,
  CUT_CHOICES,
  DARKNESS_CHOICES,
  DARKNESS_METHOD_CHOICES,
  FEED_CHOICES,
  TEXT_CHOICES,
  describeAttempt,
  effectivePrinterProfile,
  normalisePrinterProfile,
  printerUsedWithoutDefault,
  ticketNames,
  type Choice,
  type JobAttempt,
  type PrinterProfile,
} from "@gatimitra/kot-print";
import { AddPrinterSheet, PRINTER_STATE_LABEL, type PrinterUiState } from "./AddPrinterSheet";
import { NATIVE_TRANSPORTS, gmPrinter, isNativeTransport } from "@/lib/kotPrint/native/gmPrinter";
import { localPrinters } from "@/lib/kotPrint/native/localPrinters";
import { nativeTargetFor, probePrinter, withPrinterLock, writeToTarget } from "@/lib/kotPrint/native/nativeAdapter";
import { encodeSampleTicket } from "@/lib/kotPrint/native/sampleTicket";

type Props = { storeId: number; token: string; storePaperWidthMm: 58 | 80 };

const STATUS_LABEL: Record<string, string> = {
  CREATED: "Queued",
  WAITING_FOR_PRINTER: "Waiting for a printer",
  WAITING_FOR_DEVICE: "Printer phone is offline",
  WAITING_FOR_APPROVAL: "Needs approval to print here",
  CLAIMED: "Preparing to print",
  DISPATCHING: "Printing…",
  TRANSPORT_WRITE_COMPLETED: "Sent — not confirmed",
  PRINTER_ACKNOWLEDGED: "Printer confirmed",
  PARTIALLY_PRINTED: "Partly printed",
  FAILED: "Not printed",
  OUTCOME_UNKNOWN: "Outcome unknown — verify before reprint",
  CANCELLED_BEFORE_DISPATCH: "Cancelled",
  COMPLETED: "Printed",
};

const KIND_LABEL: Record<string, string> = { AUTO_ACCEPT: "Auto", MANUAL_REPRINT: "Reprint", TEST_PRINT: "Test" };

const ERROR_TEXT: Record<string, string> = {
  owner_or_manager_required: "Only the owner or a manager can do this.",
  reprint_not_allowed: "You are not allowed to reprint. Ask the owner or a manager.",
  duplicate_risk_not_acknowledged: "This KOT may already have printed. Confirm before printing again.",
  device_revoked: "This phone was removed from printing by the owner or a manager.",
  printer_not_available: "That printer is not available.",
  no_printer: "No printer is connected. Connect one, or choose a default printer.",
  ticket_printers_not_available: "Separate printers and copies are not available yet.",
  job_already_sent_to_printer: "This job was already sent to the printer and cannot be cancelled.",
};

const errText = (e: unknown) =>
  e instanceof KotPrintApiError ? ERROR_TEXT[e.code] ?? `Something went wrong (${e.code}).` : "Network problem — try again.";

export function KotPrintingSection({ storeId, token, storePaperWidthMm }: Props) {
  const [ov, setOv] = useState<KotOverview | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [jobs, setJobs] = useState<KotJobSummary[]>([]);
  const [agent, setAgent] = useState<AgentSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<KotPrinter | null>(null);

  const isManager = ov?.role === "OWNER" || ov?.role === "MANAGER";
  const canReprint = isManager || !!ov?.settings.staffCanReprint;

  const load = useCallback(async () => {
    try {
      const [o, j] = await Promise.all([kotPrintApi.overview(storeId, token), kotPrintApi.jobs(storeId, token, { status: "ALL", limit: 25 })]);
      setOv(o);
      setJobs(j.jobs);
      setDisabled(false);
      setError(null);
    } catch (e) {
      if (isEngineDisabled(e)) setDisabled(true);
      else setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [storeId, token]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => kotPrintAgent.subscribe(setAgent), []);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
      kotPrintAgent.refresh();
      await load();
    } catch (e) {
      Alert.alert("Printing", errText(e));
    } finally {
      setBusy(null);
    }
  };

  const thisDevicePrinters = useMemo(() => (ov && ov.thisDeviceId != null ? ov.printers.filter((p) => p.hostDeviceId === ov.thisDeviceId) : []), [ov]);
  const attention = useMemo(
    () => jobs.filter((j) => ["WAITING_FOR_APPROVAL", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "PARTIALLY_PRINTED", "FAILED", "OUTCOME_UNKNOWN", "TRANSPORT_WRITE_COMPLETED"].includes(j.status)),
    [jobs],
  );

  if (loading) return <ActivityIndicator color={GatiMitraMerchant.primary} style={{ marginTop: 24 }} />;
  if (disabled) return null; // engine switched off on the server: nothing to show
  if (!ov) return error ? <Text style={styles.error}>{error}</Text> : null;

  const registerThisDevice = () =>
    act("register", async () => {
      await getOrCreateMerchantDeviceId();
      await kotPrintApi.registerDevice(storeId, token, {
        platform: Platform.OS === "ios" ? "ios" : "android",
        appVersion: Constants.expoConfig?.version ?? null,
        deviceName: (Device.modelName ?? Device.deviceName ?? "Phone").slice(0, 80),
        capabilities: { transports: ["SYSTEM_DIALOG", "SIMULATED", ...NATIVE_TRANSPORTS] },
      });
    });

  const addPrinter = (kind: "SYSTEM_DIALOG" | "SIMULATED") =>
    act(`add-${kind}`, async () => {
      const deviceId = await getOrCreateMerchantDeviceId();
      await kotPrintApi.addPrinter(storeId, token, {
        // One printer of each software kind per phone; the key is not a hardware secret.
        localKey: `${kind.toLowerCase()}:${deviceId}`.slice(0, 128),
        displayName: kind === "SIMULATED" ? "Simulated printer (prints nothing)" : "System print dialog",
        connectionType: kind,
        protocol: kind === "SIMULATED" ? "ESC_POS" : "SYSTEM_PRINT",
        paperWidthMm: storePaperWidthMm,
        status: "CONNECTED",
      });
    });

  const setSetting = (patch: Parameters<typeof kotPrintApi.updateSettings>[2]) => act("settings", () => kotPrintApi.updateSettings(storeId, token, patch));

  // "Print again" uses the printer the store uses now for those tickets: this is how a person moves
  // a waiting KOT off an offline printer (the job never moves to another printer by itself).
  const retry = (j: KotJobSummary) => {
    const risky = j.status === "PARTIALLY_PRINTED" || j.status === "OUTCOME_UNKNOWN";
    if (!risky) return void act(`retry-${j.id}`, () => kotPrintApi.retry(storeId, token, j.id, false));
    Alert.alert(
      "Print again?",
      j.status === "PARTIALLY_PRINTED"
        ? `Already printed: ${ticketNames(j.ticketsDone) || "none"}. Only the ${ticketNames(j.pendingTickets)} will print. Check the printer first.`
        : "This KOT may already have printed. Printing again can make a duplicate KOT. Check the printer first.",
      [
        { text: "Don't print", style: "cancel" },
        { text: "Print again", style: "destructive", onPress: () => void act(`retry-${j.id}`, () => kotPrintApi.retry(storeId, token, j.id, true)) },
      ],
    );
  };

  const reprint = (j: KotJobSummary) => {
    if (!j.ordersFoodId) return;
    const stillWaiting = ["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL"].includes(j.status);
    Alert.alert(
      "Reprint KOT?",
      stillWaiting
        ? "This KOT has not printed yet and will still print when its printer is back, so a reprint makes a second copy. To print it now instead, use “Print now” under Needs attention."
        : "A second copy marked REPRINT will print.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Both tickets", onPress: () => void act(`rp-${j.id}`, () => kotPrintApi.reprint(storeId, token, { ordersFoodId: j.ordersFoodId! })) },
        { text: "Kitchen only", onPress: () => void act(`rp-${j.id}`, () => kotPrintApi.reprint(storeId, token, { ordersFoodId: j.ordersFoodId!, tickets: ["KITCHEN"] })) },
      ],
    );
  };

  // ── Printers hosted by this phone (native transports) ──
  const checkConnection = (p: KotPrinter) =>
    act(`chk-${p.id}`, async () => {
      const local = await localPrinters.byServerPrinter(storeId, p.id);
      if (!local) {
        Alert.alert(p.displayName, "This printer's connection details are not on this phone. Remove it and add it again.");
        return;
      }
      const r = await probePrinter(local.localKey, 10_000);
      kotPrintAgent.noteProbe(p.id, r);
      await kotPrintApi.heartbeat(storeId, token, [{ printerId: p.id, status: r.state, detail: r.detail?.slice(0, 200) ?? null }]);
      Alert.alert(
        p.displayName,
        r.state === "CONNECTED"
          ? r.twoWay
            ? "Connected. The printer reports it is ready (paper and cover OK)."
            : "Connected. This printer does not report paper or cover status."
          : r.detail ?? "Connection failed.",
      );
    });

  const printSampleOn = (p: KotPrinter) =>
    act(`smp-${p.id}`, async () => {
      const local = await localPrinters.byServerPrinter(storeId, p.id);
      if (!local) {
        Alert.alert(p.displayName, "This printer's connection details are not on this phone. Remove it and add it again.");
        return;
      }
      const profile = effectivePrinterProfile(p.capabilities, local.profile, p.paperWidthMm);
      const r = await withPrinterLock(local.localKey, async () => {
        // A kept-open link would hold the transport: close it, send the sample on a fresh link.
        await gmPrinter?.disconnect(local.localKey);
        const target = await nativeTargetFor(local);
        return writeToTarget(local.connectionType, target, encodeSampleTicket(p.displayName, profile).bytes, 30_000);
      });
      Alert.alert(
        p.displayName,
        r.ok
          ? `${PRINTER_STATE_LABEL.SENT}. Check that English, Bengali, Hindi, ₹ and the QR code printed clearly.`
          : `${r.bytesWritten === 0 ? PRINTER_STATE_LABEL.CONNECT_FAILED : PRINTER_STATE_LABEL.OUTCOME_UNKNOWN}: ${r.message}`,
      );
    });

  const disconnectNative = (p: KotPrinter) =>
    act(`dc-${p.id}`, async () => {
      const local = await localPrinters.byServerPrinter(storeId, p.id);
      if (local) await withPrinterLock(local.localKey, async () => gmPrinter?.disconnect(local.localKey));
    });

  // Saved on the server, so the phone or computer of the printer uses it from its next KOT on.
  const saveEdit = (p: KotPrinter, displayName: string, paperWidthMm: 58 | 80, profile: PrinterProfile | null) =>
    act(`edit-${p.id}`, async () => {
      await kotPrintApi.updatePrinter(storeId, token, p.id, { displayName, paperWidthMm, ...(profile ? { profile } : {}) });
      const hostedHere = ov.thisDeviceId != null && p.hostDeviceId === ov.thisDeviceId;
      const local = hostedHere && isNativeTransport(p.connectionType) ? await localPrinters.byServerPrinter(storeId, p.id) : null;
      if (local) await localPrinters.update(local.localKey, { name: displayName, ...(profile ? { profile } : {}) });
      setEditing(null);
    });

  const q = ov.queue;
  const chosen = ov.settings.defaultPrinterId ?? ov.settings.managerPrinterId ?? ov.settings.kitchenPrinterId;
  // Nothing chosen: the printer connected most recently prints.
  const fallback = chosen == null ? printerUsedWithoutDefault(ov.printers, ov.devices) : null;
  const noPrinter = chosen == null && !fallback;
  // D4: orders accepted on the website, by auto-accept or on another phone print on the store's
  // printer only if its phone is allowed to ("Always allow"), since nobody is there to approve.
  const defaultPrinter = ov.printers.find((p) => p.id === (chosen ?? fallback?.id)) ?? null;
  const defaultHost = defaultPrinter ? ov.devices.find((d) => d.id === defaultPrinter.hostDeviceId) ?? null : null;
  const needsAuthorisation = !!defaultHost && !defaultHost.revoked && !defaultHost.remotePrintAllowed;

  return (
    <View>
      <Text style={styles.sectionTitle}>Automatic KOT printing</Text>
      <Text style={styles.sub}>
        Each accepted order prints a merchant ticket and then a kitchen ticket (items and notes only: no customer, payment or prices). Accepting
        orders never waits for the printer.
      </Text>
      <Text style={styles.note}>
        KOTs print only while the printer phone has this app open on screen (or the website's printing page is open on the printer
        computer). Nothing prints while the app is closed or in the background; waiting KOTs print when it is opened again.
      </Text>

      {noPrinter || q.waitingForPrinter > 0 ? (
        <View style={[styles.banner, styles.bannerWarn]}>
          <Text style={styles.bannerTitle}>{noPrinter ? "No printer connected" : "KOTs are waiting for a printer"}</Text>
          <Text style={styles.bannerText}>
            {q.waitingForPrinter > 0 ? `${q.waitingForPrinter} KOT(s) waiting. ` : ""}
            Orders are still accepted. Connect a printer below: KOTs from the last 30 minutes then print by themselves; older ones wait
            under Needs attention for you to print them.
          </Text>
        </View>
      ) : null}
      {needsAuthorisation && defaultHost ? (
        <View style={[styles.banner, styles.bannerWarn]}>
          <Text style={styles.bannerTitle}>Automatic KOTs need this printer allowed</Text>
          <Text style={styles.bannerText}>
            Orders accepted on the website, by auto-accept or on another phone wait for approval before printing on {defaultPrinter!.displayName}.
            {isManager ? " Allow its phone to print them automatically?" : " Ask the owner or a manager to allow it."}
          </Text>
          {isManager ? (
            <Button
              label={`Always allow ${defaultHost.deviceName ?? "the printer phone"}`}
              small
              busy={busy === `grant-${defaultHost.id}`}
              onPress={() => act(`grant-${defaultHost.id}`, () => kotPrintApi.allowRemotePrint(storeId, token, defaultHost.id))}
            />
          ) : null}
        </View>
      ) : null}
      {q.needsAttention + q.waitingForApproval + q.waitingForDevice > 0 ? (
        <View style={[styles.banner, styles.bannerInfo]}>
          <Text style={styles.bannerText}>
            {[
              q.waitingForApproval ? `${q.waitingForApproval} need approval` : null,
              q.waitingForDevice ? `${q.waitingForDevice} waiting for the printer phone` : null,
              q.needsAttention ? `${q.needsAttention} need a check` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
      ) : null}

      {/* This phone */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>This phone</Text>
        {ov.thisDeviceId == null ? (
          <>
            <Text style={styles.hint}>Use this phone to print KOTs? It must stay open (app in front) near the printer.</Text>
            <Button label="Use this phone for printing" onPress={registerThisDevice} busy={busy === "register"} />
          </>
        ) : (
          <>
            <Text style={styles.hint}>
              {thisDevicePrinters.length
                ? `Hosts ${thisDevicePrinters.length} printer(s). ${agent?.state === "running" ? "Printing is active while the app is open." : ""}`
                : "Registered. Add a printer to print from this phone."}
            </Text>
            {isManager ? (
              <View style={styles.rowWrap}>
                {gmPrinter ? <Button label="Add Bluetooth / USB / Wi-Fi printer" onPress={() => setAdding(true)} small /> : null}
                <Button label="Add system print dialog" onPress={() => addPrinter("SYSTEM_DIALOG")} busy={busy === "add-SYSTEM_DIALOG"} small />
                <Button label="Add simulated printer (testing)" onPress={() => addPrinter("SIMULATED")} busy={busy === "add-SIMULATED"} small />
              </View>
            ) : null}
            <Text style={styles.note}>
              {gmPrinter
                ? "Thermal printers (ESC/POS) over Bluetooth, Bluetooth LE, USB OTG or the shop Wi-Fi print KOTs by themselves. The system print dialog needs a tap for each KOT."
                : Platform.OS === "ios"
                  ? "Bluetooth, USB and Wi-Fi thermal printers are not supported on iPhone yet. The system print dialog needs a tap for each KOT."
                  : "This app version cannot use Bluetooth, USB or Wi-Fi printers — update the app. The system print dialog needs a tap for each KOT."}
            </Text>
          </>
        )}
      </View>

      {/* Printers */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Printers</Text>
        {ov.printers.length === 0 ? <Text style={styles.hint}>No printers yet.</Text> : null}
        {ov.printers.map((p) => {
          const hostedHere = ov.thisDeviceId != null && p.hostDeviceId === ov.thisDeviceId;
          return (
            <PrinterRow
              key={p.id}
              p={p}
              isManager={isManager}
              busy={busy}
              hostedHere={hostedHere}
              usedNow={fallback?.id === p.id}
              live={hostedHere ? agent?.printers[p.id] ?? null : null}
              onDefault={() => setSetting({ defaultPrinterId: p.id })}
              onTest={() => act(`test-${p.id}`, () => kotPrintApi.testPrint(storeId, token, p.id))}
              onEdit={() => setEditing(p)}
              onCheck={hostedHere && isNativeTransport(p.connectionType) ? () => checkConnection(p) : undefined}
              onSample={hostedHere && isNativeTransport(p.connectionType) ? () => printSampleOn(p) : undefined}
              onDisconnect={hostedHere && isNativeTransport(p.connectionType) ? () => disconnectNative(p) : undefined}
              onRemove={() =>
                Alert.alert("Remove printer?", `${p.displayName} will stop printing. Queued KOTs wait for another printer.`, [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Remove",
                    style: "destructive",
                    onPress: () =>
                      void act(`rm-${p.id}`, async () => {
                        await kotPrintApi.removePrinter(storeId, token, p.id);
                        if (hostedHere && isNativeTransport(p.connectionType)) {
                          const local = await localPrinters.byServerPrinter(storeId, p.id);
                          if (local) await gmPrinter?.disconnect(local.localKey);
                          await localPrinters.unlinkServer(storeId, p.id);
                        }
                      }),
                  },
                ])
              }
            />
          );
        })}
      </View>

      {/* Settings */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Settings</Text>
        <Text style={styles.hint}>While these printers serve the store, the phone-only Auto print KOT above pauses, so no order prints twice. The merchant and kitchen ticket switches above apply here too.</Text>
        <Toggle label="Print KOT automatically on accept" value={ov.settings.autoPrintEnabled} disabled={!isManager || !!busy} onChange={(v) => setSetting({ autoPrintEnabled: v })} />
        <Toggle label="Staff can reprint KOTs" value={ov.settings.staffCanReprint} disabled={!isManager || !!busy} onChange={(v) => setSetting({ staffCanReprint: v })} />
      </View>

      {/* Which printer prints what */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Which printer is used</Text>
        <Choices
          label="Default printer"
          value={ov.settings.defaultPrinterId}
          options={[{ value: null, label: "Last connected" }, ...ov.printers.map((p) => ({ value: p.id, label: p.displayName }))]}
          disabled={!isManager || !!busy}
          onChange={(v) => setSetting({ defaultPrinterId: v })}
        />
        <Text style={styles.note}>
          {ov.settings.defaultPrinterId != null
            ? "Only this printer is used. While it is off or away, KOTs wait for it; they never move to another printer by themselves."
            : fallback
              ? `No default chosen: KOTs print on the printer that connected most recently, now ${fallback.displayName}.`
              : "No default chosen and no printer is connected: KOTs wait until a printer connects."}
        </Text>
        {ov.settings.ticketPrintersSupported ? (
          <>
            {(
              [
                { title: "Merchant ticket", printer: "managerPrinterId", copies: "managerCopies" },
                { title: "Kitchen ticket", printer: "kitchenPrinterId", copies: "kitchenCopies" },
              ] as const
            ).map((t) => (
              <View key={t.printer}>
                <Choices
                  label={`${t.title}: printer`}
                  value={ov.settings[t.printer]}
                  options={[{ value: null, label: "Same as above" }, ...ov.printers.map((p) => ({ value: p.id, label: p.displayName }))]}
                  disabled={!isManager || !!busy}
                  onChange={(v) => setSetting({ [t.printer]: v })}
                />
                <Choices
                  label={`${t.title}: copies`}
                  value={ov.settings[t.copies]}
                  options={COPY_CHOICES}
                  disabled={!isManager || !!busy}
                  onChange={(v) => setSetting({ [t.copies]: v })}
                />
              </View>
            ))}
          </>
        ) : null}
      </View>

      {/* Devices */}
      {isManager ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Phones that can print</Text>
          <Text style={styles.hint}>
            A KOT for an order accepted on another phone or on the website prints on a printer phone only if you allow it ("Always allow"), or
            when you approve it once.
          </Text>
          {ov.devices.map((d) => (
            <View key={d.id} style={styles.listRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>
                  {d.deviceName ?? d.platform}
                  {d.id === ov.thisDeviceId ? " (this phone)" : ""}
                </Text>
                <Text style={styles.rowHint}>{d.revoked ? "Removed" : d.online ? "Online" : "Offline"}</Text>
              </View>
              {!d.revoked ? (
                <>
                  <Toggle
                    label="Always allow"
                    compact
                    value={d.remotePrintAllowed}
                    disabled={!!busy}
                    onChange={(v) => act(`grant-${d.id}`, () => (v ? kotPrintApi.allowRemotePrint(storeId, token, d.id) : kotPrintApi.disallowRemotePrint(storeId, token, d.id)))}
                  />
                  <Button
                    label="Remove"
                    small
                    danger
                    busy={busy === `rv-${d.id}`}
                    onPress={() =>
                      Alert.alert("Remove this phone from printing?", "Its queued KOTs will wait for another printer.", [
                        { text: "Cancel", style: "cancel" },
                        { text: "Remove", style: "destructive", onPress: () => void act(`rv-${d.id}`, () => kotPrintApi.revokeDevice(storeId, token, d.id)) },
                      ])
                    }
                  />
                </>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {/* Needs attention */}
      {attention.length ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Needs attention</Text>
          {attention.map((j) => (
            <View key={j.id} style={styles.jobRow}>
              <JobLine j={j} />
              <View style={styles.rowWrap}>
                {j.status === "WAITING_FOR_APPROVAL" && j.statusReason === "AUTO_PRINT_WINDOW_PASSED" && isManager ? (
                  <Button label="Print now" small busy={busy === `ap-${j.id}`} onPress={() => act(`ap-${j.id}`, () => kotPrintApi.approve(storeId, token, j.id, "ONCE"))} />
                ) : null}
                {j.status === "WAITING_FOR_APPROVAL" && j.statusReason !== "AUTO_PRINT_WINDOW_PASSED" && isManager ? (
                  <>
                    <Button label="Print once" small busy={busy === `ap-${j.id}`} onPress={() => act(`ap-${j.id}`, () => kotPrintApi.approve(storeId, token, j.id, "ONCE"))} />
                    <Button label="Always allow" small busy={busy === `ap-${j.id}`} onPress={() => act(`ap-${j.id}`, () => kotPrintApi.approve(storeId, token, j.id, "ALWAYS"))} />
                  </>
                ) : null}
                {["FAILED", "PARTIALLY_PRINTED", "OUTCOME_UNKNOWN", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE"].includes(j.status) && canReprint ? (
                  <Button
                    label={j.status === "WAITING_FOR_DEVICE" || j.status === "WAITING_FOR_PRINTER" ? "Print now" : "Print again"}
                    small
                    busy={busy === `retry-${j.id}`}
                    onPress={() => retry(j)}
                  />
                ) : null}
                {["TRANSPORT_WRITE_COMPLETED", "PARTIALLY_PRINTED", "OUTCOME_UNKNOWN", "FAILED"].includes(j.status) ? (
                  <Button label="Paper is fine" small busy={busy === `ok-${j.id}`} onPress={() => act(`ok-${j.id}`, () => kotPrintApi.confirmPrinted(storeId, token, j.id))} />
                ) : null}
                {["WAITING_FOR_APPROVAL", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE"].includes(j.status) && isManager ? (
                  <Button label="Don't print" small danger busy={busy === `cx-${j.id}`} onPress={() => act(`cx-${j.id}`, () => kotPrintApi.cancel(storeId, token, j.id))} />
                ) : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* History */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recent KOTs</Text>
        {jobs.length === 0 ? <Text style={styles.hint}>No KOTs yet.</Text> : null}
        {jobs.slice(0, 15).map((j) => (
          <View key={j.id} style={styles.jobRow}>
            <JobLine j={j} />
            <JobAttempts storeId={storeId} token={token} jobId={j.id}>
              {canReprint && j.ordersFoodId && j.kind !== "TEST_PRINT" ? (
                <Button label="Reprint" small busy={busy === `rp-${j.id}`} onPress={() => reprint(j)} />
              ) : null}
            </JobAttempts>
          </View>
        ))}
      </View>

      {agent?.simulated.length ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Simulated printer output (nothing was printed)</Text>
          <Text style={styles.mono}>{agent.simulated[0]!.text}</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <AddPrinterSheet
        visible={adding}
        onClose={() => setAdding(false)}
        storeId={storeId}
        token={token}
        storePaperWidthMm={storePaperWidthMm}
        onAdded={() => void load()}
      />
      <EditPrinterModal printer={editing} busy={!!busy} onClose={() => setEditing(null)} onSave={saveEdit} />
    </View>
  );
}

/** Status words; a KOT past its automatic print window says so instead of "needs approval". */
const statusText = (j: KotJobSummary) =>
  j.status === "WAITING_FOR_APPROVAL" && j.statusReason === "AUTO_PRINT_WINDOW_PASSED"
    ? "Not printed automatically (over 30 min old)"
    : STATUS_LABEL[j.status] ?? j.status;

function JobLine({ j }: { j: KotJobSummary }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.rowLabel}>
        {j.kotNumber ? `KOT ${j.kotNumber}` : j.publicOrderId ?? `Job ${j.id}`} · {KIND_LABEL[j.kind] ?? j.kind}
      </Text>
      <Text style={styles.rowHint}>
        {statusText(j)}
        {j.ticketsDone.length && j.ticketsDone.length < j.tickets.length ? ` (${ticketNames(j.ticketsDone)} done)` : ""}
        {j.printerName ? ` · ${j.printerName}` : ""} · {new Date(j.createdAt).toLocaleTimeString()}
      </Text>
    </View>
  );
}

/** Who tried to print a KOT, on which printer, when, and what came of it (loaded when opened). */
function JobAttempts({ storeId, token, jobId, children }: { storeId: number; token: string; jobId: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [attempts, setAttempts] = useState<JobAttempt[] | null>(null);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    setOpen(!open);
    if (open) return;
    setFailed(false);
    kotPrintApi.jobEvents(storeId, token, jobId).then(
      (r) => setAttempts(r.attempts ?? []),
      () => setFailed(true),
    );
  };
  return (
    <View>
      <View style={styles.rowWrap}>
        {children}
        <Button label={open ? "Hide details" : "Details"} small onPress={toggle} />
      </View>
      {open ? (
        <Text style={styles.note}>
          {failed
            ? "Could not load the details."
            : attempts == null
              ? "Loading…"
              : `Job ${jobId}\n${attempts.length ? attempts.map((a) => describeAttempt(a, (iso) => new Date(iso).toLocaleTimeString())).join("\n") : "Not sent to a printer yet."}`}
        </Text>
      ) : null}
    </View>
  );
}

const LIVE_STATE: Record<HostedPrinterState["phase"], PrinterUiState | null> = {
  UNKNOWN: null,
  CONNECTING: "CONNECTING",
  CONNECTED: "CONNECTED",
  DISCONNECTED: "DISCONNECTED",
  UNAVAILABLE: "UNAVAILABLE",
  PRINTING: "PRINTING",
  SENT: "SENT",
  OUTCOME_UNKNOWN: "OUTCOME_UNKNOWN",
  FAILED: "CONNECT_FAILED",
  MISSING: "UNAVAILABLE",
};

const TRANSPORT_LABEL: Record<string, string> = {
  BLUETOOTH_CLASSIC: "Bluetooth",
  BLE: "Bluetooth LE",
  USB: "USB",
  NETWORK: "Wi-Fi / LAN",
  SYSTEM_DIALOG: "System print dialog",
  BROWSER: "Browser",
  LOCAL_AGENT: "Print agent",
  SIMULATED: "Simulated",
};

/** Capability summary from the host device's report (no addresses are ever in it). */
function capabilityText(p: KotPrinter): string | null {
  const c = p.capabilities ?? {};
  const prof = (c.profile ?? null) as { columns?: number; cut?: string; unicodeRaster?: boolean; keepConnected?: boolean } | null;
  if (!prof) return null;
  return [
    prof.columns ? `${prof.columns} columns` : null,
    prof.cut ? (prof.cut === "none" ? "no cutter" : `${prof.cut} cut`) : null,
    c.statusQueries === true ? "reports paper/cover" : "no paper status",
    prof.unicodeRaster === false ? "English only" : "Indian languages as images",
    prof.keepConnected ? "stays connected" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function PrinterRow(props: {
  p: KotPrinter;
  isManager: boolean;
  busy: string | null;
  hostedHere: boolean;
  /** No default chosen and this is the printer connected most recently. */
  usedNow: boolean;
  live: HostedPrinterState | null;
  onDefault: () => void;
  onTest: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onCheck?: () => void;
  onSample?: () => void;
  onDisconnect?: () => void;
}) {
  const { p, isManager, busy, live } = props;
  const dialog = p.connectionType === "SYSTEM_DIALOG" || p.connectionType === "BROWSER";
  const liveState = live ? LIVE_STATE[live.phase] : null;
  const serverState: PrinterUiState | null = dialog ? null : p.status === "CONNECTED" ? "CONNECTED" : p.status === "DISCONNECTED" ? "DISCONNECTED" : p.status === "ERROR" ? "UNAVAILABLE" : null;
  const state = liveState ?? serverState;
  const detail = (live?.detail ?? null) || (p.status !== "CONNECTED" ? p.statusDetail : null);
  const caps = capabilityText(p);
  return (
    <View style={styles.jobRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>
          {p.displayName}
          {p.isDefault ? " · Default" : props.usedNow ? " · Used now" : ""}
        </Text>
        <Text style={styles.rowHint}>
          {TRANSPORT_LABEL[p.connectionType] ?? p.connectionType} · {p.paperWidthMm}mm · on {props.hostedHere ? "this phone" : p.hostDeviceName ?? p.hostPlatform} (
          {p.hostOnline ? "online" : "offline"})
        </Text>
        <Text style={[styles.rowHint, state === "CONNECTED" || state === "SENT" ? styles.ok : state ? styles.warn : null]}>
          {dialog ? "Print dialog — printer status not visible" : state ? PRINTER_STATE_LABEL[state] : "Status not checked yet"}
          {detail ? ` — ${detail}` : ""}
        </Text>
        {caps ? <Text style={styles.rowHint}>{caps}</Text> : null}
        <Text style={styles.rowHint}>
          Last connected: {p.lastConnectedAt ? new Date(p.lastConnectedAt).toLocaleString() : "never"}
        </Text>
        <Text style={styles.rowHint}>
          Last successful print: {p.lastSuccessAt ? new Date(p.lastSuccessAt).toLocaleString() : "none yet"}
        </Text>
      </View>
      <View style={styles.rowWrap}>
        {props.onCheck ? <Button label={state === "CONNECTED" || state === "SENT" ? "Test connection" : "Reconnect"} small busy={busy === `chk-${p.id}`} onPress={props.onCheck} /> : null}
        {props.onSample ? <Button label="Print sample" small busy={busy === `smp-${p.id}`} onPress={props.onSample} /> : null}
        {props.onDisconnect && live?.phase === "CONNECTED" ? <Button label="Disconnect" small busy={busy === `dc-${p.id}`} onPress={props.onDisconnect} /> : null}
        {isManager ? (
          <>
            {!p.isDefault ? <Button label="Make default" small busy={busy === "settings"} onPress={props.onDefault} /> : null}
            <Button label="Test print (KOT)" small busy={busy === `test-${p.id}`} onPress={props.onTest} />
            <Button label="Print settings" small busy={busy === `edit-${p.id}`} onPress={props.onEdit} />
            <Button label="Remove" small danger busy={busy === `rm-${p.id}`} onPress={props.onRemove} />
          </>
        ) : null}
      </View>
    </View>
  );
}

function EditPrinterModal(props: { printer: KotPrinter | null; busy: boolean; onClose: () => void; onSave: (p: KotPrinter, name: string, width: 58 | 80, profile: PrinterProfile | null) => void }) {
  const p = props.printer;
  const [name, setName] = useState("");
  const [width, setWidth] = useState<58 | 80>(80);
  const [profile, setProfile] = useState<PrinterProfile>(() => normalisePrinterProfile(null, 80));
  useEffect(() => {
    if (p) {
      setName(p.displayName);
      setWidth(p.paperWidthMm);
      setProfile(effectivePrinterProfile(p.capabilities, null, p.paperWidthMm));
    }
  }, [p]);
  if (!p) return null;
  // Darkness, cut and feed are printer commands: the print dialog decides those itself.
  const direct = p.connectionType !== "SYSTEM_DIALOG" && p.connectionType !== "BROWSER";
  const valid = name.trim().length > 0;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={props.onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <ScrollView keyboardShouldPersistTaps="handled">
          <Text style={styles.cardTitle}>Print settings</Text>
          <TextInput value={name} onChangeText={setName} maxLength={80} style={styles.input} />
          <View style={styles.rowWrap}>
            {([58, 80] as const).map((w) => (
              <Pressable
                key={w}
                onPress={() => {
                  if (w === width) return;
                  setWidth(w);
                  setProfile(normalisePrinterProfile(null, w));
                }}
                style={[styles.choice, width === w && styles.choiceOn]}
              >
                <Text style={styles.rowLabel}>{w} mm</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.note}>Changing the paper width resets the settings below to that width&apos;s defaults.</Text>
          {direct ? (
            <>
              <Choices label="Text" value={profile.unicodeRaster} options={TEXT_CHOICES} onChange={(v) => setProfile({ ...profile, unicodeRaster: v })} />
              <Choices label="Print darkness" value={profile.density} options={DARKNESS_CHOICES} onChange={(v) => setProfile({ ...profile, density: v })} />
              {profile.density !== 0 ? (
                <>
                  <Choices
                    label="Darkness method"
                    value={profile.densityCommand}
                    options={DARKNESS_METHOD_CHOICES}
                    onChange={(v) => setProfile({ ...profile, densityCommand: v })}
                  />
                  <Text style={styles.note}>If the darkness does not change on paper, try the other method. Some printers ignore both.</Text>
                </>
              ) : null}
              <Choices label="Paper feed before the cut" value={profile.feedLines} options={FEED_CHOICES} onChange={(v) => setProfile({ ...profile, feedLines: v })} />
              <Choices label="Cut" value={profile.cut} options={CUT_CHOICES} onChange={(v) => setProfile({ ...profile, cut: v })} />
            </>
          ) : (
            <Text style={styles.note}>This printer uses the print dialog: darkness, feed and cut are set there.</Text>
          )}
          <View style={styles.rowWrap}>
            <Button label="Cancel" small danger onPress={props.onClose} />
            <Button label="Save" small busy={props.busy} onPress={() => (valid ? props.onSave(p, name.trim(), width, direct ? profile : null) : undefined)} />
          </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** One choice out of a few, as tappable chips. */
function Choices<T extends string | number | boolean | null>(props: {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={styles.rowLabel}>{props.label}</Text>
      <View style={styles.rowWrap}>
        {props.options.map((o) => {
          const on = o.value === props.value;
          return (
            <Pressable
              key={String(o.value)}
              disabled={props.disabled || on}
              accessibilityRole="radio"
              accessibilityState={{ selected: on, disabled: !!props.disabled }}
              onPress={() => props.onChange(o.value)}
              style={[styles.choice, on && styles.choiceOn, props.disabled && { opacity: 0.5 }]}
            >
              <Text style={styles.rowHint}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Toggle(props: { label: string; value: boolean; disabled?: boolean; compact?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={[styles.toggleRow, props.compact && { paddingVertical: 0 }]}>
      <Text style={[styles.rowLabel, props.compact && styles.rowHint]}>{props.label}</Text>
      <Switch value={props.value} disabled={props.disabled} onValueChange={props.onChange} trackColor={{ true: GatiMitraMerchant.primary }} />
    </View>
  );
}

function Button(props: { label: string; onPress: () => void; busy?: boolean; small?: boolean; danger?: boolean }) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.busy}
      style={({ pressed }) => [styles.btn, props.small && styles.btnSmall, props.danger && styles.btnDanger, (pressed || props.busy) && { opacity: 0.7 }]}
    >
      <Text style={[styles.btnText, props.danger && styles.btnTextDanger]}>{props.busy ? "…" : props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { marginTop: 28, fontSize: 18, fontWeight: "800", color: GatiMitraMerchant.textPrimary },
  sub: { marginTop: 6, fontSize: 13, lineHeight: 19, color: GatiMitraMerchant.textSecondary },
  banner: { marginTop: 12, borderRadius: 12, padding: 12 },
  bannerWarn: { backgroundColor: "#FEF3C7", borderWidth: 1, borderColor: "#F59E0B" },
  bannerInfo: { backgroundColor: GatiMitraMerchant.surfaceSubtle },
  bannerTitle: { fontSize: 14, fontWeight: "800", color: "#92400E" },
  bannerText: { marginTop: 2, fontSize: 13, color: GatiMitraMerchant.textPrimary },
  card: { marginTop: 14, backgroundColor: "#fff", borderRadius: 14, borderWidth: 1, borderColor: GatiMitraMerchant.border, padding: 14 },
  cardTitle: { fontSize: 15, fontWeight: "800", color: GatiMitraMerchant.textPrimary, marginBottom: 6 },
  hint: { fontSize: 13, color: GatiMitraMerchant.textSecondary, marginBottom: 8 },
  note: { marginTop: 8, fontSize: 12, color: GatiMitraMerchant.textTertiary },
  rowWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
  listRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  jobRow: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: GatiMitraMerchant.border },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 6, gap: 8 },
  rowLabel: { fontSize: 14, fontWeight: "700", color: GatiMitraMerchant.textPrimary, flexShrink: 1 },
  rowHint: { marginTop: 2, fontSize: 12, color: GatiMitraMerchant.textSecondary },
  btn: { backgroundColor: GatiMitraMerchant.primary, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, alignItems: "center" },
  btnSmall: { paddingVertical: 6, paddingHorizontal: 10 },
  btnDanger: { backgroundColor: "#FEE2E2" },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 13 },
  btnTextDanger: { color: "#B91C1C" },
  mono: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 10, color: GatiMitraMerchant.textPrimary },
  ok: { color: "#15803D" },
  warn: { color: "#B45309" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "center", padding: 24 },
  modalCard: { backgroundColor: "#fff", borderRadius: 14, padding: 16, maxHeight: "90%" },
  input: { borderWidth: 1, borderColor: GatiMitraMerchant.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: GatiMitraMerchant.textPrimary },
  choice: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: GatiMitraMerchant.border },
  choiceOn: { borderColor: GatiMitraMerchant.primary, borderWidth: 2 },
  error: { marginTop: 12, fontSize: 13, color: "#B91C1C" },
});
