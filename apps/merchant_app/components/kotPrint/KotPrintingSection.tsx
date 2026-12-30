/**
 * Printing & KOT (automatic KOT printing engine). Shown inside Printer settings.
 *
 * Every accepted order gets one automatic print job with two tickets — MANAGER (with amounts) then
 * KITCHEN (no amounts) — printed by the device that hosts the store's default printer. Accepting
 * orders never waits for printing: with no printer, jobs queue and are never lost.
 *
 * Hidden entirely while the backend has the engine switched off.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Switch, View } from "react-native";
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
import { kotPrintAgent, type AgentSnapshot } from "@/lib/kotPrint/printAgent";
import { getOrCreateMerchantDeviceId } from "@/lib/merchantDeviceId";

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
  OUTCOME_UNKNOWN: "Unknown — check the paper",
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
  no_printer: "Choose a default printer first.",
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
        capabilities: { transports: ["SYSTEM_DIALOG", "SIMULATED"] },
      });
    });

  const addPrinter = (kind: "SYSTEM_DIALOG" | "SIMULATED") =>
    act(`add-${kind}`, async () => {
      const deviceId = await getOrCreateMerchantDeviceId();
      const { printerId } = await kotPrintApi.addPrinter(storeId, token, {
        // One printer of each software kind per phone; the key is not a hardware secret.
        localKey: `${kind.toLowerCase()}:${deviceId}`.slice(0, 128),
        displayName: kind === "SIMULATED" ? "Simulated printer (prints nothing)" : "System print dialog",
        connectionType: kind,
        protocol: kind === "SIMULATED" ? "ESC_POS" : "SYSTEM_PRINT",
        paperWidthMm: storePaperWidthMm,
        status: "CONNECTED",
      });
      if (ov.settings.defaultPrinterId == null) await kotPrintApi.updateSettings(storeId, token, { defaultPrinterId: printerId });
    });

  const setSetting = (patch: Parameters<typeof kotPrintApi.updateSettings>[2]) => act("settings", () => kotPrintApi.updateSettings(storeId, token, patch));

  // "Print again" always targets the current default printer: this is how a person moves a waiting
  // KOT off an offline printer (failover is manual; the job itself never moves by itself).
  const retry = (j: KotJobSummary) => {
    const risky = j.status === "PARTIALLY_PRINTED" || j.status === "OUTCOME_UNKNOWN";
    const target = ov.settings.defaultPrinterId;
    if (!risky) return void act(`retry-${j.id}`, () => kotPrintApi.retry(storeId, token, j.id, false, target));
    Alert.alert(
      "Print again?",
      j.status === "PARTIALLY_PRINTED"
        ? `Already printed: ${j.ticketsDone.join(", ") || "none"}. Only ${j.pendingTickets.join(", ")} will print. Check the printer first.`
        : "This KOT may already have printed. Printing again can make a duplicate KOT. Check the printer first.",
      [
        { text: "Don't print", style: "cancel" },
        { text: "Print again", style: "destructive", onPress: () => void act(`retry-${j.id}`, () => kotPrintApi.retry(storeId, token, j.id, true, target)) },
      ],
    );
  };

  const reprint = (j: KotJobSummary) => {
    if (!j.ordersFoodId) return;
    const stillWaiting = ["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL"].includes(j.status);
    Alert.alert(
      "Reprint KOT?",
      stillWaiting
        ? "This KOT has not printed yet and will still print when its printer is back, so a reprint makes a second copy. To print it on the default printer instead, use “Print on default printer” under Needs attention."
        : "A new KOT marked REPRINT will print on the default printer.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Both tickets", onPress: () => void act(`rp-${j.id}`, () => kotPrintApi.reprint(storeId, token, { ordersFoodId: j.ordersFoodId! })) },
        { text: "Kitchen only", onPress: () => void act(`rp-${j.id}`, () => kotPrintApi.reprint(storeId, token, { ordersFoodId: j.ordersFoodId!, tickets: ["KITCHEN"] })) },
      ],
    );
  };

  const q = ov.queue;
  const noPrinter = ov.settings.defaultPrinterId == null;
  // D4: orders accepted on the website, by auto-accept or on another phone print on the default
  // printer only if its phone is allowed to ("Always allow"), since nobody is there to approve.
  const defaultPrinter = ov.printers.find((p) => p.isDefault) ?? null;
  const defaultHost = defaultPrinter ? ov.devices.find((d) => d.id === defaultPrinter.hostDeviceId) ?? null : null;
  const needsAuthorisation = !!defaultHost && !defaultHost.revoked && !defaultHost.remotePrintAllowed;

  return (
    <View>
      <Text style={styles.sectionTitle}>Automatic KOT printing</Text>
      <Text style={styles.sub}>
        Each accepted order prints a Manager KOT (with amounts) and then a Kitchen KOT (no amounts) on the default printer. Accepting orders never
        waits for the printer.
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
                <Button label="Add system print dialog" onPress={() => addPrinter("SYSTEM_DIALOG")} busy={busy === "add-SYSTEM_DIALOG"} small />
                <Button label="Add simulated printer (testing)" onPress={() => addPrinter("SIMULATED")} busy={busy === "add-SIMULATED"} small />
              </View>
            ) : null}
            <Text style={styles.note}>
              Bluetooth, USB and Wi-Fi thermal printers need the next app update. The system print dialog needs a tap for each KOT.
            </Text>
          </>
        )}
      </View>

      {/* Printers */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Printers</Text>
        {ov.printers.length === 0 ? <Text style={styles.hint}>No printers yet.</Text> : null}
        {ov.printers.map((p) => (
          <PrinterRow
            key={p.id}
            p={p}
            isManager={isManager}
            busy={busy}
            onDefault={() => setSetting({ defaultPrinterId: p.id })}
            onTest={() => act(`test-${p.id}`, () => kotPrintApi.testPrint(storeId, token, p.id))}
            onRemove={() =>
              Alert.alert("Remove printer?", `${p.displayName} will stop printing. Queued KOTs wait for another printer.`, [
                { text: "Cancel", style: "cancel" },
                { text: "Remove", style: "destructive", onPress: () => void act(`rm-${p.id}`, () => kotPrintApi.removePrinter(storeId, token, p.id)) },
              ])
            }
          />
        ))}
      </View>

      {/* Settings */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Settings</Text>
        <Toggle label="Print KOT automatically on accept" value={ov.settings.autoPrintEnabled} disabled={!isManager || !!busy} onChange={(v) => setSetting({ autoPrintEnabled: v })} />
        <Toggle
          label="Manager KOT (with amounts)"
          value={ov.settings.managerTicketEnabled}
          disabled={!isManager || !!busy || (ov.settings.managerTicketEnabled && !ov.settings.kitchenTicketEnabled)}
          onChange={(v) => setSetting({ managerTicketEnabled: v })}
        />
        <Toggle
          label="Kitchen KOT (no amounts)"
          value={ov.settings.kitchenTicketEnabled}
          disabled={!isManager || !!busy || (ov.settings.kitchenTicketEnabled && !ov.settings.managerTicketEnabled)}
          onChange={(v) => setSetting({ kitchenTicketEnabled: v })}
        />
        <Toggle label="Staff can reprint KOTs" value={ov.settings.staffCanReprint} disabled={!isManager || !!busy} onChange={(v) => setSetting({ staffCanReprint: v })} />
        <Text style={styles.note}>If the printer phone is offline, KOTs wait for it. Moving KOTs to another printer is manual (Print again on another printer).</Text>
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
                    label={j.status === "WAITING_FOR_DEVICE" || j.status === "WAITING_FOR_PRINTER" ? "Print on default printer" : "Print again"}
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
            {canReprint && j.ordersFoodId && j.kind !== "TEST_PRINT" ? (
              <Button label="Reprint" small busy={busy === `rp-${j.id}`} onPress={() => reprint(j)} />
            ) : null}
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
        {j.ticketsDone.length && j.ticketsDone.length < j.tickets.length ? ` (${j.ticketsDone.join(", ")} done)` : ""}
        {j.printerName ? ` · ${j.printerName}` : ""} · {new Date(j.createdAt).toLocaleTimeString()}
      </Text>
    </View>
  );
}

function PrinterRow(props: { p: KotPrinter; isManager: boolean; busy: string | null; onDefault: () => void; onTest: () => void; onRemove: () => void }) {
  const { p, isManager, busy } = props;
  return (
    <View style={styles.jobRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>
          {p.displayName}
          {p.isDefault ? " · Default" : ""}
        </Text>
        <Text style={styles.rowHint}>
          {p.paperWidthMm}mm · on {p.hostDeviceName ?? p.hostPlatform} ({p.hostOnline ? "online" : "offline"}) ·{" "}
          {p.connectionType === "SYSTEM_DIALOG" || p.connectionType === "BROWSER" ? "print dialog — printer status not visible" : p.status.toLowerCase()}
        </Text>
      </View>
      {isManager ? (
        <View style={styles.rowWrap}>
          {!p.isDefault ? <Button label="Make default" small busy={busy === "settings"} onPress={props.onDefault} /> : null}
          <Button label="Test print" small busy={busy === `test-${p.id}`} onPress={props.onTest} />
          <Button label="Remove" small danger busy={busy === `rm-${p.id}`} onPress={props.onRemove} />
        </View>
      ) : null}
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
  error: { marginTop: 12, fontSize: 13, color: "#B91C1C" },
});
