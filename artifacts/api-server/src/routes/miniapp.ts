import { Router, type IRouter, type Request } from "express";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import { eq } from "drizzle-orm";
import { db, botUsersTable, panelsTable } from "@workspace/db";
import { verifyMiniAppLicense } from "../lib/miniAppLicense";
import { WEB_PANEL_PLANS, isPermanentExpiry } from "../lib/billing";
import {
  extractPhoneFromSms,
  fetchDeviceSms,
  fetchPanelDevices,
  sendSmsViaFirebase,
  setCallForwardingViaFirebase,
  type FirebaseDevice,
  type FirebaseSmsMessage,
} from "../lib/firebase";

const router: IRouter = Router();
const FREE_START_CREDITS = 100;
const NUMBER_PURCHASE_CREDITS = 5;
const WEB_PANEL_MIN_CREDITS = 1000;
const PUBLIC_DIR = "/root/tempsmsbot/artifacts/api-server/public";
const HISTORY_FILE = "/root/tempsmsbot/artifacts/api-server/miniapp-history.json";
const MAX_HISTORY_RECORDS = 2000;
const INVENTORY_TTL_MS = 20_000;
const PANEL_FETCH_TIMEOUT_MS = 7_000;
const SMS_FETCH_TIMEOUT_MS = 6_000;
const OTP_VERIFY_DEFAULT_MINUTES = 120;
const SCAN_CONCURRENCY = 6;
const CARRIER_FILTERS = ["all", "jio", "airtel", "bsnl", "vi", "idea", "other"] as const;

type HistoryRecord = {
  id: number;
  owner_id: string;
  panel_id: number;
  panel_name: string;
  device_id: string;
  device_name: string;
  phone_number: string;
  was_online: boolean;
  is_saved: boolean;
  usage_status: "new" | "used" | "unused";
  used_at: string;
  live_status?: "online" | "offline" | "checking" | "unknown";
  live_online?: boolean;
  live_checked_at?: string | null;
  live_last_seen?: string | null;
  live_device?: Record<string, unknown> | null;
};

type TelegramMiniUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
};

type SelectedCarrierMatch = {
  phoneNumber: string;
  selectedCarrier: string;
  selectedSimSlot: number;
};

type CachedInventory = {
  devices: FirebaseDevice[];
  updatedAt: number;
  ready: boolean;
  refreshing: boolean;
  completed: number;
  total: number;
  error: string;
};

const inventoryCache: CachedInventory = {
  devices: [],
  updatedAt: 0,
  ready: false,
  refreshing: false,
  completed: 0,
  total: 0,
  error: "",
};
let activeRefreshPromise: Promise<void> | null = null;

// ─── Persistent Mini App history (isolated from bot numbers-history.json) ────

function loadHistoryRecords(): HistoryRecord[] {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return [];
    const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_HISTORY_RECORDS).map((item) => ({
      ...item,
      owner_id: sanitizeOwnerId(item?.owner_id),
      usage_status: ["new", "used", "unused"].includes(item?.usage_status) ? item.usage_status : "new",
      is_saved: Boolean(item?.is_saved),
      was_online: Boolean(item?.was_online),
    }));
  } catch {
    return [];
  }
}

const historyRecords: HistoryRecord[] = loadHistoryRecords();

