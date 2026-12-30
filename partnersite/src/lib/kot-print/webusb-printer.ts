/**
 * Direct USB printing from the Partner Site (WebUSB): ESC/POS bytes to a thermal printer plugged
 * into this computer, with no print dialog.
 *
 * Where it works: Chrome / Edge (WebUSB) on a secure page, on Android, ChromeOS and macOS. On
 * Windows the printer must use the WinUSB driver (the normal Windows printer driver keeps the
 * device to itself); on Linux the kernel printer driver can do the same. Safari and Firefox have no
 * WebUSB. Browsers also cannot reach Bluetooth Classic or network (IP) printers — those print from
 * the GatiMitra merchant app on a phone. When direct access is refused, use the print dialog.
 *
 * Truthfulness (same contract as the phone adapters): write() resolves only after every byte was
 * accepted by the USB endpoint; status comes from the USB printer-class port status (printer
 * interfaces only), and "accepted" never means "paper came out".
 */
import {
  PrinterError,
  confirmFromStatus,
  escPosStatusToPrinterStatus,
  normalisePrinterProfile,
  parseUsbPrinterPortStatus,
  type DiscoveredPrinter,
  type MonoBitmap,
  type PrinterAdapter,
  type PrinterCapabilityReport,
  type PrinterProfile,
  type PrinterStatus,
  type TextRasterizer,
} from '@gatimitra/kot-print'

// ── Minimal WebUSB typings (not in TypeScript's DOM lib) ─────────────────────
type UsbEndpoint = { endpointNumber: number; direction: 'in' | 'out'; type: 'bulk' | 'interrupt' | 'isochronous' }
type UsbAlternate = { alternateSetting: number; interfaceClass: number; endpoints: UsbEndpoint[] }
type UsbInterface = { interfaceNumber: number; alternates: UsbAlternate[]; claimed: boolean }
type UsbConfiguration = { configurationValue: number; interfaces: UsbInterface[] }
type UsbTransferOut = { status: 'ok' | 'stall' | 'babble'; bytesWritten: number }
type UsbTransferIn = { status: 'ok' | 'stall' | 'babble'; data?: DataView }
export type UsbDeviceLike = {
  vendorId: number
  productId: number
  serialNumber?: string | null
  productName?: string | null
  manufacturerName?: string | null
  opened: boolean
  configuration: UsbConfiguration | null
  configurations: UsbConfiguration[]
  open(): Promise<void>
  close(): Promise<void>
  selectConfiguration(v: number): Promise<void>
  claimInterface(n: number): Promise<void>
  releaseInterface(n: number): Promise<void>
  selectAlternateInterface(n: number, alt: number): Promise<void>
  transferOut(ep: number, data: BufferSource): Promise<UsbTransferOut>
  controlTransferIn(setup: { requestType: 'class'; recipient: 'interface'; request: number; value: number; index: number }, length: number): Promise<UsbTransferIn>
}
type UsbLike = { getDevices(): Promise<UsbDeviceLike[]>; requestDevice(o: { filters: Array<Record<string, number>> }): Promise<UsbDeviceLike> }

const usb = (): UsbLike | null =>
  typeof navigator !== 'undefined' && typeof window !== 'undefined' && window.isSecureContext ? ((navigator as unknown as { usb?: UsbLike }).usb ?? null) : null

export const webUsbSupported = () => usb() != null

// ── Interface selection ──────────────────────────────────────────────────────
export type UsbPick = { configuration: number; interfaceNumber: number; alternate: number; out: number; printerClass: boolean }

/** A bulk-OUT endpoint on a printer-class (7) interface, else on a vendor-specific (255) one. */
export function pickPrinterInterface(d: Pick<UsbDeviceLike, 'configuration' | 'configurations'>): UsbPick | null {
  const configs = d.configuration ? [d.configuration, ...d.configurations.filter((c) => c !== d.configuration)] : d.configurations
  for (const wantClass of [7, 255]) {
    for (const c of configs) {
      for (const i of c.interfaces) {
        for (const a of i.alternates) {
          if (a.interfaceClass !== wantClass) continue
          const out = a.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk')
          if (out) return { configuration: c.configurationValue, interfaceNumber: i.interfaceNumber, alternate: a.alternateSetting, out: out.endpointNumber, printerClass: wantClass === 7 }
        }
      }
    }
  }
  return null
}

