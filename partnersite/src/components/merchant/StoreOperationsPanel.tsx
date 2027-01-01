'use client';

import type { ReactNode } from 'react';
import { Briefcase, Clock, Printer, Save, Timer, Zap } from 'lucide-react';

export type StoreOperationsPanelProps = {
  autoAcceptOrders: boolean;
  onAutoAcceptOrdersChange: (value: boolean) => void;
  /** Store setting "Auto Print KOT" (merchant_store_settings.kot_auto_print). */
  kotAutoPrint: boolean;
  onKotAutoPrintChange: (value: boolean) => void;
  /** Tickets each order prints; at least one stays on. */
  kotTickets: { merchant: boolean; kitchen: boolean };
  onKotTicketsChange: (value: { merchant: boolean; kitchen: boolean }) => void;
  avgPreparationTimeMinutes: number;
  onAvgPreparationTimeMinutesChange: (value: number) => void;
  preparationBufferMinutes: number;
  onPreparationBufferMinutesChange: (value: number) => void;
  manualActivationLock: boolean;
  onManualActivationLockChange: (value: boolean) => void;
  thermalPrinterWidthMm: 58 | 80;
  onThermalPrinterWidthMmChange: (value: 58 | 80) => void;
  /** Printer setup page: Bluetooth / USB / Wi-Fi printers, devices, queue and reprints. */
  printingHref?: string;
  licenseBlockedForOps: boolean;
  isSaving: boolean;
  onSave: () => void;
};

const PREP_MIN = 5;
const PREP_MAX = 180;
const BUFFER_MAX = 120;

function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={`relative inline-flex shrink-0 items-center ${
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <div className="h-6 w-11 rounded-full bg-gray-200 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-emerald-600 peer-checked:after:translate-x-full peer-checked:after:border-white peer-focus:outline-none" />
    </label>
  );
}

const KOT_TICKETS = [
  { key: 'merchant', label: 'Merchant ticket', hint: 'Your usual order ticket, with customer and pickup details.' },
  {
    key: 'kitchen',
    label: 'Kitchen ticket',
    hint: 'Items, add-ons and cooking notes only. No customer details, payment or prices.',
  },
] as const;

const KIOSK_TARGET =
  '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --user-data-dir="%LOCALAPPDATA%\\GatiMitraPrint" https://partner.gatimitra.com';

/** Why the browser asks before each print, and how a shop computer can print without asking. */
function KioskPrintingHelp() {
  return (
    <details className="rounded-lg border border-gray-200 px-3 py-2">
      <summary className="cursor-pointer font-medium text-gray-800">Does a print window open for every order?</summary>
      <div className="mt-2 space-y-2">
        <p>
          Chrome shows its print window before any website prints, and a website cannot skip it. If you close that
          window without printing, print the ticket again from the order.
        </p>
        <p>To print straight away on your shop computer (Windows):</p>
        <ol className="list-decimal space-y-1 pl-4">
          <li>In Windows settings, make your receipt printer the default printer.</li>
          <li>Right-click the desktop, choose New, then Shortcut, and paste this as the location:</li>
        </ol>
        <code className="block select-all break-all rounded bg-gray-50 px-2 py-1.5 text-[11px] text-gray-800">
          {KIOSK_TARGET}
        </code>
        <p>
          Open Partner Site from that shortcut, sign in once and leave it open. Everything printed in that window goes
          to the default printer without asking.
        </p>
      </div>
    </details>
  );
}

function SettingIcon({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  return (
    <div
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${className}`}
    >
      {children}
    </div>
  );
}

function MinutesStepper({
  value,
  onChange,
  min,
  max,
  ariaLabelDecrease,
  ariaLabelIncrease,
}: {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  ariaLabelDecrease: string;
  ariaLabelIncrease: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min}
        className="flex h-10 w-10 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 text-lg font-medium text-gray-700 transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={ariaLabelDecrease}
      >
        −
      </button>
      <div className="flex min-w-[72px] flex-col items-center justify-center rounded-lg border border-gray-200 bg-white px-4 py-1.5">
        <span className="text-2xl font-bold leading-none text-gray-900">{value}</span>
        <span className="mt-0.5 text-xs text-gray-500">minutes</span>
      </div>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        disabled={value >= max}
        className="flex h-10 w-10 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 text-lg font-medium text-gray-700 transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={ariaLabelIncrease}
      >
        +
      </button>
    </div>
  );
}