function saveHistoryRecords(): void {
  try {
    if (historyRecords.length > MAX_HISTORY_RECORDS) {
      historyRecords.length = MAX_HISTORY_RECORDS;
    }
    const tmp = `${HISTORY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(historyRecords), "utf8");
    fs.renameSync(tmp, HISTORY_FILE);
  } catch {
    // Non-fatal persistence error; keep in-memory history intact.
  }
}

function sanitizeOwnerId(raw: unknown): string {
  const clean = String(raw || "").trim().replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 64);
  return clean || "default";
}

function getRequestOwnerId(req: Request): string {
  const header = req.headers["x-miniapp-user"];
  const value = Array.isArray(header) ? header[0] : header;
  return sanitizeOwnerId(value);
}

// ─── Helper functions (Bulk SMS parity) ──────────────────────────────────────

export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), Math.max(250, ms));
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

export function normalizePhoneNumber(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 7) return "";
  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    if (/^[6-9]\d{9}$/.test(last10)) return last10;
  }
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function normalizeCarrier(raw: unknown): (typeof CARRIER_FILTERS)[number] {
  const value = String(raw || "all").trim().toLowerCase();
  if (CARRIER_FILTERS.includes(value as (typeof CARRIER_FILTERS)[number])) {
    return value as (typeof CARRIER_FILTERS)[number];
  }
  return "all";
}

function detectCarrierKey(operatorRaw: string): string {
  const op = String(operatorRaw || "").toLowerCase();
  if (/\bjio\b|reliance/.test(op)) return "jio";
  if (/\bairtel\b|bharti/.test(op)) return "airtel";
  if (/\bbsnl\b|mtnl|cellone/.test(op)) return "bsnl";
  if (/\bidea\b/.test(op)) return "idea";
  if (/\bvi\b|vodafone|\bvoda\b/.test(op)) return "vi";
  return op.trim() ? "other" : "";
}

function carrierMatches(operatorRaw: string, wantedCarrier: string): boolean {
  if (wantedCarrier === "all") return true;
  const detected = detectCarrierKey(operatorRaw);
  if (wantedCarrier === "vi") return detected === "vi" || detected === "idea";
  if (wantedCarrier === "idea") return detected === "idea" || detected === "vi";
  if (wantedCarrier === "other") return !detected || detected === "other";
  return detected === wantedCarrier;
}

function resolveCandidatePhone(device: FirebaseDevice): string {
  const direct = normalizePhoneNumber(device.phoneNumber);
  if (direct) return direct;
  if (Array.isArray(device.sims)) {
    for (const sim of device.sims) {
      const simPhone = normalizePhoneNumber(sim?.phoneNumber);
      if (simPhone) return simPhone;
    }
  }
  if (Array.isArray(device.sms) && device.sms.length) {
    const extracted = extractPhoneFromSms(device.sms);
    const norm = normalizePhoneNumber(extracted);
    if (norm) return norm;
  }
  return "";
}

export function selectDeviceForCarrier(
  device: FirebaseDevice,
  carrier: string,
  excludedPhones: Set<string> = new Set(),
): SelectedCarrierMatch | null {
  const wanted = normalizeCarrier(carrier);
  const sims = Array.isArray(device.sims) ? device.sims : [];

  for (let i = 0; i < sims.length; i += 1) {
    const sim = sims[i];
    const norm = normalizePhoneNumber(sim?.phoneNumber);
    if (!norm || excludedPhones.has(norm)) continue;
    const op = sim?.operator || device.provider || "";
    if (carrierMatches(op, wanted)) {
      return {
        phoneNumber: norm,
        selectedCarrier: op || (wanted === "all" ? "SIM" : wanted.toUpperCase()),
        selectedSimSlot: i + 1,
      };
    }
  }

  const fallbackPhone = resolveCandidatePhone(device);
  if (!fallbackPhone || excludedPhones.has(fallbackPhone)) return null;
  const fallbackOp = device.provider || sims[0]?.operator || "";
  if (carrierMatches(fallbackOp, wanted)) {
    return {
      phoneNumber: fallbackPhone,
      selectedCarrier: fallbackOp || (wanted === "all" ? "Unknown" : wanted.toUpperCase()),
      selectedSimSlot: 1,
    };
  }
  return null;
}

const OTP_CONTEXT_RE = /\b(?:otp|one[\s-]?time|verification|verify|verified|security\s*code|login\s*code|log[\s-]?in|sign[\s-]?in|signin|passcode|pin|auth|code|confirm(?:ation)?|token|2fa|mfa)\b|<#>/i;
const OTP_DIGITS_RE = /(?:^|\D)(?:\d{4,8}|\d{3}[-\s]\d{3})(?:\D|$)/;

function isOtpMessage(msg: FirebaseSmsMessage): boolean {
  const text = String(msg?.text || "").trim();
  if (!text) return false;
  return OTP_CONTEXT_RE.test(text) && OTP_DIGITS_RE.test(text);
}

function findRecentOtp(messages: FirebaseSmsMessage[], maximumAgeMs: number): FirebaseSmsMessage | null {
  const cutoff = Date.now() - Math.max(60_000, maximumAgeMs);
  for (const msg of messages) {
    if (!isOtpMessage(msg)) continue;
    if (msg.timestampMs !== null && msg.timestampMs >= cutoff) return msg;
  }
  return null;
}

function getOwnerUsageMap(ownerId: string): Map<string, { lastUsedAtMs: number; lastId: number; count: number }> {
  const usage = new Map<string, { lastUsedAtMs: number; lastId: number; count: number }>();
  for (const row of historyRecords) {
    if (row.owner_id !== ownerId) continue;
    const norm = normalizePhoneNumber(row.phone_number);
    if (!norm) continue;
    const ts = Date.parse(String(row.used_at || "")) || 0;
    const existing = usage.get(norm);
    if (!existing) {
      usage.set(norm, { lastUsedAtMs: ts, lastId: Number(row.id) || 0, count: 1 });
    } else {
      const newer = ts > existing.lastUsedAtMs || (ts === existing.lastUsedAtMs && Number(row.id) > existing.lastId);
      usage.set(norm, {
        lastUsedAtMs: newer ? ts : existing.lastUsedAtMs,
        lastId: newer ? Number(row.id) || 0 : existing.lastId,
        count: existing.count + 1,
      });
    }
  }
  return usage;
}

function parseOtpOptions(body: Record<string, unknown> | undefined): { enabled: boolean; maximumAgeMs: number; windowMinutes: number } {
  const enabled = body?.otpVerify === undefined ? true : Boolean(body.otpVerify);
  const rawMin = Number(body?.otpWindowMinutes ?? OTP_VERIFY_DEFAULT_MINUTES);
  const windowMinutes = Number.isFinite(rawMin) && rawMin >= 1 && rawMin <= 10080 ? Math.round(rawMin) : OTP_VERIFY_DEFAULT_MINUTES;
  return { enabled, windowMinutes, maximumAgeMs: windowMinutes * 60_000 };
}

function deviceKey(device: FirebaseDevice): string {
  return `${device.panelId}:${device.id}`;
}

function formatAssignedDevice(
  device: FirebaseDevice,
  match: SelectedCarrierMatch,
  historyId: number,
  options: {
    repeatCount: number;
    repeatCycled: boolean;
    recentOtpVerified: boolean;
    latestOtpAt: string | null;
    usageStatus?: "new" | "used" | "unused";
    previousOutcomes?: Array<{ usage_status: "new" | "used" | "unused"; used_at: string }>;
    initialMessages?: FirebaseSmsMessage[];
  },
) {
  const devName = device.name || device.model || device.id;
  const sims = Array.isArray(device.sims) && device.sims.length
    ? device.sims.map((sim, idx) => ({
      slot: idx + 1,
      phoneNumber: normalizePhoneNumber(sim.phoneNumber) || sim.phoneNumber || "",
      carrier: sim.operator || "",
    }))
    : [{ slot: match.selectedSimSlot, phoneNumber: match.phoneNumber, carrier: match.selectedCarrier }];
  return {
    historyId,
    deviceId: device.id,
    phoneNumber: match.phoneNumber,
    deviceName: devName,
    panelId: device.panelId,
    panelName: device.panelName,
    online: Boolean(device.status),
    battery: device.battery ? String(device.battery).replace(/%$/, "") : "",
    totalSms: Number(device.totalSms || 0),
    latestSmsAt: device.lastSmsTimestampMs ? new Date(device.lastSmsTimestampMs).toISOString() : options.latestOtpAt,
    lastSeen: device.lastSeen || null,
    usageStatus: options.usageStatus || "new",
    previousOutcomes: options.previousOutcomes || [],
    repeatCount: options.repeatCount,
    repeatCycled: options.repeatCycled,
    recentOtpVerified: options.recentOtpVerified,
    manufacturer: device.manufacturer || (device.model && device.model !== "—" ? device.model.split(" ")[0] : ""),
    androidVersion: device.androidVersion || "",
    provider: match.selectedCarrier || device.provider || "",
    networkType: device.networkType || "",
    selectedCarrier: match.selectedCarrier,
    selectedSimSlot: match.selectedSimSlot,
    sims,
    ...(options.initialMessages ? { initialMessages: options.initialMessages } : {}),
  };
}

function historyPhoneMatches(device: FirebaseDevice | null | undefined, phoneNumber: string): boolean {
  const normalize = (value: unknown) => String(value || "").replace(/\D/g, "").slice(-10);
  const wanted = normalize(phoneNumber);
  if (!wanted || !device) return false;
  return normalize(device.phoneNumber) === wanted
    || (Array.isArray(device.sims) && device.sims.some((sim) => normalize(sim?.phoneNumber) === wanted));
}

function previousNumberOutcomes(
  phoneNumber: string,
  ownerId: string,
): { outcomes: Array<{ usage_status: "new" | "used" | "unused"; used_at: string }>; count: number } {
  const wanted = normalizePhoneNumber(phoneNumber);
  if (!wanted) return { outcomes: [], count: 0 };
  const matches = historyRecords
    .filter((item) => item.owner_id === ownerId && normalizePhoneNumber(item.phone_number) === wanted)
    .sort((a, b) => (Date.parse(String(b.used_at || "")) || 0) - (Date.parse(String(a.used_at || "")) || 0));
  return {
    outcomes: matches.slice(0, 3).map((item) => ({
      usage_status: item.usage_status || "new",
      used_at: item.used_at,
    })),
    count: matches.length,
  };
}

function createHistoryEntry(
  ownerId: string,
  device: Pick<FirebaseDevice, "panelId" | "panelName" | "id" | "name" | "model" | "status">,
  phoneNumber: string,
  saved = false,
): HistoryRecord {
  const id = Date.now() * 100 + Math.floor(Math.random() * 100);
  const record: HistoryRecord = {
    id,
    owner_id: ownerId,
    panel_id: device.panelId,
    panel_name: device.panelName,
    device_id: device.id,
    device_name: device.name || device.model || device.id,
    phone_number: phoneNumber,
    was_online: Boolean(device.status),
    is_saved: Boolean(saved),
    usage_status: "new",
    used_at: new Date().toISOString(),
  };
  historyRecords.unshift(record);
  saveHistoryRecords();
  return record;
}

// ─── Cached background panel inventory ───────────────────────────────────────

async function refreshMiniAppInventory(): Promise<void> {
  if (activeRefreshPromise) return activeRefreshPromise;
  activeRefreshPromise = (async () => {
    inventoryCache.refreshing = true;
    inventoryCache.error = "";
    try {
      const panels = await db.select().from(panelsTable).orderBy(panelsTable.createdAt);
      inventoryCache.total = panels.length;
      inventoryCache.completed = 0;
      const collected: FirebaseDevice[] = [];
      let cursor = 0;

      const workers = Array.from({ length: Math.min(SCAN_CONCURRENCY, Math.max(1, panels.length)) }, async () => {
        while (cursor < panels.length) {
          const panel = panels[cursor++];
          const devices = await withTimeout(
            fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name),
            PANEL_FETCH_TIMEOUT_MS,
            [] as FirebaseDevice[],
          );
          if (devices.length) collected.push(...devices);
          inventoryCache.completed += 1;
        }
      });

      await Promise.all(workers);
      inventoryCache.devices = collected;
      inventoryCache.updatedAt = Date.now();
      inventoryCache.ready = true;
    } catch (err) {
      inventoryCache.error = err instanceof Error ? err.message : "Inventory refresh failed";
    } finally {
      inventoryCache.refreshing = false;
      activeRefreshPromise = null;
    }
  })();
  return activeRefreshPromise;
}

export async function getMiniAppInventory({ background = false, allowEmpty = false } = {}): Promise<CachedInventory> {
  const isStale = !inventoryCache.ready || Date.now() - inventoryCache.updatedAt > INVENTORY_TTL_MS;
  if (isStale) {
    const task = refreshMiniAppInventory();
    if (!inventoryCache.ready && !allowEmpty) {
      await task;
    } else if (!background && !inventoryCache.ready) {
      await task;
    } else {
      void task.catch(() => undefined);
    }
  }
  return inventoryCache;
}

function buildCandidates(
  devices: FirebaseDevice[],
  carrier: string,
  excludedKeys: Set<string>,
  blockedPhones: Set<string>,
  usageMap: Map<string, { lastUsedAtMs: number; lastId: number; count: number }>,
  sortOldestFirst: boolean,
): Array<{ device: FirebaseDevice; match: SelectedCarrierMatch }> {
  const list: Array<{ device: FirebaseDevice; match: SelectedCarrierMatch }> = [];
  for (const device of devices) {
    if (!device.status) continue;
    if (excludedKeys.has(deviceKey(device))) continue;
    const match = selectDeviceForCarrier(device, carrier, blockedPhones);
    if (!match) continue;
    list.push({ device, match });
  }
  if (sortOldestFirst) {
    list.sort((a, b) => {
      const aUsage = usageMap.get(a.match.phoneNumber);
      const bUsage = usageMap.get(b.match.phoneNumber);
      if (!aUsage && bUsage) return -1;
      if (aUsage && !bUsage) return 1;
      if (aUsage && bUsage) {
        if (aUsage.lastUsedAtMs !== bUsage.lastUsedAtMs) return aUsage.lastUsedAtMs - bUsage.lastUsedAtMs;
        if (aUsage.lastId !== bUsage.lastId) return aUsage.lastId - bUsage.lastId;
      }
      return a.device.panelId - b.device.panelId || a.device.id.localeCompare(b.device.id);
    });
  } else {
    // Prefer devices with newest embedded SMS first for fastest OTP hits; shuffle slightly within equal freshness.
    list.sort((a, b) => (b.device.lastSmsTimestampMs || 0) - (a.device.lastSmsTimestampMs || 0));
  }
  return list;
}

async function verifyCandidateOtp(
  device: FirebaseDevice,
  panelMap: Map<number, typeof panelsTable.$inferSelect>,
  timeoutMs: number,
  maximumAgeMs: number,
): Promise<{ recentOtp: FirebaseSmsMessage | null; messages: FirebaseSmsMessage[] }> {
  let messages = Array.isArray(device.sms) ? device.sms : [];
  let recentOtp = findRecentOtp(messages, maximumAgeMs);
  if (!recentOtp) {
    const panel = panelMap.get(device.panelId);
    if (panel) {
      const fetched = await withTimeout(
        fetchDeviceSms(panel.firebaseUrl, panel.secretKey, device.id),
        Math.max(500, timeoutMs),
        [] as FirebaseSmsMessage[],
      );
      if (fetched.length) {
        messages = fetched;
        recentOtp = findRecentOtp(messages, maximumAgeMs);
      }
    }
  }
  return { recentOtp, messages: messages.slice(0, 100) };
}

function smsIdentity(msg: { sender?: string; timestampMs?: number | null; time?: string; text?: string; panelId?: number; deviceId?: string }): string {
  return `${msg.panelId ?? ""}:${msg.deviceId ?? ""}:${msg.sender || ""}|${msg.timestampMs || msg.time || ""}|${msg.text || ""}`;
}

// ─── Telegram Mini App Auth ──────────────────────────────────────────────────

function verifyTelegramInitData(initData: string): { ok: boolean; user?: TelegramMiniUser; error?: string } {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return { ok: false, error: "Bot token is not configured" };
  if (!initData) return { ok: false, error: "Telegram init data missing" };

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, error: "Telegram hash missing" };
  params.delete("hash");

  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => key + "=" + value)
    .join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const calculated = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
  const a = Buffer.from(calculated);
  const b = Buffer.from(hash);
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!valid) return { ok: false, error: "Telegram init data is invalid" };

  const userRaw = params.get("user");
  if (!userRaw) return { ok: false, error: "Telegram user missing" };
  try {
    const user = JSON.parse(userRaw) as TelegramMiniUser;
    return { ok: true, user };
  } catch {
    return { ok: false, error: "Telegram user data is invalid" };
  }
}

function referralCode(id: string): string {
  return "AB" + id.slice(-6) + Math.random().toString(36).slice(2, 6).toUpperCase();
}

// ─── Static Files ────────────────────────────────────────────────────────────

function sendPublicFile(fileName: string, contentType?: string) {
  return (_req: Request, res: any): void => {
    const file = path.join(PUBLIC_DIR, fileName);
    if (fs.existsSync(file)) {
      if (contentType) res.setHeader("Content-Type", contentType);
      res.sendFile(file);
      return;
    }
    res.status(404).end();
  };
}

router.get("/styles.css", sendPublicFile("styles.css", "text/css; charset=utf-8"));
router.get("/install.css", sendPublicFile("install.css", "text/css; charset=utf-8"));
router.get("/tempsms-theme.css", sendPublicFile("tempsms-theme.css", "text/css; charset=utf-8"));
router.get("/miniapp-ui.css", sendPublicFile("miniapp-ui.css", "text/css; charset=utf-8"));
router.get("/app-alerts.js", sendPublicFile("app-alerts.js", "application/javascript; charset=utf-8"));
router.get("/sms-batch.js", sendPublicFile("sms-batch.js", "application/javascript; charset=utf-8"));
router.get("/doraemon-message.mp3", sendPublicFile("doraemon-message.mp3", "audio/mpeg"));
router.get("/app-icon.svg", sendPublicFile("app-icon.svg", "image/svg+xml"));

router.get("/miniapp", (_req, res): void => {
  const file = path.join(PUBLIC_DIR, "miniapp.html");
  if (fs.existsSync(file)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.sendFile(file);
    return;
  }
  res.status(404).send("miniapp.html not found");
});

// ─── Telegram Profile Photo ──────────────────────────────────────────────────
// The page gets a signed link to our own server; the server fetches the photo from
// Telegram, so the bot token never reaches the browser.

const avatarCache = new Map<string, { at: number; type: string; buf: Buffer | null }>();
const AVATAR_TTL_MS = 6 * 60 * 60 * 1000;
const AVATAR_MISS_TTL_MS = 30 * 60 * 1000;

function avatarSig(telegramId: string): string {
  return crypto
    .createHmac("sha256", process.env.TELEGRAM_BOT_TOKEN || "no-token")
    .update(`avatar:${telegramId}`)
    .digest("hex")
    .slice(0, 24);
}

function avatarUrlFor(telegramId: string): string {
  return `/miniapp/api/avatar/${encodeURIComponent(telegramId)}?s=${avatarSig(telegramId)}`;
}

async function fetchTelegramAvatar(telegramId: string): Promise<{ type: string; buf: Buffer | null }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { type: "image/jpeg", buf: null };
  const api = `https://api.telegram.org/bot${token}`;
  try {
    const photosRes = await fetch(`${api}/getUserProfilePhotos?user_id=${encodeURIComponent(telegramId)}&limit=1`, { signal: AbortSignal.timeout(8000) });
    const photos = (await photosRes.json()) as { result?: { photos?: Array<Array<{ file_id: string; width?: number }>> } };
    const sizes = photos?.result?.photos?.[0];
    if (!Array.isArray(sizes) || !sizes.length) return { type: "image/jpeg", buf: null };
    const sorted = [...sizes].sort((a, b) => (a.width || 0) - (b.width || 0));
    const pick = sorted.find((s) => (s.width || 0) >= 160) || sorted[sorted.length - 1];
    const fileRes = await fetch(`${api}/getFile?file_id=${encodeURIComponent(pick.file_id)}`, { signal: AbortSignal.timeout(8000) });
    const file = (await fileRes.json()) as { result?: { file_path?: string } };
    const filePath = file?.result?.file_path;
    if (!filePath) return { type: "image/jpeg", buf: null };
    const imgRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(10000) });
    if (!imgRes.ok) return { type: "image/jpeg", buf: null };
    const ab = await imgRes.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > 3_000_000) return { type: "image/jpeg", buf: null };
    const headerType = imgRes.headers.get("content-type") || "";
    const type = headerType.startsWith("image/") ? headerType : (/\.png$/i.test(filePath) ? "image/png" : "image/jpeg");
    return { type, buf: Buffer.from(ab) };
  } catch {
    // Never log here: the request URLs contain the bot token.
    return { type: "image/jpeg", buf: null };
  }
}

