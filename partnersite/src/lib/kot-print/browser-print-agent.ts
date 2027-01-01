/**
 * "This browser prints KOTs": a print device that lives in an open Partner Site tab.
 *
 * Two ways to print:
 *   - BROWSER: the print dialog (window.print on a hidden frame). With Chrome started with
 *     --kiosk-printing the dialog is skipped and the OS default printer is used; otherwise each KOT
 *     needs a click. The browser does not report whether paper came out ("sent, not confirmed").
 *   - USB: ESC/POS straight to a thermal printer plugged into this computer (WebUSB, Chrome / Edge;
 *     see webusb-printer.ts for where that works). Same job runner and dispatch gate as the phone.
 * A browser cannot reach a Bluetooth Classic or network (IP) printer, and this does not try to.
 * NOT VERIFIED with a physical printer.
 */
import {
  KotJobRunner,
  effectivePrinterProfile,
  profileToEscPosCaps,
  pruneLedger,
  recoverInterruptedDispatches,
  runDocumentJob,
  type ClaimedJob,
  type DeviceReport,
  type DispatchLedger,
  type DocumentPrinter,
  type KotDeviceApi,
  type LedgerEntry,
  type ReportAck,
  type RunResult,
} from '@gatimitra/kot-print'
import { WebUsbPrinter, canvasTextRasterizer, findGrantedDevice, webUsbPrinters } from './webusb-printer'

export type HostedBrowserPrinter = { id: number; paperWidthMm: 58 | 80; connectionType: string; capabilities?: unknown }

const DEVICE_KEY = 'gm_kot_browser_device_id'
const LEDGER_KEY = 'gm_kot_browser_ledger_v1'
const LOCK_NAME = 'gm_kot_browser_print_agent'

/** Stable id for this browser profile (localStorage). */
export function browserDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_KEY)
    if (existing && /^[A-Za-z0-9_.:-]{8,128}$/.test(existing)) return existing
    const id = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
    window.localStorage.setItem(DEVICE_KEY, id)
    return id
  } catch {
    return `web_session_${Math.random().toString(36).slice(2, 14)}`
  }
}

