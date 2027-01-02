import { db, panelsTable, pool, smsLogEntriesTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { fetchDeviceSms, fetchPanelDevices, type FirebaseDevice, type FirebaseSmsMessage } from "./firebase";
import { getBot } from "./bot";
import { logger } from "./logger";

const SMS_LOG_GROUP_ID = process.env.SMS_LOG_GROUP_ID || "-1002847599431";
const SMS_LOG_GET_NUMBER_URL = process.env.SMS_LOG_GET_NUMBER_URL || "https://t.me/Annebellasmsbot?start=promo";
const WATCH_INTERVAL_MS = positiveIntegerEnv("SMS_LOG_WATCH_INTERVAL_MS", 45000);
const PANEL_CONCURRENCY = positiveIntegerEnv("SMS_LOG_PANEL_CONCURRENCY", 3);
const DEVICE_CONCURRENCY = positiveIntegerEnv("SMS_LOG_DEVICE_CONCURRENCY", 8);
const SEND_CONCURRENCY = 4;
const MAX_MESSAGES_PER_DEVICE = 4;
const MAX_PENDING_PER_POLL = 80;
const EMPTY_PANEL_COOLDOWN_MS = positiveIntegerEnv("SMS_LOG_EMPTY_PANEL_COOLDOWN_MS", 180000);
const inFlightSms = new Set<string>();
const nextPanelScanAt = new Map<number, number>();
let interval: NodeJS.Timeout | null = null;
let running = false;
let initialized = false;
let storageReady = false;
let smsLogEnabledCache: { value: boolean; checkedAt: number } | null = null;
let smsLogChatIdCache: { value: string; checkedAt: number } | null = null;

type Panel = typeof panelsTable.$inferSelect;
type PendingSmsLog = {
  key: string;
  panelName: string;
  panelId: number;
  device: FirebaseDevice;
  message: FirebaseSmsMessage;
};

const E = {
  sms: "5445371412900508977",
  panel: "5447190164046639079",
  phone: "5445046442789999895",
  device: "5447604619800770047",
  profile: "5445224894386172410",
  key: "5445373775132522312",
  timer: "5445350406215465190",
  note: "5444889156792646660",
  online: "5445279663809130789",
  update: "5445333299360723379",
  support: "5445276884965291212",
};

const E_FB: Record<string, string> = {
  "5224607267797606837": "⚡",
  "5260681660189408650": "💎",
  "5447425115937602108": "☀️",
  "5445023138297447592": "🔎",
  "5447506720316225765": "⬅️",
  "5445146408153806223": "📊",
  "5447453226498552490": "💳",
  "5445046442789999895": "📲",
  "5447190164046639079": "🖥️",
  "5445333299360723379": "🔔",
  "5447387942995655277": "🛍️",
  "5445224894386172410": "👩‍💻",
  "5445027583588593750": "🌐",
  "5447629406057034342": "🪙",
  "5447224884562263112": "➕",
  "5447448489149625830": "📡",
  "5445203741672243391": "📑",
  "5447385112612208213": "🚫",
  "5447434637880098257": "🚪",
  "5444987348334965906": "✅",
  "5445388803223091254": "⚡",
  "5444939047132755535": "⭐",
  "5444931419270839381": "🏅",
  "5444860552310457690": "💰",
  "5444889156792646660": "📝",
  "5445092669522996408": "❌",
  "5447479640547428304": "🔗",
  "5445276884965291212": "🎧",
  "5447242579827523388": "✔️",
  "5447460764166158313": "🔖",
  "5445137435967126342": "🔠",
  "5444933979071348347": "🗓️",
  "5445350406215465190": "⏰",
  "5445372439397691719": "🫂",
  "5445279663809130789": "🔛",
  "5445349654596189741": "📴",
  "5291933173674957761": "🇮🇳",
  "5247133031235329609": "〰️",
  "5445373775132522312": "🔑",
  "5447604619800770047": "📟",
  "5447257461889202335": "🗄️",
  "5445371412900508977": "💬",
  "5445365692004071819": "↪️",
  "5447579253723918909": "💲",
};

function positiveIntegerEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function em(id: string): string {
  return `<tg-emoji emoji-id="${id}">${E_FB[id] ?? "•"}</tg-emoji>`;
}

function divider(): string {
  return "〰️〰️〰️〰️〰️〰️〰️〰️〰️";
}

const SC_MAP: Record<string, string> = {
  A: "ᴀ", B: "ʙ", C: "ᴄ", D: "ᴅ", E: "ᴇ", F: "ꜰ", G: "ɢ", H: "ʜ", I: "ɪ",
  J: "ᴊ", K: "ᴋ", L: "ʟ", M: "ᴍ", N: "ɴ", O: "ᴏ", P: "ᴘ", Q: "ǫ", R: "ʀ",
  S: "ꜱ", T: "ᴛ", U: "ᴜ", V: "ᴠ", W: "ᴡ", X: "x", Y: "ʏ", Z: "ᴢ",
};

function sc(html: string): string {
  let out = "";
  let inTag = false;
  for (let i = 0; i < html.length; i++) {
    const character = html[i];
    if (character === "<") {
      inTag = true;
      out += character;
    } else if (character === ">") {
      inTag = false;
      out += character;
    } else if (inTag) {
      out += character;
    } else {
      out += SC_MAP[character] ?? character;
    }
  }
  return out;
}

function sct(text: string): string {
  return text.split("").map((character) => SC_MAP[character] ?? character).join("");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function isKnownSmsLogStorageError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("invalid input syntax for type interval") || message.includes("sms_log_entries");
}

function smsLogKeyboard() {
  return {
    inline_keyboard: [[
      {
        text: sct("GET NUMBER"),
        url: SMS_LOG_GET_NUMBER_URL,
        style: "success",
        icon_custom_emoji_id: E.phone,
      },
      {
        text: sct("UPDATE"),
        url: "https://t.me/annebellaiprn",
        style: "primary",
        icon_custom_emoji_id: E.update,
      },
    ], [
      {
        text: sct("DEVELOPER"),
        url: "https://t.me/annebella",
        style: "danger",
        icon_custom_emoji_id: E.support,
      },
    ]],
  };
}

function stripPremiumButtonFields(payload: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(payload));
  for (const row of clone.reply_markup?.inline_keyboard ?? []) {
    for (const button of row) {
      delete button.style;
      delete button.icon_custom_emoji_id;
    }
  }
  return clone;
}