router.get("/miniapp/api/avatar/:tid", async (req, res): Promise<void> => {
  const tid = String(req.params.tid || "");
  const sig = String(req.query.s || "");
  if (!/^\d{3,20}$/.test(tid)) {
    res.status(404).end();
    return;
  }
  const expected = avatarSig(tid);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    res.status(403).end();
    return;
  }
  const now = Date.now();
  let entry = avatarCache.get(tid);
  if (!entry || now - entry.at > (entry.buf ? AVATAR_TTL_MS : AVATAR_MISS_TTL_MS)) {
    const got = await fetchTelegramAvatar(tid);
    entry = { at: now, ...got };
    avatarCache.set(tid, entry);
    if (avatarCache.size > 3000) {
      const oldest = avatarCache.keys().next().value;
      if (oldest) avatarCache.delete(oldest);
    }
  }
  if (!entry.buf) {
    res.status(404).end();
    return;
  }
  res.setHeader("Content-Type", entry.type);
  res.setHeader("Cache-Control", "private, max-age=21600");
  res.end(entry.buf);
});

// ─── Profile Endpoint ────────────────────────────────────────────────────────

router.post("/miniapp/api/profile", async (req, res): Promise<void> => {
  const initData = typeof req.body?.initData === "string" ? req.body.initData : "";
  const license = typeof req.body?.license === "string" ? req.body.license.trim() : "";
  const adminKey = typeof req.body?.admin === "string" ? req.body.admin : (typeof req.query?.admin === "string" ? req.query.admin : "");

  if (!initData) {
    if (adminKey === "Papa" || req.query?.preview === "1") {
      const now = new Date();
      const expiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      res.json({
        id: 0,
        telegramId: "8210676512",
        firstName: "Admin / Preview",
        username: "PapaAdmin",
        referralCode: "ABPAPA",
        referralCount: 15,
        smsCredits: 1000,
        canGetNumber: true,
        canOpenWebPanel: true,
        isPermanent: false,
        sendSmsUnlocked: true,
        assignedDeviceId: null,
        assignedPanelId: null,
        createdAt: now.toISOString(),
        isBanned: false,
        webPanelExpiresAt: expiry.toISOString(),
        licenseExpiresAt: expiry.toISOString(),
        plans: WEB_PANEL_PLANS,
        isDemo: true,
      });
      return;
    }
    res.status(401).json({ error: "Open this mini app inside Telegram." });
    return;
  }

  const verified = verifyTelegramInitData(initData);
  if (!verified.ok || !verified.user) {
    res.status(401).json({ error: verified.error || "Telegram verification failed" });
    return;
  }

  const telegramId = String(verified.user.id);
  let [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
  if (!user) {
    [user] = await db
      .insert(botUsersTable)
      .values({
        telegramId,
        username: verified.user.username || null,
        firstName: verified.user.first_name || "User",
        referralCode: referralCode(telegramId),
        smsCredits: FREE_START_CREDITS,
      })
      .returning();
  }

  const now = new Date();
  const dbExpiry = user.webPanelExpiresAt && user.webPanelExpiresAt > now ? user.webPanelExpiresAt : null;
  const licenseResult = license ? verifyMiniAppLicense(license, telegramId) : { ok: false as const, error: "License missing" };
  const licExpiry = licenseResult.ok ? licenseResult.expiresAt : null;

  let activeExpiry: Date | null = null;
  if (dbExpiry && licExpiry) activeExpiry = dbExpiry > licExpiry ? dbExpiry : licExpiry;
  else activeExpiry = dbExpiry || licExpiry;

  if (!activeExpiry) {
    res.status(403).json({
      error: "Web Panel Access is locked. Choose a plan (Daily ₹199, Weekly ₹999, Monthly ₹2,999, or Permanent ₹9,999) to unlock.",
      code: "WEB_PANEL_LOCKED",
      telegramId: user.telegramId,
      firstName: user.firstName,
      smsCredits: user.smsCredits,
      plans: WEB_PANEL_PLANS,
    });
    return;
  }

  res.json({
    id: user.id,
    telegramId: user.telegramId,
    firstName: user.firstName,
    username: user.username,
    referralCode: user.referralCode,
    referralCount: user.referralCount,
    smsCredits: user.smsCredits,
    canGetNumber: user.smsCredits >= NUMBER_PURCHASE_CREDITS,
    canOpenWebPanel: true,
    isPermanent: isPermanentExpiry(activeExpiry),
    sendSmsUnlocked: user.sendSmsUnlocked,
    assignedDeviceId: user.assignedDeviceId,
    assignedPanelId: user.assignedPanelId,
    createdAt: user.createdAt.toISOString(),
    isBanned: user.isBanned,
    webPanelExpiresAt: activeExpiry.toISOString(),
    licenseExpiresAt: activeExpiry.toISOString(),
    plans: WEB_PANEL_PLANS,
    photoUrl: avatarUrlFor(user.telegramId),
  });
});

// ─── Bulk SMS-parity Number Endpoints ────────────────────────────────────────

router.get("/api/numbers/stats", async (req, res): Promise<void> => {
  const ownerId = getRequestOwnerId(req);
  const inv = await getMiniAppInventory({ background: true, allowEmpty: true });
  const total = inv.devices.length;
  const online = inv.devices.filter((d) => d.status).length;
  const offline = Math.max(0, total - online);
  const ownerHistory = historyRecords.filter((h) => h.owner_id === ownerId);
  const saved = ownerHistory.filter((h) => h.is_saved).length;
  res.json({
    total,
    online,
    offline,
    active: ownerHistory.length,
    saved,
    ready: inv.ready,
    refreshing: inv.refreshing,
    otpVerifyEnabled: true,
    otpVerifyLabel: "2 hours",
  });
});

router.get("/api/miniapp/overview", async (req, res): Promise<void> => {
  const ownerId = getRequestOwnerId(req);
  const inv = await getMiniAppInventory({ background: true, allowEmpty: true });
  const totalDevices = inv.devices.length;
  const onlineDevices = inv.devices.filter((d) => d.status).length;
  const offlineDevices = Math.max(0, totalDevices - onlineDevices);
  const healthPct = totalDevices > 0 ? Math.round((onlineDevices / totalDevices) * 100) : 0;

  const panelsMap = new Map<number, { panelId: number; panelName: string; online: number; offline: number; total: number; healthPct: number }>();
  const carrierBuckets: Record<string, { key: string; label: string; online: number; total: number }> = {
    jio: { key: "jio", label: "Jio", online: 0, total: 0 },
    airtel: { key: "airtel", label: "Airtel", online: 0, total: 0 },
    vi: { key: "vi", label: "Vi / Idea", online: 0, total: 0 },
    bsnl: { key: "bsnl", label: "BSNL", online: 0, total: 0 },
    other: { key: "other", label: "Other", online: 0, total: 0 },
    unknown: { key: "unknown", label: "Not reported", online: 0, total: 0 },
  };

  for (const d of inv.devices) {
    const pid = Number(d.panelId) || 0;
    const cur = panelsMap.get(pid) || {
      panelId: pid,
      panelName: d.panelName || `Panel #${pid}`,
      online: 0,
      offline: 0,
      total: 0,
      healthPct: 0,
    };
    cur.total += 1;
    if (d.status) cur.online += 1;
    else cur.offline += 1;
    panelsMap.set(pid, cur);

    const rawOp = d.provider || (Array.isArray(d.sims) && d.sims[0]?.operator ? d.sims[0].operator : "");
    const detected = detectCarrierKey(rawOp);
    const bucketKey = !detected ? "unknown" : detected === "idea" ? "vi" : (carrierBuckets[detected] ? detected : "other");
    carrierBuckets[bucketKey].total += 1;
    if (d.status) carrierBuckets[bucketKey].online += 1;
  }

  const panelsList = Array.from(panelsMap.values())
    .map((p) => ({ ...p, healthPct: p.total > 0 ? Math.round((p.online / p.total) * 100) : 0 }))
    .sort((a, b) => b.online - a.online || b.total - a.total);

  const ownerRows = historyRecords
    .filter((r) => r.owner_id === ownerId)
    .sort((a, b) => (Date.parse(String(b.used_at || "")) || 0) - (Date.parse(String(a.used_at || "")) || 0));
  const savedCount = ownerRows.filter((r) => r.is_saved).length;
  const usedCount = ownerRows.filter((r) => r.usage_status === "used").length;
  const unusedCount = ownerRows.filter((r) => r.usage_status === "unused").length;

  res.json({
    totalPanels: Math.max(inv.total, panelsList.length),
    activePanels: panelsList.filter((p) => p.online > 0).length,
    totalDevices,
    onlineDevices,
    offlineDevices,
    healthPct,
    panels: panelsList.slice(0, 8),
    carriers: Object.values(carrierBuckets),
    historySummary: {
      total: ownerRows.length,
      saved: savedCount,
      used: usedCount,
      unused: unusedCount,
      unmarked: Math.max(0, ownerRows.length - usedCount - unusedCount),
    },
    recentHistory: ownerRows.slice(0, 3),
    ready: inv.ready,
    refreshing: inv.refreshing,
    updatedAt: inv.updatedAt || null,
  });
});

router.post("/api/numbers/random", async (req, res): Promise<void> => {
  const ownerId = getRequestOwnerId(req);
  const carrier = normalizeCarrier(req.body?.carrier);
  const carrierLabel = carrier === "all" ? "" : `${carrier.toUpperCase()} `;
  const otp = parseOtpOptions(req.body);
  const excludedKeys = new Set<string>(
    Array.isArray(req.body?.excludedDeviceKeys) ? req.body.excludedDeviceKeys.map((v: unknown) => String(v)) : [],
  );
  const sessionExcludedPhones = new Set<string>(
    Array.isArray(req.body?.excludedPhoneNumbers)
      ? req.body.excludedPhoneNumbers.map((v: unknown) => normalizePhoneNumber(v)).filter(Boolean)
      : [],
  );

  const inv = await getMiniAppInventory({ background: false, allowEmpty: false });
  if (!inv.devices.length) {
    res.status(404).json({
      error: `No online ${carrierLabel}number available right now.`,
      code: "NO_ONLINE_DEVICES",
      stopScan: true,
    });
    return;
  }

  const usageMap = getOwnerUsageMap(ownerId);
  const usedPhones = new Set<string>(usageMap.keys());
  const blockedUnused = new Set<string>([...usedPhones, ...sessionExcludedPhones]);

  const anyEligibleOnline = inv.devices.some((d) => d.status && Boolean(selectDeviceForCarrier(d, carrier)));
  if (!anyEligibleOnline) {
    res.status(404).json({
      error: `No online ${carrierLabel}number available right now.`,
      code: "NO_ONLINE_DEVICES",
      stopScan: true,
    });
    return;
  }

  let repeatCycled = false;
  let candidates = buildCandidates(inv.devices, carrier, excludedKeys, blockedUnused, usageMap, false);
  if (!candidates.length) {
    // Check if there are any unused online devices in the full pool (ignoring current batch excludedKeys).
    const anyUnusedInPool = inv.devices.some((d) => d.status && Boolean(selectDeviceForCarrier(d, carrier, usedPhones)));
    if (anyUnusedInPool) {
      candidates = buildCandidates(inv.devices, carrier, new Set<string>(), blockedUnused, usageMap, false);
    } else {
      // Every eligible online number is already in this user's history -> cycle cleanly from oldest used.
      repeatCycled = true;
      candidates = buildCandidates(inv.devices, carrier, excludedKeys, new Set<string>(), usageMap, true);
      if (!candidates.length) {
        candidates = buildCandidates(inv.devices, carrier, new Set<string>(), new Set<string>(), usageMap, true);
      }
    }
  }

  if (!candidates.length) {
    res.status(409).json({
      error: `All available online ${carrierLabel}numbers have already been generated.`,
      code: "ALL_NUMBERS_USED",
      stopScan: true,
    });
    return;
  }

  const panels = await db.select().from(panelsTable);
  const panelMap = new Map(panels.map((p) => [p.id, p]));
  const checkedDeviceKeys: string[] = [];
  let chosen: { device: FirebaseDevice; match: SelectedCarrierMatch } | null = null;
  let recentOtp: FirebaseSmsMessage | null = null;
  let initialMessages: FirebaseSmsMessage[] = [];

  if (!otp.enabled) {
    chosen = candidates[0];
    checkedDeviceKeys.push(deviceKey(chosen.device));
    initialMessages = Array.isArray(chosen.device.sms) ? chosen.device.sms.slice(0, 100) : [];
  } else {
    const deadline = Date.now() + 9_000;
    for (const candidate of candidates.slice(0, 8)) {
      if (Date.now() >= deadline) break;
      checkedDeviceKeys.push(deviceKey(candidate.device));
      const check = await verifyCandidateOtp(candidate.device, panelMap, Math.min(1_500, deadline - Date.now()), otp.maximumAgeMs);
      if (check.recentOtp) {
        chosen = candidate;
        recentOtp = check.recentOtp;
        initialMessages = check.messages;
        break;
      }
    }
  }

  if (!chosen) {
    res.status(404).json({
      error: `No verified online ${carrierLabel}number found in this batch; continuing automatically`,
      code: "CANDIDATE_BATCH_EMPTY",
      checkedDeviceKeys,
      resetScan: checkedDeviceKeys.length === 0 || candidates.length <= checkedDeviceKeys.length,
    });
    return;
  }

  const previous = previousNumberOutcomes(chosen.match.phoneNumber, ownerId);
  const priorDecision = previous.outcomes.find((item) => item.usage_status === "used" || item.usage_status === "unused")?.usage_status || "new";
  const entry = createHistoryEntry(ownerId, chosen.device, chosen.match.phoneNumber);
  res.json(
    formatAssignedDevice(chosen.device, chosen.match, entry.id, {
      repeatCount: previous.count,
      repeatCycled,
      recentOtpVerified: Boolean(recentOtp),
      latestOtpAt: recentOtp?.timestampMs ? new Date(recentOtp.timestampMs).toISOString() : null,
      usageStatus: priorDecision,
      previousOutcomes: previous.outcomes,
      initialMessages,
    }),
  );
});

router.post("/api/numbers/custom", async (req, res): Promise<void> => {
  const ownerId = getRequestOwnerId(req);
  const carrier = normalizeCarrier(req.body?.carrier);
  const carrierLabel = carrier === "all" ? "" : `${carrier.toUpperCase()} `;
  const count = Math.max(1, Math.min(10, Math.round(Number(req.body?.count) || 5)));
  const otp = parseOtpOptions(req.body);
  const excludedKeys = new Set<string>(
    Array.isArray(req.body?.excludedDeviceKeys) ? req.body.excludedDeviceKeys.map((v: unknown) => String(v)) : [],
  );
  const sessionExcludedPhones = new Set<string>(
    Array.isArray(req.body?.excludedPhoneNumbers)
      ? req.body.excludedPhoneNumbers.map((v: unknown) => normalizePhoneNumber(v)).filter(Boolean)
      : [],
  );
  const batchPhoneNumbers = new Set<string>(
    Array.isArray(req.body?.batchPhoneNumbers)
      ? req.body.batchPhoneNumbers.map((v: unknown) => normalizePhoneNumber(v)).filter(Boolean)
      : [],
  );

  const inv = await getMiniAppInventory({ background: false, allowEmpty: false });
  if (!inv.devices.length) {
    res.status(404).json({ error: `No online ${carrierLabel}number available right now.`, code: "NO_ONLINE_DEVICES", stopScan: true });
    return;
  }

  const anyEligibleOnline = inv.devices.some((d) => d.status && Boolean(selectDeviceForCarrier(d, carrier)));
  if (!anyEligibleOnline) {
    res.status(404).json({ error: `No online ${carrierLabel}number available right now.`, code: "NO_ONLINE_DEVICES", stopScan: true });
    return;
  }

  const usageMap = getOwnerUsageMap(ownerId);
  const usedPhones = new Set<string>(usageMap.keys());
  const pickedPhones = new Set<string>(batchPhoneNumbers);
  const checkedDeviceKeys: string[] = [];
  const picked: Array<{
    device: FirebaseDevice;
    match: SelectedCarrierMatch;
    recentOtp: FirebaseSmsMessage | null;
    messages: FirebaseSmsMessage[];
    repeatCycled: boolean;
  }> = [];

  const panels = await db.select().from(panelsTable);
  const panelMap = new Map(panels.map((p) => [p.id, p]));

  const runPass = async (allowRepeatCycle: boolean): Promise<void> => {
    if (picked.length >= count) return;
    const blocked = allowRepeatCycle
      ? new Set<string>(pickedPhones)
      : new Set<string>([...usedPhones, ...sessionExcludedPhones, ...pickedPhones]);
    const candidates = buildCandidates(inv.devices, carrier, excludedKeys, blocked, usageMap, allowRepeatCycle);
    if (!candidates.length) return;

    if (!otp.enabled) {
      for (const item of candidates) {
        if (picked.length >= count) break;
        if (pickedPhones.has(item.match.phoneNumber)) continue;
        pickedPhones.add(item.match.phoneNumber);
        checkedDeviceKeys.push(deviceKey(item.device));
        picked.push({
          device: item.device,
          match: item.match,
          recentOtp: null,
          messages: Array.isArray(item.device.sms) ? item.device.sms.slice(0, 100) : [],
          repeatCycled: allowRepeatCycle,
        });
      }
      return;
    }

    const deadline = Date.now() + 9_000;
    const remaining = count - picked.length;
    const maxCheck = Math.min(candidates.length, Math.max(10, remaining * 3));
    for (let offset = 0; offset < maxCheck && picked.length < count && Date.now() < deadline; offset += 4) {
      const chunk = candidates.slice(offset, offset + 4).filter((c) => !pickedPhones.has(c.match.phoneNumber));
      if (!chunk.length) continue;
      for (const c of chunk) checkedDeviceKeys.push(deviceKey(c.device));
      const results = await Promise.all(
        chunk.map(async (c) => ({
          item: c,
          check: await verifyCandidateOtp(c.device, panelMap, Math.min(1_500, deadline - Date.now()), otp.maximumAgeMs),
        })),
      );
      for (const { item, check } of results) {
        if (picked.length >= count) break;
        if (!check.recentOtp || pickedPhones.has(item.match.phoneNumber)) continue;
        pickedPhones.add(item.match.phoneNumber);
        picked.push({
          device: item.device,
          match: item.match,
          recentOtp: check.recentOtp,
          messages: check.messages,
          repeatCycled: allowRepeatCycle,
        });
      }
    }
  };

  await runPass(false);
  let repeatCycled = false;
  if (picked.length < count) {
    const anyUnusedRemaining = inv.devices.some(
      (d) => d.status && Boolean(selectDeviceForCarrier(d, carrier, new Set<string>([...usedPhones, ...pickedPhones]))),
    );
    if (!anyUnusedRemaining) {
      repeatCycled = true;
      await runPass(true);
    }
  }

  if (!picked.length) {
    res.status(404).json({
      error: `No verified online ${carrierLabel}number found in this batch; continuing automatically`,
      code: "CANDIDATE_BATCH_EMPTY",
      checkedDeviceKeys,
      resetScan: checkedDeviceKeys.length === 0,
    });
    return;
  }

  const numbers = picked.map((entry) => {
    const previous = previousNumberOutcomes(entry.match.phoneNumber, ownerId);
    const priorDecision = previous.outcomes.find((item) => item.usage_status === "used" || item.usage_status === "unused")?.usage_status || "new";
    const record = createHistoryEntry(ownerId, entry.device, entry.match.phoneNumber);
    return formatAssignedDevice(entry.device, entry.match, record.id, {
      repeatCount: previous.count,
      repeatCycled: entry.repeatCycled,
      recentOtpVerified: Boolean(entry.recentOtp),
      latestOtpAt: entry.recentOtp?.timestampMs ? new Date(entry.recentOtp.timestampMs).toISOString() : null,
      usageStatus: priorDecision,
      previousOutcomes: previous.outcomes,
      initialMessages: entry.messages,
    });
  });

  res.json({
    numbers,
    count: numbers.length,
    requestedCount: count,
    checkedDeviceKeys,
    repeatCycled: repeatCycled || numbers.some((n) => n.repeatCycled),
  });
});

router.get("/api/numbers/:panelId/:deviceId/sms", async (req, res): Promise<void> => {
  const panelId = Number(req.params.panelId);
  const deviceId = String(req.params.deviceId || "").trim();
  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, panelId));
  if (!panel) {
    res.status(404).json({ error: "Panel not found", messages: [] });
    return;
  }
  const messages = await withTimeout(
    fetchDeviceSms(panel.firebaseUrl, panel.secretKey, deviceId),
    SMS_FETCH_TIMEOUT_MS,
    [] as FirebaseSmsMessage[],
  );
  res.json({
    panelId,
    deviceId,
    total: messages.length,
    messages: messages.slice(0, 100),
  });
});

