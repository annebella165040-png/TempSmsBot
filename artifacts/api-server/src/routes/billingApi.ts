import crypto from "crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, pool, botUsersTable, panelsTable } from "@workspace/db";
import { fetchDeviceSms, fetchPanelDevices, type FirebaseDevice, type FirebaseSmsMessage } from "../lib/firebase";
import { createMiniAppLicense } from "../lib/miniAppLicense";
import { isAuthed } from "./admin";
import {
  getMiniAppInventory,
  normalizeCarrier,
  normalizePhoneNumber,
  selectDeviceForCarrier,
  withTimeout,
} from "./miniapp";
import {
  COST_PER_OTP_CREDIT,
  WEB_PANEL_PLANS,
  adjustUserCredits,
  approveBillingOrderAtomic,
  attachOrderQr,
  createBillingOrder,
  decryptGmailSecret,
  detectNewOtpMessage,
  encryptGmailSecret,
  ensureBillingAndApiSchema,
  ensureBotUserByTelegramId,
  fetchRecentGmailPaymentEmails,
  findBillingOrderById,
  getPublicAppBaseUrl,
  gmailSyncState,
  hashApiKey,
  isPermanentExpiry,
  listBillingOrders,
  listCreditTransactions,
  normalizeCreditPacks,
  parsePaymentCreditEmail,
  publicBillingConfig,
  readBillingConfig,
  refreshOwnerCard,
  rejectBillingOrder,
  runGmailPaymentSync,
  serializeApiAccessRow,
  serializeOrder,
  smsFingerprint,
  startGmailAutoVerifyPoller,
  writeBillingSetting,
} from "../lib/billing";

const router: IRouter = Router();

// Start Gmail IMAP auto-verify background poller safely once
startGmailAutoVerifyPoller();

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => {
      const status = Number((err as { status?: number })?.status) || 500;
      res.status(status).json({ error: err instanceof Error ? err.message : "Internal error" });
    });
  };
}

function adminOnly(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthed(req)) {
    res.status(401).json({ error: "Admin login required" });
    return;
  }
  next();
}

function sanitizeTgId(raw: unknown): string {
  return String(raw || "").trim().replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 64);
}

function getCallerTelegramId(req: Request): string {
  const header = req.headers["x-miniapp-user"];
  const val = Array.isArray(header) ? header[0] : header;
  return sanitizeTgId(val) || (isAuthed(req) ? (process.env.OWNER_CHAT_ID || "8210676512") : "");
}

// ─── Customer Billing & Web Panel Checkout Endpoints ─────────────────────────

router.get("/api/credits/summary", asyncRoute(async (req, res) => {
  await ensureBillingAndApiSchema();
  const tgId = getCallerTelegramId(req);
  if (!tgId) {
    res.status(401).json({ error: "Missing user identity header" });
    return;
  }
  const cfg = await readBillingConfig();
  const user = await ensureBotUserByTelegramId(tgId);
  const [orders, transactions] = await Promise.all([
    listBillingOrders({ telegramId: user.telegramId, limit: 30 }),
    listCreditTransactions({ telegramId: user.telegramId, limit: 40 }),
  ]);
  const pendingRaw = orders.find((o) => o?.status === "pending") || null;
  const activeOrder = pendingRaw ? await attachOrderQr(pendingRaw, cfg) : null;
  const exp = user.webPanelExpiresAt ? new Date(user.webPanelExpiresAt) : null;
  const hasWebPanel = Boolean(exp && exp.getTime() > Date.now());
  res.json({
    telegramId: user.telegramId,
    balance: Number(user.smsCredits || 0),
    webPanelActive: hasWebPanel,
    webPanelPermanent: isPermanentExpiry(exp),
    webPanelExpiresAt: exp ? exp.toISOString() : null,
    config: publicBillingConfig(cfg),
    plans: WEB_PANEL_PLANS,
    activeOrder,
    orders,
    transactions,
  });
}));

router.post("/api/credits/orders", asyncRoute(async (req, res) => {
  const tgId = getCallerTelegramId(req) || sanitizeTgId(req.body?.telegramId);
  if (!tgId) {
    res.status(401).json({ error: "Missing user identity" });
    return;
  }
  const orderType = req.body?.orderType === "web_panel" ? "web_panel" : "credits";
  const created = await createBillingOrder({
    telegramId: tgId,
    orderType,
    packId: typeof req.body?.packId === "string" ? req.body.packId : "",
    customRupees: req.body?.customRupees,
    planId: typeof req.body?.planId === "string" ? req.body.planId : "",
  });
  res.status(201).json(created);
}));

