/** Fields that survive pino serialization for an unhandled rejection reason. */
export function rejectionFields(reason: unknown): Record<string, unknown> {
  if (reason instanceof Error) {
    const coded = reason as Error & { code?: unknown; cause?: unknown };
    return {
      err: reason,
      message: reason.message,
      stack: reason.stack,
      code: coded.code,
      cause: coded.cause instanceof Error ? coded.cause.message : coded.cause,
    };
  }
  if (reason && typeof reason === "object") {
    const obj = reason as { message?: unknown; code?: unknown; stack?: unknown };
    return {
      message: typeof obj.message === "string" ? obj.message : undefined,
      code: obj.code,
      stack: typeof obj.stack === "string" ? obj.stack : undefined,
      reason,
    };
  }
  return { reason: reason == null ? reason : String(reason) };
}
