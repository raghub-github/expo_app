'use client';

/**
 * KOT printers on the Partner Site: automatic printing settings, devices, printers, queue,
 * history and reprints for the selected store. Optionally this browser can be a printer
 * (browser print dialog) while this page stays open.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Loader2, Printer } from 'lucide-react';
import { MXLayoutWhite } from '@/components/MXLayoutWhite';
import { PartnerPageHeader } from '@/context/PartnerShellHeaderContext';
import { MobileHamburgerButton } from '@/components/MobileHamburgerButton';
import { PARTNER_SELECTED_STORE_CHANGED, readPartnerSelectedStoreId } from '@/lib/partner-selected-store';
import {
  browserAgentSupported,
  browserDeviceId,
  KotHttpError,
  kotFetch,
  kotOverview,
  startBrowserAgent,
  type BrowserAgentState,
} from '@/lib/kot-print/browser-print-agent';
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
} from '@gatimitra/kot-print';
import { WebUsbPrinter, findGrantedDevice, requestUsbPrinter, webUsbLocalKey, webUsbPrinters, webUsbProfile, webUsbSupported } from '@/lib/kot-print/webusb-printer';

type Ticket = 'MANAGER' | 'KITCHEN';
type Settings = {
  autoPrintEnabled: boolean;
  managerTicketEnabled: boolean;
  kitchenTicketEnabled: boolean;
  defaultPrinterId: number | null;
  failoverPolicy: 'MANUAL';
  staffCanReprint: boolean;
  managerPrinterId: number | null;
  kitchenPrinterId: number | null;
  managerCopies: number;
  kitchenCopies: number;
  /** Separate printers and copies per ticket can be saved. */
  ticketPrintersSupported: boolean;
  updatedAt: string | null;
};
type PrinterRow = {
  id: number;
  displayName: string;
  connectionType: string;
  protocol: string;
  paperWidthMm: 58 | 80;
  status: string;
  statusDetail?: string | null;
  capabilities?: Record<string, unknown>;
  hostDeviceId: number;
  hostDeviceName: string | null;
  hostPlatform: string;
  hostOnline: boolean;
  isDefault: boolean;
  lastConnectedAt?: string | null;
  lastSuccessAt: string | null;
};
type DeviceRow = {
  id: number;
  platform: string;
  deviceName: string | null;
  online: boolean;
  revoked: boolean;
  remotePrintAllowed: boolean;
  lastSeenAt: string | null;
};
type Overview = {
  role: 'OWNER' | 'MANAGER' | 'STAFF';
  thisDeviceId: number | null;
  settings: Settings;
  printers: PrinterRow[];
  devices: DeviceRow[];
  queue: { waitingForPrinter: number; waitingForDevice: number; waitingForApproval: number; needsAttention: number };
};
type Job = {
  id: string;
  kind: 'AUTO_ACCEPT' | 'MANUAL_REPRINT' | 'TEST_PRINT';
  status: string;
  statusReason: string | null;
  tickets: Ticket[];
  ticketsDone: Ticket[];
  pendingTickets: Ticket[];
  ordersFoodId: number | null;
  publicOrderId: string | null;
  kotNumber: string | null;
  printerName: string | null;
  createdAt: string;
};

const STATUS_LABEL: Record<string, string> = {
  CREATED: 'Queued',
  WAITING_FOR_PRINTER: 'Waiting for a printer',
  WAITING_FOR_DEVICE: 'Printer device is offline',
  WAITING_FOR_APPROVAL: 'Needs approval to print',
  CLAIMED: 'Preparing to print',
  DISPATCHING: 'Printing…',
  TRANSPORT_WRITE_COMPLETED: 'Sent — not confirmed',
  PRINTER_ACKNOWLEDGED: 'Printer confirmed',
  PARTIALLY_PRINTED: 'Partly printed',
  FAILED: 'Not printed',
  OUTCOME_UNKNOWN: 'Outcome unknown — verify before reprint',
  CANCELLED_BEFORE_DISPATCH: 'Cancelled',
  COMPLETED: 'Printed',
};
const KIND_LABEL: Record<string, string> = { AUTO_ACCEPT: 'Auto', MANUAL_REPRINT: 'Reprint', TEST_PRINT: 'Test' };
/** Print-dialog printers (browser / phone system dialog): the software cannot see paper, power or errors. */
const DIALOG_TRANSPORTS = ['BROWSER', 'SYSTEM_DIALOG'];
const TRANSPORT_LABEL: Record<string, string> = {
  BLUETOOTH_CLASSIC: 'Bluetooth',
  BLE: 'Bluetooth LE',
  USB: 'USB',
  NETWORK: 'Wi-Fi / LAN',
  SYSTEM_DIALOG: 'Phone print dialog',
  BROWSER: 'Browser print dialog',
  LOCAL_AGENT: 'Print agent',
  SIMULATED: 'Simulated',
};
const STATE_WORDS: Record<string, string> = { CONNECTED: 'connected', DISCONNECTED: 'disconnected', ERROR: 'printer unavailable', UNKNOWN: 'not checked yet' };
const printerStatusText = (p: { connectionType: string; status: string; statusDetail?: string | null }) =>
  DIALOG_TRANSPORTS.includes(p.connectionType)
    ? 'print dialog — printer status not visible'
    : `${STATE_WORDS[p.status] ?? p.status.toLowerCase()}${p.status !== 'CONNECTED' && p.statusDetail ? ` — ${p.statusDetail}` : ''}`;
