import { z } from "zod";

export const PushDeviceTypeSchema = z.enum(["ios", "android", "web", "unknown"]);
export type PushDeviceType = z.infer<typeof PushDeviceTypeSchema>;

export const NativePushTokenTypeSchema = z.enum(["fcm", "apns"]);
export type NativePushTokenType = z.infer<typeof NativePushTokenTypeSchema>;

export const PushRegisterBodySchema = z
  .object({
    expo_push_token: z.string().min(10).optional().nullable(),
    device_type: PushDeviceTypeSchema,
    native_push_token: z.string().min(8).optional().nullable(),
    native_token_type: NativePushTokenTypeSchema.optional().nullable(),
    /**
     * Merchant store context for `merchant_store_<id>` topic reconciliation. Installed Partner apps
     * send it as text ("1026"): the store list answered bigint ids as strings. Refusing that left
     * the device without a refreshed push token, so digits are accepted and turned into a number.
     */
    store_id: z.coerce.number().int().positive().optional().nullable(),
    device_model: z.string().max(120).optional().nullable(),
    device_brand: z.string().max(60).optional().nullable(),
    /**
     * Informational only. Some Android OEM builds report a full build fingerprint here
     * (expo-device osName = Build.VERSION.BASE_OS), well over 30 characters. A long value must
     * never cost the device its push registration; the route trims it before storing.
     */
    os_name: z.string().max(256).optional().nullable(),
    os_version: z.string().max(40).optional().nullable(),
    app_version: z.string().max(20).optional().nullable(),
    locale: z.string().max(20).optional().nullable(),
    timezone: z.string().max(60).optional().nullable(),
    /**
     * Previous token from this installation. The server deletes only this
     * value after the new token is stored, so another device is left alone.
     */
    previous_expo_push_token: z.string().min(10).optional().nullable(),
    previous_native_push_token: z.string().min(8).optional().nullable(),
  })
  .refine(
    (b) =>
      (typeof b.expo_push_token === "string" && b.expo_push_token.trim().length >= 10) ||
      (typeof b.native_push_token === "string" && b.native_push_token.trim().length >= 8),
    { message: "expo_push_token or native_push_token required" },
  );
export type PushRegisterBody = z.infer<typeof PushRegisterBodySchema>;

/** Longest os_name kept on a push token row (the column is text; this keeps rows tidy). */
export const PUSH_OS_NAME_MAX = 60;

/** Trim a device-reported os_name for storage; blank becomes null. */
export function normalizePushOsName(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, PUSH_OS_NAME_MAX).trim();
  return trimmed || null;
}

export const PushUnregisterBodySchema = z.object({
  expo_push_token: z.string().min(10).optional().nullable(),
  native_push_token: z.string().min(8).optional().nullable(),
});
export type PushUnregisterBody = z.infer<typeof PushUnregisterBodySchema>;

export function rolePushTopic(role: "customer" | "rider" | "merchant"): string {
  return `app_${role}`;
}

export function merchantStorePushTopic(storeId: number): string {
  return `merchant_store_${storeId}`;
}

export function isExpoPushTokenString(token: string): boolean {
  return token.startsWith("ExponentPushToken[") || token.startsWith("ExpoPushToken[");
}