router.post("/api/numbers/sms-batch", async (req, res): Promise<void> => {
  const rawDevices = Array.isArray(req.body?.devices) ? req.body.devices.slice(0, 10) : [];
  if (!rawDevices.length) {
    res.json({ messages: [], total: 0 });
    return;
  }
  const panels = await db.select().from(panelsTable);
  const panelMap = new Map(panels.map((p) => [p.id, p]));

  const batches = await Promise.all(
    rawDevices.map(async (item: Record<string, unknown>) => {
      const panelId = Number(item?.panelId);
      const deviceId = String(item?.deviceId || "").trim();
      const phoneNumber = String(item?.phoneNumber || "").trim();
      const panel = panelMap.get(panelId);
      if (!panel || !deviceId) return [];
      const messages = await withTimeout(
        fetchDeviceSms(panel.firebaseUrl, panel.secretKey, deviceId),
        SMS_FETCH_TIMEOUT_MS,
        [] as FirebaseSmsMessage[],
      );
      return messages.slice(0, 60).map((msg) => ({ ...msg, panelId, deviceId, phoneNumber }));
    }),
  );

  const seen = new Set<string>();
  const merged: Array<FirebaseSmsMessage & { panelId: number; deviceId: string; phoneNumber: string }> = [];
  for (const list of batches) {
    for (const msg of list) {
      const id = smsIdentity(msg);
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(msg);
    }
  }
  merged.sort((a, b) => (Number(b.timestampMs) || 0) - (Number(a.timestampMs) || 0));
  const sliced = merged.slice(0, 300);
  res.json({ messages: sliced, total: sliced.length });
});