async function rawTelegramRequest(method: string, payload: Record<string, unknown>): Promise<{ ok: boolean; description?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, description: "Missing TELEGRAM_BOT_TOKEN" };

  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return response.json() as Promise<{ ok: boolean; description?: string }>;
}

async function sendSmsLog(text: string, richText?: string): Promise<void> {
  const chatId = await getSmsLogChatId();
  const bot = getBot();
  if (richText) {
    const richPayload = {
      chat_id: chatId,
      rich_message: { markdown: richText },
      reply_markup: smsLogKeyboard(),
    };
    const richResult = await rawTelegramRequest("sendRichMessage", richPayload);
    if (richResult.ok) return;
    const richFallback = await rawTelegramRequest("sendRichMessage", stripPremiumButtonFields(richPayload));
    if (richFallback.ok) return;
    logger.warn({ description: richResult.description || richFallback.description }, "Rich SMS log failed, falling back to sendMessage");
  }

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: smsLogKeyboard(),
  };

  const result = await rawTelegramRequest("sendMessage", payload);
  if (result.ok) return;

  const fallback = await rawTelegramRequest("sendMessage", stripPremiumButtonFields(payload));
  if (fallback.ok) return;

  if (!bot) throw new Error(result.description || fallback.description || "Telegram bot is not initialized");
  await bot.sendMessage(chatId, text, {
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: smsLogKeyboard(),
  });
}

function smsKey(panelId: number, deviceId: string, message: FirebaseSmsMessage): string {
  return [
    panelId,
    deviceId,
    message.timestampMs ?? message.time,
    message.sender,
    message.text,
  ].join("|");
}

