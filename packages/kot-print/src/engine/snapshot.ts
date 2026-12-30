/**
 * KOT ticket snapshot, version 1.
 *
 * The backend builds one snapshot per print job, once, from the accepted order, and stores it
 * immutably (kot_print_jobs.snapshot). Both tickets of the job — MANAGER and KITCHEN — are
 * rendered from this one snapshot, so a reprint shows exactly what was accepted.
 *
 * Money lives ONLY under `money`, and customer contact / handover secrets only under
 * `contact` / `handover`. The kitchen ticket is built from `toKitchenTicketInput()`, an explicit
 * allow-list that copies operational fields one by one — never a spread of the snapshot — so a
 * field added to the snapshot later cannot reach the kitchen ticket by accident.
 */

export const KOT_SNAPSHOT_VERSION = 1 as const;

export type KotTicketKind = "MANAGER" | "KITCHEN";
export const KOT_TICKET_ORDER: readonly KotTicketKind[] = ["MANAGER", "KITCHEN"];

export type KotSnapshotItem = {
  name: string;
  quantity: number;
  /** Variant / size names (e.g. "Large"). */
  variants: string[];
  /** Add-ons with an optional count. */
  addons: Array<{ name: string; quantity: number | null }>;
  /** Cooking notes for this line. */
  notes: string[];
};

export type KotSnapshotMoneyLine = {
  /** Index into `items`. */
  itemIndex: number;
  /** Amount the merchant bill shows for this line, in paise. */
  amountPaise: number;
  /** Catalog amount before an item offer, in paise, when the bill shows a strike-through. */
  catalogPaise: number | null;
  offerLabel: string | null;
};

export type KotSnapshotV1 = {
  v: 1;
  /** When the backend built this snapshot (ISO 8601). */
  builtAt: string;
  store: {
    name: string | null;
    address: string | null;
  };
  order: {
    ordersCoreId: number;
    ordersFoodId: number | null;
    /** Public order id (GM…). */
    publicOrderId: string;
    /** Kitchen callout (last 4 digits). */
    crn: string;
    /** Store-scoped KOT number (K-0042), minted at order creation. */
    kotNumber: string | null;
    /** delivery_type, e.g. delivery / self_pickup / dine_in. */
    orderType: string | null;
    placedAt: string | null;
    acceptedAt: string | null;
    scheduledSummary: string | null;
    vegNonVeg: string | null;
    customerName: string | null;
  };
  items: KotSnapshotItem[];
  /** Order-level notes for the restaurant (cutlery preferences excluded; see `packaging`). */
  orderNotes: string[];
  /** Packaging / cutlery instruction, e.g. "Don't send cutlery". */
  packaging: string | null;
  /** Manager ticket only. */
  contact: {
    customerPhone: string | null;
  };
  /** Manager ticket only: rider handover codes. Omitted for self-pickup orders. */
  handover: {
    selfPickup: boolean;
    pickupOtp: string | null;
    pickupToken: string | null;
  };
  /** Manager ticket only. Same figures as the merchant bill. */
  money: {
    currency: "INR";
    lines: KotSnapshotMoneyLine[];
    subtotalPaise: number;
    packagingPaise: number;
    discountPaise: number;
    taxesPaise: number;
    totalPaise: number;
    paymentMethod: string | null;
    paymentStatus: string | null;
  };
};

/** What the kitchen ticket may know. No money, no customer phone, no handover codes. */
export type KitchenTicketInput = {
  store: { name: string | null };
  order: {
    publicOrderId: string;
    crn: string;
    kotNumber: string | null;
    orderType: string | null;
    placedAt: string | null;
    acceptedAt: string | null;
    scheduledSummary: string | null;
    vegNonVeg: string | null;
    customerName: string | null;
  };
  items: KotSnapshotItem[];
  orderNotes: string[];
  packaging: string | null;
};

export class KotSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KotSnapshotError";
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function str(o: Obj, k: string, path: string): string {
  const v = o[k];
  if (typeof v !== "string") throw new KotSnapshotError(`${path}.${k} must be a string`);
  return v;
}
function strOrNull(o: Obj, k: string, path: string): string | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new KotSnapshotError(`${path}.${k} must be a string or null`);
  return v;
}
function int(o: Obj, k: string, path: string, min = 0): number {
  const v = o[k];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) {
    throw new KotSnapshotError(`${path}.${k} must be an integer >= ${min}`);
  }
  return v;
}
function intOrNull(o: Obj, k: string, path: string): number | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  return int(o, k, path);
}
function strList(o: Obj, k: string, path: string): string[] {
  const v = o[k];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new KotSnapshotError(`${path}.${k} must be a list of strings`);
  }
  return [...(v as string[])];
}
function obj(o: Obj, k: string, path: string): Obj {
  const v = o[k];
  if (!isObj(v)) throw new KotSnapshotError(`${path}.${k} must be an object`);
  return v;
}

const MAX_ITEMS = 500;

/**
 * Validates untrusted JSON (from the job API) into a snapshot. Throws KotSnapshotError on any
 * mismatch; a device must not print from a snapshot it cannot read completely.
 */
