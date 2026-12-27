// Which bank email paid for which order, and why an order is still open.
// The amount and the UTR must both fit. A customer who gave no UTR is found by the order code, or by the exact amount
// when only one open order asks for it. Where the UTR fits and the bank got more than asked, the UTR decides; with
// less money the owner decides, because a plan has a fixed price.
import type { BillingOrderRow, ParsedCreditEmail } from "./billing";
import { at, rs, sameUtr, whyNotMatched } from "./shared/payment-reason.js";

export type OrderHit = { email: ParsedCreditEmail; order: BillingOrderRow; by: "order_code" | "utr" | "exact_amount"; note: string };

const DAY_MS = 86400_000;
const time = (v: Date | string | null) => (v ? new Date(v).getTime() : NaN);
const utrOf = (o: BillingOrderRow) => String(o.submitted_utr || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const price = (o: BillingOrderRow) => Number(o.payable_amount_rupees);
const fits = (e: ParsedCreditEmail, o: BillingOrderRow) => Math.abs(e.amountRupees - price(o)) < 0.005;
/** The money came between two minutes before the order was made and five minutes after its time ran out. */
const inTime = (e: ParsedCreditEmail, o: BillingOrderRow) => {
  const came = e.date ? time(e.date) : Date.now();
  return !(Number.isFinite(came) && (time(o.expires_at) + 300_000 < came || came < time(o.created_at) - 120_000));
};
/** The customer gave a UTR and the bank email names another one: that is somebody else's payment. */
const otherUtr = (e: ParsedCreditEmail, o: BillingOrderRow) => /^\d{12}$/.test(utrOf(o)) && Boolean(e.utr) && e.utr !== utrOf(o);

export function matchEmailsToOrders(emails: ParsedCreditEmail[], orders: BillingOrderRow[], seen: Set<string>): OrderHit[] {
  const open = orders.filter((o) => o.status === "pending");
  const done = new Set(seen);
  const hits: OrderHit[] = [];
  const take = (email: ParsedCreditEmail, order: BillingOrderRow, by: OrderHit["by"], note: string) => {
    hits.push({ email, order, by, note });
    done.add(email.messageKey);
    open.splice(open.indexOf(order), 1);
  };
  for (const email of emails) {
    if (done.has(email.messageKey)) continue;
    const near = open.filter((o) => inTime(email, o) && fits(email, o));
    const byCode = email.orderCode ? near.find((o) => o.order_code.toUpperCase() === email.orderCode) : undefined;
    const byUtr = email.utr ? near.find((o) => utrOf(o) === email.utr) : undefined;
    const alone = near.filter((o) => !otherUtr(email, o));
    if (byCode) take(email, byCode, "order_code", "Bank email has the same order code and amount");
    else if (byUtr) take(email, byUtr, "utr", "Bank email has the same UTR and amount");
    else if (alone.length === 1) take(email, alone[0], "exact_amount", `Bank email has the same amount, ${rs(email.amountRupees)}`);
  }
  for (const email of emails) {
    if (done.has(email.messageKey)) continue;
    const more = open.find((o) => sameUtr(email, o.submitted_utr) && inTime(email, o) && email.amountRupees > price(o));
    if (more) take(email, more, "utr", `UTR matched. The bank got ${rs(email.amountRupees)}, more than the ${rs(price(more))} asked`);
  }
  return hits;
}

/** Why no bank email confirmed an open order. `used` maps the emails that already paid for something to that order. */
export function why(o: BillingOrderRow, emails: ParsedCreditEmail[], used: Map<string, string>, open: BillingOrderRow[]): { sure: boolean; text: string } | null {
  const amount = price(o), utr = utrOf(o);
  if (utr) {
    const said = whyNotMatched({ amount, reference: utr, createdMs: time(o.created_at) }, emails, { used, windowMs: DAY_MS });
    if (said) return said;
    const email = emails.find((e) => e.utr === utr && fits(e, o));
    return email && !inTime(email, o) ? { sure: true, text: `UTR and amount are right, but the money came on ${at(email.date)}, outside the order time` } : null;
  }
  const code = emails.find((e) => e.orderCode === o.order_code.toUpperCase() && !used.has(e.messageKey) && !fits(e, o));
  if (code) return { sure: true, text: `Order code found, but the bank email says ${rs(code.amountRupees)}, not ${rs(amount)}` };
  const same = emails.filter((e) => fits(e, o));
  const free = same.filter((e) => !used.has(e.messageKey));
  if (free.some((e) => inTime(e, o))) {
    return open.filter((x) => price(x) === amount).length > 1 ? { sure: true, text: `${rs(amount)} came, but more than one open order asks for this amount` } : null;
  }
  if (free[0]) return { sure: false, text: `${rs(amount)} came on ${at(free[0].date)}, outside the order time` };
  if (same[0]) return { sure: false, text: `${rs(amount)} came, but it already paid for order ${used.get(same[0].messageKey)}` };
  return { sure: false, text: "No bank email with this amount, and the customer gave no UTR" };
}
