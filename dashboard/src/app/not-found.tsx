import { RetryKnownRoute } from "@/components/RetryKnownRoute";

/** Lightweight 404 — retries a real dashboard route once if the first compile answered 404. */
export default function NotFound() {
  return <RetryKnownRoute />;
}
