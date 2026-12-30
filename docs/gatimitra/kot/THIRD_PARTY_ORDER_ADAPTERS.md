# Third-party order sources (POS, aggregators)

**No real Petpooja, Rebel, POS or aggregator integration exists.** This document describes the contract a
future integration must follow on the KOT side, and the mock adapters that test it. Nothing here is wired to
a route.

Code: `backend/src/modules/kot-print/external/external-order-adapter.ts` (contract and processing),
`mock-adapters.ts` (two test doubles), `external-order-adapter.test.ts` (contract tests).

## The rule that keeps printing single

A third-party source **never creates print jobs**. When it accepts a GatiMitra order, it goes through the normal
acceptance path, the same one the merchant app uses, which writes `orders_food`. The database trigger then
creates the one automatic KOT job, and the unique index on automatic jobs per order is the final guard.

So a GatiMitra acceptance plus a third-party acceptance of the same order produce **one** automatic job,
whichever comes first: the guarantee is the database uniqueness, not the order of events. Tested in the
contract tests, on PostgreSQL in `kot-print-service.pg.test.ts` (GatiMitra first, then the mock POS; the job
keeps the first acceptance's source), and for simultaneous acceptances in `kot-print-db.pg.test.ts`.

An order created outside GatiMitra and inserted already ACCEPTED also gets exactly one job (tested in
`kot-print-db.pg.test.ts`).

## Contract

```ts
interface ExternalOrderAdapter {
  readonly source: string;                                         // e.g. "mock-pos"
  verify(delivery: InboundDelivery, secret: string): boolean;     // signature over the RAW body
  parse(rawBody: string): ExternalOrderEvent | null;              // null = not an event we act on
}

type ExternalOrderEvent = {
  source: string;
  eventId: string;              // partner's unique event id: de-duplication key with `source`
  type: "ORDER_ACCEPTED" | "ORDER_CANCELLED" | "ORDER_UPDATED";
  gatimitraOrderRef: string | null;   // GatiMitra public order id, when the partner carries it
  externalOrderId: string;      // partner's own id, for audit
  occurredAt: string;
};
```

`processExternalOrderDelivery(adapter, delivery, secret, deps)`:

| Step | Outcome when it stops there |
| --- | --- |
| No secret, or `verify()` fails | `REJECTED_SIGNATURE` (nothing parsed) |
| `parse()` returns null / wrong source / no event id | `IGNORED_UNPARSEABLE` |
| `recordEventOnce(source, eventId)` says seen | `DUPLICATE_DELIVERY` |
| Not `ORDER_ACCEPTED` | `IGNORED_EVENT_TYPE` |
| No GatiMitra order ref, or unknown order | `IGNORED_NOT_GATIMITRA_ORDER` |
| Otherwise | `ACCEPTANCE_FORWARDED` with `ACCEPTED`, `ALREADY_ACCEPTED` or `NOT_ACCEPTABLE` from the normal acceptance path |

## Requirements for a real integration

- **Signature:** HMAC (or the partner's scheme) over the raw request body, compared in constant time; reject
  before parsing. Where the partner sends a timestamp, enforce a tolerance window against replay.
- **Secrets:** per-partner secret in server configuration only; never in an app or browser bundle; rotatable.
- **De-duplication:** `recordEventOnce` must be durable and atomic: a unique key on (source, event id) with
  `INSERT … ON CONFLICT DO NOTHING`, not a cache or a Redis lock alone.
- **Atomic with the acceptance:** the contract records the event before forwarding the acceptance. A real
  implementation must record the event and accept the order in **one transaction**, or record a processing
  state that lets a failed attempt be retried. Otherwise a failed acceptance followed by a redelivery would be
  dropped as a duplicate.
- **Store isolation:** resolve the order and check it belongs to the store the partner credential is bound to.
- **Acceptance only through the normal path:** no direct `orders_food` status writes, no print calls.
- **Cancellations:** a partner cancellation should go through the normal cancellation path; the sweep then
  cancels the unsent automatic job. A job already sent to the printer stays in history.
- **No partner data on tickets** unless it is added to the snapshot through a reviewed change (the kitchen
  allow-list must be updated explicitly).

## Mock adapters (tests only)

| Adapter | Signature | Events |
| --- | --- | --- |
| `mockPosAdapter` (`mock-pos`) | header `x-mock-pos-signature` = hex HMAC-SHA256 of the body | `order.accepted`, `order.cancelled`, `order.updated`; fields `event_id`, `pos_order_id`, `gm_order_id` |
| `mockAggregatorAdapter` (`mock-aggregator`) | `x-mock-agg-timestamp` + `x-mock-agg-signature` = base64 HMAC-SHA256 of `"<ts>.<body>"`, 5-minute tolerance | `ACCEPT`, `CANCEL`, `UPDATE`; `data.order.ref`, `data.order.partner_ref` |

Both run through the same shared contract suite: valid acceptance forwarded, bad / missing / wrong-secret
signatures rejected before parsing, redelivery processed once, GatiMitra + partner acceptance = one acceptance,
non-GatiMitra orders and other event types ignored, unparseable bodies ignored, and (aggregator) deliveries
outside the timestamp window rejected.

Adding a real partner means: write its adapter, run it through the same contract suite, implement the deps
against the database as above, and get the partner's real payload samples and signature documentation. Real
partner credentials and live testing need the owner's approval.