// ── Printers this browser was given (localStorage; ids only, no ticket data) ──
const STORE_KEY = 'gm_kot_webusb_printers_v1'

export type WebUsbRecord = {
  localKey: string
  vendorId: number
  productId: number
  serialNumber: string | null
  name: string
  profile: PrinterProfile
  printerClass: boolean
  servers: Record<string, number>
}

function readAll(): Record<string, WebUsbRecord> {
  try {
    const d = JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}') as Record<string, WebUsbRecord>
    return d && typeof d === 'object' ? d : {}
  } catch {
    return {}
  }
}
function writeAll(d: Record<string, WebUsbRecord>) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(d))
  } catch {
    /* storage blocked: the printer has to be added again next time */
  }
}

export const webUsbPrinters = {
  get: (localKey: string): WebUsbRecord | null => readAll()[localKey] ?? null,
  save(r: WebUsbRecord) {
    const d = readAll()
    d[r.localKey] = r
    writeAll(d)
  },
  byServer(storeId: string, printerId: number): WebUsbRecord | null {
    return Object.values(readAll()).find((r) => r.servers?.[storeId] === printerId) ?? null
  },
  unlink(storeId: string, printerId: number) {
    const d = readAll()
    for (const [k, r] of Object.entries(d)) {
      if (r.servers?.[storeId] !== printerId) continue
      const servers = { ...r.servers }
      delete servers[storeId]
      if (Object.keys(servers).length) d[k] = { ...r, servers }
      else delete d[k]
    }
    writeAll(d)
  },
}

const sameDevice = (d: UsbDeviceLike, r: Pick<WebUsbRecord, 'vendorId' | 'productId' | 'serialNumber'>) =>
  d.vendorId === r.vendorId && d.productId === r.productId && (d.serialNumber ?? null) === (r.serialNumber ?? null)

/** Plugged in and already allowed for this site. */
export async function findGrantedDevice(r: Pick<WebUsbRecord, 'vendorId' | 'productId' | 'serialNumber'>): Promise<UsbDeviceLike | null> {
  const u = usb()
  if (!u) return null
  try {
    return (await u.getDevices()).find((d) => sameDevice(d, r)) ?? null
  } catch {
    return null
  }
}

/** Salted with this browser's print-device id, so the server never sees the USB serial number. */
export async function webUsbLocalKey(browserDeviceId: string, d: Pick<UsbDeviceLike, 'vendorId' | 'productId' | 'serialNumber'>): Promise<string> {
  const text = `${browserDeviceId}|USB|${d.vendorId}:${d.productId}:${d.serialNumber ?? ''}`
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return `webusb-${hex.slice(0, 40)}`
}

/** The browser's chooser (needs a click). Shows every USB device; non-printers are refused after. */
export async function requestUsbPrinter(): Promise<{ device: UsbDeviceLike; pick: UsbPick } | { error: string }> {
  const u = usb()
  if (!u) return { error: 'This browser cannot use USB devices. Use Chrome or Edge, or the print dialog.' }
  let device: UsbDeviceLike
  try {
    device = await u.requestDevice({ filters: [] })
  } catch {
    return { error: 'No printer was chosen.' }
  }
  const pick = pickPrinterInterface(device)
  if (!pick) return { error: 'That device is not a USB printer this page can drive.' }
  return { device, pick }
}

// ── Adapter ──────────────────────────────────────────────────────────────────
const CHUNK = 4096

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      onTimeout()
      reject(new Error('timeout'))
    }, ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

export class WebUsbPrinter implements PrinterAdapter {
  readonly connectionType = 'USB' as const
  private device: UsbDeviceLike | null = null
  private pick: UsbPick | null = null
  private sent = 0

  async discover(): Promise<DiscoveredPrinter[]> {
    return Object.values(readAll()).map((r) => ({ localKey: r.localKey, displayName: r.name, connectionType: 'USB', paired: true }))
  }