router.get("/api/credits/orders/:id", asyncRoute(async (req, res) => {
  const tgId = getCallerTelegramId(req);
  const row = await findBillingOrderById(String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (!isAuthed(req) && row.telegram_id !== tgId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const cfg = await readBillingConfig();
  const base = serializeOrder(row) as Record<string, unknown>;
  if (row.status === "verified" && row.order_type === "web_panel") {
    const [u] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, row.telegram_id));
    if (u?.webPanelExpiresAt && u.webPanelExpiresAt > new Date()) {
      const license = createMiniAppLicense(u.telegramId, u.webPanelExpiresAt);
      base.license = license;
      base.webUrl = `${getPublicAppBaseUrl()}/miniapp?license=${encodeURIComponent(license)}`;
      base.webPanelExpiresAt = u.webPanelExpiresAt.toISOString();
      base.permanent = isPermanentExpiry(u.webPanelExpiresAt);
    }
  }
  const order = row.status === "pending" ? await attachOrderQr(base, cfg) : base;
  res.json({ order, gmailState: gmailSyncState });
}));

router.post("/api/credits/orders/:id/verify", asyncRoute(async (req, res) => {
  const tgId = getCallerTelegramId(req);
  const row = await findBillingOrderById(String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (!isAuthed(req) && row.telegram_id !== tgId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const utr = String(req.body?.utr || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 32);
  if (utr && row.status === "pending") {
    await pool.query("UPDATE billing_orders SET submitted_utr = $1, updated_at = now() WHERE id = $2", [utr, row.id]);
  }
  if (row.status === "pending") {
    await runGmailPaymentSync({ force: true, trigger: "customer_verify" });
  }
  const fresh = await findBillingOrderById(String(req.params.id));
  if (!fresh) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  const cfg = await readBillingConfig();
  const base = serializeOrder(fresh) as Record<string, unknown>;
  const [u] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, fresh.telegram_id));
  if (fresh.status === "verified" && fresh.order_type === "web_panel" && u?.webPanelExpiresAt) {
    const license = createMiniAppLicense(u.telegramId, u.webPanelExpiresAt);
    base.license = license;
    base.webUrl = `${getPublicAppBaseUrl()}/miniapp?license=${encodeURIComponent(license)}`;
    base.webPanelExpiresAt = u.webPanelExpiresAt.toISOString();
    base.permanent = isPermanentExpiry(u.webPanelExpiresAt);
  }
  res.json({
    verified: fresh.status === "verified",
    order: fresh.status === "pending" ? await attachOrderQr(base, cfg) : base,
    balance: Number(u?.smsCredits || 0),
    gmailState: gmailSyncState,
    supportUrl: publicBillingConfig(cfg).supportUrl,
  });
}));

