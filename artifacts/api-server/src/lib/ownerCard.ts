// The payment card the owner gets on Telegram: the screenshot, a table with every detail, and what became of it
// (approved or not, what Gmail says and why). The card is redrawn after every change of the order.
import { pool } from "@workspace/db";
import type { Message } from "node-telegram-bot-api";
import { findBillingOrderById, isGmailAutoVerifyOn, readBillingConfig, setOrderOwnerMessage, type BillingOrderRow } from "./billing";
import { logger } from "./logger";
import { gmailLines, rs, whyUnchecked } from "./shared/payment-reason.js";
import { EMOJI, actionButton, verify } from "./shared/premium.js";
import { inTurn, post, repaint, smallCaps, type Card, type CardMessage, type Photo } from "./shared/rich.js";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const OWNER = process.env.OWNER_CHAT_ID || process.env.ADMIN_CHAT_ID || "8210676512";
const API = "https://api.telegram.org";
const MAX_IMAGE = 10_000_000; // Telegram takes photos up to 10 MB
const PROOF_APART = "The payment proof was sent as a separate message.";

type TelegramError = Error & { code?: number; retryAfter?: number; movedTo?: number };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function call(method: string, body: Record<string, unknown> | FormData, again = true): Promise<any> {
  const form = body instanceof FormData;
  const res = await fetch(`${API}/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: form ? undefined : { "Content-Type": "application/json" },
    body: form ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (data.ok) return data.result;
  const retryAfter = Number(data.parameters?.retry_after) || undefined;
  if (again && retryAfter && retryAfter <= 20) {
    await wait(retryAfter * 1000);
    return call(method, body, false);
  }
  const err: TelegramError = new Error(data.description || `Telegram ${method} failed (${res.status})`);
  err.code = data.error_code || res.status;
  err.retryAfter = retryAfter;
  err.movedTo = data.parameters?.migrate_to_chat_id;
  throw err;
}

let checked: Promise<unknown> | null = null; // once per run: which custom emoji this bot may use
const checkEmoji = () => (checked ??= verify((ids) => call("getCustomEmojiStickers", { custom_emoji_ids: ids })).catch(() => undefined));

// ─── The customer's proof ────────────────────────────────────────────────────

/** `stored` is kept with the order: "photo:<file id>" or "document:<file id>". */
export type Proof = { stored: string; chatId: number; messageId: number };

export function proofOf(msg: Message): Proof {
  const photo = msg.photo?.at(-1);
  const stored = photo ? `photo:${photo.file_id}` : msg.document ? `document:${msg.document.file_id}` : "";
  return { stored, chatId: msg.chat.id, messageId: msg.message_id };
}

const mimeOf = (b: Buffer) => {
  const head = b.subarray(0, 12).toString("latin1");
  return head.startsWith("\x89PNG") ? "image/png" : head.startsWith("\xff\xd8\xff") ? "image/jpeg" : /^RIFF....WEBP$/s.test(head) ? "image/webp" : "";
};

/** A photo is used as it is on Telegram. An image sent as a file is fetched once more, for only photos fit in a card. */
async function photoOf(stored: string): Promise<Photo> {
  const [kind, id] = [stored.slice(0, stored.indexOf(":")), stored.slice(stored.indexOf(":") + 1)];
  if (kind === "photo") return { file: id };
  if (kind !== "document") return null;
  try {
    const file = await call("getFile", { file_id: id });
    if (!file.file_path || Number(file.file_size) > MAX_IMAGE) return null;
    const res = await fetch(`${API}/file/bot${TOKEN}/${file.file_path}`, { signal: AbortSignal.timeout(20_000) });
    const image = Buffer.from(await res.arrayBuffer()), mime = res.ok ? mimeOf(image) : "";
    return mime ? { image, mime } : null;
  } catch {
    return null; // the proof goes to the owner as a message of its own
  }
}

// ─── The card ────────────────────────────────────────────────────────────────

const when = (v: Date | string) => new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const money = (n: number | string) => `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function customerOf(telegramId: string): Promise<string> {
  const res = await pool.query<{ first_name: string; username: string | null }>("SELECT first_name, username FROM bot_users WHERE telegram_id = $1", [telegramId]);
  const u = res.rows[0];
  return [String(u?.first_name || "User").slice(0, 40), u?.username && `@${u.username}`, `ID ${telegramId}`].filter(Boolean).join(" · ");
}

const buttons = (approve: string, reject: string) => (plain?: boolean) => ({
  inline_keyboard: [[
    actionButton(smallCaps("Approve"), approve, EMOJI.check, "success", plain),
    actionButton(smallCaps("Reject"), reject, EMOJI.deny, "danger", plain),
  ]],
});

async function orderCard(o: BillingOrderRow, photo: Photo): Promise<Omit<Card, "id" | "save">> {
  const source = String(o.verification_source || "");
  const auto = source.startsWith("gmail_");
  const status = o.status === "verified" || o.status === "paid" ? "approved" : o.status === "rejected" || o.status === "cancelled" ? "rejected" : "pending";
  const where = source === "telegram_owner" ? "by admin" : "on the admin panel";
  const web = o.order_type === "web_panel";
  const [icon, said, next] = status === "approved"
    ? [EMOJI.check, auto ? "Approved by itself" : `Approved ${where}`, web ? `${o.pack_label} is active` : `${o.credits} credits added`]
    : status === "rejected"
      ? [EMOJI.deny, o.status === "cancelled" ? "Cancelled by the customer" : `Rejected ${where}`, "Nothing was added"]
      : [EMOJI.time, "Not approved yet", o.gmail_state === "checking" ? "It approves by itself if the bank email matches" : "Check the screenshot, then choose below"];
  const [gmail, reason] = gmailLines({
    status, source: auto ? "gmail" : source, state: o.gmail_state, note: o.gmail_note, adminNote: status === "approved" && auto ? o.gmail_note : "",
  });
  const looking = reason === "Looking for the bank email with this UTR" && !o.submitted_utr;
  const msg: CardMessage = {
    icon: EMOJI.payment,
    title: `Temp SMS Bot · ${web ? "Web panel" : "Credits"}`,
    lead: [EMOJI.money, "New payment request"],
    rows: [
      [EMOJI.money, "Amount", money(o.payable_amount_rupees)],
      [EMOJI.cart, "Item", o.pack_label],
      [EMOJI.user, "Customer", await customerOf(o.telegram_id)],
      [EMOJI.method, "Method", o.pay_method === "usdt" ? "USDT" : "UPI"],
      [EMOJI.id, "Order", o.order_code, true],
      o.pay_method !== "usdt" && [EMOJI.id, "UTR", o.submitted_utr || o.matched_utr || "Not given", Boolean(o.submitted_utr || o.matched_utr)],
      [EMOJI.time, "Submitted", when(o.created_at)],
      [icon, "Status", said],
      [EMOJI.bank, "Gmail", gmail],
      [status === "approved" && auto ? EMOJI.check : EMOJI.warn, "Reason", looking ? "Looking for the bank email with this amount" : reason],
    ],
    text: o.owner_photo && !photo ? PROOF_APART : "",
    lost: PROOF_APART,
    foot: [icon, next],
  };
  return { chat: OWNER, msg, photo, buttons: status === "pending" ? buttons(`pay_ord_approve_${o.id}`, `pay_ord_decline_${o.id}`) : null };
}

const forward = (proof: Proof) => call("copyMessage", { chat_id: OWNER, from_chat_id: proof.chatId, message_id: proof.messageId })
  .catch((err) => logger.warn({ err: String(err?.message || err) }, "Payment proof could not be copied to the owner"));
const drop = (id: number) => call("deleteMessage", { chat_id: OWNER, message_id: id })
  .catch(() => call("editMessageReplyMarkup", { chat_id: OWNER, message_id: id, reply_markup: { inline_keyboard: [] } }))
  .catch(() => undefined);

/** Sends an order to the owner: with the customer's proof, or without one when Gmail found the money first. */
export const sendOrderCard = (orderId: string | number, proof?: Proof, method: "upi" | "usdt" = "upi") => inTurn(`order:${orderId}`, async () => {
  const before = await findBillingOrderById(orderId);
  if (!before) throw new Error("Order not found");
  if (proof) {
    const cfg = await readBillingConfig();
    const open = before.status === "pending" && new Date(before.expires_at).getTime() > Date.now();
    const looking = isGmailAutoVerifyOn(cfg) && method === "upi";
    const note = !looking ? whyUnchecked({ upi: method === "upi", connected: Boolean(cfg.gmail.user && cfg.gmail.appPasswordEnc) }) : open ? "" : "The proof came after the order time ran out";
    await pool.query(
      `UPDATE billing_orders SET owner_photo = $2, pay_method = $3,
         gmail_state = CASE WHEN status IN ('verified', 'paid') THEN gmail_state ELSE $4 END,
         gmail_note = CASE WHEN status IN ('verified', 'paid') THEN gmail_note ELSE $5 END
       WHERE id = $1`,
      [before.id, proof.stored || "none:", method, !looking ? "" : open ? "checking" : "not_found", note],
    );
  }
  const o = (await findBillingOrderById(orderId))!;
  const photo = proof ? await photoOf(o.owner_photo) : null;
  await checkEmoji();
  const sent = await post(call, await orderCard(o, photo));
  await setOrderOwnerMessage(o.id, OWNER, sent.message_id);
  if (proof && !sent.photoShown) await forward(proof);
  if (proof && before.owner_message_id) await drop(Number(before.owner_message_id)); // a second screenshot for the same order
  // decided, or looked at by Gmail, while it was being sent
  const now = await findBillingOrderById(orderId);
  if (now && (now.status !== o.status || now.gmail_note !== o.gmail_note)) await redraw(now);
});

async function redraw(o: BillingOrderRow): Promise<void> {
  const card = await orderCard(o, await photoOf(o.owner_photo));
  await repaint(call, { ...card, id: Number(o.owner_message_id), save: (id) => setOrderOwnerMessage(o.id, OWNER, id) });
}

/** Shows an order's state on its card. Gives the order back when its card is one from before the table. */
export const drawOrderCard = (orderId: string | number): Promise<BillingOrderRow | null> => inTurn(`order:${orderId}`, async () => {
  const o = await findBillingOrderById(orderId);
  if (!o?.owner_message_id) return null;
  if (!o.owner_photo) return o;
  await checkEmoji();
  await redraw(o);
  return null;
});

// ─── Credits asked for without an order (USDT, or a custom amount) ───────────

type ManualRow = { id: string; telegram_id: string; credits: number; price: number | null; pay_method: string; status: string; owner_message_id: string | null; owner_photo: string; gmail_note: string; created_at: Date };

async function manualCard(r: ManualRow, photo: Photo): Promise<Omit<Card, "id" | "save">> {
  const [icon, said, next] = r.status === "approved" ? [EMOJI.check, "Approved by admin", `${r.credits} credits added`]
    : r.status === "rejected" ? [EMOJI.deny, "Rejected by admin", "Nothing was added"]
    : [EMOJI.time, "Not approved yet", "Check the screenshot, then choose below"];
  return {
    chat: OWNER, photo,
    msg: {
      icon: EMOJI.payment,
      title: "Temp SMS Bot · Credits",
      lead: [EMOJI.money, "New payment request"],
      rows: [
        [EMOJI.money, "Amount", r.price === null ? "Custom, see the screenshot" : rs(r.price)],
        [EMOJI.cart, "Item", `${r.credits} credits`],
        [EMOJI.user, "Customer", await customerOf(r.telegram_id)],
        [EMOJI.method, "Method", r.pay_method.toUpperCase()],
        [EMOJI.time, "Submitted", when(r.created_at)],
        [icon, "Status", said],
        [EMOJI.bank, "Gmail", "Not checked"],
        [EMOJI.warn, "Reason", r.gmail_note],
      ],
      text: photo ? "" : PROOF_APART,
      lost: PROOF_APART,
      foot: [icon, next],
    },
    buttons: r.status === "pending" ? buttons(`pay_approve_${r.telegram_id}_${r.credits}`, `pay_decline_${r.telegram_id}_${r.credits}`) : null,
  };
}

export async function sendManualCard(r: { telegramId: string; credits: number; price: number | null; method: "upi" | "usdt" }, proof: Proof): Promise<void> {
  const cfg = await readBillingConfig();
  const note = r.method === "upi" && isGmailAutoVerifyOn(cfg) ? "Custom amount, so Gmail has no order to compare it with"
    : whyUnchecked({ upi: r.method === "upi", connected: Boolean(cfg.gmail.user && cfg.gmail.appPasswordEnc) });
  const res = await pool.query<ManualRow>(
    "INSERT INTO manual_credit_requests (telegram_id, credits, price, pay_method, owner_photo, gmail_note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
    [r.telegramId, r.credits, r.price, r.method, proof.stored, note],
  );
  await checkEmoji();
  const sent = await post(call, await manualCard(res.rows[0], await photoOf(proof.stored)));
  await pool.query("UPDATE manual_credit_requests SET owner_message_id = $2 WHERE id = $1", [res.rows[0].id, sent.message_id]);
  if (!sent.photoShown) await forward(proof);
}

/** Decides a request once and shows it. "old" = no such card here: it was sent before the table. */
export async function decideManual(messageId: number, approved: boolean): Promise<"done" | "already" | "old"> {
  const known = await pool.query<ManualRow>("SELECT * FROM manual_credit_requests WHERE owner_message_id = $1", [messageId]);
  if (!known.rows[0]) return "old";
  const res = await pool.query<ManualRow>(
    "UPDATE manual_credit_requests SET status = $2, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING *",
    [known.rows[0].id, approved ? "approved" : "rejected"],
  );
  const row = res.rows[0];
  if (!row) return "already";
  void inTurn(`manual:${row.id}`, async () => {
    const card = await manualCard(row, await photoOf(row.owner_photo));
    const save = (id: number) => pool.query("UPDATE manual_credit_requests SET owner_message_id = $2 WHERE id = $1", [row.id, id]);
    await repaint(call, { ...card, id: messageId, save });
  }).catch((err) => logger.warn({ err: String((err as Error)?.message || err) }, "Manual request card update failed"));
  return "done";
}