export async function kotFetch<T>(storeId: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const [p, q] = path.split('?')
  const res = await fetch(`/api/merchant/kot-print/${p}?storeId=${encodeURIComponent(storeId)}${q ? `&${q}` : ''}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-gm-device-id': browserDeviceId() },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new KotHttpError(res.status, data?.error ?? `http_${res.status}`)
  return data as T
}

/** GET overview plus the Partner Site role (VIEWER = platform staff, read-only). */
export async function kotOverview<T>(storeId: string): Promise<{ overview: T; actorRole: string | null }> {
  const res = await fetch(`/api/merchant/kot-print/overview?storeId=${encodeURIComponent(storeId)}`, {
    headers: { 'x-gm-device-id': browserDeviceId() },
    cache: 'no-store',
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new KotHttpError(res.status, data?.error ?? `http_${res.status}`)
  return { overview: data as T, actorRole: res.headers.get('x-gm-kot-role') }
}

export class KotHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

class LocalStorageLedger implements DispatchLedger {
  private read(): Record<string, LedgerEntry> {
    try {
      return JSON.parse(window.localStorage.getItem(LEDGER_KEY) || '{}') as Record<string, LedgerEntry>
    } catch {
      return {}
    }
  }
  private write(d: Record<string, LedgerEntry>) {
    try {
      window.localStorage.setItem(LEDGER_KEY, JSON.stringify(d))
    } catch {
      /* storage full / blocked: recovery after a crash is then not possible */
    }
  }
  async get(jobId: string) {
    return this.read()[jobId] ?? null
  }
  async set(jobId: string, entry: LedgerEntry) {
    const d = this.read()
    d[jobId] = entry
    this.write(d)
  }
  async entries() {
    return Object.entries(this.read())
  }
  async remove(jobId: string) {
    const d = this.read()
    delete d[jobId]
    this.write(d)
  }
}

let printing = false
const browserPrinter: DocumentPrinter = {
  async printDocument(doc) {
    if (printing) return { sent: false, reason: 'PRINT_SERVICE_BUSY' }
    printing = true
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
    document.body.appendChild(frame)
    let removeAfter = 1_000
    try {
      const w = frame.contentWindow
      if (!w) return { sent: false, reason: 'RENDER_FAILED' }
      w.document.open()
      w.document.write(doc.html)
      w.document.close()
      await new Promise((r) => setTimeout(r, 300)) // let images (QR) lay out
      // Some browsers return from print() before the dialog closes: keep the frame until afterprint.
      removeAfter = 120_000
      w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true })
      w.focus()
      w.print()
      return { sent: true }
    } finally {
      printing = false
      setTimeout(() => frame.remove(), removeAfter)
    }
  },
}

/** Web Locks keep two tabs of the same browser from running the agent at once (shared ledger). */
export const browserAgentSupported = () => typeof navigator !== 'undefined' && !!navigator.locks?.request

export type BrowserAgentState = { running: boolean; lastResult: string | null; lastError: string | null; otherTab: boolean }

/** Runs while the page is open and this browser hosts a BROWSER printer. */
export function startBrowserAgent(
  storeId: string,
  getHosted: () => HostedBrowserPrinter[],
  onState: (s: BrowserAgentState) => void,
): () => void {
  const ledger = new LocalStorageLedger()
  const api: KotDeviceApi = {
    claim: async (jobId) => (await kotFetch<{ job: ClaimedJob | null }>(storeId, 'POST', `device/jobs/${jobId}/claim`)).job,
    report: (jobId, gen, report: DeviceReport) => kotFetch<ReportAck>(storeId, 'POST', `device/jobs/${jobId}/report`, { claimGeneration: gen, report }),
  }
  let stopped = false
  let busy = false
  let lastBeat = 0
  const state: BrowserAgentState = { running: true, lastResult: null, lastError: null, otherTab: false }
  const heartbeatStatus = async (p: HostedBrowserPrinter) => {
    if (p.connectionType !== 'USB') return { printerId: p.id, status: 'CONNECTED' }
    const rec = webUsbPrinters.byServer(storeId, p.id)
    if (!rec) return { printerId: p.id, status: 'ERROR', detail: 'USB printer details are not in this browser. Add it again.' }
    return (await findGrantedDevice(rec))
      ? { printerId: p.id, status: 'CONNECTED' }
      : { printerId: p.id, status: 'DISCONNECTED', detail: 'USB printer not plugged in, or this browser lost access' }
  }
  const runUsb = async (printer: HostedBrowserPrinter, jobId: string): Promise<RunResult | null> => {
    const rec = webUsbPrinters.byServer(storeId, printer.id)
    if (!rec || !(await findGrantedDevice(rec))) return null // never claim a job this browser cannot print
    // Settings saved on the server (from any device) win over this browser's copy.
    const profile = effectivePrinterProfile(printer.capabilities, rec.profile, printer.paperWidthMm)
    const adapter = new WebUsbPrinter()
    try {
      return await new KotJobRunner({ api, printer: adapter, ledger, caps: profileToEscPosCaps(profile), rasterizer: canvasTextRasterizer(profile) }).run(jobId)
    } finally {
      await adapter.disconnect()
    }
  }
  const work = async (hosted: HostedBrowserPrinter[]) => {
    // Runs only while this tab holds the lock, so a DISPATCHING ledger entry seen here was left by
    // a tab that closed mid-print (not one that is printing now): recovery reports it honestly.
    await recoverInterruptedDispatches(api, ledger)
    await pruneLedger(ledger, 3 * 86_400_000).catch(() => 0)
    if (Date.now() - lastBeat > 30_000) {
      await kotFetch(storeId, 'POST', 'devices/heartbeat', { printers: await Promise.all(hosted.map(heartbeatStatus)) })
      lastBeat = Date.now()
    }
    const { jobs } = await kotFetch<{ jobs: Array<{ jobId: string; printerId: number | null }> }>(storeId, 'GET', 'device/jobs')
    for (const j of jobs) {
      if (stopped) break
      const printer = hosted.find((p) => p.id === j.printerId)
      if (!printer) continue
      const r: RunResult | null =
        printer.connectionType === 'USB'
          ? await runUsb(printer, j.jobId)
          : await runDocumentJob({ api, printer: browserPrinter, ledger, paperWidthMm: printer.paperWidthMm }, j.jobId)
      if (r) state.lastResult = `${j.jobId}: ${r.result === 'FINISHED' ? r.outcome : r.result}`
    }
  }
  const tick = async () => {
    if (stopped || busy || document.visibilityState === 'hidden') return
    const hosted = getHosted()
    if (hosted.length === 0) return
    busy = true
    try {
      const ran = await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (!lock) return false
        await work(hosted)
        return true
      })
      state.otherTab = !ran
      if (ran) state.lastError = null
    } catch (e) {
      state.lastError = e instanceof KotHttpError ? e.code : 'network_error'
    } finally {
      busy = false
      onState({ ...state })
    }
  }
  const timer = window.setInterval(() => void tick(), 5_000)
  void tick()
  onState({ ...state })
  return () => {
    stopped = true
    window.clearInterval(timer)
    onState({ running: false, lastResult: state.lastResult, lastError: null, otherTab: false })
  }
}