  async connect(localKey: string, opts?: { timeoutMs?: number }): Promise<void> {
    const r = webUsbPrinters.get(localKey)
    if (!r) throw new PrinterError('NOT_FOUND', 'This USB printer was not added in this browser. Add it again on this page.', 0)
    const d = await findGrantedDevice(r)
    if (!d) throw new PrinterError('NOT_FOUND', 'The USB printer is not plugged in (or this browser lost access — add it again).', 0)
    await this.open(d, opts?.timeoutMs ?? 10_000)
  }

  /** Opens and claims the printer interface (also used by the add-printer test). */
  async open(d: UsbDeviceLike, timeoutMs = 10_000): Promise<void> {
    const pick = pickPrinterInterface(d)
    if (!pick) throw new PrinterError('UNSUPPORTED', 'Not a USB printer', 0)
    try {
      await withTimeout(
        (async () => {
          if (!d.opened) await d.open()
          if (!d.configuration || d.configuration.configurationValue !== pick.configuration) await d.selectConfiguration(pick.configuration)
          await d.claimInterface(pick.interfaceNumber)
          if (pick.alternate !== 0) await d.selectAlternateInterface(pick.interfaceNumber, pick.alternate)
        })(),
        timeoutMs,
        () => void d.close().catch(() => undefined),
      )
    } catch (e) {
      const msg = String((e as Error)?.message ?? e)
      if (msg === 'timeout') throw new PrinterError('CONNECT_TIMEOUT', 'The USB printer did not answer in time.', 0)
      if (/claim|busy|in use|access denied|security/i.test(msg)) {
        throw new PrinterError('BUSY', 'The computer’s own printer driver is using this printer (on Windows it needs the WinUSB driver). Use the print dialog instead.', 0)
      }
      throw new PrinterError('CONNECT_FAILED', `Could not open the USB printer (${msg.slice(0, 80)})`, 0)
    }
    this.device = d
    this.pick = pick
    this.sent = 0
  }

  async disconnect(): Promise<void> {
    const d = this.device
    const p = this.pick
    this.device = null
    this.pick = null
    if (!d) return
    try {
      if (p) await d.releaseInterface(p.interfaceNumber)
    } catch {
      /* unplugged */
    }
    try {
      await d.close()
    } catch {
      /* already closed */
    }
  }

  async capabilities(localKey: string): Promise<PrinterCapabilityReport> {
    const r = webUsbPrinters.get(localKey)
    return {
      protocol: 'ESC_POS',
      paperWidthMm: r?.profile.paperWidthMm ?? null,
      columns: r?.profile.columns ?? null,
      dotsPerLine: r?.profile.dotsPerLine ?? null,
      qr: r?.profile.qr ?? null,
      cut: r?.profile.cut ?? null,
      statusQueries: !!r?.printerClass,
      source: r ? 'user' : 'default',
    }
  }

  private async portStatus(): Promise<number | null> {
    const d = this.device
    const p = this.pick
    if (!d || !p || !p.printerClass) return null
    try {
      const r = await withTimeout(
        d.controlTransferIn({ requestType: 'class', recipient: 'interface', request: 1, value: 0, index: p.interfaceNumber }, 1),
        1_500,
        () => undefined,
      )
      return r.status === 'ok' && r.data && r.data.byteLength >= 1 ? r.data.getUint8(0) : null
    } catch {
      return null
    }
  }

  async status(): Promise<PrinterStatus> {
    if (!this.device) return { state: 'DISCONNECTED' }
    const b = await this.portStatus()
    return b == null ? { state: 'CONNECTED', detail: 'printer does not report paper status' } : escPosStatusToPrinterStatus(parseUsbPrinterPortStatus(b))
  }