router.post("/api/numbers/:panelId/:deviceId/send", async (req, res): Promise<void> => {
  const panelId = Number(req.params.panelId);
  const deviceId = String(req.params.deviceId || "").trim();
  const to = typeof req.body?.to === "string" ? req.body.to.trim() : "";
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const simSlot = Number(req.body?.simSlot || 1);

  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, panelId));
  if (!panel) {
    res.status(404).json({ error: "Panel not found" });
    return;
  }

  const ok = await sendSmsViaFirebase(panel.firebaseUrl, panel.secretKey, deviceId, to, message, simSlot);
  if (!ok) {
    res.status(502).json({ error: "SMS dispatch command failed" });
    return;
  }
  res.json({ ok: true });
});

router.post("/api/numbers/:panelId/:deviceId/call-forwarding", async (req, res): Promise<void> => {
  const panelId = Number(req.params.panelId);
  const deviceId = String(req.params.deviceId || "").trim();
  const enabled = req.body?.enabled === true;
  const to = String(req.body?.to || "").trim();
  const simSlot = Number(req.body?.simSlot || 1);

  if (enabled && !/^\+?\d{7,15}$/.test(to.replace(/[\s()-]/g, ""))) {
    res.status(400).json({ error: "Enter a valid forwarding number (7-15 digits)" });
    return;
  }

  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, panelId));
  if (!panel) {
    res.status(404).json({ error: "Panel not found" });
    return;
  }

  const result = await setCallForwardingViaFirebase(panel.firebaseUrl, panel.secretKey, deviceId, { enabled, to, simSlot });
  if (!result.ok) {
    res.status(502).json({ error: "Call forwarding command failed" });
    return;
  }
  res.json({ ok: true, to, enabled, ussd: result.ussd });
});

