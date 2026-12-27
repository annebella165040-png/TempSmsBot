import { why as whyOrderOpen, matchEmailsToOrders } from "./orderMatch";
import { newReason, whyUnread } from "./shared/payment-reason.js";
import { claimPayment, paidFor, takeAmount } from "./shared/one-payment.js";
import crypto from "crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import QRCode from "qrcode";
import { eq } from "drizzle-orm";
import { db, pool, botUsersTable } from "@workspace/db";
import { createMiniAppLicense } from "./miniAppLicense";
import { logger } from "./logger";

// ─── Constants & Plans ───────────────────────────────────────────────────────

const SITE = "Temp SMS Bot"; // the name of this bot in the list all sites share
export const COST_PER_OTP_CREDIT = 1;
export const PERMANENT_EXPIRY_ISO = "2099-12-31T23:59:59.000Z";
export const PERMANENT_THRESHOLD_MS = Date.UTC(2090, 0, 1);

export type WebPanelPlan = {
  id: string;
  label: string;
  subtitle: string;
  rupees: number;
  durationDays: number; // -1 = permanent / lifetime
  permanent: boolean;
  badge: string;
};

export const WEB_PANEL_PLANS: WebPanelPlan[] = [
  { id: "wp_daily", label: "Daily Access", subtitle: "24 Hours Full Access", rupees: 199, durationDays: 1, permanent: false, badge: "1 DAY" },
  { id: "wp_weekly", label: "Weekly Access", subtitle: "7 Days Full Access", rupees: 999, durationDays: 7, permanent: false, badge: "7 DAYS" },
  { id: "wp_monthly", label: "Monthly Access", subtitle: "30 Days Full Access", rupees: 2999, durationDays: 30, permanent: false, badge: "POPULAR" },
  { id: "wp_permanent", label: "Permanent Access", subtitle: "Lifetime Unlimited Pass", rupees: 9999, durationDays: -1, permanent: true, badge: "LIFETIME" },
];

export type CreditPack = {
  id: string;
  label: string;
  rupees: number;
  credits: number;
  bonus: number;
  badge: string;
};

export const DEFAULT_CREDIT_PACKS: CreditPack[] = [
  { id: "pack_100", label: "Starter Pack", rupees: 100, credits: 120, bonus: 20, badge: "+20% BONUS" },
  { id: "pack_200", label: "Value Pack", rupees: 200, credits: 230, bonus: 30, badge: "+15% BONUS" },
  { id: "pack_1000", label: "Bulk Pro Pack", rupees: 1000, credits: 1200, bonus: 200, badge: "+20% BONUS" },
];

export function isPermanentExpiry(value: Date | string | null | undefined): boolean {
  if (!value) return false;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) && ms >= PERMANENT_THRESHOLD_MS;
}

