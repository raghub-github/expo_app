/** Lets the online toggle reopen the under-review sheet from any tab. */
const listeners = new Set<() => void>();

export function openStoreReviewSheet(): void {
  for (const listener of listeners) listener();
}

export function subscribeOpenStoreReviewSheet(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
