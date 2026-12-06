import type { OrderDetail } from "@/services/order.service";

export type OrderDeliveryDetailsView = {
  contactTitle: string | null;
  contactSubtitle: string | null;
  addressTitle: string | null;
  addressLine: string | null;
  instructionItems: string[];
  bannerText?: string | null;
  addressIcon?: "location" | "store";
  addressAction?: "edit" | "directions";
};

export function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 2)}XXXX`;
  return `${digits.slice(0, 6)}XXXX`;
}

/** Full mobile for the person receiving the order. No XXXX mask. */
function displayPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return phone.trim();
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

function contactTitleFromOrder(order: OrderDetail): string | null {
  const contactName = order.deliveryContactName?.trim() || null;
  const contactPhone = order.deliveryContactPhone?.trim() || null;
  const phone = contactPhone ? displayPhone(contactPhone) : null;
  if (contactName && phone) return `${contactName}, ${phone}`;
  return contactName ?? phone;
}

export function buildOrderDeliveryDetailsView(order: OrderDetail): OrderDeliveryDetailsView {
  const contactTitle = contactTitleFromOrder(order);
  const addressLabel = order.deliveryAddressLabel?.trim() || null;
  const addressLine = order.deliveryAddress?.trim() || null;
  const addressTitle = addressLabel ? `Delivery at ${addressLabel}` : null;

  const instructionItems = (order.deliveryInstructionsList ?? [])
    .map((item) => String(item ?? "").trim())
    .filter(Boolean);

  return {
    contactTitle,
    contactSubtitle: contactTitle ? "Delivery partner may call this number" : null,
    addressTitle,
    addressLine,
    instructionItems,
  };
}

export function buildOrderSelfPickupDetailsView(order: OrderDetail): OrderDeliveryDetailsView {
  const contactTitle = contactTitleFromOrder(order);
  const restaurantName = order.merchantPublicName ?? order.merchantName ?? "Restaurant";
  const addressLine = order.merchantAddress?.trim() || order.deliveryAddress?.trim() || null;

  return {
    contactTitle,
    contactSubtitle: contactTitle ? "Restaurant may call this number" : null,
    addressTitle: `Self-Pick-Up at ${restaurantName}`,
    addressLine,
    instructionItems: [],
    bannerText: "All your Self-Pick-Up details in one place 👇",
    addressIcon: "store",
    addressAction: "directions",
  };
}