router.post("/api/credits/orders/:id/cancel", asyncRoute(async (req, res) => {
  const tgId = getCallerTelegramId(req);
  const row = await findBillingOrderById(String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (!isAuthed(req) && row.telegram_id !== tgId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (row.status === "verified") {
    res.status(409).json({ error: "Order is already verified" });
    return;
  }
  await pool.query("UPDATE billing_orders SET status = 'cancelled', updated_at = now() WHERE id = $1", [row.id]);
  refreshOwnerCard(row.id);
  const fresh = await findBillingOrderById(String(req.params.id));
  res.json({ ok: true, order: serializeOrder(fresh) });
}));

// ─── Admin Billing, Gmail Auto-Verify & Credit Management Endpoints ──────────

router.get("/api/admin/billing/config", adminOnly, asyncRoute(async (_req, res) => {
  const cfg = await readBillingConfig();
  res.json({ config: publicBillingConfig(cfg, { includeStaticQr: true }), gmailState: gmailSyncState });
}));

router.put("/api/admin/billing/upi", adminOnly, asyncRoute(async (req, res) => {
  const upiId = String(req.body?.upiId || "").trim();
  if (upiId && !/^[^\s@]+@[^\s@]+$/.test(upiId)) {
    res.status(400).json({ error: "Enter a valid UPI ID (e.g. yourname@fam)" });
    return;
  }
  const payeeName = String(req.body?.payeeName || "AnneBella TempSMS").trim().slice(0, 60);
  const supportTelegram = String(req.body?.supportTelegram || "@indiaAicoder").trim().slice(0, 60);
  const useUniquePaise = req.body?.useUniquePaise === undefined ? true : Boolean(req.body.useUniquePaise);
  const orderExpiryMinutes = Math.max(5, Math.min(120, Math.round(Number(req.body?.orderExpiryMinutes) || 20)));
  const minCustomRupees = Math.max(1, Math.min(10000, Math.round(Number(req.body?.minCustomRupees) || 10)));
  const writes: Array<Promise<void>> = [
    writeBillingSetting("billing.upiId", upiId),
    writeBillingSetting("billing.payeeName", payeeName),
    writeBillingSetting("billing.supportTelegram", supportTelegram),
    writeBillingSetting("billing.useUniquePaise", String(useUniquePaise)),
    writeBillingSetting("billing.orderExpiryMinutes", String(orderExpiryMinutes)),
    writeBillingSetting("billing.minCustomRupees", String(minCustomRupees)),
  ];
  if (req.body?.packs !== undefined) {
    writes.push(writeBillingSetting("billing.creditPacks", JSON.stringify(normalizeCreditPacks(req.body.packs))));
  }
  if (req.body?.clearStaticQr === true) {
    writes.push(writeBillingSetting("billing.staticQrDataUrl", ""));
  } else if (typeof req.body?.staticQrDataUrl === "string" && req.body.staticQrDataUrl.startsWith("data:image/")) {
    writes.push(writeBillingSetting("billing.staticQrDataUrl", req.body.staticQrDataUrl.slice(0, 2_000_000)));
  }
  await Promise.all(writes);
  const cfg = await readBillingConfig();
  res.json({ ok: true, config: publicBillingConfig(cfg, { includeStaticQr: true }) });
}));

router.put("/api/admin/billing/gmail", adminOnly, asyncRoute(async (req, res) => {
  const cur = await readBillingConfig();
  const enabled = Boolean(req.body?.enabled);
  const user = String(req.body?.user ?? cur.gmail.user).trim();
  const rawAppPassword = String(req.body?.appPassword || "").replace(/\s+/g, "");
  const clearAppPassword = req.body?.clearAppPassword === true;
  const senderFilter = String(req.body?.senderFilter ?? cur.gmail.senderFilter).trim().slice(0, 300);
  const pollSeconds = Math.max(10, Math.min(300, Math.round(Number(req.body?.pollSeconds ?? cur.gmail.pollSeconds) || 15)));
  if (user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user)) {
    res.status(400).json({ error: "Enter a valid Gmail address" });
    return;
  }
  const writes = [
    writeBillingSetting("billing.gmailEnabled", String(enabled)),
    writeBillingSetting("billing.gmailUser", user),
    writeBillingSetting("billing.gmailSenderFilter", senderFilter),
    writeBillingSetting("billing.gmailPollSeconds", String(pollSeconds)),
  ];
  if (clearAppPassword || !user) writes.push(writeBillingSetting("billing.gmailAppPasswordEnc", ""));
  else if (rawAppPassword) writes.push(writeBillingSetting("billing.gmailAppPasswordEnc", encryptGmailSecret(rawAppPassword)));
  await Promise.all(writes);
  const cfg = await readBillingConfig();
  res.json({ ok: true, config: publicBillingConfig(cfg, { includeStaticQr: true }), gmailState: gmailSyncState });
}));

router.post("/api/admin/billing/gmail/test", adminOnly, asyncRoute(async (req, res) => {
  const cfg = await readBillingConfig();
  const gmailUser = String(req.body?.user || cfg.gmail.user).trim();
  const appPassword = String(req.body?.appPassword || "").replace(/\s+/g, "") || decryptGmailSecret(cfg.gmail.appPasswordEnc);
  const senderFilter = String(req.body?.senderFilter ?? cfg.gmail.senderFilter).trim();
  if (!gmailUser || !appPassword) {
    res.status(400).json({ error: "Enter Gmail address and 16-character Google App Password" });
    return;
  }
  const result = await fetchRecentGmailPaymentEmails({
    gmailUser,
    appPassword,
    senderFilter,
    lookbackHours: 72,
    maxMessages: 25,
  });
  res.json({
    ok: true,
    scannedCount: result.scannedCount,
    creditEmailsFound: result.emails.length,
    emails: result.emails.slice(0, 10),
    recentInbox: result.recentInbox.slice(0, 8),
  });
}));

router.post("/api/admin/billing/gmail/parse-sample", adminOnly, asyncRoute(async (req, res) => {
  const from = String(req.body?.from || "").trim();
  const subject = String(req.body?.subject || "").trim();
  const text = String(req.body?.text || "").trim();
  const html = String(req.body?.html || "").trim();
  if (!subject && !text && !html) {
    res.status(400).json({ error: "Enter a sample email subject or body to test" });
    return;
  }
  const parsed = parsePaymentCreditEmail({ from, subject, text, html, date: new Date() });
  res.json({ ok: true, matched: Boolean(parsed), parsed });
}));

router.post("/api/admin/billing/gmail/sync", adminOnly, asyncRoute(async (_req, res) => {
  const result = await runGmailPaymentSync({ force: true, trigger: "admin_manual" });
  res.json({ ...result, gmailState: gmailSyncState });
}));

router.get("/api/admin/credits/orders", adminOnly, asyncRoute(async (req, res) => {
  res.json(await listBillingOrders({ telegramId: null, limit: Number(req.query?.limit) || 150 }));
}));

router.post("/api/admin/credits/orders/:id/approve", adminOnly, asyncRoute(async (req, res) => {
  const result = await approveBillingOrderAtomic({
    orderId: String(req.params.id),
    source: "admin_manual",
    matchedUtr: String(req.body?.utr || "").trim().toUpperCase(),
    actor: "admin",
  });
  res.json({ ok: true, ...result });
}));

router.post("/api/admin/credits/orders/:id/reject", adminOnly, asyncRoute(async (req, res) => {
  const row = await findBillingOrderById(String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (row.status === "verified") {
    res.status(409).json({ error: "Order is already verified" });
    return;
  }
  await rejectBillingOrder(row.id, "admin_manual");
  const fresh = await findBillingOrderById(String(req.params.id));
  res.json({ ok: true, order: serializeOrder(fresh) });
}));

router.post("/api/admin/users/:id/credits", adminOnly, asyncRoute(async (req, res) => {
  const hasSet = req.body?.setBalance !== undefined && req.body?.setBalance !== null && String(req.body.setBalance).trim() !== "";
  const hasDelta = req.body?.delta !== undefined && req.body?.delta !== null && String(req.body.delta).trim() !== "";
  if (!hasSet && !hasDelta) {
    res.status(400).json({ error: "Provide delta (e.g. +100 or -10) or setBalance" });
    return;
  }
  const result = await adjustUserCredits(String(req.params.id), {
    delta: hasDelta ? Number(req.body.delta) : null,
    setBalance: hasSet ? Number(req.body.setBalance) : null,
    txType: "admin_adjustment",
    note: String(req.body?.note || "Admin credit update").trim(),
    createdBy: "admin",
  });
  res.json({ ok: true, ...result });
}));

// ─── API Keys Management (Admin = all keys, Mini App user = own keys) ───────

router.get("/api/api-keys", asyncRoute(async (req, res) => {
  await ensureBillingAndApiSchema();
  const admin = isAuthed(req);
  const callerTg = getCallerTelegramId(req);
  if (!admin && !callerTg) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const filterOwner = admin && req.query?.scope !== "self" ? null : callerTg;
  const rows = await pool.query(
    `SELECT k.id, k.name, k.key_prefix, k.number_limit, k.used_count, k.request_limit, k.request_count,
            k.is_active, k.owner_telegram_id, k.expires_at, k.created_at,
            COALESCE(u.sms_credits, 0)::integer AS owner_credits,
            COALESCE(u.first_name, 'User') AS owner_name,
            (SELECT count(*) FROM api_number_access a WHERE a.api_key_id = k.id)::integer AS total_claims,
            (SELECT count(*) FROM api_number_access a WHERE a.api_key_id = k.id AND (a.status = 'used' OR a.billed = true))::integer AS otp_used_count,
            (SELECT count(*) FROM api_number_access a WHERE a.api_key_id = k.id AND a.billed = true)::integer AS credits_spent,
            (SELECT count(*) FROM api_number_access a WHERE a.api_key_id = k.id AND a.status = 'active' AND COALESCE(a.billed, false) = false)::integer AS active_count,
            (SELECT count(*) FROM api_number_access a WHERE a.api_key_id = k.id AND a.status = 'cancelled')::integer AS cancelled_count
     FROM api_keys k
     LEFT JOIN bot_users u ON u.telegram_id = k.owner_telegram_id
     WHERE ($1::text IS NULL OR k.owner_telegram_id = $1)
     ORDER BY k.created_at DESC`,
    [filterOwner],
  );
  res.json(rows.rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    keyPrefix: r.key_prefix,
    numberLimit: Number(r.number_limit || 0),
    usedCount: Number(r.used_count || 0),
    requestLimit: Number(r.request_limit || 0),
    requestCount: Number(r.request_count || 0),
    isActive: Boolean(r.is_active),
    ownerTelegramId: r.owner_telegram_id,
    ownerName: r.owner_name,
    ownerCredits: Number(r.owner_credits || 0),
    totalClaims: Number(r.total_claims || 0),
    otpUsedCount: Number(r.otp_used_count || 0),
    creditsSpent: Number(r.credits_spent || 0),
    activeCount: Number(r.active_count || 0),
    cancelledCount: Number(r.cancelled_count || 0),
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
  })));
}));

