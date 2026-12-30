# KOT format specification

Every print job carries one immutable **snapshot** (version 1). Both tickets of the job are rendered from it,
on the device, at print time. A reprint reuses the original snapshot, so it shows exactly what was accepted.

## Snapshot v1

Built once by the backend (`kot-print.snapshot.ts`) when the job is first routed, validated by the device
(`parseKotSnapshot`) before anything is printed. The database refuses any change to it once written.

| Field | Content | Manager | Kitchen |
| --- | --- | --- | --- |
| `store.name`, `store.address` | Outlet name / address | name + address | name only |
| `order.publicOrderId`, `crn`, `kotNumber` | Order id, kitchen callout, store KOT number | yes | yes |
| `order.ordersCoreId` | Internal reference | yes | no |
| `order.orderType`, `scheduledSummary`, `vegNonVeg` | Delivery / pickup / dine-in, schedule, veg mix | yes | yes |
| `order.placedAt`, `acceptedAt` | Times (printed in IST) | yes | yes |
| `order.customerName` | Customer name | yes | yes (owner decision D2) |
| `items[]` | Name, quantity, variants, add-ons, cooking notes | yes | yes |
| `orderNotes[]`, `packaging` | Restaurant notes, cutlery instruction | yes | yes |
| `contact.customerPhone` | Customer phone | yes | **never** |
| `handover.pickupOtp`, `pickupToken` | Rider pickup OTP and QR (empty for self-pickup) | yes | **never** |
| `money.*` | Line amounts, offers, subtotal, packaging, discount, taxes, total (integer paise), payment method / status | yes | **never** |

Money follows the merchant bill rules (the same helper the merchant bill uses), so the Manager KOT shows the
same figures as the bill.

## How the kitchen ticket is kept free of money

1. The kitchen template takes a `KitchenTicketInput`, a type with no money, phone or handover fields.
2. That input is built by `toKitchenTicketInput()`, an explicit allow-list that copies operational fields one
   by one, never a spread of the snapshot. A field added to the snapshot later cannot reach the kitchen ticket
   by accident.
3. The kitchen modules do not import the money formatter.
4. Tests check the kitchen output (text, HTML, ESC/POS bytes, 58 mm and 80 mm) for currency signs, `Rs`,
   `INR`, totals, discounts, taxes, payment words, decimal amounts, phone numbers and pickup codes. They also
   check that changing any money, contact or handover value leaves the kitchen ticket byte-identical.

## Layout

Both tickets keep the existing KOT layout (header "GatiMitra / KITCHEN ORDER TICKET", KOT number box, order
details, items with details, notes, counts, footer). They differ only in the copy label and the content above.

**Manager KOT** — "MANAGER COPY": store name and address, order details, payment, customer name and phone,
items each with its amount (and "offer (was …)" when the bill shows a strike-through), notes, counts, then
Item total / Packaging / Discount / Taxes / **TOTAL**, then the pickup OTP and QR (delivery orders only).

**Kitchen KOT** — "KITCHEN COPY": store name, order details (no payment), customer name, items with
variants, add-ons and cooking notes, notes, counts. No amounts of any kind.

**Reprint** — every ticket of a MANUAL_REPRINT job carries a REPRINT marker in the header.

Golden files show the exact text output: `packages/kot-print/src/engine/fixtures/bundle-32col.golden.txt`
(58 mm) and `bundle-48col.golden.txt` (80 mm), built from the synthetic fixture `snapshot-v1.sample.json`.

## Sequence on paper

```
ESC @                       (once)
MANAGER KOT
feed + tear line (- - - -) + feed
KITCHEN KOT
feed + cut                  (cut only if the printer reports a cutter; otherwise extra feed)
```

A cut between the tickets is optional per printer (`cutBetweenTickets`). Each ticket is written and reported
separately, so a failure after the Manager KOT is recorded as PARTIALLY_PRINTED with MANAGER done, and a later
retry sends only the Kitchen KOT.

Either ticket can be switched off per store (at least one stays on). The job then has one ticket.

## Paper widths

| Paper | Columns (Font A) | Dots | Default cut |
| --- | --- | --- | --- |
| 58 mm | 32 | 384 | none |
| 80 mm | 48 | 576 | partial |

- Long names, notes and addresses wrap at word boundaries; no line exceeds the column count (tested for both
  widths).
- Key/value rows align values after the label; left/right rows (item / amount) right-align the amount.
- Large orders: tested with 200 items on both tickets. The snapshot allows up to 500 items.

## Text encoding and languages

- Snapshot, HTML (system dialog / browser) and text preview keep Unicode text as-is (Bengali, Hindi, English
  tested).
- ESC/POS text mode prints printable ASCII only; other characters are replaced with `?` and listed as
  `unencodable` in the job's warnings, unless the platform supplies a text rasterizer (then such lines print
  as images). See [PRINTER_COMPATIBILITY.md](PRINTER_COMPATIBILITY.md#text-and-languages).

## QR

The pickup QR (Manager KOT, delivery orders) prints as a raster image by default, as native `GS ( k` only when
the printer reports native QR support, and as a text fallback when neither is available. Raster QR is sized to
fit the head width for 58 mm and 80 mm.