/** Capability summary reported by the printer's device (never addresses). */
const capabilityText = (p: PrinterRow): string | null => {
  const c = p.capabilities ?? {};
  const prof = (c.profile ?? null) as { columns?: number; cut?: string; unicodeRaster?: boolean } | null;
  if (!prof) return null;
  return [
    prof.columns ? `${prof.columns} columns` : null,
    prof.cut ? (prof.cut === 'none' ? 'no cutter' : `${prof.cut} cut`) : null,
    c.statusQueries === true ? 'reports paper status' : 'no paper status',
    prof.unicodeRaster === false ? 'English only' : 'Indian languages as images',
  ]
    .filter(Boolean)
    .join(' · ');
};
/** Status words; a KOT past its automatic print window says so instead of "needs approval". */
const statusText = (j: Job) =>
  j.status === 'WAITING_FOR_APPROVAL' && j.statusReason === 'AUTO_PRINT_WINDOW_PASSED'
    ? 'Not printed automatically (over 30 min old)'
    : STATUS_LABEL[j.status] ?? j.status;
const ERROR_TEXT: Record<string, string> = {
  owner_or_manager_required: 'Only the owner or a manager can do this.',
  reprint_not_allowed: 'You are not allowed to reprint. Ask the owner or a manager.',
  duplicate_risk_not_acknowledged: 'This KOT may already have printed. Confirm before printing again.',
  device_revoked: 'This browser was removed from printing by the owner or a manager.',
  printer_not_available: 'That printer is not available.',
  no_printer: 'No printer is connected. Connect one, or choose a default printer.',
  ticket_printers_not_available: 'Separate printers and copies are not available yet.',
  job_already_sent_to_printer: 'This job was already sent to the printer and cannot be cancelled.',
  read_only: "Read-only access: only the store's owner, managers and staff can change printing.",
  usb_printer_not_found: 'The USB printer is not plugged in, or this browser lost access to it. Plug it in, or remove it and add it again.',
  device_not_registered: 'Register this browser first.',
  at_least_one_ticket_required: 'At least one ticket must stay on.',
};
const ATTENTION = ['WAITING_FOR_APPROVAL', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'PARTIALLY_PRINTED', 'FAILED', 'OUTCOME_UNKNOWN', 'TRANSPORT_WRITE_COMPLETED'];
const PAUSE_KEY = 'gm_kot_browser_agent_paused';

const errText = (e: unknown) =>
  e instanceof KotHttpError
    ? ERROR_TEXT[e.code] ?? `Something went wrong (${e.code}).`
    : e instanceof Error && e.name === 'PrinterError'
      ? e.message
      : 'Network problem — try again.';