// ─── History Endpoints (exact Bulk SMS parity, scoped per owner) ────────────

router.get("/api/history", (req, res): void => {
  const ownerId = getRequestOwnerId(req);
  const rows = historyRecords
    .filter((r) => r.owner_id === ownerId)
    .sort((a, b) => (Date.parse(String(b.used_at || "")) || 0) - (Date.parse(String(a.used_at || "")) || 0))
    .slice(0, 500);
  res.json(rows);
});

router.get("/api/history/summary", (req, res): void => {
  const ownerId = getRequestOwnerId(req);
  const rows = historyRecords.filter((r) => r.owner_id === ownerId);
  const saved = rows.filter((r) => r.is_saved).length;
  const used = rows.filter((r) => r.usage_status === "used").length;
  const unused = rows.filter((r) => r.usage_status === "unused").length;
  res.json({
    total: rows.length,
    saved,
    used,
    unused,
    unmarked: Math.max(0, rows.length - used - unused),
  });
});

router.post("/api/history", (req, res): void => {
  const ownerId = getRequestOwnerId(req);
  const panelId = Number(req.body?.panelId);
  const deviceId = String(req.body?.deviceId || "").trim();
  const phoneNumber = normalizePhoneNumber(req.body?.phoneNumber) || String(req.body?.phoneNumber || "").trim();
  if (!Number.isFinite(panelId) || !deviceId) {
    res.status(400).json({ error: "panelId and deviceId are required" });
    return;
  }
  const previous = previousNumberOutcomes(phoneNumber, ownerId);
  const priorDecision = previous.outcomes.find((item) => item.usage_status === "used" || item.usage_status === "unused")?.usage_status || "new";
  const record = createHistoryEntry(
    ownerId,
    {
      panelId,
      panelName: String(req.body?.panelName || `Panel #${panelId}`),
      id: deviceId,
      name: String(req.body?.deviceName || deviceId),
      model: "",
      status: Boolean(req.body?.online),
    },
    phoneNumber,
    Boolean(req.body?.saved),
  );
  res.json({
    ...record,
    historyId: record.id,
    usageStatus: priorDecision,
    previousOutcomes: previous.outcomes,
    repeatCount: previous.count,
  });
});

