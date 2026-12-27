/**
 * The inbox shows a push-only notification unless an in_app row (alias `i`) with the same title
 * and body was queued within 30 seconds of it (alias `d`), so `channel = all` sends do not show
 * twice. This was written `abs(extract(epoch from (i.queued_at - d.queued_at))) < 30`, which no
 * index can bound: production (W14-01, 2026-12-25) read 41,095 buffers for one unread count. The
 * same window as a range lets the (recipient_user_id, queued_at) index bound it: 1,363 buffers,
 * 33 ms -> 2 ms. Equivalent for every value (strict on both sides; NULL never matches either way):
 * `inbox-twin-window.pg.test.ts` checks the boundaries against the old predicate.
 */
export const INBOX_TWIN_WINDOW_SECONDS = 30;

export function inboxTwinWindow<R>(sql: (strings: TemplateStringsArray) => R): R {
  return sql`i.queued_at > d.queued_at - interval '30 seconds' AND i.queued_at < d.queued_at + interval '30 seconds'`;
}