router.post("/api/api-keys", asyncRoute(async (req, res) => {
  await ensureBillingAndApiSchema();
  const admin = isAuthed(req);
  const callerTg = getCallerTelegramId(req);
  if (!admin && !callerTg) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const ownerTg = admin && req.body?.ownerTelegramId ? sanitizeTgId(req.body.ownerTelegramId) : callerTg;
  const user = await ensureBotUserByTelegramId(ownerTg);
  const name = String(req.body?.name || "API Client").trim().slice(0, 64) || "API Client";
  const numberLimit = Math.max(1, Math.min(1_000_000, Math.round(Number(req.body?.numberLimit) || 1000)));
  const requestLimit = Math.max(1, Math.min(10_000_000, Math.round(Number(req.body?.requestLimit) || 10000)));
  const days = Number(req.body?.expiresInDays || 0);
  const expiresAt = Number.isFinite(days) && days > 0 ? new Date(Date.now() + days * 86400_000) : null;

  const rawKey = `abs_${crypto.randomBytes(20).toString("hex")}`;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = rawKey.slice(0, 12);

  const ins = await pool.query(
    `INSERT INTO api_keys (name, key_hash, key_prefix, number_limit, request_limit, owner_telegram_id, owner_user_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [name, keyHash, keyPrefix, numberLimit, requestLimit, user.telegramId, user.id, expiresAt],
  );
  const row = ins.rows[0];
  res.status(201).json({
    id: String(row.id),
    name: row.name,
    apiKey: rawKey,
    keyPrefix: row.key_prefix,
    ownerTelegramId: row.owner_telegram_id,
    ownerCredits: Number(user.smsCredits || 0),
    numberLimit: Number(row.number_limit),
    requestLimit: Number(row.request_limit),
    isActive: true,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  });
}));

router.patch("/api/api-keys/:id", asyncRoute(async (req, res) => {
  await ensureBillingAndApiSchema();
  const admin = isAuthed(req);
  const callerTg = getCallerTelegramId(req);
  if (!admin && !callerTg) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const idNum = Number(req.params.id);
  const existing = await pool.query("SELECT * FROM api_keys WHERE id = $1", [idNum]);
  const key = existing.rows[0];
  if (!key) {
    res.status(404).json({ error: "API key not found" });
    return;
  }
  if (!admin && key.owner_telegram_id !== callerTg) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const isActive = req.body?.active !== undefined ? Boolean(req.body.active) : Boolean(req.body?.isActive ?? key.is_active);
  const upd = await pool.query("UPDATE api_keys SET is_active = $1 WHERE id = $2 RETURNING *", [isActive, idNum]);
  res.json({ ok: true, id: String(upd.rows[0].id), isActive: Boolean(upd.rows[0].is_active) });
}));

router.delete("/api/api-keys/:id", asyncRoute(async (req, res) => {
  await ensureBillingAndApiSchema();
  const admin = isAuthed(req);
  const callerTg = getCallerTelegramId(req);
  if (!admin && !callerTg) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const idNum = Number(req.params.id);
  const existing = await pool.query("SELECT * FROM api_keys WHERE id = $1", [idNum]);
  const key = existing.rows[0];
  if (!key) {
    res.status(404).json({ error: "API key not found" });
    return;
  }
  if (!admin && key.owner_telegram_id !== callerTg) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  await pool.query("DELETE FROM api_keys WHERE id = $1", [idNum]);
  res.json({ ok: true });
}));

// ─── Public Pay-per-OTP REST API (/public-api/v1/*) ──────────────────────────

type ApiKeyRow = {
  id: string;
  name: string;
  key_prefix: string;
  number_limit: number;
  used_count: number;
  request_limit: number;
  request_count: number;
  is_active: boolean;
  owner_telegram_id: string;
  expires_at: Date | string | null;
};

type AuthedApiRequest = Request & { apiKey?: ApiKeyRow };

async function authenticatePublicApi(req: AuthedApiRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    await ensureBillingAndApiSchema();
    const hdr = req.headers["x-api-key"] || (typeof req.headers.authorization === "string" ? req.headers.authorization.replace(/^Bearer\s+/i, "") : "");
    const rawKey = String(Array.isArray(hdr) ? hdr[0] : hdr || req.query?.apiKey || "").trim();
    if (!rawKey) {
      res.status(401).json({ error: "Missing x-api-key header" });
      return;
    }
    const found = await pool.query<ApiKeyRow>("SELECT * FROM api_keys WHERE key_hash = $1", [hashApiKey(rawKey)]);
    const key = found.rows[0];
    if (!key) {
      res.status(401).json({ error: "Invalid API key" });
      return;
    }
    if (!key.is_active) {
      res.status(403).json({ error: "API key is revoked" });
      return;
    }
    if (key.expires_at && new Date(key.expires_at).getTime() <= Date.now()) {
      res.status(403).json({ error: "API key has expired" });
      return;
    }
    if (Number(key.request_count) >= Number(key.request_limit)) {
      res.status(429).json({ error: "Request quota exhausted" });
      return;
    }
    await pool.query("UPDATE api_keys SET request_count = request_count + 1 WHERE id = $1", [key.id]);
    req.apiKey = key;
    next();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Auth error" });
  }
}

router.get("/public-api/v1/status", authenticatePublicApi, asyncRoute(async (req: AuthedApiRequest, res) => {
  const key = req.apiKey!;
  const [inv, userRes, countsRes] = await Promise.all([
    getMiniAppInventory({ background: true, allowEmpty: true }),
    db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, key.owner_telegram_id)),
    pool.query(
      `SELECT
        count(*)::integer AS total,
        count(*) FILTER (WHERE status = 'active')::integer AS active,
        count(*) FILTER (WHERE status = 'used' OR billed = true)::integer AS used,
        count(*) FILTER (WHERE status = 'cancelled')::integer AS cancelled,
        count(*) FILTER (WHERE billed = true)::integer AS billed
       FROM api_number_access WHERE api_key_id = $1`,
      [key.id],
    ),
  ]);
  const owner = userRes[0];
  const counts = countsRes.rows[0] || {};
  res.json({
    ok: true,
    billingModel: "pay_per_otp",
    costPerOtpCredit: COST_PER_OTP_CREDIT,
    credits: Number(owner?.smsCredits || 0),
    key: {
      name: key.name,
      prefix: key.key_prefix,
      requestsUsed: Number(key.request_count) + 1,
      requestLimit: Number(key.request_limit),
    },
    usage: {
      totalClaims: Number(counts.total || 0),
      active: Number(counts.active || 0),
      used: Number(counts.used || 0),
      cancelled: Number(counts.cancelled || 0),
      creditsSpent: Number(counts.billed || 0),
    },
    pool: {
      totalDevices: inv.devices.length,
      onlineDevices: inv.devices.filter((d) => d.status).length,
      ready: inv.ready,
    },
  });
}));

router.post("/public-api/v1/numbers/claim", authenticatePublicApi, asyncRoute(async (req: AuthedApiRequest, res) => {
  const key = req.apiKey!;
  const carrier = normalizeCarrier(req.body?.carrier);
  const owner = await ensureBotUserByTelegramId(key.owner_telegram_id);
  if (Number(owner.smsCredits || 0) < COST_PER_OTP_CREDIT) {
    res.status(402).json({
      error: "Insufficient credits. Recharge on Payments page (₹1 = 1 Credit). 1 Credit is charged ONLY when an OTP arrives.",
      code: "INSUFFICIENT_CREDITS",
      credits: Number(owner.smsCredits || 0),
    });
    return;
  }

  const inv = await getMiniAppInventory({ background: false, allowEmpty: false });
  const prevRes = await pool.query("SELECT phone_number, status, otp_received, billed, claimed_at FROM api_number_access WHERE api_key_id = $1", [key.id]);
  const blocked = new Set<string>();
  const nowMs = Date.now();
  for (const r of prevRes.rows) {
    const norm = normalizePhoneNumber(r.phone_number);
    if (!norm) continue;
    const st = String(r.status || "active").toLowerCase();
    if (st === "used" || st === "cancelled" || r.otp_received || r.billed) { blocked.add(norm); continue; }
    if (st === "active" && r.claimed_at && nowMs - new Date(r.claimed_at).getTime() < 15 * 60_000) blocked.add(norm);
  }

  let picked: { device: FirebaseDevice; phone: string } | null = null;
  const online = inv.devices.filter((d) => d.status).sort((a, b) => (b.lastSmsTimestampMs || 0) - (a.lastSmsTimestampMs || 0));
  for (const d of online) {
    const m = selectDeviceForCarrier(d, carrier, blocked);
    if (m) { picked = { device: d, phone: m.phoneNumber }; break; }
  }
  if (!picked) {
    res.status(404).json({ error: `No fresh online ${carrier === "all" ? "" : carrier.toUpperCase() + " "}number available right now.`, code: "NO_NUMBERS" });
    return;
  }

  // Capture baseline SMS fingerprints so only NEW OTPs trigger billing!
  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, picked.device.panelId));
  let baselineSms: FirebaseSmsMessage[] = Array.isArray(picked.device.sms) ? picked.device.sms : [];
  if (panel) {
    const live = await withTimeout(fetchDeviceSms(panel.firebaseUrl, panel.secretKey, picked.device.id), 4000, [] as FirebaseSmsMessage[]);
    if (live.length) baselineSms = live;
  }
  const baselineKeys = baselineSms.slice(0, 80).map((m) => smsFingerprint(m));
  const accessToken = `acc_${crypto.randomBytes(14).toString("hex")}`;

  const ins = await pool.query(
    `INSERT INTO api_number_access (api_key_id, access_token, panel_id, device_id, phone_number, carrier, status, baseline_sms_keys)
     VALUES ($1,$2,$3,$4,$5,$6,'active',$7) RETURNING *`,
    [key.id, accessToken, picked.device.panelId, picked.device.id, picked.phone, carrier, JSON.stringify(baselineKeys)],
  );
  await pool.query("UPDATE api_keys SET used_count = used_count + 1 WHERE id = $1", [key.id]);
  res.status(201).json({
    ok: true,
    billingNote: "0 credits charged on claim. 1 credit is deducted automatically ONLY when a new OTP arrives.",
    credits: Number(owner.smsCredits || 0),
    ...serializeApiAccessRow(ins.rows[0]),
  });
}));

router.get("/public-api/v1/numbers/:accessId/sms", authenticatePublicApi, asyncRoute(async (req: AuthedApiRequest, res) => {
  const key = req.apiKey!;
  const found = await pool.query("SELECT * FROM api_number_access WHERE access_token = $1 AND api_key_id = $2", [String(req.params.accessId), key.id]);
  let row = found.rows[0];
  if (!row) {
    res.status(404).json({ error: "Access ID not found" });
    return;
  }
  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, Number(row.panel_id)));
  if (!panel) {
    res.status(404).json({ error: "Panel no longer available" });
    return;
  }
  const messages = await withTimeout(fetchDeviceSms(panel.firebaseUrl, panel.secretKey, String(row.device_id)), 6000, [] as FirebaseSmsMessage[]);

  let billedNow = false;
  let newBalance: number | null = null;
  if (!row.billed && row.status === "active") {
    let baselineKeys: string[] = [];
    try { baselineKeys = JSON.parse(String(row.baseline_sms_keys || "[]")); } catch { baselineKeys = []; }
    const claimedMs = row.claimed_at ? new Date(row.claimed_at).getTime() : 0;
    const hit = detectNewOtpMessage(messages, baselineKeys, claimedMs);
    if (hit) {
      try {
        const debit = await adjustUserCredits(key.owner_telegram_id, {
          delta: -COST_PER_OTP_CREDIT,
          txType: "api_otp_used",
          referenceId: String(row.access_token),
          note: `OTP received on ${row.phone_number} (${hit.code})`,
          createdBy: "public_api",
        });
        newBalance = debit.balanceAfter;
        billedNow = true;
        const upd = await pool.query(
          `UPDATE api_number_access
           SET status = 'used', otp_received = true, otp_code = $1, otp_text = $2,
               otp_received_at = now(), billed = true, billed_credits = $3, billed_at = now(), updated_at = now()
           WHERE id = $4 AND billed = false RETURNING *`,
          [hit.code, hit.text.slice(0, 500), COST_PER_OTP_CREDIT, row.id],
        );
        if (upd.rows[0]) row = upd.rows[0];
      } catch {
        // Record OTP even if balance dropped to 0 concurrently
        const upd = await pool.query(
          `UPDATE api_number_access SET status = 'used', otp_received = true, otp_code = $1, otp_text = $2, otp_received_at = now(), updated_at = now()
           WHERE id = $3 RETURNING *`,
          [hit.code, hit.text.slice(0, 500), row.id],
        );
        if (upd.rows[0]) row = upd.rows[0];
      }
    }
  }

  res.json({
    ok: true,
    ...serializeApiAccessRow(row),
    billedNow,
    ...(newBalance !== null ? { creditsRemaining: newBalance } : {}),
    total: messages.length,
    messages: messages.slice(0, 50),
  });
}));

async function handlePublicHistory(req: AuthedApiRequest, res: Response) {
  const key = req.apiKey!;
  const status = String(req.query?.status || "all").toLowerCase();
  const limit = Math.max(1, Math.min(500, Number(req.query?.limit) || 50));
  const result = await pool.query(
    `SELECT * FROM api_number_access WHERE api_key_id = $1 ${["active", "used", "cancelled"].includes(status) ? "AND status = $2" : ""} ORDER BY created_at DESC LIMIT $${["active", "used", "cancelled"].includes(status) ? 3 : 2}`,
    ["active", "used", "cancelled"].includes(status) ? [key.id, status, limit] : [key.id, limit],
  );
  res.json({ ok: true, count: result.rows.length, items: result.rows.map((r) => serializeApiAccessRow(r)) });
}

router.get("/public-api/v1/history", authenticatePublicApi, asyncRoute(handlePublicHistory));
router.get("/public-api/v1/numbers", authenticatePublicApi, asyncRoute(handlePublicHistory));

router.get("/public-api/v1/numbers/:accessId", authenticatePublicApi, asyncRoute(async (req: AuthedApiRequest, res) => {
  const key = req.apiKey!;
  const found = await pool.query("SELECT * FROM api_number_access WHERE access_token = $1 AND api_key_id = $2", [String(req.params.accessId), key.id]);
  const row = found.rows[0];
  if (!row) {
    res.status(404).json({ error: "Access ID not found" });
    return;
  }
  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, Number(row.panel_id)));
  let liveOnline = false;
  if (panel) {
    const devs = await withTimeout(fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name), 5000, [] as FirebaseDevice[]);
    const dev = devs.find((d) => d.id === row.device_id);
    liveOnline = Boolean(dev?.status);
  }
  res.json({ ok: true, liveOnline, ...serializeApiAccessRow(row) });
}));

async function handlePublicCancel(req: AuthedApiRequest, res: Response) {
  const key = req.apiKey!;
  const found = await pool.query("SELECT * FROM api_number_access WHERE access_token = $1 AND api_key_id = $2", [String(req.params.accessId), key.id]);
  const row = found.rows[0];
  if (!row) {
    res.status(404).json({ error: "Access ID not found" });
    return;
  }
  if (row.billed || row.status === "used") {
    res.status(409).json({ error: "Cannot cancel an already billed/used OTP number" });
    return;
  }
  const upd = await pool.query(
    "UPDATE api_number_access SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1 RETURNING *",
    [row.id],
  );
  res.json({ ok: true, chargedCredits: 0, ...serializeApiAccessRow(upd.rows[0]) });
}

router.post("/public-api/v1/numbers/:accessId/cancel", authenticatePublicApi, asyncRoute(handlePublicCancel));
router.delete("/public-api/v1/numbers/:accessId", authenticatePublicApi, asyncRoute(handlePublicCancel));

async function handlePublicStatusUpdate(req: AuthedApiRequest, res: Response) {
  const key = req.apiKey!;
  const targetStatus = String(req.body?.status || "").trim().toLowerCase();
  if (!["active", "used", "cancelled"].includes(targetStatus)) {
    res.status(400).json({ error: "status must be active, used, or cancelled" });
    return;
  }
  const found = await pool.query("SELECT * FROM api_number_access WHERE access_token = $1 AND api_key_id = $2", [String(req.params.accessId), key.id]);
  const row = found.rows[0];
  if (!row) {
    res.status(404).json({ error: "Access ID not found" });
    return;
  }
  const upd = await pool.query(
    `UPDATE api_number_access SET status = $1, cancelled_at = CASE WHEN $1 = 'cancelled' THEN now() ELSE cancelled_at END, updated_at = now() WHERE id = $2 RETURNING *`,
    [targetStatus, row.id],
  );
  res.json({ ok: true, ...serializeApiAccessRow(upd.rows[0]) });
}

router.patch("/public-api/v1/numbers/:accessId", authenticatePublicApi, asyncRoute(handlePublicStatusUpdate));
router.post("/public-api/v1/numbers/:accessId/status", authenticatePublicApi, asyncRoute(handlePublicStatusUpdate));

export default router;
