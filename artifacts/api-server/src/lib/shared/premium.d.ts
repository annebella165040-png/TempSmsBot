// Types of premium.js, which is the same file in every project that posts payment cards.
import type { Emoji } from "./rich.js";
export const EMOJI: Record<"payment" | "money" | "user" | "id" | "method" | "time" | "check" | "deny" | "bank" | "warn" | "bell" | "cart" | "chart", Emoji>;
export function actionButton(label: string, callbackData: string, icon: Emoji, style: "success" | "danger" | "primary", plain?: boolean): Record<string, unknown>;
export function verify(read: (ids: string[]) => Promise<unknown>): Promise<void>;