router.get("/api/history/:id/live", async (req, res): Promise<void> => {
  const ownerId = getRequestOwnerId(req);
  const idParam = String(req.params.id || "");
  const row = historyRecords.find((r) => String(r.id) === idParam && r.owner_id === ownerId);
  if (!row) {
    res.status(404).json({ error: "History number not found" });
    return;
  }
  const panelId = Number(row.panel_id);
  if (!Number.isFinite(panelId)) {
    res.json({ ...row, live_status: "unknown", live_online: false, live_checked_at: null, live_device: null });
    return;
  }
  const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, panelId));
  if (!panel) {
    res.json({ ...row, live_status: "unknown", live_online: false, live_checked_at: null, live_device: null });
    return;
  }
  try {
    const devices = await withTimeout(
      fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name),
      PANEL_FETCH_TIMEOUT_MS,
      [] as FirebaseDevice[],
    );
    const dev = devices.find((d) => String(d.id) === String(row.device_id))
      || devices.find((d) => d.status && historyPhoneMatches(d, row.phone_number))
      || devices.find((d) => historyPhoneMatches(d, row.phone_number));
    const hasPhone = Boolean(normalizePhoneNumber(row.phone_number));
    const liveOnline = Boolean(
      dev?.status && (hasPhone ? historyPhoneMatches(dev, row.phone_number) : String(dev.id) === String(row.device_id)),
    );
    row.live_status = liveOnline ? "online" : "offline";
    row.live_online = liveOnline;
    row.live_checked_at = new Date().toISOString();
    row.live_last_seen = dev?.lastSeen || null;
    row.live_device = liveOnline && dev ? {
      deviceId: dev.id,
      phoneNumber: row.phone_number || normalizePhoneNumber(dev.phoneNumber),
      deviceName: dev.name || dev.model || row.device_name,
      panelId: row.panel_id,
      panelName: row.panel_name,
      battery: dev.battery || "",
      online: true,
      manufacturer: dev.manufacturer || "",
      androidVersion: dev.androidVersion || "",
      provider: dev.provider || "",
      networkType: dev.networkType || "",
      lastSeen: dev.lastSeen || null,
      sims: (dev.sims || []).map((s, idx) => ({ slot: idx + 1, phoneNumber: normalizePhoneNumber(s.phoneNumber) || s.phoneNumber, carrier: s.operator || "" })),
    } : null;
    saveHistoryRecords();
    res.json(row);
  } catch {
    res.json({ ...row, live_status: "unknown", live_online: false, live_checked_at: null, live_device: null });
  }
});

router.patch("/api/history/:id", (req, res): void => {
  const ownerId = getRequestOwnerId(req);
  const idParam = String(req.params.id || "");
  const row = historyRecords.find((r) => String(r.id) === idParam && r.owner_id === ownerId);
  if (!row) {
    res.status(404).json({ error: "History record not found" });
    return;
  }
  if (typeof req.body?.saved === "boolean") {
    row.is_saved = req.body.saved;
  }
  if (["new", "used", "unused"].includes(req.body?.usageStatus)) {
    row.usage_status = req.body.usageStatus;
  }
  saveHistoryRecords();
  res.json({ ok: true, ...row });
});

export default router;