  async write(bytes: Uint8Array, opts?: { timeoutMs?: number }): Promise<{ bytesWritten: number }> {
    const d = this.device
    const p = this.pick
    if (!d || !p) throw new PrinterError('DISCONNECTED', 'Printer not connected', 0)
    const deadline = Date.now() + (opts?.timeoutMs ?? 20_000)
    let done = 0
    while (done < bytes.length) {
      // A copy: transferOut needs an ArrayBuffer-backed view.
      const chunk = bytes.slice(done, Math.min(bytes.length, done + CHUNK))
      const left = deadline - Date.now()
      if (left <= 0) throw new PrinterError('WRITE_TIMEOUT', 'Sending to the printer took too long', done > 0 ? done : -1)
      let r: UsbTransferOut
      try {
        r = await withTimeout(d.transferOut(p.out, chunk), left, () => void d.close().catch(() => undefined))
      } catch (e) {
        const timeout = String((e as Error)?.message) === 'timeout'
        // The chunk in flight may or may not have reached the printer.
        throw new PrinterError(timeout ? 'WRITE_TIMEOUT' : 'WRITE_FAILED', timeout ? 'Sending to the printer took too long' : 'The USB printer was disconnected', -1)
      }
      if (r.status !== 'ok' || r.bytesWritten !== chunk.length) {
        const n = done + (r.bytesWritten ?? 0)
        throw new PrinterError('WRITE_FAILED', `USB transfer ${r.status}`, n > 0 ? n : -1)
      }
      done += chunk.length
    }
    this.sent += bytes.length
    return { bytesWritten: bytes.length }
  }

  async confirmAfterWrite(): Promise<boolean | null> {
    if (!this.pick?.printerClass) return null
    await new Promise((res) => setTimeout(res, Math.min(8_000, 1_500 + Math.ceil(this.sent / 20))))
    const b = await this.portStatus()
    return b == null ? null : confirmFromStatus(parseUsbPrinterPortStatus(b))
  }
}

/** Profile for a USB printer added in the browser (defaults for the chosen paper width). */
export const webUsbProfile = (paperWidthMm: 58 | 80, stored?: unknown): PrinterProfile => normalisePrinterProfile(stored ?? null, paperWidthMm)

/**
 * Bengali, Hindi and other non-ASCII lines drawn with the browser's own fonts (canvas), sized to
 * the printer's character cell, wrapped to the paper width. Returns null when nothing can be drawn.
 */
export function canvasTextRasterizer(profile: PrinterProfile): TextRasterizer | undefined {
  if (typeof document === 'undefined' || !profile.unicodeRaster) return undefined
  const cell = Math.max(8, Math.floor(profile.dotsPerLine / Math.max(1, profile.columns)))
  return (text, o): MonoBitmap | null => {
    try {
      const size = Math.round(cell * 1.7 * (o.big ? 2 : 1))
      const font = `${o.bold ? '700' : '400'} ${size}px "Noto Sans Bengali", "Noto Sans Devanagari", "Nirmala UI", "Mangal", "Vrinda", sans-serif`
      const measure = document.createElement('canvas').getContext('2d')
      if (!measure) return null
      measure.font = font
      const lines: string[] = []
      let cur = ''
      for (const word of text.split(/\s+/).filter(Boolean)) {
        const next = cur ? `${cur} ${word}` : word
        if (measure.measureText(next).width <= o.maxWidth || !cur) cur = next
        else {
          lines.push(cur)
          cur = word
        }
      }
      if (cur) lines.push(cur)
      if (!lines.length) return null
      const lineH = Math.ceil(size * 1.35)
      const width = o.maxWidth - (o.maxWidth % 8)
      const height = lineH * lines.length
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const g = canvas.getContext('2d')
      if (!g) return null
      g.fillStyle = '#fff'
      g.fillRect(0, 0, width, height)
      g.fillStyle = '#000'
      g.font = font
      g.textBaseline = 'top'
      lines.forEach((l, i) => g.fillText(l, 0, i * lineH + Math.round(size * 0.1), width))
      const px = g.getImageData(0, 0, width, height).data
      const bytesPerRow = width / 8
      const data = new Uint8Array(bytesPerRow * height)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const k = (y * width + x) * 4
          const lum = 0.299 * px[k]! + 0.587 * px[k + 1]! + 0.114 * px[k + 2]!
          if (lum < 128) data[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7)
        }
      }
      return { width, height, data }
    } catch {
      return null
    }
  }
}
