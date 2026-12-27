// Types of one-payment.js, which is the same file in every project that takes payments.
export type BankPayment = { email?: string; utrs?: Array<string | null | undefined> };
export function takeAmount(ask: { site: string; owner?: string | number; base: number; busy?: Iterable<number | string>; minutes?: number }): number;
export function keepAmount(sent: { site: string; amount: number | string }): void;
export const paidFor: (payment: BankPayment) => string;
export function claimPayment(by: string, payment: BankPayment): string;