function NumericSettingCard({
  icon,
  iconClassName,
  title,
  description,
  footer,
  value,
  onChange,
  min,
  max,
  decreaseLabel,
  increaseLabel,
}: {
  icon: ReactNode;
  iconClassName: string;
  title: string;
  description: string;
  footer?: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  decreaseLabel: string;
  increaseLabel: string;
}) {
  return (
    <div className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <SettingIcon className={iconClassName}>{icon}</SettingIcon>
          <div className="min-w-0">
            <p className="font-semibold text-gray-900">{title}</p>
            <p className="mt-0.5 text-sm leading-snug text-gray-500">{description}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-center sm:items-end">
          <MinutesStepper
            value={value}
            onChange={onChange}
            min={min}
            max={max}
            ariaLabelDecrease={decreaseLabel}
            ariaLabelIncrease={increaseLabel}
          />
          {footer ? (
            <p className="mt-2 text-center text-xs text-gray-500 sm:text-right">{footer}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function StoreOperationsPanel({
  autoAcceptOrders,
  onAutoAcceptOrdersChange,
  kotAutoPrint,
  onKotAutoPrintChange,
  kotTickets,
  onKotTicketsChange,
  avgPreparationTimeMinutes,
  onAvgPreparationTimeMinutesChange,
  preparationBufferMinutes,
  onPreparationBufferMinutesChange,
  manualActivationLock,
  onManualActivationLockChange,
  thermalPrinterWidthMm,
  onThermalPrinterWidthMmChange,
  printingHref,
  licenseBlockedForOps,
  isSaving,
  onSave,
}: StoreOperationsPanelProps) {
  const totalPrepOnAccept = avgPreparationTimeMinutes + preparationBufferMinutes;

  return (
    <div className="rounded-xl bg-[#F9FAFB] p-5 sm:p-6">
      <div className="mb-5 flex flex-col gap-4 sm:mb-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-lg font-bold text-gray-900 sm:text-xl">Store Operations</h3>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-gray-500">
            Control how your store handles incoming orders and manages operations when
            you&apos;re offline.
          </p>
        </div>
        <button
          type="button"
          onClick={onSave}
          disabled={isSaving}
          className="inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save size={16} strokeWidth={2.25} />
          {isSaving ? 'Saving…' : 'Save changes'}
        </button>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <SettingIcon className="bg-emerald-50 text-emerald-700">
              <Briefcase size={20} strokeWidth={2} />
            </SettingIcon>
            <div className="min-w-0">
              <p className="font-semibold text-gray-900">Auto Accept Orders</p>
              <p className="mt-0.5 text-sm leading-snug text-gray-500">
                Incoming orders are automatically accepted on behalf of your store—so you never miss a
                customer, even when you&apos;re away.
              </p>
            </div>
          </div>
          <Toggle checked={autoAcceptOrders} onChange={onAutoAcceptOrdersChange} />
        </div>

        <div className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-1 items-center gap-4">
              <SettingIcon className="bg-indigo-50 text-indigo-700">
                <Printer size={20} strokeWidth={2} />
              </SettingIcon>
              <div className="min-w-0">
                <p className="font-semibold text-gray-900">Auto Print KOT</p>
                <p className="mt-0.5 text-sm leading-snug text-gray-500">
                  When an order is accepted, print its tickets automatically on this device.
                </p>
              </div>
            </div>
            <Toggle checked={kotAutoPrint} onChange={onKotAutoPrintChange} />
          </div>
          {kotAutoPrint ? (
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-gray-500 sm:pl-[60px]">
              <p>
                Prints while Partner Site is open on this device. Each order prints once, even when the
                store is open on several devices. You can always print again from the order.
              </p>
              <KioskPrintingHelp />
            </div>
          ) : null}
          <div className="mt-4 border-t border-gray-100 pt-4 sm:pl-[60px]">
            <p className="text-sm font-medium text-gray-900">Tickets to print</p>
            <div className="mt-2 flex flex-col gap-2">
              {KOT_TICKETS.map(({ key, label, hint }) => {
                const lastOne = kotTickets[key] && !kotTickets[key === 'merchant' ? 'kitchen' : 'merchant'];
                return (
                  <label key={key} className="inline-flex cursor-pointer items-start gap-2 text-sm text-gray-800">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-gray-300 text-[#4F46E5] focus:ring-[#4F46E5]"
                      checked={kotTickets[key]}
                      disabled={licenseBlockedForOps || lastOne}
                      onChange={(e) => onKotTicketsChange({ ...kotTickets, [key]: e.target.checked })}
                    />
                    <span>
                      {label}
                      <span className="block text-xs leading-snug text-gray-500">{hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="mt-4 border-t border-gray-100 pt-4 sm:pl-[60px]">
            <p className="text-sm font-medium text-gray-900">Paper width</p>
            <p className="mt-0.5 text-xs leading-snug text-gray-500">
              Kitchen order tickets adapt to your receipt printer. 80mm is the default for most thermal printers.
            </p>
            <fieldset className="mt-2 flex flex-wrap gap-4" disabled={licenseBlockedForOps}>
              <legend className="sr-only">Thermal printer width</legend>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-gray-800">
                <input
                  type="radio"
                  name="thermal-printer-width"
                  className="h-4 w-4 border-gray-300 text-[#4F46E5] focus:ring-[#4F46E5]"
                  checked={thermalPrinterWidthMm === 58}
                  onChange={() => onThermalPrinterWidthMmChange(58)}
                />
                58mm
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-gray-800">
                <input
                  type="radio"
                  name="thermal-printer-width"
                  className="h-4 w-4 border-gray-300 text-[#4F46E5] focus:ring-[#4F46E5]"
                  checked={thermalPrinterWidthMm === 80}
                  onChange={() => onThermalPrinterWidthMmChange(80)}
                />
                80mm (default)
              </label>
            </fieldset>
            {printingHref ? (
              <a
                href={printingHref}
                className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2.5 transition-colors hover:border-indigo-200 hover:bg-indigo-50/40"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-gray-900">Printer setup</span>
                  <span className="block text-xs leading-snug text-gray-500">
                    Bluetooth, USB and Wi-Fi printers, print queue and reprints
                  </span>
                </span>
                <span className="shrink-0 text-sm font-medium text-[#4F46E5]" aria-hidden>
                  →
                </span>
              </a>
            ) : null}
          </div>
        </div>

        <NumericSettingCard
          icon={<Timer size={20} strokeWidth={2} />}
          iconClassName="bg-sky-50 text-sky-700"
          title="Default Preparation Time"
          description="Your store's default kitchen prep time for new orders."
          value={avgPreparationTimeMinutes}
          onChange={onAvgPreparationTimeMinutesChange}
          min={PREP_MIN}
          max={PREP_MAX}
          decreaseLabel="Decrease default preparation time"
          increaseLabel="Increase default preparation time"
          footer="Used when you accept orders and shown to customers as your default prep time."
        />

        <NumericSettingCard
          icon={<Clock size={20} strokeWidth={2} />}
          iconClassName="bg-violet-50 text-violet-700"
          title="Preparation Buffer"
          description="Extra time added to the default preparation time for every accepted order."
          value={preparationBufferMinutes}
          onChange={onPreparationBufferMinutesChange}
          min={0}
          max={BUFFER_MAX}
          decreaseLabel="Decrease preparation buffer"
          increaseLabel="Increase preparation buffer"
          footer={`Applies to manual and auto accepted orders. Total on accept: ${totalPrepOnAccept} min.`}
        />

        <div className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <SettingIcon className="bg-amber-50 text-amber-600">
              <Zap size={20} strokeWidth={2} />
            </SettingIcon>
            <div className="min-w-0">
              <p className="font-semibold text-gray-900">Manual Activation Lock</p>
              <p className="mt-0.5 text-sm leading-snug text-gray-500">
                {licenseBlockedForOps
                  ? 'Cannot change while store is closed due to expired licence.'
                  : "When enabled, your store won't open automatically at scheduled outlet times—you'll need to turn it on manually."}
              </p>
            </div>
          </div>
          <Toggle
            checked={manualActivationLock}
            onChange={onManualActivationLockChange}
            disabled={licenseBlockedForOps}
          />
        </div>
      </div>
    </div>
  );
}
