/**
 * App-wide QueryClient singleton.
 *
 * Lives outside the React tree so non-React code (auth logout, customer-scope
 * teardown) can drop every cached customer-specific response without needing a
 * hook. `app/_layout.tsx` feeds this same instance to QueryClientProvider.
 */

import { QueryClient } from "@tanstack/react-query";
import { isNetworkError } from "@/utils/networkError";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
      gcTime: 30 * 60 * 1000,
      refetchOnWindowFocus: false,
      /**
       * Network errors and 503s are already retried (with backoff) by the axios
       * interceptor in services/api.ts. Retrying them again here multiplied the
       * two budgets together — up to 16 requests for a single logical fetch on a
       * flaky connection, while the tracking pollers kept queueing more. This
       * layer now only retries what the transport deliberately does not: a
       * single attempt for non-network failures, which covers a transient 500 or
       * a query function that itself threw.
       */
      retry: (failureCount, error) => {
        if (failureCount >= 1) return false;
        const status = (error as { status?: number })?.status;
        if (status === 503 || isNetworkError(error)) return false;
        return true;
      },
      retryDelay: () => 1_500,
      throwOnError: false,
      /**
       * D-6: onlineManager now follows NetInfo (lib/reactQueryOnline.ts) so stale screens
       * refetch on reconnect. "always" keeps everything else as it was: an offline fetch
       * still runs and fails into the screen's error state instead of pausing on "loading".
       */
      networkMode: "always",
    },
    mutations: {
      /**
       * Never auto-retry a write. A request that timed out or dropped may already have
       * succeeded on the server, so a blind retry can place a second order, pay twice,
       * send a chat message / ticket / email twice. Writes that are safe to repeat
       * retry themselves with an idempotency key (createPendingOrderWithRetry,
       * finalizeOrderWithRetry); everything else surfaces the error so the user decides.
       */
      retry: false,
      throwOnError: false,
      /** D-6: a write (payment, order, chat) is never held waiting for the network. */
      networkMode: "always",
    },
  },
});
