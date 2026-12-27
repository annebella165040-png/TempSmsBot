// Types of payment-reason.js, which is the same file in every project that takes payments.
export type Why = { sure: boolean; text: string };
export const rs: (n: number | string) => string;
export const at: (date: string | Date | null) => string;
export const sameUtr: (email: { utr?: string }, reference: string) => boolean;
export const paidNote: (got: number, asked: number, added?: number) => string;
export function whyNotMatched(
  payment: { amount: number; reference: string; createdMs: number },
  emails: Array<{ messageKey: string; amountRupees: number; utr?: string; date?: string | null; tokens?: string[] }>,
  opts: { used?: Map<string, string>; windowMs: number },
): Why | null;
export const whyUnread: (error: unknown) => Why;
export const whyUnchecked: (payment: { upi: boolean; connected: boolean }) => string;
export function newReason(now: { state: string; note: string; ageMs: number }, why: Why | null, waitMs: number): boolean;
export function gmailLines(payment: { status: string; source: string; state: string; note: string; adminNote?: string }): [gmail: string, reason: string];