async function ensureSmsLogStorage(): Promise<void> {
  if (storageReady) return;
  await pool.query(`
    DO $$
    DECLARE
      bad_columns integer;
    BEGIN
      IF to_regclass('sms_log_entries') IS NOT NULL THEN
        SELECT COUNT(*) INTO bad_columns
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'sms_log_entries'
          AND (
            (column_name = 'sms_key' AND data_type <> 'text') OR
            (column_name = 'panel_id' AND data_type <> 'integer') OR
            (column_name = 'device_id' AND data_type <> 'text') OR
            (column_name = 'sender' AND data_type <> 'text') OR
            (column_name = 'message_text' AND data_type <> 'text') OR
            (column_name = 'message_time' AND data_type <> 'text') OR
            (column_name = 'sent_at' AND data_type <> 'timestamp with time zone') OR
            (column_name = 'attempts' AND data_type <> 'integer')
          );

        IF bad_columns > 0 THEN
          DROP TABLE sms_log_entries;
        END IF;
      END IF;
    END $$;
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sms_log_entries (
      id serial PRIMARY KEY,
      sms_key text NOT NULL UNIQUE,
      panel_id integer NOT NULL,
      device_id text NOT NULL,
      sender text,
      message_text text NOT NULL,
      message_time text,
      sent_at timestamptz,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query("ALTER TABLE sms_log_entries ADD COLUMN IF NOT EXISTS sent_at timestamptz");
  await pool.query("ALTER TABLE sms_log_entries ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0");
  storageReady = true;
}

async function resetSmsLogStorageAfterSchemaError(): Promise<void> {
  storageReady = false;
  inFlightSms.clear();
  await pool.query("DROP TABLE IF EXISTS sms_log_entries");
  await ensureSmsLogStorage();
}

async function rememberExistingSms(key: string, panelId: number, deviceId: string, message: FirebaseSmsMessage): Promise<void> {
  await ensureSmsLogStorage();

  try {
    await db
      .insert(smsLogEntriesTable)
      .values({
        smsKey: key,
        panelId,
        deviceId,
        sender: message.sender || null,
        messageText: message.text,
        messageTime: message.time || null,
        sentAt: new Date(),
        attempts: 0,
      })
      .onConflictDoNothing({ target: smsLogEntriesTable.smsKey });
  } catch (err) {
    if (!isKnownSmsLogStorageError(err)) throw err;
    logger.warn({ err }, "Repairing SMS log dedupe table after schema mismatch");
    await resetSmsLogStorageAfterSchemaError();
  }
}

async function reserveSmsForLogging(key: string, panelId: number, deviceId: string, message: FirebaseSmsMessage): Promise<boolean> {
  if (inFlightSms.has(key)) return false;
  inFlightSms.add(key);
  await ensureSmsLogStorage();

  let result;
  try {
    result = await pool.query(
      `
        INSERT INTO sms_log_entries (sms_key, panel_id, device_id, sender, message_text, message_time, attempts)
        VALUES ($1, $2, $3, $4, $5, $6, 1)
        ON CONFLICT (sms_key) DO UPDATE
          SET attempts = sms_log_entries.attempts + 1
          WHERE sms_log_entries.sent_at IS NULL
        RETURNING id
      `,
      [key, panelId, deviceId, message.sender || null, message.text, message.time || null]
    );
  } catch (err) {
    inFlightSms.delete(key);
    if (!isKnownSmsLogStorageError(err)) throw err;
    logger.warn({ err }, "Repairing SMS log dedupe table after reserve failure");
    await resetSmsLogStorageAfterSchemaError();
    return false;
  }

  if (result.rowCount === 0) {
    inFlightSms.delete(key);
    return false;
  }

  return true;
}

async function markSmsSent(key: string): Promise<void> {
  await pool.query("UPDATE sms_log_entries SET sent_at = now() WHERE sms_key = $1", [key]);
  inFlightSms.delete(key);
}

function releaseSmsReservation(key: string): void {
  inFlightSms.delete(key);
}

let lastTrimAt = 0;

async function trimSmsLogStorage(): Promise<void> {
  const now = Date.now();
  if (now - lastTrimAt < 10 * 60 * 1000) return;
  lastTrimAt = now;
  await db.execute(sql`
    DELETE FROM sms_log_entries
    WHERE id NOT IN (
      SELECT id FROM sms_log_entries
      ORDER BY id DESC
      LIMIT 20000
    )
  `);
}

async function isSmsLogForwardingEnabled(): Promise<boolean> {
  const now = Date.now();
  if (smsLogEnabledCache && now - smsLogEnabledCache.checkedAt < 10000) {
    return smsLogEnabledCache.value;
  }

  try {
    const result = await pool.query<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = $1",
      ["smsLog.enabled"],
    );
    const value = result.rows[0]?.value !== "false";
    smsLogEnabledCache = { value, checkedAt: now };
    return value;
  } catch (err) {
    logger.warn({ err }, "SMS log setting check failed; keeping forwarding enabled");
    return true;
  }
}

async function getSmsLogChatId(): Promise<string> {
  const now = Date.now();
  if (smsLogChatIdCache && now - smsLogChatIdCache.checkedAt < 10000) {
    return smsLogChatIdCache.value;
  }

  try {
    const result = await pool.query<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = $1",
      ["smsLog.chatId"],
    );
    const value = result.rows[0]?.value?.trim() || SMS_LOG_GROUP_ID;
    smsLogChatIdCache = { value, checkedAt: now };
    return value;
  } catch (err) {
    logger.warn({ err }, "SMS log chat ID check failed; using default log group");
    return SMS_LOG_GROUP_ID;
  }
}

function extractOtp(text: string): string | null {
  const match = text.match(/\b(\d{4,8})\b/);
  return match?.[1] ?? null;
}

function logTable(rows: Array<[string, string]>): string {
  const safeRows = rows.map(([label, value]) => [sct(label), escapeHtml(value)]);
  const labelWidth = Math.max(...safeRows.map(([label]) => label.length));
  const lines = safeRows.map(([label, value]) => `${label.padEnd(labelWidth, " ")} : ${value}`);
  return `<pre>${lines.join("\n")}</pre>`;
}

function richLogTable(rows: Array<[string, string, string]>): string {
  const header = `| ${sct("DETAIL")} | ${sct("VALUE")} |`;
  const rule = "| :---: | :---: |";
  const body = rows.map(([emojiId, label, value]) =>
    `| ${em(emojiId)} ${sct(label)} | ${escapeHtml(value).replace(/\|/g, "\\|")} |`
  );
  return [header, rule, ...body].join("\n");
}

function expandableSmsBlock(text: string): string {
  const safeText = escapeHtml(text.slice(0, 2800));
  return `<blockquote expandable><b>${sct("VIEW FULL SMS")}</b>\n${safeText}</blockquote>`;
}

function smsLogRows(panelName: string, device: FirebaseDevice, message: FirebaseSmsMessage): Array<[string, string, string]> {
  const otp = extractOtp(message.text);
  const phone = device.phoneNumber && device.phoneNumber !== "—" ? device.phoneNumber : "Unknown";
  const rows: Array<[string, string, string]> = [
    [E.panel, "PANEL", panelName],
    [E.phone, "NUMBER", phone],
    [E.device, "DEVICE", device.name || device.id],
    [E.profile, "SENDER", message.sender || "Unknown"],
  ];
  if (otp) rows.push([E.key, "OTP", otp]);
  rows.push([E.timer, "TIME", message.time || "Live"], [E.online, "STATUS", "LIVE"]);
  return rows;
}

function formatSmsLog(panelName: string, device: FirebaseDevice, message: FirebaseSmsMessage): string {
  const rows = smsLogRows(panelName, device, message).map(([, label, value]) => [label, value] as [string, string]);
  return (
    `${em(E.sms)} <b>LIVE SMS RECEIVED</b>\n` +
    `${divider()}\n\n` +
    `${em(E.panel)} ${em(E.phone)} ${em(E.device)} ${em(E.key)}\n` +
    `${logTable(rows)}\n\n` +
    `${divider()}\n` +
    `${em(E.note)} <b>MESSAGE</b>\n` +
    `${expandableSmsBlock(message.text)}`
  );
}

function formatSmsLogRich(panelName: string, device: FirebaseDevice, message: FirebaseSmsMessage): string {
  return (
    `<h2>${em(E.sms)} ${sct("Live SMS received")}</h2>\n` +
    `${divider()}\n\n` +
    `${richLogTable(smsLogRows(panelName, device, message))}\n\n` +
    `${divider()}\n\n` +
    `${em(E.note)} <b>${sct("Message")}</b>\n` +
    `${expandableSmsBlock(message.text)}`
  );
}

async function collectPanelSmsLogs(panel: Panel): Promise<PendingSmsLog[]> {
  const now = Date.now();
  if ((nextPanelScanAt.get(panel.id) ?? 0) > now) return [];

  const devices = await fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name);
  if (!devices.length) {
    nextPanelScanAt.set(panel.id, now + EMPTY_PANEL_COOLDOWN_MS);
    return [];
  }

  nextPanelScanAt.delete(panel.id);
  // Only good devices (online + a real number) feed the logs group.
  const onlineDevices = devices.filter((device) => device.isGood);

  const perDevice = await mapWithConcurrency(
    onlineDevices,
    DEVICE_CONCURRENCY,
    async (device) => {
      const messages = await fetchDeviceSms(panel.firebaseUrl, panel.secretKey, device.id);
      const newest = messages.slice(0, MAX_MESSAGES_PER_DEVICE);
      const pending: PendingSmsLog[] = [];

      for (const message of newest.reverse()) {
        const key = smsKey(panel.id, device.id, message);
        if (!initialized) {
          await rememberExistingSms(key, panel.id, device.id, message);
          continue;
        }
        if (message.timestampMs !== null && now - message.timestampMs > 2 * 60 * 60 * 1000) {
          continue;
        }

        const shouldLog = await reserveSmsForLogging(key, panel.id, device.id, message);
        if (!shouldLog) continue;
        pending.push({ key, panelName: panel.name, panelId: panel.id, device, message });
      }

      return pending;
    },
  );

  return perDevice.flat();
}

async function sendPendingSmsLog(entry: PendingSmsLog): Promise<void> {
  try {
    await sendSmsLog(
      sc(formatSmsLog(entry.panelName, entry.device, entry.message)),
      sc(formatSmsLogRich(entry.panelName, entry.device, entry.message)),
    );
    await markSmsSent(entry.key);
  } catch (err) {
    releaseSmsReservation(entry.key);
    logger.warn({ err, panelId: entry.panelId, deviceId: entry.device.id }, "Failed to send SMS log");
  }
}

async function sendPendingSmsLogs(entries: PendingSmsLog[]): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(SEND_CONCURRENCY, entries.length) }, async () => {
    while (cursor < entries.length) {
      const entry = entries[cursor++];
      await sendPendingSmsLog(entry);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  });
  await Promise.all(workers);
}

async function pollSmsLogs(): Promise<void> {
  if (running) return;
  const bot = getBot();
  if (!bot) return;
  if (!(await isSmsLogForwardingEnabled())) return;

  running = true;
  try {
    await ensureSmsLogStorage();
    const panels = await db.select().from(panelsTable);
    const pending = (await mapWithConcurrency(panels, PANEL_CONCURRENCY, (panel) => collectPanelSmsLogs(panel)))
      .flat()
      .slice(0, MAX_PENDING_PER_POLL);
    pending.sort((a, b) => (a.message.timestampMs ?? 0) - (b.message.timestampMs ?? 0));
    await sendPendingSmsLogs(pending);
    initialized = true;
  } catch (err) {
    logger.error({ err }, "SMS log watcher poll failed");
  } finally {
    void trimSmsLogStorage().catch((err) => logger.warn({ err }, "Failed to trim SMS log dedupe table"));
    running = false;
  }
}

export function startSmsLogWatcher(): void {
  if (interval) return;
  void pollSmsLogs();
  interval = setInterval(() => void pollSmsLogs(), WATCH_INTERVAL_MS);
  logger.info({ defaultGroupId: SMS_LOG_GROUP_ID, intervalMs: WATCH_INTERVAL_MS }, "SMS log watcher started");
}