const newRequestId = () => `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

function readPaused(): boolean {
  try {
    return window.localStorage.getItem(PAUSE_KEY) === '1';
  } catch {
    return false;
  }
}

export default function PrintingClient() {
  const searchParams = useSearchParams();
  const [storeId, setStoreId] = useState<string | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [actorRole, setActorRole] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loadedStore, setLoadedStore] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [paused, setPaused] = useState(readPaused);
  const [agent, setAgent] = useState<BrowserAgentState | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [newPrinterWidth, setNewPrinterWidth] = useState<58 | 80>(80);
  const [editing, setEditing] = useState<number | null>(null);

  useEffect(() => {
    const apply = () => setStoreId(readPartnerSelectedStoreId(searchParams?.get('storeId') ?? undefined) || null);
    apply();
    window.addEventListener(PARTNER_SELECTED_STORE_CHANGED, apply);
    return () => window.removeEventListener(PARTNER_SELECTED_STORE_CHANGED, apply);
  }, [searchParams]);

  const currentStore = useRef<string | null>(null);
  const load = useCallback(async () => {
    if (!storeId) return;
    try {
      const [o, j] = await Promise.all([kotOverview<Overview>(storeId), kotFetch<{ jobs: Job[] }>(storeId, 'GET', 'jobs?status=ALL&limit=30')]);
      if (currentStore.current !== storeId) return; // store switched while loading
      setOv(o.overview);
      setActorRole(o.actorRole);
      setJobs(j.jobs);
      setDisabled(false);
      setError(null);
    } catch (e) {
      if (currentStore.current !== storeId) return;
      if (e instanceof KotHttpError && e.status === 503) setDisabled(true);
      else setError(errText(e));
    } finally {
      if (currentStore.current === storeId) setLoadedStore(storeId);
    }
  }, [storeId]);

  useEffect(() => {
    currentStore.current = storeId;
    if (!storeId) return;
    const first = window.setTimeout(() => void load(), 0);
    const t = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [storeId, load]);

  const loading = !!storeId && loadedStore !== storeId;
  const readOnly = actorRole === 'VIEWER';
  const isManager = !readOnly && (ov?.role === 'OWNER' || ov?.role === 'MANAGER');
  const canReprint = !readOnly && (isManager || !!ov?.settings.staffCanReprint);

  const hosted = useMemo(
    () =>
      ov && ov.thisDeviceId != null
        ? ov.printers
            .filter((p) => p.hostDeviceId === ov.thisDeviceId && (p.connectionType === 'BROWSER' || p.connectionType === 'USB'))
            .map((p) => ({ id: p.id, paperWidthMm: p.paperWidthMm, connectionType: p.connectionType, capabilities: p.capabilities }))
        : [],
    [ov],
  );
  const hostedRef = useRef(hosted);
  useEffect(() => {
    hostedRef.current = hosted;
  }, [hosted]);
  const thisDevice = ov?.devices.find((d) => d.id === ov.thisDeviceId) ?? null;
  const agentOn = !!storeId && !loading && hosted.length > 0 && !paused && !readOnly && !thisDevice?.revoked && browserAgentSupported();

  useEffect(() => {
    if (!agentOn || !storeId) return;
    return startBrowserAgent(storeId, () => hostedRef.current, setAgent);
  }, [agentOn, storeId]);

  const act = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    if (busy || !storeId) return;
    setBusy(key);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      await load();
    } catch (e) {
      setNotice(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const call = <T,>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => kotFetch<T>(storeId!, method, path, body);

  const registerBrowser = () =>
    act('register', () =>
      call('POST', 'devices/register', {
        platform: 'web',
        deviceName: `Browser (${browserLabel()})`.slice(0, 80),
        appVersion: null,
        capabilities: { transports: webUsbSupported() ? ['BROWSER', 'USB'] : ['BROWSER'] },
      }),
    );

  const addBrowserPrinter = () =>
    act(
      'add-printer',
      async () => {
        await call<{ printerId: number }>('POST', 'printers', {
          localKey: `browser:${browserDeviceId()}`.slice(0, 128),
          displayName: 'This browser (print dialog)',
          connectionType: 'BROWSER',
          protocol: 'SYSTEM_PRINT',
          paperWidthMm: newPrinterWidth,
          status: 'CONNECTED',
        });
      },
      'Printer added. Keep this page open to print KOTs.',
    );

  const addUsbPrinter = async () => {
    if (busy || !storeId) return;
    // The browser's device chooser must open straight from the click (user gesture).
    const picked = await requestUsbPrinter();
    if ('error' in picked) return setNotice(picked.error);
    void act(
      'add-usb',
      async () => {
        const { device, pick } = picked;
        const test = new WebUsbPrinter();
        await test.open(device);
        await test.disconnect();
        const localKey = await webUsbLocalKey(browserDeviceId(), device);
        const profile = webUsbProfile(newPrinterWidth);
        const label = [device.manufacturerName, device.productName].filter(Boolean).join(' ').slice(0, 50) || 'USB printer';
        const { printerId } = await call<{ printerId: number }>('POST', 'printers', {
          localKey,
          displayName: `${label} (USB, this computer)`.slice(0, 80),
          connectionType: 'USB',
          protocol: 'ESC_POS',
          paperWidthMm: newPrinterWidth,
          manufacturer: device.manufacturerName?.slice(0, 80) ?? null,
          model: device.productName?.slice(0, 80) ?? null,
          capabilities: { profile, statusQueries: pick.printerClass, transport: 'USB', browser: true },
          status: 'CONNECTED',
        });
        const prev = webUsbPrinters.get(localKey);
        webUsbPrinters.save({
          localKey,
          vendorId: device.vendorId,
          productId: device.productId,
          serialNumber: device.serialNumber ?? null,
          name: label,
          profile,
          printerClass: pick.printerClass,
          servers: { ...(prev?.servers ?? {}), [storeId]: printerId },
        });
      },
      'USB printer added. Keep this page open to print KOTs. Use Test print to check it.',
    );
  };

  const savePrinter = (p: PrinterRow, patch: { displayName: string; paperWidthMm: 58 | 80; profile?: PrinterProfile }) =>
    act(
      `ed-${p.id}`,
      async () => {
        await call('PUT', `printers/${p.id}`, patch);
        setEditing(null);
      },
      'Print settings saved. They apply from the next KOT.',
    );

  /** Is the printer of this browser reachable now? (A phone checks its own printers.) */
  const reconnect = (p: PrinterRow) =>
    act(`rc-${p.id}`, async () => {
      const rec = storeId ? webUsbPrinters.byServer(storeId, p.id) : null;
      const ok = p.connectionType !== 'USB' || (!!rec && !!(await findGrantedDevice(rec)));
      await call('POST', 'devices/heartbeat', { printers: [{ printerId: p.id, status: ok ? 'CONNECTED' : 'DISCONNECTED' }] });
      if (!ok) throw new KotHttpError(409, 'usb_printer_not_found');
    }, 'Printer connected.');

  const setSetting = (patch: Partial<Settings>) => {
    if (ov && patch.managerTicketEnabled === false && !ov.settings.kitchenTicketEnabled) return setNotice('At least one ticket must stay on.');
    if (ov && patch.kitchenTicketEnabled === false && !ov.settings.managerTicketEnabled) return setNotice('At least one ticket must stay on.');
    void act('settings', () => call('PUT', 'settings', patch));
  };

  const retry = (j: Job) => {
    const risky = j.status === 'PARTIALLY_PRINTED' || j.status === 'OUTCOME_UNKNOWN';
    if (risky) {
      const msg =
        j.status === 'PARTIALLY_PRINTED'
          ? `Already printed: ${ticketNames(j.ticketsDone) || 'none'}. Only the ${ticketNames(j.pendingTickets)} will print. Check the printer first. Print again?`
          : 'This KOT may already have printed. Printing again can make a duplicate KOT. Check the printer first. Print again?';
      if (!window.confirm(msg)) return;
    }
    // "Print again" uses the printer the store uses now for those tickets: the manual way to move a
    // waiting KOT off an offline printer (a job never moves to another printer by itself).
    void act(`retry-${j.id}`, () => call('POST', `jobs/${j.id}/retry`, { acknowledgeDuplicateRisk: risky, useConfiguredPrinter: true }));
  };

  const reprint = (j: Job, tickets?: Ticket[]) => {
    if (!j.ordersFoodId) return;
    const what = tickets ? 'the kitchen ticket' : 'both tickets';
    const stillWaiting = ['CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL'].includes(j.status);
    const warn = stillWaiting
      ? ' This KOT has not printed yet and will still print when its printer is back, so a reprint makes a second copy. To print it now instead, use "Print now" under Needs attention.'
      : '';
    if (!window.confirm(`Reprint ${what} for ${j.kotNumber ? `KOT ${j.kotNumber}` : 'this order'}? It prints as a second copy marked REPRINT.${warn}`)) return;
    void act(`rp-${j.id}`, () => call('POST', 'reprint', { ordersFoodId: j.ordersFoodId, ...(tickets ? { tickets } : {}), requestId: newRequestId() }), 'Reprint queued.');
  };

  const togglePause = () => {
    const next = !paused;
    setPaused(next);
    try {
      window.localStorage.setItem(PAUSE_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  const attention = jobs.filter((j) => ATTENTION.includes(j.status));
  const q = ov?.queue;
  const s = ov?.settings;
  const chosen = s?.defaultPrinterId ?? s?.managerPrinterId ?? s?.kitchenPrinterId ?? null;
  // Nothing chosen: the printer connected most recently prints.
  const fallback = ov && chosen == null ? printerUsedWithoutDefault(ov.printers, ov.devices) : null;
  const noPrinter = chosen == null && !fallback;
  // D4: orders accepted here, by auto-accept or on another device print on the store's printer only
  // if its device is allowed to ("Always allow"), since nobody is there to approve them.
  const defaultPrinter = ov?.printers.find((p) => p.id === (chosen ?? fallback?.id)) ?? null;
  const defaultHost = defaultPrinter ? ov?.devices.find((d) => d.id === defaultPrinter.hostDeviceId) ?? null : null;
  const needsAuthorisation = !!defaultHost && !defaultHost.revoked && !defaultHost.remotePrintAllowed;

  return (
    <MXLayoutWhite restaurantName="Printers" restaurantId={storeId || ''}>
      <PartnerPageHeader title="Printers & KOT" subtitle="Automatic merchant and kitchen tickets for accepted orders" />
      <div className="flex-1 flex flex-col min-h-0 bg-[#f8fafc] overflow-hidden w-full">
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-5">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="-mx-4 sm:-mx-6 lg:-mx-8 mx-shell-header !px-0 shadow-sm mb-2">
              <div className="flex items-center gap-3 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto w-full min-w-0">
                <MobileHamburgerButton />
                <Link
                  href={storeId ? `/partners/store-settings?storeId=${encodeURIComponent(storeId)}&tab=operations` : '/partners/store-settings?tab=operations'}
                  className="hidden md:flex p-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 transition-colors shrink-0"
                  aria-label="Back to store settings"
                >
                  <ArrowLeft size={18} />
                </Link>
                <div className="flex-1 min-w-0" aria-hidden />
              </div>
            </div>

            {!storeId ? (
              <p className="text-sm text-gray-600">Select a store first.</p>
            ) : loading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 size={24} className="animate-spin text-orange-500" />
              </div>
            ) : disabled ? (
              <Card title="Printer setup">
                <p className="text-sm text-gray-600">
                  Managing Bluetooth, USB and Wi-Fi printers here is not switched on for your store yet.
                </p>
                <p className="mt-2 text-sm text-gray-600">
                  <b>Auto Print KOT</b> in Store settings → Operations already works: while Partner Site is open, each accepted
                  order&apos;s tickets print through this browser, once per order. You can always print a KOT from the order too.
                </p>
              </Card>
            ) : !ov ? (
              <p className="text-sm text-red-600">{error ?? 'Could not load printing.'}</p>
            ) : (
              <>
                <p className="text-sm text-gray-600">
                  Each accepted order prints a <b>merchant ticket</b> and then a <b>kitchen ticket</b> (items and notes only: no customer, payment
                  or prices). Accepting orders never waits for the printer.
                </p>
                <p className="text-xs text-gray-500">
                  While these printers serve your store, the browser-only <b>Auto Print KOT</b> in Store settings pauses, so no order
                  prints twice.
                </p>
                <p className="text-xs text-gray-500">
                  KOTs print only while the printer device has its printing open: this page open in a browser tab on the printer computer, or the
                  GatiMitra merchant app open on screen on the printer phone. Nothing prints while they are closed; waiting KOTs print when one is
                  opened again.
                </p>
                {readOnly ? <Banner tone="info">Read-only: only the store&apos;s owner, managers and staff can change printing.</Banner> : null}
                {noPrinter || (q && q.waitingForPrinter > 0) ? (
                  <Banner tone="warn">
                    <b>{noPrinter ? 'No printer connected.' : 'KOTs are waiting for a printer.'}</b>{' '}
                    {q && q.waitingForPrinter > 0 ? `${q.waitingForPrinter} KOT(s) waiting. ` : ''}Orders are still accepted. Connect a printer: KOTs from
                    the last 30 minutes then print by themselves; older ones wait under Needs attention for you to print them.
                  </Banner>
                ) : null}
                {needsAuthorisation && defaultHost && defaultPrinter ? (
                  <Banner tone="warn">
                    <b>Automatic KOTs need this printer allowed.</b> Orders accepted on this website, by auto-accept or on another device wait for
                    approval before printing on {defaultPrinter.displayName}.
                    {isManager ? (
                      <span className="ml-2 inline-block">
                        <Btn
                          small
                          busy={busy === `rp-dev-${defaultHost.id}`}
                          onClick={() => act(`rp-dev-${defaultHost.id}`, () => call('POST', `devices/${defaultHost.id}/remote-print`))}
                          label={`Always allow ${defaultHost.deviceName ?? 'the printer device'}`}
                        />
                      </span>
                    ) : (
                      ' Ask the owner or a manager to allow it.'
                    )}
                  </Banner>
                ) : null}
                {q && q.needsAttention + q.waitingForApproval + q.waitingForDevice > 0 ? (
                  <Banner tone="info">
                    {[
                      q.waitingForApproval ? `${q.waitingForApproval} need approval` : null,
                      q.waitingForDevice ? `${q.waitingForDevice} waiting for the printer device` : null,
                      q.needsAttention ? `${q.needsAttention} need a check` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Banner>
                ) : null}
                {notice ? <Banner tone="neutral">{notice}</Banner> : null}

                <Card title="This browser">
                  {!browserAgentSupported() ? (
                    <p className="text-sm text-gray-600">This browser is too old to print KOTs automatically. Use a current Chrome, Edge, Firefox or Safari.</p>
                  ) : ov.thisDeviceId == null ? (
                    <>
                      <p className="text-sm text-gray-600">
                        This computer can print KOTs through the browser print dialog while this page is open. It cannot use a Bluetooth printer that is paired
                        with a phone — set that up in the GatiMitra merchant app on the phone.
                      </p>
                      {!readOnly ? <Btn onClick={registerBrowser} busy={busy === 'register'} label="Use this browser for printing" /> : null}
                    </>
                  ) : thisDevice?.revoked ? (
                    <p className="text-sm text-gray-600">This browser was removed from printing by the owner or a manager.</p>
                  ) : (
                    <div className="space-y-3">
                      {hosted.length === 0 ? (
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="text-sm text-gray-700">
                            Paper{' '}
                            <select
                              className="ml-1 rounded border border-gray-300 px-2 py-1 text-sm"
                              value={newPrinterWidth}
                              onChange={(e) => setNewPrinterWidth(e.target.value === '58' ? 58 : 80)}
                            >
                              <option value={80}>80mm</option>
                              <option value={58}>58mm</option>
                            </select>
                          </label>
                          {!readOnly ? <Btn onClick={addBrowserPrinter} busy={busy === 'add-printer'} label="Add this browser as a printer" /> : null}
                          {isManager && webUsbSupported() ? <Btn onClick={() => void addUsbPrinter()} busy={busy === 'add-usb'} label="Add a USB printer (no print dialog)" /> : null}
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="text-sm text-gray-700">
                            {paused
                              ? 'Paused — KOTs for this browser wait until you resume.'
                              : agent?.otherTab
                                ? 'Printing from another tab of this browser.'
                                : 'Printing KOTs while this page is open.'}
                          </span>
                          {!readOnly ? <Btn onClick={togglePause} label={paused ? 'Resume printing' : 'Pause printing'} /> : null}
                        </div>
                      )}
                      <p className="text-xs text-gray-500">
                        Each KOT opens the print dialog. To print without the dialog, start Chrome with <code>--kiosk-printing</code> and set the thermal
                        printer as the computer&apos;s default printer. The browser cannot tell whether paper came out, so KOTs show “Sent — not confirmed”
                        until someone confirms.
                      </p>
                      <p className="text-xs text-gray-500">
                        {webUsbSupported()
                          ? 'A USB thermal printer can also print directly (Chrome or Edge). On Windows it needs the WinUSB driver, and on Linux the system printer driver can block it — then use the print dialog. '
                          : 'Direct USB printing needs Chrome or Edge. '}
                        Browsers cannot reach Bluetooth or network (IP) printers: use the GatiMitra merchant app on an Android phone for those.
                      </p>
                      {agent?.lastError ? <p className="text-xs text-red-600">Last problem: {ERROR_TEXT[agent.lastError] ?? agent.lastError}</p> : null}
                    </div>
                  )}
                </Card>

                <Card title="Printers">
                  {ov.printers.length === 0 ? <p className="text-sm text-gray-600">No printers yet.</p> : null}
                  <ul className="divide-y divide-gray-100">
                    {ov.printers.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900">
                            {p.displayName}
                            {p.isDefault || fallback?.id === p.id ? (
                              <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 text-xs text-indigo-700">{p.isDefault ? 'Default' : 'Used now'}</span>
                            ) : null}
                          </p>
                          <p className="text-xs text-gray-500">
                            {TRANSPORT_LABEL[p.connectionType] ?? p.connectionType} · {p.paperWidthMm}mm · on {p.hostDeviceName ?? p.hostPlatform} (
                            {p.hostOnline ? 'online' : 'offline'}) · {printerStatusText(p)}
                          </p>
                          {capabilityText(p) ? <p className="text-xs text-gray-500">{capabilityText(p)}</p> : null}
                          <p className="text-xs text-gray-500">
                            Last connected: {p.lastConnectedAt ? new Date(p.lastConnectedAt).toLocaleString() : 'never'} · Last successful print:{' '}
                            {p.lastSuccessAt ? new Date(p.lastSuccessAt).toLocaleString() : 'none yet'}
                          </p>
                        </div>
                        {isManager ? (
                          <div className="flex flex-wrap gap-2">
                            {!p.isDefault ? <Btn small onClick={() => setSetting({ defaultPrinterId: p.id })} label="Make default" /> : null}
                            <Btn
                              small
                              busy={busy === `test-${p.id}`}
                              onClick={() => act(`test-${p.id}`, () => call('POST', `printers/${p.id}/test`, { requestId: newRequestId() }), 'Test print queued.')}
                              label="Test print"
                            />
                            {hosted.some((h) => h.id === p.id) && p.status !== 'CONNECTED' ? (
                              <Btn small busy={busy === `rc-${p.id}`} onClick={() => void reconnect(p)} label="Reconnect" />
                            ) : null}
                            <Btn small onClick={() => setEditing(editing === p.id ? null : p.id)} label={editing === p.id ? 'Close settings' : 'Print settings'} />
                            <Btn
                              small
                              danger
                              busy={busy === `rm-${p.id}`}
                              onClick={() => {
                                if (window.confirm(`Remove ${p.displayName}? Queued KOTs wait for another printer.`))
                                  void act(`rm-${p.id}`, async () => {
                                    await call('DELETE', `printers/${p.id}`);
                                    if (p.connectionType === 'USB' && storeId) webUsbPrinters.unlink(storeId, p.id);
                                  });
                              }}
                              label="Remove"
                            />
                          </div>
                        ) : null}
                        {isManager && editing === p.id ? (
                          <PrinterSettingsForm p={p} busy={busy === `ed-${p.id}`} onSave={(patch) => void savePrinter(p, patch)} />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Card>

                <Card title="Which printer is used">
                  <Select
                    label="Default printer"
                    value={ov.settings.defaultPrinterId}
                    options={[{ value: null, label: 'None — use the last connected printer' }, ...ov.printers.map((p) => ({ value: p.id, label: p.displayName }))]}
                    disabled={!isManager || !!busy}
                    onChange={(v) => setSetting({ defaultPrinterId: v })}
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    {ov.settings.defaultPrinterId != null
                      ? 'Only this printer is used. While it is off or away, KOTs wait for it; they never move to another printer by themselves.'
                      : fallback
                        ? `No default chosen: KOTs print on the printer that connected most recently, now ${fallback.displayName}.`
                        : 'No default chosen and no printer is connected: KOTs wait until a printer connects.'}
                  </p>
                  {ov.settings.ticketPrintersSupported ? (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      {TICKET_ROUTES.map((t) => (
                        <div key={t.printer}>
                          <Select
                            label={`${t.title}: printer`}
                            value={ov.settings[t.printer]}
                            options={[{ value: null, label: 'Same as above' }, ...ov.printers.map((p) => ({ value: p.id, label: p.displayName }))]}
                            disabled={!isManager || !!busy}
                            onChange={(v) => setSetting({ [t.printer]: v })}
                          />
                          <Select
                            label={`${t.title}: copies`}
                            value={ov.settings[t.copies]}
                            options={COPY_CHOICES}
                            disabled={!isManager || !!busy}
                            onChange={(v) => setSetting({ [t.copies]: v })}
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </Card>

                <Card title="Settings">
                  <Toggle label="Print KOTs automatically when an order is accepted" checked={ov.settings.autoPrintEnabled} disabled={!isManager} onChange={(v) => setSetting({ autoPrintEnabled: v })} />
                  <Toggle label="Merchant ticket (with amounts)" checked={ov.settings.managerTicketEnabled} disabled={!isManager} onChange={(v) => setSetting({ managerTicketEnabled: v })} />
                  <Toggle label="Kitchen ticket (no customer, payment or prices)" checked={ov.settings.kitchenTicketEnabled} disabled={!isManager} onChange={(v) => setSetting({ kitchenTicketEnabled: v })} />
                  <Toggle label="Staff can reprint KOTs" checked={ov.settings.staffCanReprint} disabled={!isManager} onChange={(v) => setSetting({ staffCanReprint: v })} />
                </Card>

                <Card title="Devices">
                  {ov.devices.length === 0 ? <p className="text-sm text-gray-600">No devices yet.</p> : null}
                  <ul className="divide-y divide-gray-100">
                    {ov.devices
                      .filter((d) => !d.revoked)
                      .map((d) => (
                        <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-gray-900">
                              {d.deviceName ?? d.platform}
                              {d.id === ov.thisDeviceId ? <span className="ml-2 text-xs text-gray-500">(this browser)</span> : null}
                            </p>
                            <p className="text-xs text-gray-500">
                              {d.platform} · {d.online ? 'online' : 'offline'}
                              {d.remotePrintAllowed ? ' · may print orders accepted elsewhere' : ''}
                            </p>
                          </div>
                          {isManager ? (
                            <div className="flex flex-wrap gap-2">
                              <Btn
                                small
                                busy={busy === `rp-dev-${d.id}`}
                                onClick={() => act(`rp-dev-${d.id}`, () => call(d.remotePrintAllowed ? 'DELETE' : 'POST', `devices/${d.id}/remote-print`))}
                                label={d.remotePrintAllowed ? 'Stop printing others’ orders' : 'Always allow printing others’ orders'}
                              />
                              <Btn
                                small
                                danger
                                busy={busy === `rv-${d.id}`}
                                onClick={() => {
                                  if (window.confirm('Remove this device from printing? Its queued KOTs will wait for another printer.'))
                                    void act(`rv-${d.id}`, () => call('POST', `devices/${d.id}/revoke`));
                                }}
                                label="Remove"
                              />
                            </div>
                          ) : null}
                        </li>
                      ))}
                  </ul>
                </Card>

                {attention.length ? (
                  <Card title="Needs attention">
                    <ul className="divide-y divide-gray-100">
                      {attention.map((j) => (
                        <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <JobLine j={j} />
                          {!readOnly ? (
                            <div className="flex flex-wrap gap-2">
                              {j.status === 'WAITING_FOR_APPROVAL' && j.statusReason === 'AUTO_PRINT_WINDOW_PASSED' && isManager ? (
                                <Btn small busy={busy === `ap-${j.id}`} onClick={() => act(`ap-${j.id}`, () => call('POST', `jobs/${j.id}/approve`, { mode: 'ONCE' }))} label="Print now" />
                              ) : null}
                              {j.status === 'WAITING_FOR_APPROVAL' && j.statusReason !== 'AUTO_PRINT_WINDOW_PASSED' && isManager ? (
                                <>
                                  <Btn small busy={busy === `ap-${j.id}`} onClick={() => act(`ap-${j.id}`, () => call('POST', `jobs/${j.id}/approve`, { mode: 'ONCE' }))} label="Print once" />
                                  <Btn small busy={busy === `ap-${j.id}`} onClick={() => act(`ap-${j.id}`, () => call('POST', `jobs/${j.id}/approve`, { mode: 'ALWAYS' }))} label="Always allow" />
                                </>
                              ) : null}
                              {['FAILED', 'PARTIALLY_PRINTED', 'OUTCOME_UNKNOWN', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE'].includes(j.status) && canReprint ? (
                                <Btn
                                  small
                                  busy={busy === `retry-${j.id}`}
                                  onClick={() => retry(j)}
                                  label={j.status === 'WAITING_FOR_DEVICE' || j.status === 'WAITING_FOR_PRINTER' ? 'Print now' : 'Print again'}
                                />
                              ) : null}
                              {['TRANSPORT_WRITE_COMPLETED', 'PARTIALLY_PRINTED', 'OUTCOME_UNKNOWN', 'FAILED'].includes(j.status) ? (
                                <Btn small busy={busy === `ok-${j.id}`} onClick={() => act(`ok-${j.id}`, () => call('POST', `jobs/${j.id}/confirm-printed`))} label="Paper is fine" />
                              ) : null}
                              {['WAITING_FOR_APPROVAL', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE'].includes(j.status) && isManager ? (
                                <Btn small danger busy={busy === `cx-${j.id}`} onClick={() => act(`cx-${j.id}`, () => call('POST', `jobs/${j.id}/cancel`))} label="Don't print" />
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </Card>
                ) : null}

                <Card title="Recent KOTs">
                  {jobs.length === 0 ? <p className="text-sm text-gray-600">No KOTs yet.</p> : null}
                  <ul className="divide-y divide-gray-100">
                    {jobs.slice(0, 20).map((j) => (
                      <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <JobLine j={j} />
                        <div className="flex flex-wrap gap-2">
                          {canReprint && j.ordersFoodId && j.kind !== 'TEST_PRINT' ? (
                            <>
                              <Btn small busy={busy === `rp-${j.id}`} onClick={() => reprint(j)} label="Reprint" />
                              <Btn small busy={busy === `rp-${j.id}`} onClick={() => reprint(j, ['KITCHEN'])} label="Kitchen only" />
                            </>
                          ) : null}
                          <Btn small onClick={() => setDetails(details === j.id ? null : j.id)} label={details === j.id ? 'Hide details' : 'Details'} />
                        </div>
                        {details === j.id && storeId ? <JobAttempts storeId={storeId} jobId={j.id} /> : null}
                      </li>
                    ))}
                  </ul>
                </Card>
                {error ? <p className="text-sm text-red-600">{error}</p> : null}
              </>
            )}
          </div>
        </div>
      </div>
    </MXLayoutWhite>
  );
}

function browserLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const name = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Web';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${name} on ${os}` : name;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-900">
        {title === 'Printers' ? <Printer className="h-4 w-4 text-[#4F46E5]" aria-hidden /> : null}
        {title}
      </h2>
      {children}
    </section>
  );
}