export function getPublicAppBaseUrl(): string {
  const configured = (process.env.PUBLIC_APP_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const railway = (process.env.RAILWAY_PUBLIC_DOMAIN || "").trim();
  if (railway) return `https://${railway.replace(/\/+$/, "")}`;
  return "https://bot.151.247.13.186.sslip.io";
}

// ─── Telegram Notification Hook (injected by bot.ts to avoid circular import) ─

export type OrderNotifyEvent = {
  telegramId: string;
  orderType: "credits" | "web_panel";
  orderCode: string;
  packLabel: string;
  amountRupees: number;
  credits?: number;
  newBalance?: number;
  expiresAt?: Date;
  permanent?: boolean;
  license?: string;
  webUrl?: string;
  source: string;
  orderId?: string;
  matchedUtr?: string;
  ownerChatId?: string;
  ownerMessageId?: number;
};

let telegramNotifyHandler: ((event: OrderNotifyEvent) => Promise<void>) | null = null;

export function setTelegramNotifyHandler(fn: (event: OrderNotifyEvent) => Promise<void>): void {
  telegramNotifyHandler = fn;
}

// Remembers the owner's Telegram proof card for an order, so its buttons can turn into the final status.
export async function setOrderOwnerMessage(orderId: string | number, chatId: string | number, messageId: number): Promise<void> {
  await ensureBillingAndApiSchema();
  await pool.query(
    "UPDATE billing_orders SET owner_chat_id = $2, owner_message_id = $3, updated_at = now() WHERE id = $1",
    [Number(orderId), String(chatId), Number(messageId)],
  );
}

// The bot draws the owner's card of an order again whenever something about the order changed.
let ownerCardHandler: ((orderId: string) => Promise<unknown>) | null = null;

export function setOwnerCardHandler(fn: (orderId: string) => Promise<unknown>): void {
  ownerCardHandler = fn;
}

export function refreshOwnerCard(orderId: string | number): void {
  if (ownerCardHandler) void ownerCardHandler(String(orderId)).catch((err) => logger.warn({ err, orderId }, "Owner card update failed"));
}

// ─── Schema Bootstrap ────────────────────────────────────────────────────────

let schemaReady = false;
let schemaPromise: Promise<void> | null = null;

export async function ensureBillingAndApiSchema(): Promise<void> {
  if (schemaReady) return;
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key text PRIMARY KEY,
        value text NOT NULL DEFAULT '',
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS billing_orders (
        id bigserial PRIMARY KEY,
        order_code text NOT NULL UNIQUE,
        telegram_id text NOT NULL,
        user_id integer,
        order_type text NOT NULL DEFAULT 'credits',
        pack_id text NOT NULL DEFAULT 'custom',
        pack_label text NOT NULL DEFAULT 'Custom Credits',
        base_rupees integer NOT NULL CHECK (base_rupees > 0),
        payable_amount_rupees numeric(12,2) NOT NULL CHECK (payable_amount_rupees > 0),
        credits integer NOT NULL DEFAULT 0,
        bonus_credits integer NOT NULL DEFAULT 0,
        duration_days integer NOT NULL DEFAULT 0,
        upi_id text NOT NULL DEFAULT '',
        upi_uri text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'pending',
        submitted_utr text NOT NULL DEFAULT '',
        matched_utr text NOT NULL DEFAULT '',
        matched_email_id text NOT NULL DEFAULT '',
        verification_source text NOT NULL DEFAULT '',
        expires_at timestamptz NOT NULL,
        paid_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS owner_chat_id text NOT NULL DEFAULT ''");
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS owner_message_id bigint");
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS owner_photo text NOT NULL DEFAULT ''");
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS pay_method text NOT NULL DEFAULT 'upi'");
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS gmail_state text NOT NULL DEFAULT ''");
    await pool.query("ALTER TABLE billing_orders ADD COLUMN IF NOT EXISTS gmail_note text NOT NULL DEFAULT ''");
    await pool.query(`
      CREATE TABLE IF NOT EXISTS manual_credit_requests (
        id bigserial PRIMARY KEY,
        telegram_id text NOT NULL,
        credits integer NOT NULL,
        price integer,
        pay_method text NOT NULL DEFAULT 'upi',
        status text NOT NULL DEFAULT 'pending',
        owner_message_id bigint,
        owner_photo text NOT NULL DEFAULT '',
        gmail_note text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query("ALTER TABLE manual_credit_requests ALTER COLUMN price TYPE numeric(12,2)"); // UPI prices have paise
    await pool.query(`
      CREATE TABLE IF NOT EXISTS credit_transactions (
        id bigserial PRIMARY KEY,
        telegram_id text NOT NULL,
        user_id integer,
        delta integer NOT NULL,
        balance_after integer NOT NULL,
        tx_type text NOT NULL,
        reference_id text NOT NULL DEFAULT '',
        note text NOT NULL DEFAULT '',
        created_by text NOT NULL DEFAULT 'system',
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS processed_payment_emails (
        id bigserial PRIMARY KEY,
        message_key text NOT NULL UNIQUE,
        utr text NOT NULL DEFAULT '',
        amount_rupees numeric(12,2) NOT NULL,
        sender text NOT NULL DEFAULT '',
        subject text NOT NULL DEFAULT '',
        order_id bigint REFERENCES billing_orders(id) ON DELETE SET NULL,
        processed_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_keys (
        id bigserial PRIMARY KEY,
        name text NOT NULL,
        key_hash text NOT NULL UNIQUE,
        key_prefix text NOT NULL,
        number_limit integer NOT NULL DEFAULT 1000 CHECK (number_limit BETWEEN 1 AND 1000000),
        used_count integer NOT NULL DEFAULT 0,
        request_limit integer NOT NULL DEFAULT 10000 CHECK (request_limit BETWEEN 1 AND 10000000),
        request_count integer NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        owner_telegram_id text NOT NULL DEFAULT '8210676512',
        owner_user_id integer,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_number_access (
        id bigserial PRIMARY KEY,
        api_key_id bigint NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        access_token text NOT NULL UNIQUE,
        panel_id integer NOT NULL,
        device_id text NOT NULL,
        phone_number text,
        carrier text NOT NULL DEFAULT 'all',
        status text NOT NULL DEFAULT 'active',
        baseline_sms_keys text NOT NULL DEFAULT '[]',
        otp_received boolean NOT NULL DEFAULT false,
        otp_code text NOT NULL DEFAULT '',
        otp_text text NOT NULL DEFAULT '',
        otp_received_at timestamptz,
        billed boolean NOT NULL DEFAULT false,
        billed_credits integer NOT NULL DEFAULT 0,
        billed_at timestamptz,
        claimed_at timestamptz NOT NULL DEFAULT now(),
        cancelled_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query("CREATE INDEX IF NOT EXISTS billing_orders_tg_idx ON billing_orders (telegram_id, created_at DESC)");
    await pool.query("CREATE INDEX IF NOT EXISTS billing_orders_status_idx ON billing_orders (status, expires_at)");
    await pool.query("CREATE INDEX IF NOT EXISTS credit_tx_tg_idx ON credit_transactions (telegram_id, created_at DESC)");
    await pool.query("CREATE INDEX IF NOT EXISTS api_keys_owner_idx ON api_keys (owner_telegram_id, created_at DESC)");
    await pool.query("CREATE INDEX IF NOT EXISTS api_access_key_idx ON api_number_access (api_key_id, created_at DESC)");
    schemaReady = true;
  })().finally(() => {
    schemaPromise = null;
  });
  return schemaPromise;
}

// ─── Settings & Encryption (AES-256-GCM) ─────────────────────────────────────

function deriveKey(): Buffer {
  const base = String(process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || "annebella-gmail-key");
  return crypto.createHash("sha256").update(base).digest();
}

export function encryptGmailSecret(plainText: string): string {
  const raw = String(plainText || "");
  if (!raw) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(), iv);
  const encrypted = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptGmailSecret(payload: string): string {
  const raw = String(payload || "");
  if (!raw) return "";
  const parts = raw.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") return "";
  try {
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const encrypted = Buffer.from(parts[3], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

export type BillingConfig = {
  upiId: string;
  payeeName: string;
  supportTelegram: string;
  staticQrDataUrl: string;
  useUniquePaise: boolean;
  orderExpiryMinutes: number;
  minCustomRupees: number;
  packs: CreditPack[];
  plans: WebPanelPlan[];
  gmail: {
    enabled: boolean;
    user: string;
    appPasswordEnc: string;
    senderFilter: string;
    pollSeconds: number;
  };
};

export async function writeBillingSetting(key: string, value: string): Promise<void> {
  await ensureBillingAndApiSchema();
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
  if (key === "billing.upiId") {
    await pool.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('payment.upiId', $1, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [value],
    );
  }
}

export function normalizeCreditPacks(input: unknown): CreditPack[] {
  let list: unknown = input;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return DEFAULT_CREDIT_PACKS.map((p) => ({ ...p }));
    try { list = JSON.parse(trimmed); } catch { return DEFAULT_CREDIT_PACKS.map((p) => ({ ...p })); }
  }
  if (!Array.isArray(list) || !list.length) return DEFAULT_CREDIT_PACKS.map((p) => ({ ...p }));
  const out: CreditPack[] = [];
  const seen = new Set<number>();
  for (const raw of list) {
    const item = (raw || {}) as Record<string, unknown>;
    const rupees = Math.round(Number(item.rupees));
    const credits = Math.round(Number(item.credits));
    if (!Number.isInteger(rupees) || rupees < 1 || rupees > 500000) continue;
    if (!Number.isInteger(credits) || credits < rupees || credits > 10000000) continue;
    if (seen.has(rupees)) continue;
    seen.add(rupees);
    const bonus = Math.max(0, credits - rupees);
    const bonusPct = Math.round((bonus / rupees) * 100);
    out.push({
      id: String(item.id || `pack_${rupees}`).trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || `pack_${rupees}`,
      label: String(item.label || `₹${rupees} Pack`).trim().slice(0, 48),
      rupees,
      credits,
      bonus,
      badge: String(item.badge || (bonus > 0 ? `+${bonusPct}% BONUS` : "")).trim().slice(0, 28),
    });
  }
  return out.length ? out.sort((a, b) => a.rupees - b.rupees) : DEFAULT_CREDIT_PACKS.map((p) => ({ ...p }));
}

export async function readBillingConfig(): Promise<BillingConfig> {
  await ensureBillingAndApiSchema();
  const res = await pool.query<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key LIKE 'billing.%' OR key = 'payment.upiId'",
  );
  const map = new Map(res.rows.map((r) => [r.key, r.value]));
  const upiId = (map.get("billing.upiId") || map.get("payment.upiId") || "gauravpayout@fam").trim();
  const gmailUser = (map.get("billing.gmailUser") || "").trim();
  const appPasswordEnc = map.get("billing.gmailAppPasswordEnc") || "";
  return {
    upiId,
    payeeName: (map.get("billing.payeeName") || "AnneBella TempSMS").trim(),
    supportTelegram: (map.get("billing.supportTelegram") || "@indiaAicoder").trim(),
    staticQrDataUrl: map.get("billing.staticQrDataUrl") || "",
    useUniquePaise: map.get("billing.useUniquePaise") !== "false",
    orderExpiryMinutes: Math.max(5, Math.min(120, Math.round(Number(map.get("billing.orderExpiryMinutes")) || 20))),
    minCustomRupees: Math.max(1, Math.min(10000, Math.round(Number(map.get("billing.minCustomRupees")) || 10))),
    packs: normalizeCreditPacks(map.get("billing.creditPacks")),
    plans: WEB_PANEL_PLANS,
    gmail: {
      enabled: map.get("billing.gmailEnabled") === "true",
      user: gmailUser,
      appPasswordEnc,
      senderFilter: (map.get("billing.gmailSenderFilter") || "").trim(),
      pollSeconds: Math.max(10, Math.min(300, Math.round(Number(map.get("billing.gmailPollSeconds")) || 15))),
    },
  };
}

export function publicBillingConfig(cfg: BillingConfig, { includeStaticQr = false } = {}) {
  const supportClean = cfg.supportTelegram.replace(/^@+/, "") || "indiaAicoder";
  return {
    upiId: cfg.upiId,
    upiConfigured: /^[^\s@]+@[^\s@]+$/.test(cfg.upiId),
    payeeName: cfg.payeeName,
    supportTelegram: cfg.supportTelegram,
    supportUrl: `https://t.me/${supportClean}`,
    hasStaticQr: Boolean(cfg.staticQrDataUrl),
    ...(includeStaticQr ? { staticQrDataUrl: cfg.staticQrDataUrl } : {}),
    useUniquePaise: cfg.useUniquePaise,
    orderExpiryMinutes: cfg.orderExpiryMinutes,
    minCustomRupees: cfg.minCustomRupees,
    packs: cfg.packs,
    plans: cfg.plans,
    costPerOtpCredit: COST_PER_OTP_CREDIT,
    gmail: {
      enabled: cfg.gmail.enabled,
      user: cfg.gmail.user,
      hasAppPassword: Boolean(cfg.gmail.appPasswordEnc),
      senderFilter: cfg.gmail.senderFilter,
      pollSeconds: cfg.gmail.pollSeconds,
      configured: Boolean(cfg.gmail.user && cfg.gmail.appPasswordEnc),
    },
  };
}

// ─── Credit Packs, Plans, Unique Paise & UPI QR ──────────────────────────────

const UPI_ID_RE = /^[^\s@]+@[^\s@]+$/;

export function resolveCreditPurchase(opts: { packId?: string; customRupees?: unknown; packs?: CreditPack[]; minCustomRupees?: number }) {
  const safePacks = normalizeCreditPacks(opts.packs);
  const minAmount = Math.max(1, Math.round(Number(opts.minCustomRupees) || 10));
  const cleanPackId = String(opts.packId || "").trim();
  if (cleanPackId && cleanPackId !== "custom") {
    const pack = safePacks.find((p) => p.id === cleanPackId);
    if (!pack) throw Object.assign(new Error("Selected credit pack not found"), { status: 400 });
    return { packId: pack.id, packLabel: pack.label, baseRupees: pack.rupees, credits: pack.credits, bonus: pack.bonus };
  }
  const raw = Number(opts.customRupees);
  if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw Object.assign(new Error(`Enter a whole rupee amount (minimum ₹${minAmount})`), { status: 400 });
  }
  if (raw < minAmount || raw > 500000) {
    throw Object.assign(new Error(`Amount must be between ₹${minAmount} and ₹5,00,000`), { status: 400 });
  }
  const matching = safePacks.find((p) => p.rupees === raw);
  if (matching) {
    return { packId: matching.id, packLabel: matching.label, baseRupees: matching.rupees, credits: matching.credits, bonus: matching.bonus };
  }
  return { packId: "custom", packLabel: "Custom Credits", baseRupees: raw, credits: raw, bonus: 0 };
}

export function resolveWebPanelPlan(planId: string): WebPanelPlan {
  const clean = String(planId || "").trim();
  const plan = WEB_PANEL_PLANS.find((p) => p.id === clean);
  if (!plan) throw Object.assign(new Error("Selected Web Panel plan not found"), { status: 400 });
  return plan;
}

/**
 * What to ask for: the price with paise of its own (₹199 becomes ₹199.23), which no open payment on any Annebella site
 * asks for. So the bank's email fits one order only.
 */
export async function payableFor(rupees: number): Promise<number> {
  const base = Math.floor(Number(rupees));
  if (!Number.isFinite(base) || base < 1) throw Object.assign(new Error("Invalid payment amount"), { status: 400 });
  const cfg = await readBillingConfig();
  if (!cfg.useUniquePaise) return base;
  const open = await pool.query<{ amount: string }>("SELECT payable_amount_rupees AS amount FROM billing_orders WHERE status = 'pending' AND expires_at > now()");
  return takeAmount({ site: SITE, base, busy: open.rows.map((r: { amount: string }) => r.amount), minutes: cfg.orderExpiryMinutes + 10 });
}

// UPI apps (GPay / PhonePe / Paytm) read spaces only as %20 (URLSearchParams writes "+"),
// want "@" unescaped in pa, and may block person-to-person payments that carry a
// merchant "tr" reference. So build the link by hand: pa, pn, am, cu, tn only.
function upiParam(value: string): string {
  return encodeURIComponent(value).replace(/%40/g, "@");
}

export function buildUpiUri(upiId: string, payeeName: string, amountRupees: number | null, note: string): string {
  const cleanUpi = String(upiId || "").trim();
  if (!UPI_ID_RE.test(cleanUpi)) throw Object.assign(new Error("Admin UPI ID is not configured yet"), { status: 400 });
  const parts = [
    `pa=${upiParam(cleanUpi)}`,
    `pn=${upiParam(String(payeeName || "AnneBella TempSMS").replace(/[^\w .-]/g, "").trim().slice(0, 40) || "AnneBella")}`,
  ];
  const amount = Number(amountRupees);
  if (amountRupees !== null && Number.isFinite(amount) && amount > 0) parts.push(`am=${amount.toFixed(2)}`);
  parts.push("cu=INR");
  const cleanNote = String(note || "").replace(/[^\w .-]/g, "").trim().slice(0, 50);
  if (cleanNote) parts.push(`tn=${upiParam(cleanNote)}`);
  return `upi://pay?${parts.join("&")}`;
}

export function buildUpiPaymentUri(upiId: string, payeeName: string, amountRupees: number, orderCode: string): string {
  return buildUpiUri(upiId, payeeName, amountRupees, orderCode);
}

export async function makeUpiQrPng(uri: string): Promise<Buffer> {
  return QRCode.toBuffer(uri, { type: "png", width: 640, margin: 3, errorCorrectionLevel: "M", color: { dark: "#040C1F", light: "#FFFFFF" } });
}

export function isGmailAutoVerifyOn(cfg: BillingConfig): boolean {
  if (!cfg.gmail.enabled || !cfg.gmail.user) return false;
  return Boolean(decryptGmailSecret(cfg.gmail.appPasswordEnc));
}

// ─── Bot User Helpers ────────────────────────────────────────────────────────

function makeReferralCode(telegramId: string): string {
  return "AB" + telegramId.slice(-6) + Math.random().toString(36).slice(2, 6).toUpperCase();
}

export async function ensureBotUserByTelegramId(telegramId: string, firstName = "User", username: string | null = null) {
  const cleanTg = String(telegramId || "").trim();
  if (!cleanTg) throw Object.assign(new Error("Telegram user ID required"), { status: 400 });
  let [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, cleanTg));
  if (!user) {
    [user] = await db
      .insert(botUsersTable)
      .values({
        telegramId: cleanTg,
        username,
        firstName: firstName || "User",
        referralCode: makeReferralCode(cleanTg),
        smsCredits: 100,
      })
      .returning();
  }
  return user;
}

// ─── Orders, Credits Ledger & Atomic Approval ────────────────────────────────

export type BillingOrderRow = {
  id: string;
  order_code: string;
  telegram_id: string;
  user_id: number | null;
  order_type: string;
  pack_id: string;
  pack_label: string;
  base_rupees: number;
  payable_amount_rupees: string | number;
  credits: number;
  bonus_credits: number;
  duration_days: number;
  upi_id: string;
  upi_uri: string;
  status: string;
  submitted_utr: string;
  matched_utr: string;
  matched_email_id: string;
  verification_source: string;
  expires_at: Date | string;
  paid_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  owner_name?: string | null;
  owner_username?: string | null;
  owner_chat_id: string;
  owner_message_id: string | number | null;
  owner_photo: string;
  pay_method: string;
  gmail_state: string;
  gmail_note: string;
};

export function serializeOrder(row: BillingOrderRow | null | undefined) {
  if (!row) return null;
  const orderType = row.order_type === "web_panel" ? "web_panel" : "credits";
  const baseObj: Record<string, unknown> = {
    id: String(row.id),
    orderCode: row.order_code,
    telegramId: row.telegram_id,
    ownerName: row.owner_name || "",
    ownerUsername: row.owner_username || "",
    orderType,
    packId: row.pack_id,
    packLabel: row.pack_label,
    baseRupees: Number(row.base_rupees || 0),
    payableAmount: Number(Number(row.payable_amount_rupees || 0).toFixed(2)),
    credits: Number(row.credits || 0),
    bonusCredits: Number(row.bonus_credits || 0),
    durationDays: Number(row.duration_days || 0),
    permanent: Number(row.duration_days) === -1,
    upiId: row.upi_id || "",
    upiUri: row.upi_uri || "",
    status: row.status,
    submittedUtr: row.submitted_utr || "",
    matchedUtr: row.matched_utr || "",
    verificationSource: row.verification_source || "",
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
  return baseObj;
}

export async function attachOrderQr(order: Record<string, unknown> | null, cfg: BillingConfig) {
  if (!order) return null;
  if (cfg.staticQrDataUrl) {
    return { ...order, qrDataUrl: cfg.staticQrDataUrl, qrMode: "static" };
  }
  const uri = String(order.upiUri || "");
  if (!uri) return { ...order, qrDataUrl: "", qrMode: "none" };
  try {
    const dataUrl = await QRCode.toDataURL(uri, {
      width: 512,
      margin: 3,
      errorCorrectionLevel: "M",
      color: { dark: "#040C1F", light: "#FFFFFF" },
    });
    return { ...order, qrDataUrl: dataUrl, qrMode: "dynamic" };
  } catch {
    return { ...order, qrDataUrl: "", qrMode: "none" };
  }
}

export async function expireStalePendingOrders(): Promise<void> {
  await ensureBillingAndApiSchema();
  const res = await pool.query<{ id: string; owner_message_id: string | null }>(`
    UPDATE billing_orders SET status = 'expired', updated_at = now(),
      gmail_note = CASE WHEN gmail_state = 'checking' THEN 'No bank email came before the order time ran out' ELSE gmail_note END,
      gmail_state = CASE WHEN gmail_state = 'checking' THEN 'not_found' ELSE gmail_state END
    WHERE status = 'pending' AND expires_at <= now() RETURNING id, owner_message_id`);
  for (const row of res.rows) if (row.owner_message_id) refreshOwnerCard(row.id);
}

/** The owner said no: on Telegram or on the admin panel. Null when the order was already decided. */
export async function rejectBillingOrder(orderId: string | number, source: "telegram_owner" | "admin_manual"): Promise<BillingOrderRow | null> {
  await ensureBillingAndApiSchema();
  const res = await pool.query<BillingOrderRow>(
    "UPDATE billing_orders SET status = 'rejected', verification_source = $2, updated_at = now() WHERE id = $1 AND status IN ('pending', 'expired') RETURNING *",
    [Number(orderId), source],
  );
  if (res.rows[0]) refreshOwnerCard(res.rows[0].id);
  return res.rows[0] || null;
}

export async function createBillingOrder(input: {
  telegramId: string;
  orderType: "credits" | "web_panel";
  packId?: string;
  customRupees?: unknown;
  planId?: string;
  // Bot credit packages (e.g. 100 credits for ₹49) that are not admin billing packs.
  fixedCredits?: { credits: number; rupees: number; label?: string };
  // Manual (screenshot) payments keep the plain price; unique paise are only needed for Gmail auto-verify.
  roundAmount?: boolean;
  firstName?: string;
  username?: string | null;
}) {
  await ensureBillingAndApiSchema();
  await expireStalePendingOrders();
  const cfg = await readBillingConfig();
  if (!UPI_ID_RE.test(cfg.upiId)) {
    throw Object.assign(new Error("Admin UPI ID is not configured yet. Contact admin."), { status: 400 });
  }
  const user = await ensureBotUserByTelegramId(input.telegramId, input.firstName, input.username);

  let packId = "";
  let packLabel = "";
  let baseRupees = 0;
  let credits = 0;
  let bonus = 0;
  let durationDays = 0;
  let prefix = "CR";

  if (input.orderType === "web_panel") {
    const plan = resolveWebPanelPlan(input.planId || "");
    packId = plan.id;
    packLabel = plan.label;
    baseRupees = plan.rupees;
    durationDays = plan.durationDays;
    prefix = "WP";
  } else if (input.fixedCredits) {
    const fc = input.fixedCredits;
    const fcCredits = Math.round(Number(fc.credits));
    const fcRupees = Math.round(Number(fc.rupees));
    if (!Number.isInteger(fcCredits) || fcCredits < 1 || fcCredits > 10000000 || !Number.isInteger(fcRupees) || fcRupees < 1 || fcRupees > 500000) {
      throw Object.assign(new Error("Invalid credit package"), { status: 400 });
    }
    packId = `bot_${fcCredits}`;
    packLabel = String(fc.label || `${fcCredits} Credits`).slice(0, 48);
    baseRupees = fcRupees;
    credits = fcCredits;
    bonus = 0;
    prefix = "CR";
  } else {
    const resolved = resolveCreditPurchase({
      packId: input.packId,
      customRupees: input.customRupees,
      packs: cfg.packs,
      minCustomRupees: cfg.minCustomRupees,
    });
    packId = resolved.packId;
    packLabel = resolved.packLabel;
    baseRupees = resolved.baseRupees;
    credits = resolved.credits;
    bonus = resolved.bonus;
    prefix = "CR";
  }

  // Cancel existing pending order of same type? No, allow keeping or replacing cleanly: mark previous pending for same user expired to avoid stale QR clutter
  await pool.query(
    "UPDATE billing_orders SET status = 'cancelled', updated_at = now() WHERE telegram_id = $1 AND status = 'pending'",
    [user.telegramId],
  );

  const payable = input.roundAmount ? Math.round(baseRupees) : await payableFor(Math.round(baseRupees));
  const orderCode = `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const upiUri = buildUpiPaymentUri(cfg.upiId, cfg.payeeName, payable, orderCode);
  const expiresAt = new Date(Date.now() + cfg.orderExpiryMinutes * 60_000);

  const ins = await pool.query<BillingOrderRow>(
    `INSERT INTO billing_orders (
      order_code, telegram_id, user_id, order_type, pack_id, pack_label,
      base_rupees, payable_amount_rupees, credits, bonus_credits, duration_days,
      upi_id, upi_uri, status, expires_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',$14)
    RETURNING *`,
    [
      orderCode, user.telegramId, user.id, input.orderType, packId, packLabel,
      baseRupees, payable.toFixed(2), credits, bonus, durationDays,
      cfg.upiId, upiUri, expiresAt,
    ],
  );
  const order = await attachOrderQr(serializeOrder(ins.rows[0]), cfg);
  return { order, config: publicBillingConfig(cfg) };
}

export async function listBillingOrders(opts: { telegramId?: string | null; limit?: number } = {}) {
  await ensureBillingAndApiSchema();
  await expireStalePendingOrders();
  const limit = Math.max(1, Math.min(250, Math.round(Number(opts.limit) || 50)));
  if (opts.telegramId) {
    const res = await pool.query<BillingOrderRow>(
      `SELECT o.*, u.first_name AS owner_name, u.username AS owner_username
       FROM billing_orders o
       LEFT JOIN bot_users u ON u.telegram_id = o.telegram_id
       WHERE o.telegram_id = $1 ORDER BY o.created_at DESC LIMIT $2`,
      [opts.telegramId, limit],
    );
    return res.rows.map((r) => serializeOrder(r));
  }
  const res = await pool.query<BillingOrderRow>(
    `SELECT o.*, u.first_name AS owner_name, u.username AS owner_username
     FROM billing_orders o
     LEFT JOIN bot_users u ON u.telegram_id = o.telegram_id
     ORDER BY o.created_at DESC LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => serializeOrder(r));
}

export async function findBillingOrderById(orderId: string | number): Promise<BillingOrderRow | null> {
  await ensureBillingAndApiSchema();
  const idNum = Number(orderId);
  if (!Number.isFinite(idNum)) return null;
  const res = await pool.query<BillingOrderRow>("SELECT * FROM billing_orders WHERE id = $1", [idNum]);
  return res.rows[0] || null;
}

export async function listCreditTransactions(opts: { telegramId?: string | null; limit?: number } = {}) {
  await ensureBillingAndApiSchema();
  const limit = Math.max(1, Math.min(200, Math.round(Number(opts.limit) || 40)));
  const res = opts.telegramId
    ? await pool.query("SELECT * FROM credit_transactions WHERE telegram_id = $1 ORDER BY created_at DESC LIMIT $2", [opts.telegramId, limit])
    : await pool.query("SELECT * FROM credit_transactions ORDER BY created_at DESC LIMIT $1", [limit]);
  return res.rows.map((r) => ({
    id: String(r.id),
    telegramId: r.telegram_id,
    delta: Number(r.delta || 0),
    balanceAfter: Number(r.balance_after || 0),
    txType: r.tx_type,
    referenceId: r.reference_id || "",
    note: r.note || "",
    createdBy: r.created_by || "system",
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
  }));
}

export async function adjustUserCredits(
  identifier: string | number,
  opts: { delta?: number | null; setBalance?: number | null; txType?: string; referenceId?: string; note?: string; createdBy?: string },
) {
  await ensureBillingAndApiSchema();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const idStr = String(identifier).trim();
    const isSmallId = /^\d{1,7}$/.test(idStr);
    let userRes = isSmallId
      ? await client.query("SELECT * FROM bot_users WHERE id = $1 FOR UPDATE", [Number(idStr)])
      : await client.query("SELECT * FROM bot_users WHERE telegram_id = $1 FOR UPDATE", [idStr]);
    if (!userRes.rows[0] && isSmallId) {
      userRes = await client.query("SELECT * FROM bot_users WHERE telegram_id = $1 FOR UPDATE", [idStr]);
    }
    const user = userRes.rows[0];
    if (!user) throw Object.assign(new Error("User not found"), { status: 404 });

    const current = Number(user.sms_credits || 0);
    let nextBalance = current;
    let delta = 0;
    if (opts.setBalance !== undefined && opts.setBalance !== null) {
      const target = Math.max(0, Math.round(Number(opts.setBalance)));
      if (!Number.isFinite(target)) throw Object.assign(new Error("Invalid balance"), { status: 400 });
      nextBalance = target;
      delta = nextBalance - current;
    } else {
      const d = Math.round(Number(opts.delta || 0));
      if (!Number.isFinite(d)) throw Object.assign(new Error("Invalid delta"), { status: 400 });
      if (d < 0 && current + d < 0) {
        throw Object.assign(new Error("Insufficient SMS credits"), { status: 402 });
      }
      nextBalance = Math.max(0, current + d);
      delta = nextBalance - current;
    }

    await client.query("UPDATE bot_users SET sms_credits = $1, updated_at = now() WHERE id = $2", [nextBalance, user.id]);
    await client.query(
      `INSERT INTO credit_transactions (telegram_id, user_id, delta, balance_after, tx_type, reference_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        user.telegram_id, user.id, delta, nextBalance,
        opts.txType || "admin_adjustment", opts.referenceId || "",
        opts.note || "Credit adjustment", opts.createdBy || "system",
      ],
    );
    await client.query("COMMIT");
    return { telegramId: user.telegram_id, userId: user.id, delta, balanceAfter: nextBalance };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function approveBillingOrderAtomic(input: {
  orderId: string | number;
  source?: string;
  matchedUtr?: string;
  matchedEmailId?: string;
  actor?: string;
  gmailNote?: string; // what the bank email had in common with the order
}) {
  await ensureBillingAndApiSchema();
  const client = await pool.connect();
  let notifyEvent: OrderNotifyEvent | null = null;
  let resultOrder: Record<string, unknown> | null = null;
  let balanceAfter = 0;
  let webPanelExpiresAt: string | null = null;
  let licenseToken = "";
  let webUrl = "";

  try {
    await client.query("BEGIN");
    const ordRes = await client.query<BillingOrderRow>(
      "SELECT * FROM billing_orders WHERE id = $1 FOR UPDATE",
      [Number(input.orderId)],
    );
    const order = ordRes.rows[0];
    if (!order) throw Object.assign(new Error("Order not found"), { status: 404 });
    if (order.status === "verified") {
      await client.query("COMMIT");
      return { alreadyVerified: true, order: serializeOrder(order) };
    }
    if (order.status === "cancelled" || order.status === "rejected") {
      throw Object.assign(new Error(`Order is ${order.status}`), { status: 409 });
    }
    // one bank payment pays for one request, on all Annebella sites together
    const usedBy = claimPayment(`${SITE} ${order.order_code}`, { email: input.matchedEmailId, utrs: [input.matchedUtr, order.submitted_utr] });
    if (usedBy) throw Object.assign(new Error(`This payment was already used for ${usedBy}`), { status: 409, usedBy });

    let userRes = await client.query("SELECT * FROM bot_users WHERE telegram_id = $1 FOR UPDATE", [order.telegram_id]);
    if (!userRes.rows[0]) {
      userRes = await client.query(
        `INSERT INTO bot_users (telegram_id, first_name, referral_code, sms_credits)
         VALUES ($1, 'User', $2, 100) RETURNING *`,
        [order.telegram_id, makeReferralCode(order.telegram_id)],
      );
    }
    const user = userRes.rows[0];
    const currentCredits = Number(user.sms_credits || 0);
    balanceAfter = currentCredits;

    if (order.order_type === "web_panel") {
      const dur = Number(order.duration_days || 1);
      const isPerm = dur === -1;
      let newExpiry: Date;
      if (isPerm) {
        newExpiry = new Date(PERMANENT_EXPIRY_ISO);
      } else {
        const curExp = user.web_panel_expires_at ? new Date(user.web_panel_expires_at) : null;
        if (curExp && isPermanentExpiry(curExp)) {
          newExpiry = curExp;
        } else {
          const baseMs = curExp && curExp.getTime() > Date.now() ? curExp.getTime() : Date.now();
          newExpiry = new Date(baseMs + Math.max(1, dur) * 86400_000);
        }
      }
      await client.query(
        "UPDATE bot_users SET web_panel_expires_at = $1, updated_at = now() WHERE id = $2",
        [newExpiry, user.id],
      );
      await client.query(
        `INSERT INTO credit_transactions (telegram_id, user_id, delta, balance_after, tx_type, reference_id, note, created_by)
         VALUES ($1,$2,0,$3,'web_panel_purchase',$4,$5,$6)`,
        [
          order.telegram_id, user.id, currentCredits, order.order_code,
          `${order.pack_label} (₹${Number(order.payable_amount_rupees).toFixed(2)})`, input.actor || "system",
        ],
      );
      webPanelExpiresAt = newExpiry.toISOString();
      licenseToken = createMiniAppLicense(order.telegram_id, newExpiry);
      webUrl = `${getPublicAppBaseUrl()}/miniapp?license=${encodeURIComponent(licenseToken)}`;
      notifyEvent = {
        telegramId: order.telegram_id,
        orderType: "web_panel",
        orderCode: order.order_code,
        packLabel: order.pack_label,
        amountRupees: Number(order.payable_amount_rupees),
        expiresAt: newExpiry,
        permanent: isPerm || isPermanentExpiry(newExpiry),
        license: licenseToken,
        webUrl,
        source: input.source || "verified",
      };
    } else {
      const addCredits = Math.max(0, Number(order.credits || 0));
      balanceAfter = currentCredits + addCredits;
      await client.query(
        "UPDATE bot_users SET sms_credits = $1, updated_at = now() WHERE id = $2",
        [balanceAfter, user.id],
      );
      await client.query(
        `INSERT INTO credit_transactions (telegram_id, user_id, delta, balance_after, tx_type, reference_id, note, created_by)
         VALUES ($1,$2,$3,$4,'credit_purchase',$5,$6,$7)`,
        [
          order.telegram_id, user.id, addCredits, balanceAfter, order.order_code,
          `${order.pack_label} (₹${Number(order.payable_amount_rupees).toFixed(2)})`, input.actor || "system",
        ],
      );
      notifyEvent = {
        telegramId: order.telegram_id,
        orderType: "credits",
        orderCode: order.order_code,
        packLabel: order.pack_label,
        amountRupees: Number(order.payable_amount_rupees),
        credits: addCredits,
        newBalance: balanceAfter,
        source: input.source || "verified",
      };
    }

    const updOrd = await client.query<BillingOrderRow>(
      `UPDATE billing_orders
       SET status = 'verified',
           matched_utr = COALESCE(NULLIF($2, ''), matched_utr),
           matched_email_id = COALESCE(NULLIF($3, ''), matched_email_id),
           verification_source = $4,
           gmail_state = CASE WHEN $4 LIKE 'gmail%' THEN 'matched' ELSE gmail_state END,
           gmail_note = CASE WHEN $4 LIKE 'gmail%' THEN $5 ELSE gmail_note END,
           paid_at = now(),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [order.id, input.matchedUtr || "", input.matchedEmailId || "", input.source || "admin_manual", input.gmailNote || ""],
    );
    await client.query("COMMIT");
    if (notifyEvent) {
      const paidRow = updOrd.rows[0] as BillingOrderRow & { owner_chat_id?: string; owner_message_id?: string | number | null };
      notifyEvent.orderId = String(order.id);
      notifyEvent.matchedUtr = paidRow?.matched_utr || "";
      notifyEvent.ownerChatId = String(paidRow?.owner_chat_id || "");
      notifyEvent.ownerMessageId = Number(paidRow?.owner_message_id || 0) || undefined;
    }
    resultOrder = {
      ...serializeOrder(updOrd.rows[0]),
      ...(licenseToken ? { license: licenseToken, webUrl } : {}),
      ...(webPanelExpiresAt ? { webPanelExpiresAt } : {}),
      balanceAfter,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  if (notifyEvent && telegramNotifyHandler) {
    void telegramNotifyHandler(notifyEvent).catch((e) => logger.warn({ e }, "Telegram order notify failed"));
  }
  return { alreadyVerified: false, order: resultOrder, balanceAfter, webPanelExpiresAt, license: licenseToken || undefined, webUrl: webUrl || undefined };
}

// ─── FamPay / UPI Gmail Auto-Verify Parser & IMAP Sync ───────────────────────

function htmlToPlainText(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#8377;|&#x20b9;/gi, "₹")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const POSITIVE_CREDIT_RE =
  /(?:\b(?:credited|credit\s+alert|payment\s+received|money\s+received|money\s+added|received\s+(?:a\s+)?payment|deposited|paid\s+you|sent\s+you|upi\s+credit|received\s+from|has\s+received|added\s+to\s+your\s+(?:fam(?:pay|app|x)?|wallet|account|a\/c))\b|\b(?:you(?:'ve|\s+have)?\s+)?received\s+(?:an?\s+(?:amount|payment)\s+of\s+)?(?:rs\.?|inr|₹)\s*[0-9]|(?:rs\.?|inr|₹)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s*(?:has\s+been\s+|is\s+|was\s+)?(?:credited|received|added|deposited)\b)/i;
const STRONG_CREDIT_PHRASE_RE =
  /(?:\b(?:credited\s+to\s+(?:your|a\/c|account|fam(?:pay|app|x)?|wallet)|received\s+from|payment\s+received|money\s+received|money\s+added|paid\s+you|sent\s+you|upi\s+credit|added\s+to\s+your\s+(?:fam(?:pay|app|x)?|wallet|account|a\/c))\b|\b(?:you(?:'ve|\s+have)?\s+)?received\s+(?:an?\s+(?:amount|payment)\s+of\s+)?(?:rs\.?|inr|₹)\s*[0-9]|(?:rs\.?|inr|₹)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s*(?:has\s+been\s+|is\s+|was\s+)?(?:credited|received|added|deposited)\b)/i;
const DEBIT_RE =
  /(?:\b(?:debited\s+from|has\s+been\s+debited|is\s+debited|was\s+debited|debit\s+alert|you\s+(?:have\s+)?paid|you\s+(?:have\s+)?sent|money\s+sent|payment\s+sent|amount\s+sent|withdrawn|spent\s+on|deducted\s+from|paid\s+to(?!\s+you(?:r)?\b)|transferred\s+to(?!\s+you(?:r)?\b))\b|(?:rs\.?|inr|₹)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s*(?:has\s+been\s+|is\s+|was\s+)?(?:debited|sent\s+to|paid\s+to|deducted|withdrawn|transferred\s+to)\b)/i;
const FAILED_TXN_RE =
  /\b(?:payment\s+failed|transaction\s+failed|txn\s+failed|has\s+failed|was\s+declined|payment\s+declined|unsuccessful\s+(?:payment|transaction))\b/i;
const BALANCE_CONTEXT_RE = /\b(?:bal|balance|avl|available|limit|closing)\b/i;
const ORDER_CODE_RE = /\b(?:CR|WP)-[A-Z0-9]{6,12}\b/i;

function parseRupeeToken(token: string): number | null {
  const num = Number(String(token || "").replace(/,/g, ""));
  return Number.isFinite(num) && num > 0 && num <= 5000000 ? Number(num.toFixed(2)) : null;
}

function extractCreditAmount(text: string): number | null {
  const patterns = [
    /(?:credited(?:\s+with|\s+by|\s+for)?|received|paid\s+you|sent\s+you|deposit(?:ed)?|added)\s*(?:a\s+payment\s+of\s*|an\s+amount\s+of\s*|of\s*)?(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi,
    /(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:has\s+been\s+|is\s+|was\s+)?(?:credited|received|added|deposited)\b/gi,
    /\b(?:amount(?:\s+received|\s+credited)?|received\s+amount)\s*[:\-]?\s*(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi,
  ];
  for (const pat of patterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(text)) !== null) {
      const a = parseRupeeToken(m[1]);
      if (a !== null) return a;
    }
  }
  const fallback = /(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
  let m: RegExpExecArray | null;
  while ((m = fallback.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 25), m.index);
    if (BALANCE_CONTEXT_RE.test(before)) continue;
    const a = parseRupeeToken(m[1]);
    if (a !== null) return a;
  }
  return null;
}

function extractUtr(text: string): string {
  const labeled = text.match(/(?:UTR(?:\s*(?:No\.?|Number|ID))?|RRN(?:\s*(?:No\.?|ID))?|UPI\s*Ref(?:erence)?(?:\s*(?:No\.?|Number|ID))?|Ref(?:erence)?(?:\s*(?:No\.?|Number|ID))|Txn\s*(?:ID|Ref(?:erence)?)|Transaction\s*(?:ID|Ref(?:erence)?(?:\s*No\.?)?))\s*[:#-]?\s*([A-Z0-9]{10,22})\b/i);
  if (labeled?.[1] && /\d{6,}/.test(labeled[1])) return labeled[1].toUpperCase();
  const slash = text.match(/\bUPI\/[A-Z0-9]+\/(\d{12})\b/i);
  if (slash?.[1]) return slash[1];
  const near = text.match(/(?:UPI|IMPS|Ref(?:erence)?|RRN)\b[^0-9]{0,20}(\d{12})\b/i);
  if (near?.[1]) return near[1];
  return "";
}

export type ParsedCreditEmail = {
  isCredit: true;
  messageKey: string;
  uid: number;
  from: string;
  subject: string;
  date: string | null;
  amountRupees: number;
  utr: string;
  orderCode: string;
};

export function parsePaymentCreditEmail(input: {
  uid?: number;
  messageId?: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  date?: Date | string | null;
}): ParsedCreditEmail | null {
  const subjectClean = String(input.subject || "").trim();
  const bodyPlain = [String(input.text || ""), htmlToPlainText(input.html || "")].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  const combined = [subjectClean, bodyPlain].filter(Boolean).join(" | ").trim();
  if (!combined) return null;
  if (FAILED_TXN_RE.test(combined)) return null;
  if (!POSITIVE_CREDIT_RE.test(combined)) return null;
  if (DEBIT_RE.test(combined) && !STRONG_CREDIT_PHRASE_RE.test(combined)) return null;
  const amountRupees = extractCreditAmount(combined);
  if (amountRupees === null) return null;
  const utr = extractUtr(combined);
  const ordMatch = combined.match(ORDER_CODE_RE);
  const orderCode = ordMatch ? ordMatch[0].toUpperCase() : "";
  const cleanMsgId = String(input.messageId || "").trim();
  const messageKey = cleanMsgId || `uid:${input.uid || 0}:${amountRupees.toFixed(2)}:${utr}`;
  let dateIso: string | null = null;
  if (input.date) {
    const d = input.date instanceof Date ? input.date : new Date(input.date);
    if (!Number.isNaN(d.getTime())) dateIso = d.toISOString();
  }
  return {
    isCredit: true,
    messageKey,
    uid: Number(input.uid || 0),
    from: String(input.from || "").slice(0, 200),
    subject: String(input.subject || "").slice(0, 200),
    date: dateIso,
    amountRupees,
    utr,
    orderCode,
  };
}

export async function fetchRecentGmailPaymentEmails(opts: {
  gmailUser: string;
  appPassword: string;
  senderFilter?: string;
  lookbackHours?: number;
  maxMessages?: number;
}) {
  const user = String(opts.gmailUser || "").trim();
  const pass = String(opts.appPassword || "").replace(/\s+/g, "");
  if (!user || !pass) throw Object.assign(new Error("Gmail address and App Password are required"), { status: 400 });
  const filters = String(opts.senderFilter || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
    socketTimeout: 15000,
    greetingTimeout: 10000,
  });

  const emails: ParsedCreditEmail[] = [];
  const recentInbox: Array<Record<string, unknown>> = [];
  let scannedCount = 0;

  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const since = new Date(Date.now() - Math.max(1, Number(opts.lookbackHours) || 24) * 3600_000);
      const uids = await client.search({ since }, { uid: true });
      const selected = (Array.isArray(uids) ? uids : []).slice(-Math.max(1, Math.min(100, Number(opts.maxMessages) || 30))).reverse();
      for (const uid of selected) {
        const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
        if (!msg || !("source" in msg) || !msg.source) continue;
        scannedCount += 1;
        const parsed = await simpleParser(msg.source);
        const fromText = parsed.from?.text || "";
        const subjectText = parsed.subject || "";
        const dateIso = parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : null;
        const filteredOut = filters.length > 0 && !filters.some((f) => fromText.toLowerCase().includes(f));
        if (filteredOut) {
          if (recentInbox.length < 10) recentInbox.push({ from: fromText.slice(0, 120), subject: subjectText.slice(0, 140), date: dateIso, filteredOut: true, matchedCredit: false, amountRupees: null });
          continue;
        }
        const creditEmail = parsePaymentCreditEmail({
          uid,
          messageId: parsed.messageId || "",
          from: fromText,
          subject: subjectText,
          text: parsed.text || "",
          html: typeof parsed.html === "string" ? parsed.html : "",
          date: parsed.date || null,
        });
        if (recentInbox.length < 10) recentInbox.push({ from: fromText.slice(0, 120), subject: subjectText.slice(0, 140), date: dateIso, filteredOut: false, matchedCredit: Boolean(creditEmail), amountRupees: creditEmail ? creditEmail.amountRupees : null });
        if (creditEmail) emails.push(creditEmail);
      }
    } finally {
      lock.release();
    }
    return { ok: true, scannedCount, emails, recentInbox };
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export const gmailSyncState = {
  running: false,
  lastRunAt: null as string | null,
  lastOkAt: null as string | null,
  lastError: "",
  lastTrigger: "",
  lastScanned: 0,
  lastMatched: 0,
};

const NOT_FOUND_AFTER_MS = 10 * 60_000; // a missing bank email is reported on the owner's card after this
let fetchEmails: typeof fetchRecentGmailPaymentEmails = fetchRecentGmailPaymentEmails;
/** Only for tests: a made-up inbox. */
export const _setGmailFetchForTests = (fn: typeof fetchRecentGmailPaymentEmails): void => { fetchEmails = fn; };

/** Keeps why Gmail did not verify an open order and shows it on the owner's card, once per reason. */
async function explainOrder(o: BillingOrderRow, why: { sure: boolean; text: string } | null): Promise<void> {
  if (!o.owner_message_id || !o.owner_photo || o.pay_method !== "upi") return;
  const ageMs = Date.now() - new Date(o.created_at).getTime();
  if (!why || !newReason({ state: o.gmail_state, note: o.gmail_note, ageMs }, why, NOT_FOUND_AFTER_MS)) return;
  const saved = await pool.query("UPDATE billing_orders SET gmail_state = 'not_found', gmail_note = $2 WHERE id = $1 AND status = 'pending' RETURNING id", [o.id, why.text]);
  if (saved.rows[0]) refreshOwnerCard(o.id);
}

export async function runGmailPaymentSync(opts: { force?: boolean; trigger?: string } = {}) {
  if (gmailSyncState.running) return { ok: true, skipped: true, reason: "sync_in_progress", matched: 0 };
  await ensureBillingAndApiSchema();
  const cfg = await readBillingConfig();
  if (!cfg.gmail.enabled && !opts.force) return { ok: true, skipped: true, reason: "disabled", matched: 0 };
  const pass = decryptGmailSecret(cfg.gmail.appPasswordEnc);
  if (!cfg.gmail.user || !pass) return { ok: false, skipped: true, reason: "not_configured", matched: 0 };

  gmailSyncState.running = true;
  gmailSyncState.lastRunAt = new Date().toISOString();
  gmailSyncState.lastTrigger = opts.trigger || "auto";
  try {
    await expireStalePendingOrders();
    const pendRes = await pool.query<BillingOrderRow>(
      "SELECT * FROM billing_orders WHERE status = 'pending' AND expires_at > now() ORDER BY created_at ASC",
    );
    const pending = pendRes.rows;
    if (!pending.length && !opts.force) {
      gmailSyncState.lastError = "";
      gmailSyncState.lastOkAt = new Date().toISOString();
      return { ok: true, scanned: 0, matched: 0, skipped: true, reason: "no_pending_orders" };
    }

    let res: Awaited<ReturnType<typeof fetchRecentGmailPaymentEmails>>;
    try {
      res = await fetchEmails({
        gmailUser: cfg.gmail.user,
        appPassword: pass,
        senderFilter: cfg.gmail.senderFilter,
        lookbackHours: 24,
        maxMessages: 30,
      });
    } catch (err) {
      const text = `${(err as { responseText?: string })?.responseText || ""} ${err instanceof Error ? err.message : ""}`;
      const why = whyUnread(/AUTHENTICATIONFAILED|Invalid credentials|authenticat/i.test(text) ? new Error("Gmail login failed") : err);
      for (const o of pending) await explainOrder(o, why);
      throw err;
    }
    gmailSyncState.lastScanned = res.scannedCount;

    let matched = 0;
    // the emails that already paid for something, and for which order
    const processedRes = await pool.query<{ message_key: string; order_code: string | null }>(
      "SELECT p.message_key, o.order_code FROM processed_payment_emails p LEFT JOIN billing_orders o ON o.id = p.order_id ORDER BY p.processed_at DESC LIMIT 500",
    );
    const used = new Map<string, string>(processedRes.rows.map((r: { message_key: string; order_code: string | null }) => [r.message_key, r.order_code || "of another order"]));
    // the list may have changed while the inbox was read
    const open: BillingOrderRow[] = (await pool.query<BillingOrderRow>("SELECT * FROM billing_orders WHERE status = 'pending' AND expires_at > now() ORDER BY created_at ASC")).rows;
    // a payment that another request used, here or on an Annebella site
    const names = new Set(open.map((o) => `${SITE} ${o.order_code}`));
    for (const email of res.emails) {
      const by = !used.has(email.messageKey) && paidFor({ email: email.messageKey, utrs: [email.utr] });
      if (by && !names.has(by)) used.set(email.messageKey, by);
    }
    const hits = matchEmailsToOrders(res.emails, open, new Set(used.keys()));

    for (const { email, order, by, note } of hits) {
      const insProc = await pool.query(
        `INSERT INTO processed_payment_emails (message_key, utr, amount_rupees, sender, subject, order_id)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (message_key) DO NOTHING RETURNING id`,
        [email.messageKey, email.utr || "", email.amountRupees.toFixed(2), email.from, email.subject, order.id],
      );
      if (!insProc.rows[0]) continue;
      try {
        await approveBillingOrderAtomic({
          orderId: order.id,
          source: `gmail_${by}`,
          matchedUtr: email.utr || "",
          matchedEmailId: email.messageKey,
          actor: "gmail_auto",
          gmailNote: note,
        });
      } catch (err) {
        if (!(err as { usedBy?: string }).usedBy) throw err;
        await pool.query("DELETE FROM processed_payment_emails WHERE message_key = $1", [email.messageKey]); // a site was faster; the next check says so
        continue;
      }
      matched += 1;
    }
    // The rest: say why on the owner's card. A clear mismatch at once, a missing email after a while.
    for (const { email, order } of hits) used.set(email.messageKey, order.order_code);
    const paid = new Set(hits.map((h) => h.order.id));
    const left = open.filter((o) => !paid.has(o.id));
    for (const o of left) await explainOrder(o, whyOrderOpen(o, res.emails, used, left));

    gmailSyncState.lastMatched = matched;
    gmailSyncState.lastError = "";
    gmailSyncState.lastOkAt = new Date().toISOString();
    return { ok: true, scanned: res.scannedCount, matched };
  } catch (err) {
    gmailSyncState.lastError = err instanceof Error ? err.message : "Gmail sync error";
    return { ok: false, error: gmailSyncState.lastError, matched: 0 };
  } finally {
    gmailSyncState.running = false;
  }
}

let pollerStarted = false;
export function startGmailAutoVerifyPoller(): void {
  if (pollerStarted) return;
  pollerStarted = true;
  const tick = async () => {
    try {
      const cfg = await readBillingConfig();
      if (cfg.gmail.enabled && cfg.gmail.user && cfg.gmail.appPasswordEnc) {
        await runGmailPaymentSync({ force: false, trigger: "interval" });
      }
    } catch {
      // non-fatal
    } finally {
      setTimeout(tick, 20_000).unref();
    }
  };
  setTimeout(tick, 12_000).unref();
}

// ─── Public API Helpers (Pay-per-OTP exact Bulk SMS parity) ──────────────────

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

export function smsFingerprint(msg: { sender?: string; timestampMs?: number | null; text?: string }): string {
  const sender = String(msg?.sender || "").trim().toLowerCase();
  const ts = Math.round(Number(msg?.timestampMs || 0) / 1000);
  const body = String(msg?.text || "").trim().replace(/\s+/g, " ").slice(0, 120);
  return `${sender}|${ts}|${body}`;
}

const OTP_CTX_RE = /\b(?:otp|one[\s-]?time|verification|verify|passcode|security\s*code|login\s*code|auth\s*code|confirm(?:ation)?\s*code|code|pin|signin|sign\s*in|register|signup)\b|<#>/i;
const GOOGLE_OTP_RE = /\bG-(\d{4,8})\b/i;
const NON_OTP_FIN_RE = /\b(?:debited|credited|balance|avl\s*bal|available\s*bal|rs\.?|inr|₹|call|missed|dial|helpline|customer\s*care)\b/i;
const CURR_PREFIX_RE = /(?:rs\.?|inr|₹|re\.?)\s*$/i;
const YEAR_RE = /^(?:19|20)\d{2}$/;

export function extractOtpCode(text: string): string | null {
  const raw = String(text || "").trim().replace(/\s+/g, " ");
  if (!raw) return null;
  const g = raw.match(GOOGLE_OTP_RE);
  if (g?.[1]) return g[1];
  const hasCtx = OTP_CTX_RE.test(raw);
  const allowStandalone = !hasCtx && raw.length <= 90 && !NON_OTP_FIN_RE.test(raw);
  if (!hasCtx && !allowStandalone) return null;
  const cands: Array<{ code: string; score: number; index: number }> = [];
  const re = /(?<!\d)(\d{4,8})(?!\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const code = m[1], start = m.index, end = start + code.length;
    const before = raw.slice(Math.max(0, start - 16), start);
    const after = raw.slice(end, Math.min(raw.length, end + 8));
    if (CURR_PREFIX_RE.test(before)) continue;
    if (/^[-/]\d{2,4}/.test(after) || /\d{1,2}[-/]$/.test(before)) continue;
    if (YEAR_RE.test(code) && /\b(?:on|date|dated|exp|expiry|valid|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\b/i.test(before + " " + after)) continue;
    let score = 1;
    if (code.length === 6) score = 5;
    else if (code.length === 4 || code.length === 5) score = 4;
    else if (code.length === 8) score = 3;
    if (YEAR_RE.test(code)) score -= 3;
    if (/\b(?:otp|code|pin|passcode|is|:)\s*$/i.test(before)) score += 4;
    if (/^\s*(?:is\s+your|is\s+the)\b/i.test(after)) score += 3;
    cands.push({ code, score, index: start });
  }
  if (!cands.length) return null;
  if (allowStandalone && cands.every((c) => YEAR_RE.test(c.code))) return null;
  cands.sort((a, b) => b.score - a.score || a.index - b.index);
  return cands[0].code;
}

export function detectNewOtpMessage(
  messages: Array<{ sender?: string; text?: string; timestampMs?: number | null; time?: string }>,
  baselineKeys: string[],
  claimedAtMs: number,
) {
  const seen = new Set(baselineKeys);
  const ordered = [...messages].sort((a, b) => (Number(b.timestampMs) || 0) - (Number(a.timestampMs) || 0));
  const cutoff = claimedAtMs > 0 ? claimedAtMs - 90_000 : 0;
  for (const msg of ordered) {
    const fp = smsFingerprint(msg);
    if (seen.has(fp)) continue;
    const ts = Number(msg.timestampMs || 0);
    if (cutoff > 0 && ts > 0 && ts < cutoff) continue;
    const code = extractOtpCode(String(msg.text || ""));
    if (!code) continue;
    return { code, text: String(msg.text || ""), sender: String(msg.sender || ""), timestampMs: ts, fingerprint: fp };
  }
  return null;
}

export function serializeApiAccessRow(row: Record<string, unknown>) {
  const st = ["active", "used", "cancelled"].includes(String(row.status || "").toLowerCase())
    ? String(row.status).toLowerCase()
    : "active";
  return {
    accessId: String(row.access_token || ""),
    number: String(row.phone_number || ""),
    carrier: String(row.carrier || "all").toLowerCase(),
    status: st,
    used: st === "used",
    otpReceived: Boolean(row.otp_received),
    otpCode: row.otp_code || null,
    billed: Boolean(row.billed),
    billedCredits: Number(row.billed_credits || 0),
    billedAt: row.billed_at || null,
    panelId: Number(row.panel_id || 0),
    deviceId: String(row.device_id || ""),
    claimedAt: row.claimed_at || row.created_at || null,
    createdAt: row.created_at || null,
    cancelledAt: row.cancelled_at || null,
  };
}