export function parseKotSnapshot(input: unknown): KotSnapshotV1 {
  if (!isObj(input)) throw new KotSnapshotError("snapshot must be an object");
  if (input.v !== KOT_SNAPSHOT_VERSION) {
    throw new KotSnapshotError(`unsupported snapshot version ${String(input.v)}`);
  }
  const store = obj(input, "store", "snapshot");
  const order = obj(input, "order", "snapshot");
  const contact = obj(input, "contact", "snapshot");
  const handover = obj(input, "handover", "snapshot");
  const money = obj(input, "money", "snapshot");
  const rawItems = input.items;
  if (!Array.isArray(rawItems)) throw new KotSnapshotError("snapshot.items must be a list");
  if (rawItems.length > MAX_ITEMS) throw new KotSnapshotError(`snapshot has more than ${MAX_ITEMS} items`);

  const items: KotSnapshotItem[] = rawItems.map((raw, i) => {
    const p = `snapshot.items[${i}]`;
    if (!isObj(raw)) throw new KotSnapshotError(`${p} must be an object`);
    const addonsRaw = raw.addons;
    if (!Array.isArray(addonsRaw)) throw new KotSnapshotError(`${p}.addons must be a list`);
    return {
      name: str(raw, "name", p),
      quantity: int(raw, "quantity", p, 1),
      variants: strList(raw, "variants", p),
      addons: addonsRaw.map((a, j) => {
        if (!isObj(a)) throw new KotSnapshotError(`${p}.addons[${j}] must be an object`);
        return { name: str(a, "name", `${p}.addons[${j}]`), quantity: intOrNull(a, "quantity", `${p}.addons[${j}]`) };
      }),
      notes: strList(raw, "notes", p),
    };
  });

  const linesRaw = money.lines;
  if (!Array.isArray(linesRaw)) throw new KotSnapshotError("snapshot.money.lines must be a list");
  const lines: KotSnapshotMoneyLine[] = linesRaw.map((raw, i) => {
    const p = `snapshot.money.lines[${i}]`;
    if (!isObj(raw)) throw new KotSnapshotError(`${p} must be an object`);
    const itemIndex = int(raw, "itemIndex", p);
    if (itemIndex >= items.length) throw new KotSnapshotError(`${p}.itemIndex out of range`);
    return {
      itemIndex,
      amountPaise: int(raw, "amountPaise", p),
      catalogPaise: intOrNull(raw, "catalogPaise", p),
      offerLabel: strOrNull(raw, "offerLabel", p),
    };
  });
  if (money.currency !== "INR") throw new KotSnapshotError("snapshot.money.currency must be INR");

  const builtAt = str(input, "builtAt", "snapshot");
  return {
    v: 1,
    builtAt,
    store: { name: strOrNull(store, "name", "snapshot.store"), address: strOrNull(store, "address", "snapshot.store") },
    order: {
      ordersCoreId: int(order, "ordersCoreId", "snapshot.order", 1),
      ordersFoodId: intOrNull(order, "ordersFoodId", "snapshot.order"),
      publicOrderId: str(order, "publicOrderId", "snapshot.order"),
      crn: str(order, "crn", "snapshot.order"),
      kotNumber: strOrNull(order, "kotNumber", "snapshot.order"),
      orderType: strOrNull(order, "orderType", "snapshot.order"),
      placedAt: strOrNull(order, "placedAt", "snapshot.order"),
      acceptedAt: strOrNull(order, "acceptedAt", "snapshot.order"),
      scheduledSummary: strOrNull(order, "scheduledSummary", "snapshot.order"),
      vegNonVeg: strOrNull(order, "vegNonVeg", "snapshot.order"),
      customerName: strOrNull(order, "customerName", "snapshot.order"),
    },
    items,
    orderNotes: strList(input, "orderNotes", "snapshot"),
    packaging: strOrNull(input, "packaging", "snapshot"),
    contact: { customerPhone: strOrNull(contact, "customerPhone", "snapshot.contact") },
    handover: {
      selfPickup: handover.selfPickup === true,
      pickupOtp: strOrNull(handover, "pickupOtp", "snapshot.handover"),
      pickupToken: strOrNull(handover, "pickupToken", "snapshot.handover"),
    },
    money: {
      currency: "INR",
      lines,
      subtotalPaise: int(money, "subtotalPaise", "snapshot.money"),
      packagingPaise: int(money, "packagingPaise", "snapshot.money"),
      discountPaise: int(money, "discountPaise", "snapshot.money"),
      taxesPaise: int(money, "taxesPaise", "snapshot.money"),
      totalPaise: int(money, "totalPaise", "snapshot.money"),
      paymentMethod: strOrNull(money, "paymentMethod", "snapshot.money"),
      paymentStatus: strOrNull(money, "paymentStatus", "snapshot.money"),
    },
  };
}

/**
 * The kitchen ticket's view of a snapshot: an explicit allow-list. Do not replace with a spread.
 */
export function toKitchenTicketInput(s: KotSnapshotV1): KitchenTicketInput {
  return {
    store: { name: s.store.name },
    order: {
      publicOrderId: s.order.publicOrderId,
      crn: s.order.crn,
      kotNumber: s.order.kotNumber,
      orderType: s.order.orderType,
      placedAt: s.order.placedAt,
      acceptedAt: s.order.acceptedAt,
      scheduledSummary: s.order.scheduledSummary,
      vegNonVeg: s.order.vegNonVeg,
      customerName: s.order.customerName,
    },
    items: s.items.map((it) => ({
      name: it.name,
      quantity: it.quantity,
      variants: [...it.variants],
      addons: it.addons.map((a) => ({ name: a.name, quantity: a.quantity })),
      notes: [...it.notes],
    })),
    orderNotes: [...s.orderNotes],
    packaging: s.packaging,
  };
}