function Banner({ tone, children }: { tone: 'warn' | 'info' | 'neutral'; children: ReactNode }) {
  const cls =
    tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900' : tone === 'info' ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-gray-200 bg-white text-gray-800';
  return (
    <div role="status" className={`rounded-lg border px-3 py-2 text-sm ${cls}`}>
      {children}
    </div>
  );
}

function Btn(props: { label: string; onClick: () => void; busy?: boolean; small?: boolean; danger?: boolean }) {
  const { label, onClick, busy, small, danger } = props;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`inline-flex items-center gap-1 rounded-lg border font-medium transition-colors disabled:opacity-60 ${small ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm'} ${
        danger ? 'border-red-200 bg-white text-red-700 hover:bg-red-50' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
      }`}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : null}
      {label}
    </button>
  );
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`flex items-center justify-between gap-3 py-1.5 text-sm ${disabled ? 'text-gray-500' : 'text-gray-800'}`}>
      <span>{label}</span>
      <input type="checkbox" className="h-4 w-4 accent-[#4F46E5]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const TICKET_ROUTES = [
  { title: 'Merchant ticket', printer: 'managerPrinterId', copies: 'managerCopies' },
  { title: 'Kitchen ticket', printer: 'kitchenPrinterId', copies: 'kitchenCopies' },
] as const;

function Select<T extends string | number | boolean | null>(props: {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  const index = props.options.findIndex((o) => o.value === props.value);
  return (
    <label className="mt-2 block text-sm text-gray-800">
      {props.label}
      <select
        className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm disabled:opacity-60"
        value={index}
        disabled={props.disabled}
        onChange={(e) => {
          const o = props.options[Number(e.target.value)];
          if (o) props.onChange(o.value);
        }}
      >
        {index < 0 ? <option value={-1}>—</option> : null}
        {props.options.map((o, i) => (
          <option key={String(o.value)} value={i}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Name, paper and print options of one printer, saved on the server for the device that prints. */
function PrinterSettingsForm({
  p,
  busy,
  onSave,
}: {
  p: PrinterRow;
  busy: boolean;
  onSave: (patch: { displayName: string; paperWidthMm: 58 | 80; profile?: PrinterProfile }) => void;
}) {
  const [name, setName] = useState(p.displayName);
  const [profile, setProfile] = useState<PrinterProfile>(() => effectivePrinterProfile(p.capabilities, null, p.paperWidthMm));
  // Darkness, feed and cut are printer commands: a print dialog decides those itself.
  const direct = !DIALOG_TRANSPORTS.includes(p.connectionType);
  const set = (patch: Partial<PrinterProfile>) => setProfile({ ...profile, ...patch });
  return (
    <div className="w-full rounded-lg border border-gray-200 bg-gray-50 p-3">
      <div className="grid gap-x-4 sm:grid-cols-2">
        <label className="mt-2 block text-sm text-gray-800">
          Name
          <input
            className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <Select
          label="Paper width"
          value={profile.paperWidthMm}
          options={PAPER_CHOICES}
          onChange={(v) => setProfile(normalisePrinterProfile(null, v))}
        />
        {direct ? (
          <>
            <Select label="Text" value={profile.unicodeRaster} options={TEXT_CHOICES} onChange={(v) => set({ unicodeRaster: v })} />
            <Select label="Print darkness" value={profile.density} options={DARKNESS_CHOICES} onChange={(v) => set({ density: v })} />
            {profile.density !== 0 ? (
              <Select
                label="Darkness method (try the other if nothing changes)"
                value={profile.densityCommand}
                options={DARKNESS_METHOD_CHOICES}
                onChange={(v) => set({ densityCommand: v })}
              />
            ) : null}
            <Select label="Paper feed before the cut" value={profile.feedLines} options={FEED_CHOICES} onChange={(v) => set({ feedLines: v })} />
            <Select label="Cut" value={profile.cut} options={CUT_CHOICES} onChange={(v) => set({ cut: v })} />
          </>
        ) : null}
      </div>
      <p className="my-2 text-xs text-gray-500">
        {direct
          ? 'Changing the paper width resets the other settings to that width\u2019s defaults.'
          : 'This printer uses the print dialog: darkness, feed and cut are set there.'}
      </p>
      <Btn
        small
        busy={busy}
        label="Save"
        onClick={() => {
          if (name.trim()) onSave({ displayName: name.trim(), paperWidthMm: profile.paperWidthMm, ...(direct ? { profile } : {}) });
        }}
      />
    </div>
  );
}

const PAPER_CHOICES: readonly Choice<58 | 80>[] = [
  { value: 80, label: '80mm' },
  { value: 58, label: '58mm' },
];

/** Who tried to print a KOT, on which printer, when, and what came of it. */
function JobAttempts({ storeId, jobId }: { storeId: string; jobId: string }) {
  const [attempts, setAttempts] = useState<JobAttempt[] | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    kotFetch<{ attempts?: JobAttempt[] }>(storeId, 'GET', `jobs/${jobId}/events`).then(
      (r) => live && setAttempts(r.attempts ?? []),
      () => live && setAttempts('failed'),
    );
    return () => {
      live = false;
    };
  }, [storeId, jobId]);
  return (
    <div className="w-full rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
      <p>Job {jobId}</p>
      {attempts === 'failed' ? <p>Could not load the details.</p> : null}
      {attempts === null ? <p>Loading…</p> : null}
      {Array.isArray(attempts) && attempts.length === 0 ? <p>Not sent to a printer yet.</p> : null}
      {Array.isArray(attempts) ? attempts.map((a) => <p key={a.attemptNo}>{describeAttempt(a, (iso) => new Date(iso).toLocaleTimeString('en-IN'))}</p>) : null}
    </div>
  );
}

function JobLine({ j }: { j: Job }) {
  return (
    <div className="min-w-0">
      <p className="text-sm font-medium text-gray-900">
        {j.kotNumber ? `KOT ${j.kotNumber}` : j.publicOrderId ?? `Job ${j.id}`} · {KIND_LABEL[j.kind] ?? j.kind}
      </p>
      <p className="text-xs text-gray-500">
        {statusText(j)}
        {j.ticketsDone.length && j.ticketsDone.length < j.tickets.length ? ` (${ticketNames(j.ticketsDone)} done)` : ''}
        {j.printerName ? ` · ${j.printerName}` : ''} · {new Date(j.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
      </p>
    </div>
  );
}
