import {
  TelegramBot,
  type KeyboardButton,
  type Message,
  type Update,
} from "node-telegram-bot-api";
import { db, pool, botUsersTable, panelsTable, giftCardsTable, referralsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import {
  fetchPanelDevices,
  fetchDeviceSms,
  getLatestSmsTimestamp,
  sendSmsViaFirebase,
  extractPhoneFromSms,
} from "./firebase";
import * as fs from "fs";
import * as path from "path";
import { logger } from "./logger";
import { createMiniAppLicense } from "./miniAppLicense";
import { loadForceJoinChannels, type ForceJoinChannel } from "./forceJoinChannels";
import {
  WEB_PANEL_PLANS,
  approveBillingOrderAtomic,
  buildUpiUri,
  createBillingOrder,
  findBillingOrderById,
  getPublicAppBaseUrl,
  isGmailAutoVerifyOn,
  isPermanentExpiry,
  makeUpiQrPng,
  readBillingConfig,
  runGmailPaymentSync,
  setOrderOwnerMessage,
  setTelegramNotifyHandler,
} from "./billing";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const BOT_USERNAME  = process.env.BOT_USERNAME  || "AnneBella_Sms_Panel_Bot";
const DEVELOPER     = "@annebella";
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID || process.env.ADMIN_CHAT_ID || "8210676512";
const TELEGRAM_MESSAGE_EFFECT_ID = "";
const FREE_START_CREDITS = 100;
const NUMBER_PURCHASE_CREDITS = 5;
const REFERRAL_REWARD_CREDITS = 20;
// Web panel access is now controlled by paid Daily / Weekly / Monthly / Permanent plans.

type PaymentSettings = {
  upiId: string;
  usdtBinanceId: string;
  usdtBep20Address: string;
  usdtTrc20Address: string;
  usdtErc20Address: string;
};

const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  upiId: "gauravpayout@fam",
  usdtBinanceId: "1114491025",
  usdtBep20Address: "0x430b7abc929366ba7c4e3ca26b6c4177590c0c4f",
  usdtTrc20Address: "TDfzW7sn7Hut3uQr6Gnk6TyVN2aG6UoUEn",
  usdtErc20Address: "0x430b7abc929366ba7c4e3ca26b6c4177590c0c4f",
};

let paymentSettingsReady = false;

async function ensurePaymentSettingsStorage(): Promise<void> {
  if (paymentSettingsReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key text PRIMARY KEY,
      value text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  paymentSettingsReady = true;
}

function paymentSettingKey(key: keyof PaymentSettings): string {
  return `payment.${key}`;
}

function isUpiAvailable(settings: PaymentSettings): boolean {
  return settings.upiId.trim().length > 0;
}

function isUsdtAvailable(settings: PaymentSettings): boolean {
  return Boolean(
    settings.usdtBinanceId.trim() &&
    settings.usdtBep20Address.trim() &&
    settings.usdtTrc20Address.trim() &&
    settings.usdtErc20Address.trim(),
  );
}

async function getPaymentSettings(): Promise<PaymentSettings> {
  await ensurePaymentSettingsStorage();
  const result = await pool.query<{ key: string; value: string }>(
    "SELECT key, value FROM app_settings WHERE key LIKE 'payment.%'",
  );
  const settings: PaymentSettings = { ...DEFAULT_PAYMENT_SETTINGS };
  for (const row of result.rows) {
    const key = row.key.replace(/^payment\./, "") as keyof PaymentSettings;
    if (key in settings) settings[key] = row.value;
  }
  // Bot and mini app use one UPI ID: admin Billing UPI → Payment UPI → default.
  try {
    settings.upiId = (await readBillingConfig()).upiId || settings.upiId;
  } catch {
    // keep the payment setting
  }
  return settings;
}

function cleanBotUsername(username: string): string {
  return username
    .trim()
    .replace(/^https?:\/\/t\.me\//i, "")
    .replace(/^@+/, "")
    .split(/[/?#]/)[0] || "AnneBella_Sms_Panel_Bot";
}

const BOT_LINK_USERNAME = cleanBotUsername(BOT_USERNAME);

function requiredChannels(): ForceJoinChannel[] {
  return loadForceJoinChannels();
}

let bot: TelegramBot | null = null;

export function getBot(): TelegramBot | null {
  return bot;
}

export function initBot(useWebhook = false): TelegramBot {
  if (bot) return bot;
  if (!BOT_TOKEN) {
    logger.error("TELEGRAM_BOT_TOKEN not set");
    throw new Error("TELEGRAM_BOT_TOKEN is required");
  }
  if (useWebhook) {
    bot = new TelegramBot(BOT_TOKEN, { webHook: false });
  } else {
    bot = new TelegramBot(BOT_TOKEN, { polling: true });
    // node-telegram-bot-api reports asynchronous Telegram/network failures
    // through events. Without listeners, an invalid token or a transient
    // Railway network failure can terminate the whole Node process.
    bot.on("polling_error", (err: Error) => {
      logger.error({ err }, "Telegram polling error");
    });
    bot.on("error", (err: Error) => {
      logger.error({ err }, "Telegram bot error");
    });
    logger.info("Telegram bot started with polling");
    setupHandlers(bot);
  }
  return bot;
}

export function processUpdate(update: Update): void {
  if (!bot) return;
  bot.processUpdate(update);
}

// â”€â”€â”€ Premium Emoji IDs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const E = {
  lightning:    "5224607267797606837",   // ⚡
  sparkle:      "5289722755871162900",   // ✨
  rocket:       "5372917041193828849",   // ðŸš€
  search:       "5368309348739074032",   // ðŸ”Ž
  signal:       "5352759161945867747",   // (back arrow — used for BACK button)
  a1:           "5445033158456145975",   // new #1 (status)
  buy2:         "5445353829304387411",   // new (buy credit)
  a2:           "5104966345267610825",   // new #2
  a3:           "4918014360267260850",   // new #3
  a4:           "4915842446845281363",   // new #4
  a5:           "4916086774649848789",   // new #5
  profile2:     "5269531045165816230",   // profile button
  search2:      "5893382531037794941",   // search number button
  globe:        "5372849966689566579",   // ðŸŒ
  profile:      "5206318837489743801",   // ðŸ‘¤
  gift:         "5359664288241829619",   // ðŸŽ
  coin:         "5253742260054409879",   // credits/referral
  back:         "5330237710655306682",   // â†©️
  newnum:       "5319160079465857105",   // ðŸ†•
  eye:          "6206155797722830770",   // ðŸ‘
  history:      "6206497372176913599",   // ðŸ“‹
  stop:         "5332296662142434561",   // ðŸ›‘  (verified from adsbot)
  home:         "6204010762206189094",   // ðŸ 
  check:        "6206479140040743133",   // ✅  (verified from adsbot)
  lock:         "6206404510689007446",   // ðŸ”’
  fire:         "6206080502651164081",   // ðŸ”¥
  star:         "6204162490515855272",   // ⭐
  phone:        "6206446249181189526",   // ðŸ“±
  crown:        "6206343625232619150",   // ðŸ‘‘
  money:        "6206378324273403309",   // ðŸ’°
  note:         "6206108815075579644",   // ðŸŽµ
  warn:         "6206174450765796040",   // ⚠️  (verified from adsbot)
  trophy:       "6203750195130274981",   // ðŸ†
  link:         "5339286072876614251",   // ðŸ”—  (verified from adsbot)
  support:      "6026056450223116307",   // ðŸ–¥️
  buy:          "5395358455768837479",   // ðŸ’³
  panel:        "6035152649790164056",   // ðŸ–¥️
  tick:         "5863980370340351884",   // ✔️
  id:           "5404561694510833322",   // ðŸ†”
  name:         "5190806721286657692",   // ðŸ“›
  joined:       "5195033767969839232",   // ðŸ“…
  expire:       "5312361253610475399",   // ⌛
  referral:     "5197269100878907942",   // ðŸ‘¥
  credits:      "5253742260054409879",   // ðŸ’Ž
  online:       "5440621591387980068",   // ðŸŸ¢
  offline:      "6206174450765796040",   // offline/warning
  battery:      "5246772116543512028",   // battery/status details
  india:        "5291933173674957761",   // Indian flag
  sim:          "6269085886177087845",   // ðŸ“²
  random:       "6017187377116614559",   // ðŸŽ²
  status_ok:    "6019476152303750898",   // ðŸ”µ
  wave:         "5247133031235329609",   // ã€°️
  key:          "5249273776079640466",   // ðŸ”‘
  timer:        "5246842176050046092",   // ⏱️
  total:        "5246772116543512028",   // ðŸ“Š
  device:       "5237761614458933049",   // ðŸ“Ÿ
  db:           "5235588635885054955",   // ðŸ—„️
  sms:          "5453900977432188793",   // ðŸ’¬  (verified from adsbot; 5258500422393415126=ðŸ“²)
  refresh:      "5339233635620899144",   // ðŸ”„  (verified from adsbot; 5301096984617166561=ðŸ’µ)
  usdt:         "6035152649790164056",
  binance:      "6035152649790164056",
  upi:          "6019521004647223512",
};

// Unicode fallback for every entry in E — shown to non-Premium users
const E_FB: Record<string, string> = {
  "5224607267797606837": "⚡",
  "5289722755871162900": "✨",
  "5372917041193828849": "🚀",
  "5368309348739074032": "🔎",
  "5352759161945867747": "📶",
  "5372849966689566579": "🌐",
  "5206318837489743801": "👤",
  "5359664288241829619": "🎁",
  "5330237710655306682": "↩️",
  "5319160079465857105": "🆕",
  "6206155797722830770": "👁",
  "6206497372176913599": "📋",
  "6206479140040743133": "✅",
  "6204010762206189094": "🏠",
  "6206188632747808299": "✦",  // old check ID — kept for safety
  "5332296662142434561": "🛑",  // correct stop/🛑
  "6206404510689007446": "🔒",
  "6206080502651164081": "🔥",
  "6204162490515855272": "⭐",
  "6206446249181189526": "📱",
  "6206343625232619150": "👑",
  "6206378324273403309": "💰",
  "6206108815075579644": "🎵",
  "6206110936789423908": "⚠️",  // old warn ID
  "6206174450765796040": "⚠️",  // correct warn
  "6203750195130274981": "🏆",
  "6025878226260202192": "🔗",  // old link ID
  "5339286072876614251": "🔗",  // correct link
  "6026056450223116307": "🖥️",
  "5395358455768837479": "💳",
  "6035152649790164056": "🖥️",
  "5863980370340351884": "✔️",
  "5404561694510833322": "🆔",
  "5190806721286657692": "📛",
  "5195033767969839232": "📅",
  "5312361253610475399": "⌛",
  "5197269100878907942": "👥",
  "5253742260054409879": "💎",
  "5440621591387980068": "🟢",
  "6019521004647223512": "💸",
  "5291933173674957761": "🇮🇳",
  "6269085886177087845": "📲",
  "6017187377116614559": "🎲",
  "6019476152303750898": "🔵",
  "5247133031235329609": "〰️",
  "5249273776079640466": "🔑",
  "5246842176050046092": "⏱️",
  "5246772116543512028": "📊",
  "5237761614458933049": "📟",
  "5235588635885054955": "🗄️",
  "5258500422393415126": "📲",  // this is actually 📲
  "5453900977432188793": "💬",  // correct sms/💬
  "5301096984617166561": "💵",  // this is actually 💵
  "5339233635620899144": "🔄",  // correct refresh/🔄
  "5445033158456145975": "✦",
  "5445353829304387411": "✦",
  "5269531045165816230": "✦",
  "5893382531037794941": "✦",
  "5104966345267610825": "✦",
  "4918014360267260850": "✦",
  "4915842446845281363": "✦",
  "4916086774649848789": "✦",
};

// Premium emoji tag for HTML parse mode.
// Premium users → animated custom emoji sticker.
// Non-premium users → Unicode fallback from E_FB (never blank).
// Pass an explicit non-empty fallback to override the auto-lookup.
function em(id: string, fallback: string): string {
  const fb = fallback !== "" ? fallback : (E_FB[id] ?? "•");
  return `<tg-emoji emoji-id="${id}">${fb}</tg-emoji>`;
}

// ─── Small Caps ───────────────────────────────────────────────────────────────
// Converts uppercase A-Z to Unicode small caps. HTML-aware: skips text inside
// <tags> so HTML markup and emoji-ids are never corrupted.
const SC_MAP: Record<string, string> = {
  A:"ᴀ", B:"ʙ", C:"ᴄ", D:"ᴅ", E:"ᴇ", F:"ꜰ", G:"ɢ", H:"ʜ", I:"ɪ",
  J:"ᴊ", K:"ᴋ", L:"ʟ", M:"ᴍ", N:"ɴ", O:"ᴏ", P:"ᴘ", Q:"ǫ", R:"ʀ",
  S:"ꜱ", T:"ᴛ", U:"ᴜ", V:"ᴠ", W:"ᴡ", X:"x",  Y:"ʏ", Z:"ᴢ",
};
const SC_REVERSE_MAP = Object.fromEntries(Object.entries(SC_MAP).map(([plain, small]) => [small, plain.toLowerCase()]));

function normalizeSmallCaps(text: string): string {
  return text.split("").map((c) => SC_REVERSE_MAP[c] ?? c).join("");
}

function referralFromStartParam(param?: string | null): string | null {
  const normalized = normalizeSmallCaps((param || "").trim());
  return /^ref_\d{4,}$/.test(normalized) ? normalized : null;
}

// HTML-aware small caps: skips tags and literal code/pre content.
function sc(html: string): string {
  let out = "";
  let inTag = false;
  let literalTag: "code" | "pre" | null = null;
  for (let i = 0; i < html.length; i++) {
    const rest = html.slice(i).toLowerCase();
    if (!inTag && rest.startsWith("<code")) literalTag = "code";
    if (!inTag && rest.startsWith("<pre")) literalTag = "pre";
    if (!inTag && rest.startsWith("</code>")) literalTag = null;
    if (!inTag && rest.startsWith("</pre>")) literalTag = null;
    const c = html[i];
    if (c === "<")       { inTag = true;  out += c; }
    else if (c === ">")  { inTag = false; out += c; }
    else if (inTag)      { out += c; }
    else if (literalTag) { out += c; }
    else                 { out += SC_MAP[c] ?? c; }
  }
  return out;
}

// Plain-text small caps (for button text — no HTML)
function sct(text: string): string {
  return text.split("").map(c => SC_MAP[c] ?? c).join("");
}

// ─── Keyboards ────────────────────────────────────────────────────────────────
// Telegram Bot API fields on KeyboardButton:
//   style: "success" (green) | "danger" (red) | "primary" (blue)
//   icon_custom_emoji_id: premium emoji ID shown BEFORE the button text

type KBtn = KeyboardButton & {
  style?: "success" | "danger" | "primary";
  icon_custom_emoji_id?: string;
};
type KRow = KBtn[];
type CKeyboard = { keyboard: KRow[]; resize_keyboard: boolean; is_persistent?: boolean };

function btn(
  text: string,
  style: "success" | "danger" | "primary",
  emojiId?: string
): KBtn {
  return emojiId
    ? { text: sct(text), style, icon_custom_emoji_id: emojiId }
    : { text: sct(text), style };
}

const MAIN_MENU_TEXTS = new Set(
  ["GET NUMBER", "WEB PANEL", "SUPPORT ( DEVELOPER )", "SEARCH NUMBER", "BUY CREDIT", "WEB PANEL ACCESS", "STATUS", "PROFILE", "GIFT CARD", "REFER & EARN"].map((label) => sct(label)),
);

function mainMenuKeyboard(): CKeyboard {
  return {
    keyboard: [
      [
        btn("GET NUMBER",            "success", E.a2),         // 5104966345267610825
        btn("WEB PANEL",             "primary", E.sparkle),   // new #6 ✨
      ],
      [
        btn("SUPPORT ( DEVELOPER )", "danger",  E.support),   // ðŸ–¥
      ],
      [
        btn("SEARCH NUMBER",         "primary", E.search2),   // 5893382531037794941
        btn("BUY CREDIT",            "success", E.buy2),      // new buy ID
      ],
      [
        btn("STATUS",                "primary", E.name),      // 5190806721286657692
        btn("PROFILE",               "primary", E.profile2),  // 5269531045165816230
      ],
      [
        btn("GIFT CARD",             "success", E.a5),        // new #5
        btn("REFER & EARN",          "success", E.referral),  // ðŸ‘¥
      ],
      [
        btn("BACK",                  "danger",  E.signal),    // user's back ID
      ],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function numberMenuKeyboard(): CKeyboard {
  return {
    keyboard: [
      [
        btn("NEW NUMBER",      "success", E.a2),         // new #2
        btn("WATCH SMS",       "success", E.eye),        // ðŸ‘
      ],
      [
        btn("SMS HISTORY",     "primary", E.history),    // ðŸ“‹
        btn("STOP WATCH",      "danger",  E.stop),       // ðŸ›‘
      ],
      [
        btn("SEND SMS",        "primary", E.a3),         // new #3
        btn("NUMBERS HISTORY", "primary", E.a4),         // new #4
      ],
      [
        btn("BACK",            "danger",  E.signal),     // user's back ID
      ],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function watchMenuKeyboard(): CKeyboard {
  return {
    keyboard: [
      [
        btn("STOP WATCH",  "danger",  E.stop),     // ðŸ›‘
        btn("SMS HISTORY", "primary", E.history), // ðŸ“‹
      ],
      [
        btn("BACK",        "danger",  E.signal),  // user's back ID
      ],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function developerInlineKeyboard() {
  return {
    inline_keyboard: [[
      iBtn({
        label: "DEVELOPER",
        emojiId: E.support,
        url: "https://t.me/annebella",
        style: "danger",
      }),
    ]],
  };
}

function cancelKeyboard(): CKeyboard {
  return {
    keyboard: [
      [ btn("CANCEL", "danger", E.stop) ],  // ðŸ›‘
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

// â”€â”€â”€ Helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function divider(): string {
  return "〰️〰️〰️〰️〰️〰️〰️〰️〰️〰️";
}

function tableBlock(headers: string[], rows: Array<Array<string | number>>): string {
  const safeRows = rows.map((row) => row.map((cell, index) => {
    const value = escapeTelegramHtml(String(cell));
    return index === 0 ? sct(value) : value;
  }));
  const safeHeaders = headers.map((header) => sct(header));
  const widths = safeHeaders.map((header, index) =>
    Math.max(header.length, ...safeRows.map((row) => row[index]?.length ?? 0)),
  );
  const center = (cell: string, width: number) => {
    const left = Math.floor((width - cell.length) / 2);
    const right = width - cell.length - left;
    return `${" ".repeat(Math.max(0, left))}${cell}${" ".repeat(Math.max(0, right))}`;
  };
  const line = (cells: string[]) => cells.map((cell, index) => center(cell, widths[index])).join("  ");
  const rule = widths.map((width) => "─".repeat(width)).join("  ");
  return `<pre>${line(safeHeaders)}\n${rule}\n${safeRows.map(line).join("\n")}</pre>`;
}

function compactValue(value: string | number, max = 14): string {
  const text = String(value);
  if (text.length <= max) return text;
  const left = Math.max(6, Math.floor((max - 2) / 2));
  const right = Math.max(4, max - left - 2);
  return `${text.slice(0, left)}..${text.slice(-right)}`;
}

function wrapValue(value: string | number, chunk = 8): string {
  const text = String(value);
  if (text.length <= chunk + 4) return text;
  return text.replace(new RegExp(`([^\\s]{${chunk}})(?=\\S)`, "g"), "$1\u200B");
}

function richTableBlock(headers: string[], rows: Array<Array<string | number>>, emojiIds: string[] = []): string {
  const safeHeaders = headers.map((header) => sct(escapeTelegramHtml(header)).replace(/\|/g, "\\|"));
  const safeRows = rows.map((row, rowIndex) => row.map((cell, index) => {
    const value = escapeTelegramHtml(index === 0 ? String(cell) : wrapValue(cell)).replace(/\|/g, "\\|");
    if (index !== 0) return value;
    const emoji = emojiIds[rowIndex] ? `${em(emojiIds[rowIndex], "")} ` : "";
    return `${emoji}${sct(value)}`;
  }));
  return [
    `| ${safeHeaders.join(" | ")} |`,
    `| ${safeHeaders.map(() => ":---:").join(" | ")} |`,
    ...safeRows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function generateReferralCode(telegramId: string): string {
 return `ref_${telegramId}`;
}

async function getOrCreateUser(msg: Message, referredBy?: string | null) {
  const telegramId = String(msg.from!.id);
  const [existing] = await db
    .select()
    .from(botUsersTable)
    .where(eq(botUsersTable.telegramId, telegramId));

  if (existing) return existing;

  const [user] = await db
    .insert(botUsersTable)
    .values({
      telegramId,
      username: msg.from?.username || null,
      firstName: msg.from?.first_name || "User",
      referralCode: generateReferralCode(telegramId),
      referredBy: referredBy || null,
      smsCredits: FREE_START_CREDITS,
    })
    .returning();

  if (referredBy) {
    const [referrer] = await db
      .select()
      .from(botUsersTable)
      .where(eq(botUsersTable.referralCode, referredBy));

    if (referrer) {
      const newCount = referrer.referralCount + 1;
      const newSmsCredits = referrer.smsCredits + REFERRAL_REWARD_CREDITS;

      await db
        .update(botUsersTable)
        .set({ referralCount: newCount, smsCredits: newSmsCredits })
        .where(eq(botUsersTable.id, referrer.id));

      await db.insert(referralsTable).values({ referrerId: referrer.id, referredTelegramId: telegramId });
    }
  }

  return user;
}

async function hasGetNumberAccess(user: { smsCredits: number }): Promise<boolean> {
  return user.smsCredits >= NUMBER_PURCHASE_CREDITS;
}

// Check which channels the user has joined (requires bot to be admin in channels)
async function checkMembership(bot: TelegramBot, telegramId: string): Promise<boolean[]> {
  const channels = requiredChannels();
  return Promise.all(
    channels.map(async (ch) => {
      try {
        const m = await bot.getChatMember(ch.id, parseInt(telegramId));
        return ["member", "administrator", "creator"].includes(m.status);
      } catch {
        return false; // channel not accessible or user not found
      }
    })
  );
}

// â”€â”€â”€ Raw Telegram HTTP request (bypasses node-telegram-bot-api) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Needed because node-telegram-bot-api strips unknown fields like
// icon_custom_emoji_id on InlineKeyboardButton.  We hit the Bot API directly.
async function rawTelegramRequest(method: string, payload: Record<string, any>): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify(payload),
  });
  return res.json();
}

// Remove icon_custom_emoji_id / style from all buttons (fallback when Telegram rejects them)
function stripKeyboardIcons(payload: Record<string, any>): Record<string, any> {
  const p = JSON.parse(JSON.stringify(payload));
  const rm = p.reply_markup;
  if (rm?.inline_keyboard) {
    for (const row of rm.inline_keyboard)
      for (const b of row) { delete b.icon_custom_emoji_id; delete b.style; }
  }
  return p;
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<tg-emoji[^>]*>(.*?)<\/tg-emoji>/g, "$1")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<\/?(b|i|u|s|code|pre|a|blockquote|span)[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function withoutParseMode(payload: Record<string, any>): Record<string, any> {
  const p = stripKeyboardIcons(payload);
  p.text = stripHtmlToText(p.text || "");
  delete p.parse_mode;
  delete p.message_effect_id;
  return p;
}

function withMessageEffect(payload: Record<string, any>): Record<string, any> {
  if (!TELEGRAM_MESSAGE_EFFECT_ID || payload.message_effect_id) return payload;
  return { ...payload, message_effect_id: TELEGRAM_MESSAGE_EFFECT_ID };
}

function withoutMessageEffect(payload: Record<string, any>): Record<string, any> {
  const clone = { ...payload };
  delete clone.message_effect_id;
  return clone;
}

// â”€â”€â”€ Inline button with premium emoji via icon_custom_emoji_id (Adsbot style) â”€
// Same field as ReplyKeyboardButton — works on InlineKeyboardButton too when
// sent via raw HTTP.  Button text is clean small-caps only; icon appears left.
function iBtn(opts: {
  label:   string;
  emojiId: string;
  url?:    string;
  webAppUrl?: string;
  cb?:     string;
  copyText?: string;
  style?:  "success" | "danger" | "primary";
}): any {
  const btn: any = {
    text:                sct(opts.label),
    style:               opts.style ?? "success",
    icon_custom_emoji_id: opts.emojiId,
  };
  if (opts.url) btn.url           = opts.url;
  if (opts.webAppUrl) btn.web_app = { url: opts.webAppUrl };
  if (opts.cb)  btn.callback_data  = opts.cb;
  if (opts.copyText) btn.copy_text = { text: opts.copyText };
  return btn;
}

function forceJoinProgress(joinCount: number, total: number): string {
  return `${"■".repeat(joinCount)}${"□".repeat(Math.max(0, total - joinCount))} ${joinCount}/${total}`;
}

function forceJoinMessage(joined: boolean[]): string {
  const channels = requiredChannels();
  const joinCount = joined.filter(Boolean).length;
  const total = channels.length;
  const missing = channels
    .filter((_, index) => !joined[index])
    .map((channel, index) => `${index + 1}. ${channel.label}`)
    .join("\n");

  if (joinCount === total) {
    return (
      `${em(E.check, "")} <b>FORCE JOIN VERIFIED</b>\n${divider()}\n\n` +
      `${em(E.rocket, "")} ALL REQUIRED CHANNELS JOINED.\n` +
      `${em(E.lightning, "")} YOUR BOT ACCESS IS NOW UNLOCKED.`
    );
  }

  return (
    `${em(E.lock, "")} <b>FORCE JOIN REQUIRED</b>\n${divider()}\n\n` +
    `${em(E.globe, "")} <b>JOIN STATUS:</b> ${forceJoinProgress(joinCount, total)}\n` +
    `${em(E.warn, "")} <b>MISSING CHANNELS:</b>\n${missing || "None"}\n\n` +
    `${em(E.link, "")} JOIN ALL REQUIRED CHANNELS TO CONTINUE.\n` +
    `${em(E.refresh, "")} AFTER JOINING, TAP <b>CHECK JOINED</b>.`
  );
}

// Build 2x2 inline channel keyboard with join status + premium emoji
function buildChannelKeyboard(joined: boolean[], allJoined: boolean): { inline_keyboard: any[][] } {
  const channels = requiredChannels();
  const rows: any[][] = [];
  for (let i = 0; i < channels.length; i += 2) {
    const row: any[] = [];
    for (let j = i; j < Math.min(i + 2, channels.length); j++) {
      const ch = channels[j];
      const ok = joined[j];
      row.push(iBtn({
        label:   `${ok ? "JOINED" : "JOIN"} - ${ch.label}`,
        emojiId: ch.emojiId,
        url:     ch.url,
        style:   "success",
      }));
    }
    rows.push(row);
  }

  rows.push([
    iBtn({
      label:   allJoined ? "ENTER BOT" : "CHECK JOINED",
      emojiId: allJoined ? E.rocket : E.check,
      cb:      "check_joined",
      style:   allJoined ? "success" : "primary",
    }),
    iBtn({
      label:   "REFRESH",
      emojiId: E.refresh,
      cb:      "check_joined",
      style:   "primary",
    }),
  ]);
  rows.push([iBtn({
    label:   "SUPPORT",
    emojiId: E.support,
    url:     "https://t.me/AnnebellaStorechat",
    style:   "danger",
  })]);
  return { inline_keyboard: rows };
}

// â”€â”€â”€ Numbers History (file-based, like PHP bot) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface NumberHistoryEntry {
  deviceId: string;
  phoneNumber: string;
  deviceName: string;
  panelId: number;
  panelName: string;
  takenAt: number; // epoch ms
}

const HISTORY_FILE = path.join(process.cwd(), "numbers-history.json");

function loadNumbersHistory(): Record<string, NumberHistoryEntry[]> {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    }
  } catch { /* ignore */ }
  return {};
}

function saveNumbersHistory(data: Record<string, NumberHistoryEntry[]>) {
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(data, null, 2)); } catch { /* ignore */ }
}

function addToNumbersHistory(telegramId: string, entry: NumberHistoryEntry) {
  const data = loadNumbersHistory();
  if (!data[telegramId]) data[telegramId] = [];
  // Avoid exact duplicate (same deviceId taken within last 5 mins)
  const recent = data[telegramId].find(
    h => h.deviceId === entry.deviceId && Date.now() - h.takenAt < 5 * 60 * 1000
  );
  if (!recent) {
    data[telegramId].unshift(entry); // newest first
    if (data[telegramId].length > 20) data[telegramId] = data[telegramId].slice(0, 20);
    saveNumbersHistory(data);
  }
}

// Eligible devices = online (status true) AND at least one SMS received in the
// last hour. The SMS timestamp is the source of truth; an unknown timestamp is
// not treated as recent.
async function getAllActiveDevices() {
  const panels = await db.select().from(panelsTable);
  const all = [];
  const oneHourAgo = Date.now() - 60 * 60 * 1000;
  for (const panel of panels) {
    const devices = await fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name);
    const onlineDevices = devices.filter((device) => device.status);
    const eligible = await Promise.all(
      onlineDevices.map(async (device) => {
        let latestSmsTimestamp = device.lastSmsTimestampMs;

        // Some panel versions keep SMS under a separate path instead of
        // embedding it in clients/{deviceId}. Fall back to those paths, but
        // never fall back to status alone.
        if (latestSmsTimestamp === null) {
          const messages = await fetchDeviceSms(
            panel.firebaseUrl,
            panel.secretKey,
            device.id,
          );
          latestSmsTimestamp = getLatestSmsTimestamp(messages);
          device.lastSmsTimestampMs = latestSmsTimestamp;
        }

        return latestSmsTimestamp !== null && latestSmsTimestamp >= oneHourAgo
          ? device
          : null;
      }),
    );
    all.push(...eligible.filter((device): device is (typeof devices)[number] => device !== null));
  }
  return all;
}

// Watch polling: userId → intervalId
const watchIntervals = new Map<string, NodeJS.Timeout>();
type WatchCursor = { key: string; timestampMs: number | null };
const watchLastSms = new Map<string, WatchCursor>();

function getSmsKey(message: { sender: string; text: string; time: string }): string {
  return `${message.sender}:${message.text}:${message.time}`;
}

function extractOtpFromText(text: string): string | null {
  const preferred = text.match(/(?:otp|code|verification code|whatsapp code)[^0-9]*(\d[\d\s-]{2,14}\d)/i);
  const raw = preferred?.[1] ?? text.match(/\b(\d{3}[-\s]\d{3})\b/)?.[1] ?? text.match(/\b(\d{4,8})\b/)?.[1];
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 4 && digits.length <= 8 ? digits : null;
}

function escapeTelegramHtml(value: string): string {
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

function welcomeMessage(firstName: string, credits: number): string {
  return (
    `${em(E.lightning, "")} <b>ANNEBELLA SMS BOT</b> ${em(E.sparkle, "")}\n` +
    `${divider()}\n\n` +
    `${em(E.sparkle, "")} <b>WELCOME, ${escapeTelegramHtml(firstName)}!</b>\n\n` +
    `${em(E.india, "")} <b>GET REAL INDIAN VIRTUAL NUMBERS</b>\n` +
    `<i>SIM-based numbers with full SMS access.</i>\n\n` +
    `${divider()}\n\n` +
    `${em(E.fire, "")} <b>WHY ANNEBELLA?</b>\n\n` +
    `${em(E.sim, "")} REAL INDIAN NUMBERS - 6 TO 9 SERIES\n` +
    `${em(E.sms, "")} LIVE SMS ON THE SAME NUMBER\n` +
    `${em(E.refresh, "")} FAST OTP DELIVERY IN SECONDS\n` +
    `${em(E.lock, "")} PRIVATE AND SECURE ACCESS\n` +
    `${em(E.gift, "")} START FREE - NO CARD NEEDED\n\n` +
    `${divider()}\n\n` +
    `${em(E.credits, "")} <b>FREE SIGNUP BONUS</b>\n` +
    `${credits} CREDITS AVAILABLE IN YOUR ACCOUNT.\n\n` +
    `${em(E.coin, "")} <b>CREDITS PLAN</b>\n` +
    `${em(E.phone, "")} GET NUMBER  →  <b>${NUMBER_PURCHASE_CREDITS} CREDITS</b>\n` +
    `${em(E.referral, "")} REFER FRIEND →  <b>${REFERRAL_REWARD_CREDITS} CREDITS</b>\n\n` +
    `${divider()}\n\n` +
    `${em(E.rocket, "")} <i>CHOOSE AN OPTION FROM THE MENU BELOW.</i>`
  );
}

type NumberCreditState = {
  numberCreditCharged?: boolean;
  liveSmsReceived?: boolean;
};

type PendingCreditPayment =
  | {
      type: "credit_payment";
      credits: number;
      price: number | null;
      method?: "upi" | "usdt";
    }
  | {
      type: "billing_proof";
      orderId: string;
      orderCode: string;
      orderType: "credits" | "web_panel";
      packLabel: string;
      amount: number;
      credits: number;
    };

function dataUrlToBuffer(dataUrl: string): Buffer | null {
  const m = String(dataUrl || "").match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
  if (!m) return null;
  try {
    return Buffer.from(m[1], "base64");
  } catch {
    return null;
  }
}

function formatExpiryLabel(expiresAt: Date | string | null | undefined): string {
  if (!expiresAt) return "LOCKED";
  if (isPermanentExpiry(expiresAt)) return "PERMANENT / LIFETIME";
  const d = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (!Number.isFinite(d.getTime()) || d.getTime() <= Date.now()) return "EXPIRED";
  const daysLeft = Math.max(1, Math.ceil((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
  return `${d.toLocaleDateString("en-IN")} (${daysLeft}d left)`;
}

function parseStateData<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function paymentQrUrl(settings: PaymentSettings, credits: number, price: number | null): string {
  const params = new URLSearchParams({
    pa: settings.upiId,
    pn: "Gaurav",
    cu: "INR",
    tn: `AnneBella ${credits} Credits`,
  });
  if (price !== null) params.set("am", String(price));
  return `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(`upi://pay?${params.toString()}`)}`;
}

// Bot credit packages (BUY CREDIT → CREDITS), same as before the Antigravity rewrite.
const BOT_CREDIT_PACKAGES: Array<{ cb: string; credits: number; price: number }> = [
  { cb: "buy_100", credits: 100, price: 49 },
  { cb: "buy_500", credits: 500, price: 199 },
  { cb: "buy_1000", credits: 1000, price: 349 },
  { cb: "buy_5000", credits: 5000, price: 999 },
];

// UPI QR made on our own server (no third-party QR site); falls back to the old QR link.
async function paymentQrPhoto(settings: PaymentSettings, credits: number, price: number | null): Promise<Buffer | string> {
  try {
    const cfg = await readBillingConfig();
    const uri = buildUpiUri(settings.upiId, cfg.payeeName, price, `AnneBella ${credits} Credits`);
    return await makeUpiQrPng(uri);
  } catch (err) {
    logger.warn({ err }, "Local UPI QR failed, using QR link");
    return paymentQrUrl(settings, credits, price);
  }
}

function paymentMethodKeyboard(settings: PaymentSettings): { inline_keyboard: any[][] } {
  return {
    inline_keyboard: [
      [
        iBtn({ label: isUpiAvailable(settings) ? "UPI" : "UPI OFF", emojiId: E.upi, cb: "paymethod_upi", style: isUpiAvailable(settings) ? "success" : "danger" }),
        iBtn({ label: isUsdtAvailable(settings) ? "USDT" : "USDT OFF", emojiId: E.usdt, cb: "paymethod_usdt", style: isUsdtAvailable(settings) ? "primary" : "danger" }),
      ],
    ],
  };
}

function usdtKeyboard(settings: PaymentSettings): { inline_keyboard: any[][] } {
  return {
    inline_keyboard: [
      [
        iBtn({ label: "BINANCE ID", emojiId: E.binance, copyText: settings.usdtBinanceId, style: "success" }),
        iBtn({ label: "TRC20", emojiId: E.star, copyText: settings.usdtTrc20Address, style: "primary" }),
      ],
      [
        iBtn({ label: "BEP20", emojiId: E.star, copyText: settings.usdtBep20Address, style: "success" }),
        iBtn({ label: "ERC20", emojiId: E.star, copyText: settings.usdtErc20Address, style: "danger" }),
      ],
    ],
  };
}

function paymentMethodMessage(pending: PendingCreditPayment, settings: PaymentSettings): string {
  const upiStatus = isUpiAvailable(settings) ? "AVAILABLE" : "TEMPORARILY UNAVAILABLE";
  const usdtStatus = isUsdtAvailable(settings) ? "AVAILABLE" : "TEMPORARILY UNAVAILABLE";
  const amtText = pending.type === "credit_payment"
    ? (pending.price !== null ? `₹${pending.price}` : "CUSTOM / MANUAL")
    : `₹${pending.amount}`;
  return (
    `${em(E.buy, "")} <b>SELECT PAYMENT METHOD</b>\n${divider()}\n\n` +
    `${em(E.credits, "")} <b>PACKAGE:</b> ${pending.credits} CREDITS\n` +
    `${em(E.money, "")} <b>AMOUNT:</b> ${amtText}\n\n` +
    `${em(E.upi, "")} <b>UPI:</b> ${upiStatus}\n` +
    `${em(E.usdt, "")} <b>USDT:</b> ${usdtStatus}`
  );
}

function generatedNumberMessage(device: Awaited<ReturnType<typeof getAllActiveDevices>>[number], displayPhone: string, creditsAfterPurchase: number): string {
  return (
    `${divider()}\n` +
    `${em(E.lightning, "")} <b>RANDOM NUMBER GENERATED!</b>\n` +
    `${divider()}\n\n` +
    tableBlock(["DETAIL", "VALUE"], [
      ["DEVICE ID", `N${device.id}`],
      ["NUMBER", displayPhone],
      ["DEVICE NAME", device.name || device.model || device.id],
      ["DATABASE", device.panelName],
      ["STATUS", "ONLINE"],
      ["BATTERY", device.battery || "—"],
    ]) +
    `\n\n${divider()}\n\n` +
    `${em(E.credits, "")} CREDITS REMAINING: <b>${creditsAfterPurchase}</b>\n` +
    `${em(E.refresh, "")} CANCEL BEFORE LIVE SMS = ${NUMBER_PURCHASE_CREDITS} CREDITS REFUND\n` +
    `${em(E.history, "")} NUMBERS HISTORY MEIN SAVED — ANYTIME DEKHO.`
  );
}

function generatedNumberRichMessage(device: Awaited<ReturnType<typeof getAllActiveDevices>>[number], displayPhone: string, creditsAfterPurchase: number): string {
  return (
    `${divider()}\n\n` +
    `${em(E.lightning, "")} <b>RANDOM NUMBER GENERATED!</b>\n\n` +
    `${divider()}\n\n` +
    richTableBlock(["DETAIL", "VALUE"], [
      ["DEVICE ID", `N${device.id}`],
      ["NUMBER", displayPhone],
      ["DEVICE NAME", device.name || device.model || device.id],
      ["DATABASE", device.panelName],
      ["STATUS", "ONLINE"],
      ["BATTERY", device.battery || "—"],
    ], [E.id, E.phone, E.device, E.panel, E.online, E.battery]) +
    `\n\n${divider()}\n\n` +
    `${em(E.credits, "")} CREDITS REMAINING: <b>${creditsAfterPurchase}</b>\n` +
    `${em(E.refresh, "")} CANCEL BEFORE LIVE SMS = ${NUMBER_PURCHASE_CREDITS} CREDITS REFUND\n` +
    `${em(E.history, "")} NUMBERS HISTORY MEIN SAVED — ANYTIME DEKHO.`
  );
}

function numberState(liveSmsReceived = false): string {
  return JSON.stringify({ numberCreditCharged: true, liveSmsReceived } satisfies NumberCreditState);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function refundNumberCreditIfUnused(user: { id: number; smsCredits: number; stateData: string | null }) {
  const data = parseStateData<NumberCreditState>(user.stateData);
  if (!data?.numberCreditCharged || data.liveSmsReceived) return user.smsCredits;
  const refundedCredits = user.smsCredits + NUMBER_PURCHASE_CREDITS;
  await db
    .update(botUsersTable)
    .set({
      smsCredits: refundedCredits,
      assignedDeviceId: null,
      assignedPanelId: null,
      stateData: null,
    })
    .where(eq(botUsersTable.id, user.id));
  return refundedCredits;
}

// â”€â”€â”€ Handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function setupHandlers(bot: TelegramBot) {
  // Auto-applies sc() small-caps + defaults parse_mode to HTML.
  // When an inline keyboard is present, sends via raw HTTP so that
  // icon_custom_emoji_id on InlineKeyboardButton is preserved
  // (node-telegram-bot-api strips unknown fields during serialisation).
  const send = async (cid: number, html: string, opts: Record<string, any> = {}) => {
    await bot.sendChatAction(cid, "typing").catch(() => {});
    if (typeof opts.rich_markdown === "string") {
      const payload: Record<string, any> = withMessageEffect({
        chat_id: cid,
        rich_message: { markdown: sc(opts.rich_markdown) },
      });
      for (const [k, v] of Object.entries(opts)) {
        if (k !== "rich_markdown" && k !== "parse_mode") payload[k] = v;
      }
      const richResult = await rawTelegramRequest("sendRichMessage", payload);
      if (richResult.ok) return richResult;
      if (payload.message_effect_id) {
        const noEffect = await rawTelegramRequest("sendRichMessage", withoutMessageEffect(payload));
        if (noEffect.ok) return noEffect;
      }
      logger.warn({ description: richResult.description }, "Rich message failed, falling back to regular message");
      const fallbackOpts = { ...opts };
      delete fallbackOpts.rich_markdown;
      delete fallbackOpts.message_effect_id;
      return send(cid, html, fallbackOpts);
    }
    const rm = opts.reply_markup;
    const hasInline = rm && typeof rm === "object" && "inline_keyboard" in rm;
    if (hasInline) {
      const payload: Record<string, any> = withMessageEffect({
        chat_id:      cid,
        text:         sc(html),
        parse_mode:   "HTML",
        reply_markup: rm,
      });
      // carry through any extra opts (disable_web_page_preview etc.)
      for (const [k, v] of Object.entries(opts)) {
        if (k !== "reply_markup" && k !== "parse_mode") payload[k] = v;
      }
      const result = await rawTelegramRequest("sendMessage", payload);
      // If Telegram rejects (e.g. icon not supported), retry without icons
      if (!result.ok) {
        const noEffect = payload.message_effect_id
          ? await rawTelegramRequest("sendMessage", withoutMessageEffect(payload))
          : result;
        if (noEffect.ok) return noEffect;
        const noIcons = await rawTelegramRequest("sendMessage", stripKeyboardIcons(withoutMessageEffect(payload)));
        if (!noIcons.ok) {
          return rawTelegramRequest("sendMessage", withoutParseMode(payload));
        }
        return noIcons;
      }
      return result;
    }
    try {
      return await bot.sendMessage(cid, sc(html), withMessageEffect({ parse_mode: "HTML", ...opts }));
    } catch (err) {
      if (TELEGRAM_MESSAGE_EFFECT_ID && !opts.message_effect_id) {
        try {
          return await bot.sendMessage(cid, sc(html), { parse_mode: "HTML", ...opts });
        } catch {
          // Fall through to plain-text compatibility fallback.
        }
      }
      logger.warn({ err }, "HTML message failed, retrying as plain text");
      const plainOpts: Record<string, any> = { ...opts };
      delete plainOpts.parse_mode;
      delete plainOpts.message_effect_id;
      return bot.sendMessage(cid, stripHtmlToText(sc(html)), plainOpts);
    }
  };

  const sendPhoto = async (cid: number | string, photo: string | Buffer, opts: Record<string, any> = {}) => {
    const fileOpts = Buffer.isBuffer(photo) ? { filename: "upi-qr.png", contentType: "image/png" } : undefined;
    try {
      await bot.sendChatAction(cid, "upload_photo").catch(() => {});
      const htmlOpts = opts.caption && opts.parse_mode === "HTML" ? { ...opts, caption: sc(opts.caption) } : opts;
      return await (bot.sendPhoto as any)(cid, photo, withMessageEffect(htmlOpts), fileOpts);
    } catch (err) {
      if (TELEGRAM_MESSAGE_EFFECT_ID && !opts.message_effect_id) {
        try {
          const htmlOpts = opts.caption && opts.parse_mode === "HTML" ? { ...opts, caption: sc(opts.caption) } : opts;
          return await (bot.sendPhoto as any)(cid, photo, htmlOpts, fileOpts);
        } catch {
          // Fall through to plain caption fallback.
        }
      }
      if (!opts.caption || opts.parse_mode !== "HTML") throw err;
      logger.warn({ err }, "HTML photo caption failed, retrying as plain text");
      const plainOpts: Record<string, any> = { ...opts, caption: stripHtmlToText(sc(opts.caption)) };
      delete plainOpts.parse_mode;
      return (bot.sendPhoto as any)(cid, photo, plainOpts, fileOpts);
    }
  };

  const streamAiDraft = async (
    cid: number,
    finalHtml: string,
    opts: Record<string, any> = {},
  ): Promise<boolean> => {
    const draftId = Math.floor(Date.now() % 2147480000) || 1;
    const html = sc(finalHtml);
    const plainPreview = stripHtmlToText(html).slice(0, 900);
    let sentAnyDraft = false;

    for (let i = 220; i <= plainPreview.length; i += 220) {
      const result = await rawTelegramRequest("sendMessageDraft", {
        chat_id: cid,
        draft_id: draftId,
        text: plainPreview.slice(0, i),
        can_stop: true,
      });
      if (!result.ok) {
        logger.warn({ description: result.description }, "AI draft stream failed");
        break;
      }
      sentAnyDraft = true;
      await wait(12);
    }

    if (sentAnyDraft && plainPreview.length) {
      await rawTelegramRequest("sendMessageDraft", {
        chat_id: cid,
        draft_id: draftId,
        text: plainPreview,
        can_stop: true,
      }).catch(() => {});
      await wait(15);
    }

    await send(cid, finalHtml, opts);
    return sentAnyDraft;
  };

  // Owner proof cards: once an order is decided, its APPROVE/DECLINE buttons become one status button.
  const ownerStatusLabel = (source: string) =>
    source.startsWith("gmail_") ? "AUTO APPROVED · GMAIL"
      : source === "telegram_owner" ? "APPROVED BY ADMIN"
      : "APPROVED · ADMIN PANEL";
  const setOwnerCardStatus = async (chatId: string | number, messageId: number, label: string, ok = true) => {
    const payload = {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [[iBtn({ label, emojiId: ok ? E.check : E.warn, cb: "noop", style: ok ? "success" : "danger" })]] },
    };
    try {
      const r = await rawTelegramRequest("editMessageReplyMarkup", payload);
      if (!r?.ok) await rawTelegramRequest("editMessageReplyMarkup", stripKeyboardIcons(payload));
    } catch (err) {
      logger.warn({ err, chatId, messageId }, "Owner card status update failed");
    }
  };
  const notifyOwnerOfOrder = async (event: Parameters<Parameters<typeof setTelegramNotifyHandler>[0]>[0]) => {
    const src = String(event.source || "");
    if (event.ownerChatId && event.ownerMessageId && src !== "telegram_owner") {
      await setOwnerCardStatus(event.ownerChatId, event.ownerMessageId, ownerStatusLabel(src));
    }
    if (!src.startsWith("gmail_")) return;
    let buyer: typeof botUsersTable.$inferSelect | undefined;
    try {
      [buyer] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, String(event.telegramId)));
    } catch {
      buyer = undefined;
    }
    const isWeb = event.orderType === "web_panel";
    const notice =
      `${em(E.check, "")} <b>PAYMENT AUTO-APPROVED · GMAIL</b>\n${divider()}\n\n` +
      `${em(E.profile, "")} <b>USER:</b> ${escapeTelegramHtml(buyer?.firstName || "-")}${buyer?.username ? ` (@${escapeTelegramHtml(buyer.username)})` : ""}\n` +
      `${em(E.id, "")} <b>ID:</b> <code>${escapeTelegramHtml(String(event.telegramId))}</code>\n` +
      `${em(E.star, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(event.orderCode)}</code>\n` +
      `${em(E.crown, "")} <b>ITEM:</b> ${escapeTelegramHtml(event.packLabel)}\n` +
      `${em(E.money, "")} <b>AMOUNT:</b> ₹${Number(event.amountRupees).toFixed(2)}\n` +
      (event.matchedUtr ? `${em(E.link, "")} <b>UTR:</b> <code>${escapeTelegramHtml(event.matchedUtr)}</code>\n` : "") +
      `\n${em(E.lightning, "")} Bank email Gmail mein match ho gaya, ${isWeb ? "plan activate" : "credits add"} ho gaye. Kuch karna nahi hai.`;
    const opts: Record<string, any> = { parse_mode: "HTML" };
    if (event.ownerMessageId && String(event.ownerChatId) === String(OWNER_CHAT_ID)) {
      opts.reply_to_message_id = event.ownerMessageId;
      opts.allow_sending_without_reply = true;
    }
    await send(Number(OWNER_CHAT_ID), notice, opts as any).catch((err) => logger.warn({ err }, "Owner auto-approve notice failed"));
  };

  setTelegramNotifyHandler(async (event) => {
    void notifyOwnerOfOrder(event).catch((err) => logger.warn({ err }, "Owner order notice failed"));
    const cid = Number(event.telegramId);
    if (!Number.isFinite(cid)) return;
    if (event.orderType === "web_panel") {
      const validLabel = event.permanent
        ? "PERMANENT / LIFETIME"
        : formatExpiryLabel(event.expiresAt);
      const reply_markup = event.webUrl
        ? { inline_keyboard: [[iBtn({ label: "OPEN MINI APP", emojiId: E.panel, webAppUrl: event.webUrl, style: "primary" })]] }
        : mainMenuKeyboard();
      await send(
        cid,
        `${em(E.check, "")} <b>WEB PANEL ACCESS ACTIVATED!</b>\n${divider()}\n\n` +
        `${em(E.crown, "")} <b>PLAN:</b> ${escapeTelegramHtml(event.packLabel)}\n` +
        `${em(E.id, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(event.orderCode)}</code>\n` +
        `${em(E.money, "")} <b>PAID:</b> ₹${Number(event.amountRupees).toFixed(2)}\n` +
        `${em(E.timer, "")} <b>VALIDITY:</b> <b>${validLabel}</b>\n\n` +
        `${em(E.link, "")} NICHE BUTTON SE WEB PANEL / MINI APP OPEN KARO.`,
        { parse_mode: "HTML", reply_markup: reply_markup as any }
      ).catch((err) => logger.warn({ err, cid }, "Failed to send web_panel activation message"));
    } else {
      await send(
        cid,
        `${em(E.check, "")} <b>PAYMENT VERIFIED — CREDITS ADDED!</b>\n${divider()}\n\n` +
        `${em(E.id, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(event.orderCode)}</code>\n` +
        `${em(E.money, "")} <b>PAID:</b> ₹${Number(event.amountRupees).toFixed(2)}\n` +
        `${em(E.credits, "")} <b>ADDED:</b> +${event.credits || 0} CREDITS\n` +
        `${em(E.star, "")} <b>NEW BALANCE:</b> <b>${event.newBalance ?? 0} CREDITS</b>`,
        { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
      ).catch((err) => logger.warn({ err, cid }, "Failed to send credit confirmation message"));
    }
  });

  // ─── BUY CREDIT: menu → Credits (old flow) / Web Panel Access (plans) ─────
  const buyMenuRows: Array<Array<string | number>> = [
    ["CREDITS", "OTP NUMBERS"],
    ["WEB PANEL", "MINI APP ACCESS"],
  ];

  const autoVerifyOn = async (): Promise<boolean> => {
    try {
      return isGmailAutoVerifyOn(await readBillingConfig());
    } catch {
      return false;
    }
  };

  const sendBuyMenu = async (cid: number) => {
    const head =
      `${em(E.buy, "")} <b>BUY CREDIT</b>\n` +
      `${divider()}\n\n` +
      `${em(E.lightning, "")} <b>WHAT DO YOU WANT TO BUY?</b>\n` +
      `Credits se OTP numbers lo, ya Web Panel Access se Mini App unlock karo.\n\n`;
    const tail = `\n\n${em(E.history, "")} Niche se ek option choose karo.`;
    await streamAiDraft(cid, head + tableBlock(["OPTION", "FOR"], buyMenuRows) + tail, {
      parse_mode: "HTML",
      rich_markdown: head + richTableBlock(["OPTION", "FOR"], buyMenuRows, [E.credits, E.crown]) + tail,
      reply_markup: {
        inline_keyboard: [
          [iBtn({ label: "CREDITS", emojiId: E.credits, cb: "buymenu_credits", style: "success" })],
          [iBtn({ label: "WEB PANEL ACCESS", emojiId: E.crown, cb: "buymenu_webpanel", style: "primary" })],
        ],
      },
    });
  };

  // Same packages, table and coloured buttons as the bot had before the Antigravity rewrite.
  const sendCreditPackages = async (cid: number) => {
    const auto = await autoVerifyOn();
    const creditPackageRows: Array<Array<string | number>> = BOT_CREDIT_PACKAGES.map((p) => [String(p.credits), `₹${p.price}`]);
    const head =
      `${em(E.buy, "")} <b>BUY CREDITS</b>\n` +
      `${divider()}\n\n` +
      `${em(E.credits, "")} <b>SELECT A CREDIT PACKAGE</b>\n` +
      `Package select karne ke baad payment method choose karo: UPI ya USDT.\n\n`;
    const tail = auto
      ? `\n\n${em(E.lightning, "")} UPI payment Gmail Auto-Verify se apne aap approve hota hai. USDT ka screenshot yahi bot mein bhejo.`
      : `\n\n${em(E.history, "")} Payment complete karke screenshot yahi bot mein bhejo for approval.`;
    await streamAiDraft(cid, head + tableBlock(["CREDIT", "PRICE"], creditPackageRows) + tail, {
      parse_mode: "HTML",
      rich_markdown: head + richTableBlock(["CREDIT", "PRICE"], creditPackageRows, [E.credits, E.credits, E.crown, E.fire]) + tail,
      reply_markup: {
        inline_keyboard: [
          [
            iBtn({ label: "100 CREDITS", emojiId: E.credits, cb: "buy_100", style: "success" }),
            iBtn({ label: "500 CREDITS", emojiId: E.money, cb: "buy_500", style: "primary" }),
          ],
          [
            iBtn({ label: "1000 CREDITS", emojiId: E.crown, cb: "buy_1000", style: "success" }),
            iBtn({ label: "5000 CREDITS", emojiId: E.fire, cb: "buy_5000", style: "danger" }),
          ],
          [iBtn({ label: "CUSTOM CREDITS", emojiId: E.buy, cb: "buy_custom", style: "primary" })],
        ],
      },
    });
  };

  const planName = (p: { label: string }) => p.label.replace(/\s*access$/i, "").toUpperCase();
  const planValidity = (p: { permanent: boolean; durationDays: number }) =>
    p.permanent ? "LIFETIME" : `${p.durationDays} DAY${p.durationDays === 1 ? "" : "S"}`;
  const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
  const WP_STYLES: Array<"success" | "primary" | "danger"> = ["success", "primary", "success", "danger"];
  const WP_ICONS = [E.lightning, E.credits, E.crown, E.fire];

  // Same plans as the mini app lock screen (WEB_PANEL_PLANS).
  const sendWebPanelPlans = async (cid: number) => {
    const auto = await autoVerifyOn();
    const planRows: Array<Array<string | number>> = WEB_PANEL_PLANS.map((p) => [planName(p), inr(p.rupees), planValidity(p)]);
    const head =
      `${em(E.crown, "")} <b>WEB PANEL ACCESS</b>\n` +
      `${divider()}\n\n` +
      `${em(E.panel, "")} <b>SELECT A PLAN</b>\n` +
      `Mini App / Web Panel unlock karne ke liye plan choose karo, phir payment method: UPI ya USDT.\n\n`;
    const tail = auto
      ? `\n\n${em(E.lightning, "")} UPI payment Gmail Auto-Verify se 30–60 sec mein activate hota hai.`
      : `\n\n${em(E.history, "")} Payment complete karke screenshot yahi bot mein bhejo for approval.`;
    const rows: any[][] = [];
    WEB_PANEL_PLANS.forEach((p, i) => {
      const b = iBtn({ label: `${planName(p)} • ${inr(p.rupees)}`, emojiId: WP_ICONS[i % WP_ICONS.length], cb: `wp_plan_${p.id}`, style: WP_STYLES[i % WP_STYLES.length] });
      if (i % 2 === 0) rows.push([b]);
      else rows[rows.length - 1].push(b);
    });
    await streamAiDraft(cid, head + tableBlock(["PLAN", "PRICE", "VALIDITY"], planRows) + tail, {
      parse_mode: "HTML",
      rich_markdown: head + richTableBlock(["PLAN", "PRICE", "VALIDITY"], planRows, WP_ICONS) + tail,
      reply_markup: { inline_keyboard: rows },
    });
  };

  const sendWebPanelMethods = async (cid: number, planId: string) => {
    const plan = WEB_PANEL_PLANS.find((p) => p.id === planId);
    if (!plan) {
      await send(cid, `${em(E.warn, "")} PLAN NOT FOUND. BUY CREDIT → WEB PANEL ACCESS DOBARA OPEN KARO.`, { parse_mode: "HTML" });
      return;
    }
    const settings = await getPaymentSettings();
    const auto = await autoVerifyOn();
    const upiOk = isUpiAvailable(settings);
    const usdtOk = isUsdtAvailable(settings);
    await streamAiDraft(
      cid,
      `${em(E.buy, "")} <b>SELECT PAYMENT METHOD</b>\n${divider()}\n\n` +
      `${em(E.crown, "")} <b>PLAN:</b> ${planName(plan)} ACCESS\n` +
      `${em(E.timer, "")} <b>VALIDITY:</b> ${planValidity(plan)}\n` +
      `${em(E.money, "")} <b>AMOUNT:</b> ${inr(plan.rupees)}\n\n` +
      `${em(E.upi, "")} <b>UPI:</b> ${upiOk ? (auto ? "AVAILABLE • AUTO-VERIFY" : "AVAILABLE • ADMIN APPROVAL") : "TEMPORARILY UNAVAILABLE"}\n` +
      `${em(E.usdt, "")} <b>USDT:</b> ${usdtOk ? "AVAILABLE • ADMIN APPROVAL" : "TEMPORARILY UNAVAILABLE"}`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[
            iBtn({ label: upiOk ? "UPI" : "UPI OFF", emojiId: E.upi, cb: `wppay_upi_${plan.id}`, style: upiOk ? "success" : "danger" }),
            iBtn({ label: usdtOk ? "USDT" : "USDT OFF", emojiId: E.usdt, cb: `wppay_usdt_${plan.id}`, style: usdtOk ? "primary" : "danger" }),
          ]],
        },
      },
    );
  };

  // UPI QR for a billing order. Auto-verify ON → exact paise amount + CHECK / UPLOAD buttons;
  // OFF → plain amount and the user just sends the screenshot for admin approval.
  const sendBillingOrderQr = async (cid: number, order: Record<string, any>, opts: { auto?: boolean } = {}) => {
    const auto = typeof opts.auto === "boolean" ? opts.auto : await autoVerifyOn();
    const payable = Number(order.payableAmount || 0);
    const payableText = `₹${payable.toLocaleString("en-IN", { minimumFractionDigits: auto ? 2 : 0, maximumFractionDigits: 2 })}`;
    const isWeb = order.orderType === "web_panel";
    const summary = isWeb
      ? `${em(E.crown, "")} <b>PLAN:</b> ${escapeTelegramHtml(String(order.packLabel || "Web Panel Access").toUpperCase())}\n` +
        `${em(E.timer, "")} <b>VALIDITY:</b> ${order.permanent ? "LIFETIME" : `${order.durationDays} DAY${Number(order.durationDays) === 1 ? "" : "S"}`}\n`
      : `${em(E.credits, "")} <b>PACKAGE:</b> ${order.credits} CREDITS${Number(order.bonusCredits) > 0 ? ` (+${order.bonusCredits} BONUS)` : ""}\n`;
    const caption =
      `${em(E.buy, "")} <b>PAYMENT QR</b>\n${divider()}\n\n` +
      summary +
      `${em(E.money, "")} <b>${auto ? "PAY EXACT" : "AMOUNT"}:</b> <code>${payableText}</code>\n` +
      `${em(E.upi, "")} <b>UPI:</b> <code>${escapeTelegramHtml(String(order.upiId || ""))}</code>\n` +
      `${em(E.id, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(String(order.orderCode || ""))}</code>\n\n` +
      (auto
        ? `${em(E.lightning, "")} <b>AUTO-VERIFY ON:</b> exact <code>${payableText}</code> pay karo (paise ke saath). 30–60 sec mein apne aap approve ho jayega.\n` +
          `${em(E.history, "")} Approve na ho to CHECK PAYMENT dabao ya UPLOAD SCREENSHOT karo.`
        : `${em(E.history, "")} Complete the payment and send the screenshot in this bot for manual approval.`);

    const reply_markup: any = auto
      ? {
          inline_keyboard: [
            [
              iBtn({ label: "CHECK PAYMENT", emojiId: E.refresh, cb: `verify_order_${order.id}`, style: "success" }),
              iBtn({ label: "UPLOAD SCREENSHOT", emojiId: E.history, cb: `manual_order_${order.id}`, style: "primary" }),
            ],
            [iBtn({ label: "CANCEL ORDER", emojiId: E.warn, cb: `cancel_order_${order.id}`, style: "danger" })],
          ],
        }
      : cancelKeyboard();

    if (!auto) {
      const proofState: PendingCreditPayment = {
        type: "billing_proof",
        orderId: String(order.id),
        orderCode: String(order.orderCode || ""),
        orderType: isWeb ? "web_panel" : "credits",
        packLabel: String(order.packLabel || ""),
        amount: payable,
        credits: Number(order.credits || 0),
      };
      await db
        .update(botUsersTable)
        .set({ state: "pending_credit_payment", stateData: JSON.stringify(proofState) })
        .where(eq(botUsersTable.telegramId, String(order.telegramId)));
    }

    const uri = String(order.upiUri || "");
    const staticBuf = order.qrMode === "static" ? dataUrlToBuffer(String(order.qrDataUrl || "")) : null;
    let photo: Buffer | string;
    if (staticBuf) {
      photo = staticBuf;
    } else {
      try {
        photo = await makeUpiQrPng(uri);
      } catch {
        photo = dataUrlToBuffer(String(order.qrDataUrl || "")) || `https://api.qrserver.com/v1/create-qr-code/?size=512x512&data=${encodeURIComponent(uri)}`;
      }
    }
    try {
      await sendPhoto(cid, photo, { caption, parse_mode: "HTML", reply_markup });
    } catch (err) {
      logger.warn({ err }, "QR photo with styled buttons failed, retrying without button icons");
      await sendPhoto(cid, photo, { caption, parse_mode: "HTML", reply_markup: stripKeyboardIcons({ reply_markup }).reply_markup });
    }
  };

  const sendPaymentProofToOwner = async (
    proofMessage: Message,
    user: typeof botUsersTable.$inferSelect,
    pending: PendingCreditPayment,
  ) => {
    if (pending.type === "billing_proof") {
      const proofAuto = await autoVerifyOn();
      const caption =
        `${em(E.buy, "")} <b>MANUAL PAYMENT PROOF (${pending.orderType === "web_panel" ? "WEB PANEL" : "CREDITS"})</b>\n${divider()}\n\n` +
        `${em(E.profile, "")} <b>USER:</b> ${escapeTelegramHtml(user.firstName)}\n` +
        `${em(E.id, "")} <b>ID:</b> <code>${user.telegramId}</code>\n` +
        `${em(E.link, "")} <b>USERNAME:</b> ${user.username ? `@${escapeTelegramHtml(user.username)}` : "N/A"}\n` +
        `${em(E.star, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(pending.orderCode)}</code>\n` +
        `${em(E.crown, "")} <b>ITEM:</b> ${escapeTelegramHtml(pending.packLabel)}\n` +
        `${em(E.money, "")} <b>AMOUNT:</b> ₹${Number(pending.amount).toFixed(2)}\n` +
        `${em(E.refresh, "")} <b>STATUS:</b> ${proofAuto ? "PENDING · GMAIL CHECKING" : "PENDING · CHECK SCREENSHOT"}`;

      const reply_markup = {
        inline_keyboard: [[
          iBtn({ label: "APPROVE ORDER", emojiId: E.check, cb: `pay_ord_approve_${pending.orderId}`, style: "success" }),
          iBtn({ label: "DECLINE ORDER", emojiId: E.warn, cb: `pay_ord_decline_${pending.orderId}`, style: "danger" }),
        ]],
      };
      let copied: { message_id?: number } | undefined;
      try {
        copied = (await bot.copyMessage(OWNER_CHAT_ID, proofMessage.chat.id, proofMessage.message_id, {
          caption: sc(caption),
          parse_mode: "HTML",
          reply_markup,
        } as any)) as any;
      } catch (err) {
        logger.warn({ err, ownerChatId: OWNER_CHAT_ID, userId: user.telegramId }, "HTML billing proof copy failed, retrying plain text");
        copied = (await bot.copyMessage(OWNER_CHAT_ID, proofMessage.chat.id, proofMessage.message_id, {
          caption: stripHtmlToText(sc(caption)),
          reply_markup,
        } as any)) as any;
      }
      if (copied?.message_id) {
        await setOrderOwnerMessage(pending.orderId, OWNER_CHAT_ID, copied.message_id).catch((err) => logger.warn({ err }, "Could not save owner proof card"));
        const latest = await findBillingOrderById(pending.orderId).catch(() => null);
        if (latest && (latest.status === "verified" || latest.status === "paid")) {
          await setOwnerCardStatus(OWNER_CHAT_ID, copied.message_id, ownerStatusLabel(String(latest.verification_source || "")));
        }
      }
      // The bank email may already be in Gmail: check now so the card turns APPROVED by itself.
      if (proofAuto) void runGmailPaymentSync({ force: false, trigger: "proof" }).catch(() => undefined);
      return;
    }

    const caption =
      `${em(E.buy, "")} <b>BUY CREDIT REQUEST</b>\n${divider()}\n\n` +
      `${em(E.profile, "")} <b>USER:</b> ${escapeTelegramHtml(user.firstName)}\n` +
      `${em(E.id, "")} <b>ID:</b> <code>${user.telegramId}</code>\n` +
      `${em(E.link, "")} <b>USERNAME:</b> ${user.username ? `@${escapeTelegramHtml(user.username)}` : "N/A"}\n` +
      `${em(E.credits, "")} <b>PACKAGE:</b> ${pending.credits} CREDITS\n` +
      `${em(pending.method === "usdt" ? E.usdt : E.coin, "")} <b>METHOD:</b> ${(pending.method || "upi").toUpperCase()}\n` +
      `${em(E.money, "")} <b>AMOUNT:</b> ${pending.price !== null ? `₹${pending.price}` : "CUSTOM / MANUAL"}`;

    const reply_markup = {
      inline_keyboard: [[
        iBtn({ label: "APPROVE", emojiId: E.check, cb: `pay_approve_${user.telegramId}_${pending.credits}`, style: "success" }),
        iBtn({ label: "DECLINE", emojiId: E.warn, cb: `pay_decline_${user.telegramId}_${pending.credits}`, style: "danger" }),
      ]],
    };

    try {
      await bot.copyMessage(OWNER_CHAT_ID, proofMessage.chat.id, proofMessage.message_id, {
        caption: sc(caption),
        parse_mode: "HTML",
        reply_markup,
      } as any);
    } catch (err) {
      logger.warn({ err, ownerChatId: OWNER_CHAT_ID, userId: user.telegramId }, "HTML payment proof copy failed, retrying as plain text");
      await bot.copyMessage(OWNER_CHAT_ID, proofMessage.chat.id, proofMessage.message_id, {
        caption: stripHtmlToText(sc(caption)),
        reply_markup,
      } as any);
    }
  };

  bot.on("message", async (msg) => {
    if (!msg.from) return;
    const chatId     = msg.chat.id;
    const text       = msg.text?.trim() || "";
    const telegramId = String(msg.from.id);

    try {
      // â”€â”€ /start â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      if (text.startsWith("/start")) {
        const param      = text.split(/\s+/)[1] || null;
        const referredBy = referralFromStartParam(param);
        const user = await getOrCreateUser(msg, referredBy);

        // Check which channels user has already joined
        const joined    = await checkMembership(bot, telegramId);
        const joinCount = joined.filter(Boolean).length;
        const total     = requiredChannels().length;
        const allJoined = joinCount === total;

        if (allJoined) {
          await streamAiDraft(
            chatId,
            welcomeMessage(user.firstName, user.smsCredits),
            { parse_mode: "HTML", reply_markup: { remove_keyboard: true } }
          );
          await send(
            chatId,
            forceJoinMessage(joined),
            { parse_mode: "HTML" }
          );
          await send(
            chatId,
 `${em(E.lightning, "")} <b>BOT READY! USE THE BUTTONS BELOW.</b>`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          if (param === "web_panel") {
            await sendWebPanelPlans(chatId);
          } else if (param === "buy_credit") {
            await sendBuyMenu(chatId);
          }
        } else {
          await send(
            chatId,
            forceJoinMessage(joined),
            { parse_mode: "HTML", reply_markup: buildChannelKeyboard(joined, false) }
          );
        }
        return;
      }

      // â”€â”€ Fetch user â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      const [user] = await db
        .select()
        .from(botUsersTable)
        .where(eq(botUsersTable.telegramId, telegramId));

      if (!user) {
        await send(chatId, "PLEASE SEND /start TO BEGIN.");
        return;
      }

      const liveJoined = await checkMembership(bot, telegramId);
      const liveAllJoined = liveJoined.every(Boolean);
      if (!liveAllJoined) {
        await send(
          chatId,
          forceJoinMessage(liveJoined),
          { parse_mode: "HTML", reply_markup: buildChannelKeyboard(liveJoined, false) }
        );
        return;
      }

      if (user.state === "pending_credit_payment" && !msg.photo?.length && !msg.document && MAIN_MENU_TEXTS.has(text)) {
        await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
        user.state = "main_menu";
        user.stateData = null;
      }

      if (user.state === "pending_credit_payment") {
        if (text === sct("BACK") || text === sct("CANCEL")) {
          await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
          await send(chatId, `${em(E.lightning, "")} <b>MAIN MENU</b>`, { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any });
          return;
        }

        const pending = parseStateData<PendingCreditPayment>(user.stateData);
        if (!pending || (pending.type !== "credit_payment" && pending.type !== "billing_proof")) {
          await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
          await send(chatId, `${em(E.warn, "")} PAYMENT SESSION EXPIRED. BUY CREDIT DOBARA TRY KARO.`, { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any });
          return;
        }

        if (!msg.photo?.length && !msg.document) {
          const desc = pending.type === "billing_proof"
            ? `ORDER: <b>${escapeTelegramHtml(pending.orderCode)}</b>\nITEM: <b>${escapeTelegramHtml(pending.packLabel)}</b>\nAMOUNT: <b>₹${Number(pending.amount).toFixed(2)}</b>`
            : `PACKAGE: <b>${pending.credits} CREDITS</b>` + (pending.price !== null ? `\nAMOUNT: <b>₹${pending.price}</b>` : "");
          await send(
            chatId,
            `${em(E.buy, "")} <b>PAYMENT SCREENSHOT BHEJO.</b>\n\n${desc}`,
            { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
          );
          return;
        }

        let ownerNotified = false;
        try {
          await sendPaymentProofToOwner(msg, user, pending);
          ownerNotified = true;
        } catch (err) {
          logger.error({ err, ownerChatId: OWNER_CHAT_ID, userId: user.telegramId }, "Failed to notify owner about credit payment");
        }

        await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
        await send(
          chatId,
          `${em(E.check, "")} <b>SCREENSHOT RECEIVED</b>\n${divider()}\n\n` +
          `${em(E.refresh, "")} ${ownerNotified ? "YOUR PAYMENT IS UNDER REVIEW." : "OWNER NOTIFICATION FAILED. PLEASE CONTACT SUPPORT."}\n` +
          (pending.type === "billing_proof" && pending.orderType === "web_panel"
            ? `${em(E.crown, "")} WEB PANEL ACCESS WILL BE ACTIVATED AFTER OWNER APPROVAL.`
            : `${em(E.credits, "")} CREDITS WILL BE ADDED AFTER OWNER APPROVAL.`),
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        return;
      }

      // â”€â”€ Main menu navigation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

      if (text === sct("GET NUMBER")) {
        const hasAccess = await hasGetNumberAccess(user);
        if (!hasAccess) {
          await send(
            chatId,
 `${em(E.expire, "")} <b>INSUFFICIENT CREDITS!</b>\n\n` +
            `NUMBER PURCHASE KE LIYE <b>${NUMBER_PURCHASE_CREDITS} CREDITS</b> CHAHIYE.\n` +
            `${em(E.credits, "")} AAPKE CREDITS: <b>${user.smsCredits}</b>\n\n` +
            `REFER & EARN YA BUY CREDIT USE KARO.`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          return;
        }

        await send(
          chatId,
 `${em(E.lightning, "")} <b>GENERATING A RANDOM NUMBER...</b>`,
          { parse_mode: "HTML" }
        );

        const activeDevices = await getAllActiveDevices();
        if (activeDevices.length === 0) {
          await send(
            chatId,
 `${em(E.offline, "")} <b>NO ACTIVE NUMBERS RIGHT NOW!</b>\n\n` +
            `${em(E.refresh, "")} THODI DER BAAD DOBARA TRY KARO — NUMBERS REGULARLY ACTIVE HOTE HAIN.`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          return;
        }

        const device = activeDevices[Math.floor(Math.random() * activeDevices.length)];
        const creditsAfterPurchase = user.smsCredits - NUMBER_PURCHASE_CREDITS;

        await db
          .update(botUsersTable)
          .set({
            assignedDeviceId: device.id,
            assignedPanelId: device.panelId,
            smsCredits: creditsAfterPurchase,
            state: "number_menu",
            stateData: numberState(false),
          })
          .where(eq(botUsersTable.id, user.id));

        // Fetch SMS to extract real phone number (device node rarely has phoneNumber)
        const [devicePanel] = await db.select().from(panelsTable).where(eq(panelsTable.id, device.panelId));
        let resolvedPhone = device.phoneNumber && device.phoneNumber !== "—" ? device.phoneNumber : null;
        if (!resolvedPhone && devicePanel) {
          const smsForPhone = await fetchDeviceSms(devicePanel.firebaseUrl, devicePanel.secretKey, device.id);
          resolvedPhone = extractPhoneFromSms(smsForPhone);
        }
        const displayPhone = resolvedPhone || "—";

        // Save to numbers history
        addToNumbersHistory(telegramId, {
          deviceId: device.id,
          phoneNumber: displayPhone,
          deviceName: device.name || device.model || device.id,
          panelId: device.panelId,
          panelName: device.panelName,
          takenAt: Date.now(),
        });

        await streamAiDraft(
          chatId,
          generatedNumberMessage(device, displayPhone, creditsAfterPurchase),
          {
            parse_mode: "HTML",
            reply_markup: numberMenuKeyboard() as any,
            rich_markdown: generatedNumberRichMessage(device, displayPhone, creditsAfterPurchase),
          }
        );
        return;
      }

      if (text === sct("NEW NUMBER")) {
        const currentCredits = await refundNumberCreditIfUnused(user);
        if (currentCredits < NUMBER_PURCHASE_CREDITS) {
          await send(
            chatId,
 `${em(E.expire, "")} <b>INSUFFICIENT CREDITS!</b>\n\n` +
            `NEW NUMBER KE LIYE <b>${NUMBER_PURCHASE_CREDITS} CREDITS</b> CHAHIYE.\n` +
            `${em(E.credits, "")} AAPKE CREDITS: <b>${currentCredits}</b>`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          return;
        }

        await send(
          chatId,
 `${em(E.lightning, "")} <b>GENERATING A RANDOM NUMBER...</b>`,
          { parse_mode: "HTML" }
        );

        const activeDevices2 = await getAllActiveDevices();
        if (activeDevices2.length === 0) {
          await send(
            chatId,
 `${em(E.offline, "")} <b>NO ACTIVE NUMBERS RIGHT NOW!</b>\n\n` +
            `${em(E.refresh, "")} THODI DER BAAD DOBARA TRY KARO.`,
            { parse_mode: "HTML", reply_markup: numberMenuKeyboard() as any }
          );
          return;
        }

        const device2 = activeDevices2[Math.floor(Math.random() * activeDevices2.length)];
        const creditsAfterPurchase2 = currentCredits - NUMBER_PURCHASE_CREDITS;

        await db
          .update(botUsersTable)
          .set({
            assignedDeviceId: device2.id,
            assignedPanelId: device2.panelId,
            smsCredits: creditsAfterPurchase2,
            stateData: numberState(false),
          })
          .where(eq(botUsersTable.id, user.id));

        // Fetch SMS to extract real phone number
        const [devicePanel2] = await db.select().from(panelsTable).where(eq(panelsTable.id, device2.panelId));
        let resolvedPhone2 = device2.phoneNumber && device2.phoneNumber !== "—" ? device2.phoneNumber : null;
        if (!resolvedPhone2 && devicePanel2) {
          const smsForPhone2 = await fetchDeviceSms(devicePanel2.firebaseUrl, devicePanel2.secretKey, device2.id);
          resolvedPhone2 = extractPhoneFromSms(smsForPhone2);
        }
        const displayPhone2 = resolvedPhone2 || "—";

        // Save to numbers history
        addToNumbersHistory(telegramId, {
          deviceId: device2.id,
          phoneNumber: displayPhone2,
          deviceName: device2.name || device2.model || device2.id,
          panelId: device2.panelId,
          panelName: device2.panelName,
          takenAt: Date.now(),
        });

        await streamAiDraft(
          chatId,
          generatedNumberMessage(device2, displayPhone2, creditsAfterPurchase2),
          {
            parse_mode: "HTML",
            reply_markup: numberMenuKeyboard() as any,
            rich_markdown: generatedNumberRichMessage(device2, displayPhone2, creditsAfterPurchase2),
          }
        );
        return;
      }

      if (text === sct("WATCH SMS")) {
        if (!user.assignedDeviceId || !user.assignedPanelId) {
          await send(chatId, "FIRST GET NUMBER DABAO.", { reply_markup: mainMenuKeyboard() as any });
          return;
        }

        const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, user.assignedPanelId));
        if (!panel) {
          await send(chatId, "PANEL NOT FOUND.", { reply_markup: mainMenuKeyboard() as any });
          return;
        }

        const existing = watchIntervals.get(telegramId);
        if (existing) clearInterval(existing);

        // Get phone number from history to show in watch message
        const histData = loadNumbersHistory();
        const lastEntry = histData[telegramId]?.find(h => h.deviceId === user.assignedDeviceId);
        const watchPhone = lastEntry?.phoneNumber || user.assignedDeviceId;

        await streamAiDraft(
          chatId,
 `${em(E.eye, "")} <b>WATCHING FOR OTPS...</b>\n` +
          `${divider()}\n\n` +
          `${em(E.phone, "")} <b>NUMBER:</b> <code>${watchPhone}</code>\n\n` +
          `${em(E.lightning, "")} NEW OTP/SMS REAL-TIME FORWARD HOGA.\n` +
          `${em(E.warn, "")} WATCH CHAL RAHA HAI — HAR 10 SECONDS MEIN CHECK.\n\n` +
          `${em(E.stop, "")} TAP <b>STOP WATCH</b> TO STOP.`,
          { parse_mode: "HTML", reply_markup: watchMenuKeyboard() as any }
        );

        // Seed the cursor with the newest message that already exists. Without
        // this, the first 10-second poll forwards an old SMS as "LIVE".
        const initialMessages = await fetchDeviceSms(
          panel.firebaseUrl,
          panel.secretKey,
          user.assignedDeviceId,
        );
        const initialLatest = initialMessages[0];
        if (initialLatest) {
          watchLastSms.set(telegramId, {
            key: getSmsKey(initialLatest),
            timestampMs: initialLatest.timestampMs,
          });
        } else {
          watchLastSms.delete(telegramId);
        }

        const intervalId = setInterval(async () => {
          try {
            const msgs = await fetchDeviceSms(panel.firebaseUrl, panel.secretKey, user.assignedDeviceId!);
            if (msgs.length === 0) return;
            const latest = msgs[0];
            const key = getSmsKey(latest);
            const cursor = watchLastSms.get(telegramId);
            if (!cursor) {
              watchLastSms.set(telegramId, {
                key,
                timestampMs: latest.timestampMs,
              });
              return;
            }

            const isNewSms =
              latest.timestampMs !== null && cursor.timestampMs !== null
                ? latest.timestampMs > cursor.timestampMs
                : key !== cursor.key;

            if (isNewSms) {
              watchLastSms.set(telegramId, {
                key,
                timestampMs: latest.timestampMs,
              });
              await db
                .update(botUsersTable)
                .set({ stateData: numberState(true) })
                .where(eq(botUsersTable.id, user.id));
              const otp = extractOtpFromText(latest.text);
              await send(
                chatId,
 `${em(E.sms, "")} <b>LIVE SMS RECEIVED!</b>\n` +
                `${divider()}\n\n` +
                 `${em(E.phone, "")} <b>From:</b> <code>${escapeTelegramHtml(latest.sender)}</code>\n` +
                 `${em(E.timer, "")} <b>Time:</b> ${escapeTelegramHtml(latest.time || "—")}\n\n` +
                 `${em(E.history, "")} <b>Message:</b>\n<code>${escapeTelegramHtml(latest.text)}</code>` +
                (otp ? `\n\n${em(E.key, "")} <b>OTP DETECTED: <code>${otp}</code></b>` : ""),
                { parse_mode: "HTML", reply_markup: watchMenuKeyboard() as any }
              );
            }
          } catch (err) {
            logger.error({ err }, "Watch SMS polling error");
          }
        }, 10000);

        watchIntervals.set(telegramId, intervalId);
        await db.update(botUsersTable).set({ state: "watching" }).where(eq(botUsersTable.id, user.id));
        return;
      }

      if (text === sct("STOP WATCH")) {
        const iv = watchIntervals.get(telegramId);
        if (iv) { clearInterval(iv); watchIntervals.delete(telegramId); watchLastSms.delete(telegramId); }
        await db.update(botUsersTable).set({ state: "number_menu" }).where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
 `${em(E.stop, "")} <b>WATCH STOPPED.</b>`,
          { parse_mode: "HTML", reply_markup: numberMenuKeyboard() as any }
        );
        return;
      }

      if (text === sct("SMS HISTORY")) {
        if (!user.assignedDeviceId || !user.assignedPanelId) {
          await send(chatId, "FIRST GET NUMBER DABAO.", { reply_markup: mainMenuKeyboard() as any });
          return;
        }
        const [panel] = await db.select().from(panelsTable).where(eq(panelsTable.id, user.assignedPanelId));
        if (!panel) {
          await send(chatId, "PANEL NOT FOUND.", { reply_markup: numberMenuKeyboard() as any });
          return;
        }
        const messages = await fetchDeviceSms(panel.firebaseUrl, panel.secretKey, user.assignedDeviceId);
        if (messages.length === 0) {
          await streamAiDraft(
            chatId,
 `${em(E.history, "")} <b>KOI SMS NAHI MILA.</b>\n\nAbhi tak is number pe koi SMS nahi aaya.`,
            { parse_mode: "HTML", reply_markup: numberMenuKeyboard() as any }
          );
          return;
        }
        // Send every latest SMS separately so long WhatsApp/bank messages are
        // not cropped inside one Telegram message.
        const top5 = messages.slice(0, 5);
        await streamAiDraft(
          chatId,
 `${em(E.history, "")} <b>SMS HISTORY</b> (${messages.length} total, showing 5 latest)\n${divider()}`,
          { parse_mode: "HTML" }
        );
        for (let i = 0; i < top5.length; i++) {
          const m = top5[i];
          const otp = extractOtpFromText(m.text);
          await streamAiDraft(
            chatId,
            `<b>${i + 1}. ${escapeTelegramHtml(m.sender)}</b>\n` +
            `${em(E.timer, "")} ${escapeTelegramHtml(m.time || "—")}\n` +
            `${divider()}\n` +
            `<code>${escapeTelegramHtml(m.text.slice(0, 2800))}</code>` +
            (otp ? `\n\n${em(E.key, "")} <b>OTP: <code>${otp}</code></b>` : ""),
            { parse_mode: "HTML", reply_markup: i === top5.length - 1 ? numberMenuKeyboard() as any : undefined }
          );
        }
        return;
      }

      if (text === sct("NUMBERS HISTORY")) {
        const histAll = loadNumbersHistory();
        const userHist = histAll[telegramId] || [];

        if (userHist.length === 0) {
          await streamAiDraft(
            chatId,
 `${em(E.phone, "")} <b>NUMBERS HISTORY</b>\n${divider()}\n\n` +
            `Abhi tak koi number generate nahi hua.\nPehle <b>GET NUMBER</b> dabao!`,
            { parse_mode: "HTML", reply_markup: numberMenuKeyboard() as any }
          );
          return;
        }

        // Show last 5
        const last5 = userHist.slice(0, 5);
        const histLines = last5.map((h, i) => {
          const ago = Math.floor((Date.now() - h.takenAt) / 60000);
          const agoStr = ago < 60 ? `${ago}m ago` : `${Math.floor(ago / 60)}h ago`;
          return (
            `<b>${i + 1}. ${h.phoneNumber}</b>\n` +
            `${em(E.profile, "")} ${h.deviceName}\n` +
            `${em(E.db, "")} ${h.panelName}\n` +
            `${em(E.timer, "")} ${agoStr}`
          );
        }).join(`\n${divider()}\n`);

        await streamAiDraft(
          chatId,
 `${em(E.phone, "")} <b>NUMBERS HISTORY</b> (${userHist.length} total)\n${divider()}\n\n${histLines}`,
          { parse_mode: "HTML", reply_markup: numberMenuKeyboard() as any }
        );
        return;
      }

      if (text === sct("STATUS")) {
        const panels = await db.select().from(panelsTable);
        let totalOnline = 0, totalOffline = 0, totalDevices = 0;
        for (const panel of panels) {
          const devices = await fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name);
          totalOnline  += devices.filter((d) => d.status).length;
          totalOffline += devices.filter((d) => !d.status).length;
          totalDevices += devices.length;
        }
        const activeRate = totalDevices > 0 ? Math.round((totalOnline / totalDevices) * 100) : 0;
        const statusRows: Array<Array<string | number>> = [
          ["PANELS", panels.length],
          ["TOTAL", totalDevices],
          ["ONLINE", totalOnline],
          ["OFFLINE", totalOffline],
          ["RATE", `${activeRate}%`],
        ];

        await streamAiDraft(
          chatId,
 `${em(E.check, "")} <b>STATUS REPORT</b>\n` +
          `${divider()}\n\n` +
          tableBlock(["INFO", "VALUE"], statusRows) +
          `\n\n` +
          `${divider()}\n` +
          `${em(E.refresh, "")} <b>LIVE INVENTORY</b>\n` +
          `Numbers are refreshed directly from all connected Firebase panels.\n` +
          `Use <b>GET NUMBER</b> to receive an active number instantly.`,
          {
            parse_mode: "HTML",
            reply_markup: mainMenuKeyboard() as any,
            rich_markdown:
              `${em(E.check, "")} <b>STATUS REPORT</b>\n` +
              `${divider()}\n\n` +
              richTableBlock(["INFO", "VALUE"], statusRows, [E.panel, E.total, E.online, E.offline, E.status_ok]) +
              `\n\n${divider()}\n` +
              `${em(E.refresh, "")} <b>LIVE INVENTORY</b>\n` +
              `Numbers are refreshed directly from all connected Firebase panels.\n` +
              `Use <b>GET NUMBER</b> to receive an active number instantly.`,
          }
        );
        return;
      }

      if (text === sct("SEARCH NUMBER")) {
        const panels = await db.select().from(panelsTable);
        let totalOnline = 0;
        for (const panel of panels) {
          const devs = await fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name);
          totalOnline += devs.filter((d) => d.status).length;
        }
        await db.update(botUsersTable).set({ state: "search_number" }).where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
 `${em(E.search, "")} <b>SEARCH NUMBER</b>\n` +
          `${divider()}\n\n` +
          `${em(E.globe, "")} ALL PANELS CONNECTED. CURRENTLY <b>${totalOnline}</b> ONLINE NUMBERS LOADED.\n\n` +
          `ENTER THE PHONE NUMBER YOU WANT TO SEARCH:\n` +
          `Example: <code>9876543210</code>\n\n` +
          `Tap <b>CANCEL</b> to go back.`,
          { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
        );
        return;
      }

      if (text === sct("REFER & EARN")) {
        const numberStatus = user.smsCredits >= NUMBER_PURCHASE_CREDITS
          ? `${em(E.check, "")} READY - ${user.smsCredits} credits`
          : `${em(E.lock, "")} NEED ${NUMBER_PURCHASE_CREDITS - user.smsCredits} MORE CREDITS`;

        const hasActiveWebPanel = Boolean(user.webPanelExpiresAt && user.webPanelExpiresAt > new Date());
        const webStatus = hasActiveWebPanel
          ? `${em(E.check, "")} ACTIVE - ${formatExpiryLabel(user.webPanelExpiresAt)}`
          : `${em(E.lock, "")} LOCKED - Buy Web Panel Access (₹199 / ₹999 / ₹2,999 / ₹9,999)`;

 const referralLink = `https://t.me/${BOT_LINK_USERNAME}?start=${user.referralCode}`;

        await streamAiDraft(
          chatId,
 `${em(E.coin, "")} <b>REFERRAL SYSTEM</b>\n` +
          `${divider()}\n\n` +
          `${em(E.link, "")} <b>AAPKA REFERRAL LINK:</b>\n` +
 `<code>${referralLink}</code>\n\n` +
          `${divider()}\n` +
          `${em(E.coin, "")} <b>TOTAL REFERRALS:</b> ${user.referralCount}\n\n` +
          `${em(E.lightning, "")} <b>GET NUMBER</b>\n${numberStatus}\n\n` +
          `${em(E.panel, "")} <b>WEB PANEL</b>\n${webStatus}\n\n` +
          `${divider()}\n` +
          `${em(E.star, "")} <b>RULES:</b>\n` +
          `• NEW USER = ${FREE_START_CREDITS} FREE CREDITS\n` +
          `• 1 NUMBER PURCHASE = ${NUMBER_PURCHASE_CREDITS} CREDITS\n` +
          `• HAR REFERRAL = +${REFERRAL_REWARD_CREDITS} CREDITS\n` +
          `• WEB PANEL = PAID PLAN (₹199 Daily / ₹999 Weekly / ₹2,999 Monthly / ₹9,999 Permanent)`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        return;
      }

      if (text === sct("GIFT CARD")) {
        await db.update(botUsersTable).set({ state: "gift_card" }).where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
 `${em(E.gift, "")} <b>GIFT CARD REDEEM</b>\n` +
          `${divider()}\n\n` +
          `Apna gift code send karein:\nExample: <code>GIFT-AB3X7K</code>\n\n` +
          `${em(E.check, "")} Valid code redeem karne pe aapko Get Number access milega.`,
          { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
        );
        return;
      }

      if (text === sct("WEB PANEL ACCESS")) {
        await sendWebPanelPlans(chatId);
        return;
      }

      if (text === sct("WEB PANEL")) {
        const now = new Date();
        const hasActiveWebPanel = Boolean(user.webPanelExpiresAt && user.webPanelExpiresAt > now);
        if (!hasActiveWebPanel) {
          await sendWebPanelPlans(chatId);
          return;
        }

        const currentExpiry = user.webPanelExpiresAt as Date;
        const baseUrl = getPublicAppBaseUrl();
        const license = createMiniAppLicense(user.telegramId, currentExpiry);
        const webUrl = `${baseUrl}/miniapp?license=${encodeURIComponent(license)}`;
        const validLabel = formatExpiryLabel(currentExpiry);

        await streamAiDraft(
          chatId,
 `${em(E.check, "")} <b>WEB PANEL ACCESS ACTIVE!</b>\n\n` +
          `${em(E.credits, "")} CREDITS: <b>${user.smsCredits}</b>\n` +
          `${em(E.timer, "")} ACCESS VALID: <b>${validLabel}</b>\n` +
          `${em(E.link, "")} NICHE BUTTON SE MINI APP OPEN KARO.`,
          {
            parse_mode: "HTML",
            reply_markup: {
              inline_keyboard: [
                [iBtn({ label: "OPEN MINI APP", emojiId: E.panel, webAppUrl: webUrl, style: "primary" })],
                [iBtn({ label: "EXTEND / UPGRADE PLAN", emojiId: E.crown, cb: "open_wp_plans", style: "success" })],
              ],
            },
          }
        );
        return;
      }

      if (text === sct("SEND SMS")) {
        if (!user.sendSmsUnlocked) {
          await streamAiDraft(
            chatId,
 `${em(E.lock, "")} <b>SEND SMS LOCKED</b>\n\n` +
            `SMS BHEJNE KE LIYE <b>10 REFERRALS</b> COMPLETE KARO.\n` +
            `ABHI TAK: ${user.referralCount}/10\n` +
            `${em(E.link, "")} REFER & EARN BUTTON SE LINK SHARE KARO.`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          return;
        }

        if (user.smsCredits <= 0) {
          await streamAiDraft(
            chatId,
 `${em(E.buy, "")} <b>SEND SMS</b>\n\nAPAKE PAAS 0 SMS CREDITS HAIN.\nREFERRALS KARO TO CREDITS EARN KARO.`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
          return;
        }

        await streamAiDraft(
          chatId,
 `${em(E.phone, "")} <b>SEND SMS</b>\n` +
          `${divider()}\n\n` +
          `${em(E.credits, "")} AAPKE PAAS <b>${user.smsCredits}</b> SMS CREDITS HAIN.\n\n` +
          `FORMAT: <code>NUMBER|MESSAGE</code>\nEXAMPLE: <code>9876543210|Hello, test message</code>\n\n` +
          `TAP <b>CANCEL</b> TO GO BACK.`,
          { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
        );
        await db.update(botUsersTable).set({ state: "send_sms" }).where(eq(botUsersTable.id, user.id));
        return;
      }

      if (text === sct("PROFILE")) {
        const getNum = user.smsCredits >= NUMBER_PURCHASE_CREDITS
          ? `READY - ${NUMBER_PURCHASE_CREDITS} credits per number`
          : `LOW CREDITS - need ${NUMBER_PURCHASE_CREDITS - user.smsCredits} more`;
        const webPanel = user.webPanelExpiresAt && user.webPanelExpiresAt > new Date()
          ? `ACTIVE - ${formatExpiryLabel(user.webPanelExpiresAt)}`
          : `LOCKED - Daily ₹199 / Weekly ₹999 / Monthly ₹2,999 / Permanent ₹9,999`;
        const sendSms = user.sendSmsUnlocked ? `UNLOCKED - outbound SMS enabled` : `LOCKED - complete referral requirement`;
        const usernameLine = user.username ? `@${escapeTelegramHtml(user.username)}` : "Not connected";

        await streamAiDraft(
          chatId,
 `${em(E.profile, "")} <b>MY PROFILE</b>\n` +
          `${divider()}\n\n` +
          `${em(E.name, "")} <b>NAME</b>       : ${escapeTelegramHtml(user.firstName)}\n` +
          `${em(E.link, "")} <b>USERNAME</b>   : ${usernameLine}\n` +
          `${em(E.id, "")} <b>TELEGRAM ID</b> : <code>${user.telegramId}</code>\n` +
          `${em(E.joined, "")} <b>JOINED ON</b>   : ${user.createdAt?.toLocaleDateString("en-IN") || "N/A"}\n` +
          `${divider()}\n\n` +
          `${em(E.lightning, "")} <b>GET NUMBER ACCESS</b>\n${getNum}\n\n` +
          `${em(E.panel, "")} <b>WEB PANEL ACCESS</b>\n${webPanel}\n\n` +
          `${em(E.phone, "")} <b>SEND SMS ACCESS</b>\n${sendSms}\n` +
          `${divider()}\n\n` +
          `${em(E.referral, "")} <b>TOTAL REFERRALS</b> : ${user.referralCount}\n` +
          `${em(E.credits, "")} <b>AVAILABLE CREDITS</b> : ${user.smsCredits}\n\n` +
          `${em(E.refresh, "")} Referral rewards and approved payments are added automatically.`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        return;
      }

      if (text === sct("BUY CREDIT")) {
        await sendBuyMenu(chatId);
        return;
      }

      if (text === sct("SUPPORT ( DEVELOPER )")) {
        await streamAiDraft(
          chatId,
 `${em(E.support, "")} <b>SUPPORT</b>\n` +
          `${divider()}\n\n` +
          `${em(E.warn, "")} Need help with credits, numbers, OTP, or web panel access?\n\n` +
          `${em(E.link, "")} Contact developer: ${DEVELOPER}`,
          { parse_mode: "HTML", reply_markup: developerInlineKeyboard() as any }
        );
        return;
      }

      if (text === sct("BACK") || text === sct("CANCEL")) {
        const iv = watchIntervals.get(telegramId);
        if (iv) { clearInterval(iv); watchIntervals.delete(telegramId); watchLastSms.delete(telegramId); }
        const creditsAfterRefund = await refundNumberCreditIfUnused(user);
        await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
 `${em(E.lightning, "")} <b>MAIN MENU</b>\n\n${em(E.credits, "")} CREDITS: <b>${creditsAfterRefund}</b>`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        return;
      }

      // â”€â”€ State-based text inputs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

      if (user.state === "search_number") {
        const searchNum = text.replace(/\D/g, "");
        if (searchNum.length < 7) {
          await send(chatId, "Please enter a valid phone number (min 7 digits).");
          return;
        }

 await send(chatId, `${em(E.search, "")} <b>Searching...</b>`, { parse_mode: "HTML" });

        const panels = await db.select().from(panelsTable);
        let found = null;
        for (const panel of panels) {
          const devices = await fetchPanelDevices(panel.firebaseUrl, panel.secretKey, panel.id, panel.name);
          const match   = devices.find((d) => d.phoneNumber.replace(/\D/g, "").includes(searchNum));
          if (match) { found = match; break; }
        }

        if (found) {
          await send(
            chatId,
 `${em(E.check, "")} <b>NUMBER FOUND!</b>\n${divider()}\n\n` +
            `${em(E.phone, "")} <b>Phone:</b> ${found.phoneNumber}\n` +
            `${em(E.db, "")} <b>Panel:</b> ${found.panelName}\n` +
            `${em(E.battery, "")} <b>Battery:</b> ${found.battery}\n` +
            `${em(E.check, "")} <b>Status:</b> ${found.status ? "Online" : "Offline"}`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
        } else {
          await send(
            chatId,
 `${em(E.offline, "")} <b>Number ${text} not found in any panel.</b>`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          );
        }
        await db.update(botUsersTable).set({ state: "main_menu" }).where(eq(botUsersTable.id, user.id));
        return;
      }

      if (user.state === "custom_credit_amount") {
        const credits = parseInt(text.replace(/\D/g, ""), 10);
        if (!Number.isFinite(credits) || credits <= 0) {
          await send(chatId, `${em(E.warn, "")} VALID CREDIT AMOUNT SEND KARO. EXAMPLE: <code>250</code>`, { parse_mode: "HTML", reply_markup: cancelKeyboard() as any });
          return;
        }

        const pending: PendingCreditPayment = { type: "credit_payment", credits, price: null };
        await db
          .update(botUsersTable)
          .set({ state: "pending_credit_method", stateData: JSON.stringify(pending) })
          .where(eq(botUsersTable.id, user.id));

        const paymentSettings = await getPaymentSettings();
        await streamAiDraft(chatId, paymentMethodMessage(pending, paymentSettings), { parse_mode: "HTML", reply_markup: paymentMethodKeyboard(paymentSettings) as any });
        return;
      }

      if (user.state === "gift_card") {
        const code = text.toUpperCase().trim();
        const [card] = await db
          .select()
          .from(giftCardsTable)
          .where(and(eq(giftCardsTable.code, code)));

        if (!card) {
 await send(chatId, `${em(E.warn, "")} <b>INVALID GIFT CODE.</b> PLEASE TRY AGAIN.`, { parse_mode: "HTML" });
          return;
        }
        if (card.usedBy) {
 await send(chatId, `${em(E.warn, "")} <b>THIS CODE HAS ALREADY BEEN USED.</b>`, { parse_mode: "HTML" });
          return;
        }

        const value      = parseInt(card.value, 10);
        let updateData: Partial<{ getNumberExpiresAt: Date; smsCredits: number }> = {};

        if (card.type === "hours") {
          const now    = new Date();
          const base   = user.getNumberExpiresAt ? new Date(Math.max(user.getNumberExpiresAt.getTime(), now.getTime())) : now;
          updateData.getNumberExpiresAt = new Date(base.getTime() + value * 60 * 60 * 1000);
        } else if (card.type === "credits") {
          updateData.smsCredits = user.smsCredits + value;
        }

        await db.update(botUsersTable).set(updateData).where(eq(botUsersTable.id, user.id));
        await db.update(giftCardsTable).set({ usedBy: telegramId, usedAt: new Date() }).where(eq(giftCardsTable.id, card.id));

 const rewardMsg = card.type === "hours" ? `+${value} hours Get Number access` : `+${value} SMS credits`;
        await send(
          chatId,
 `${em(E.gift, "")} <b>Gift code redeemed successfully!</b>\n\n${em(E.check, "")} Reward: <b>${rewardMsg}</b>`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        await db.update(botUsersTable).set({ state: "main_menu" }).where(eq(botUsersTable.id, user.id));
        return;
      }

      if (user.state === "send_sms") {
        if (text.includes("|")) {
          const [num, ...parts] = text.split("|");
          const phoneNum = num.trim().replace(/\D/g, "");
          const message  = parts.join("|").trim();

          if (!phoneNum || !message) {
            await send(chatId, `${em(E.warn, "")} Invalid format. Use: <code>NUMBER|MESSAGE</code>`, { parse_mode: "HTML" });
            return;
          }

          if (!user.assignedDeviceId || !user.assignedPanelId) {
            await send(chatId, `${em(E.warn, "")} Pehle GET NUMBER dabao — koi device assign nahi hai.`, { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any });
            await db.update(botUsersTable).set({ state: "main_menu" }).where(eq(botUsersTable.id, user.id));
            return;
          }

          // Send via Firebase
          const [smsPanel] = await db.select().from(panelsTable).where(eq(panelsTable.id, user.assignedPanelId));

          await send(chatId, `${em(E.refresh, "")} <b>SMS BHEJ RAHA HOON...</b>`, { parse_mode: "HTML" });

          let smsOk = false;
          if (smsPanel) {
            smsOk = await sendSmsViaFirebase(
              smsPanel.firebaseUrl,
              smsPanel.secretKey,
              user.assignedDeviceId,
              phoneNum,
              message
            );
          }

          const newCredits = Math.max(0, user.smsCredits - 1);
          await db
            .update(botUsersTable)
            .set({ smsCredits: newCredits, state: "main_menu" })
            .where(eq(botUsersTable.id, user.id));

          if (smsOk) {
            await send(
              chatId,
 `${em(E.check, "")} <b>SMS SENT SUCCESSFULLY!</b>\n${divider()}\n\n` +
              `${em(E.phone, "")} <b>TO:</b> <code>${phoneNum}</code>\n` +
              `${em(E.history, "")} <b>MESSAGE:</b> ${message}\n\n` +
              `${em(E.credits, "")} CREDITS REMAINING: ${newCredits}`,
              { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
            );
          } else {
            await send(
              chatId,
 `${em(E.warn, "")} <b>SMS SEND FAILED!</b>\n\nDevice se connection nahi hua. Ensure karo device online hai.\n` +
              `${em(E.credits, "")} Credit deduct nahi hua — balance: ${user.smsCredits}`,
              { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
            );
            // Restore credits since send failed
            await db.update(botUsersTable).set({ smsCredits: user.smsCredits }).where(eq(botUsersTable.id, user.id));
          }
          return;
        }
        await send(chatId, `${em(E.warn, "")} Format: <code>NUMBER|MESSAGE</code>\nExample: <code>9876543210|Hello test</code>`, { parse_mode: "HTML" });
        return;
      }

      // Default
      await send(
        chatId,
 `${em(E.lightning, "")} <b>MAIN MENU</b>`,
        { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
      );
    } catch (err) {
      logger.error({ err, chatId }, "Bot message handler error");
      try { await send(chatId, "Something went wrong. Please try again."); } catch {}
    }
  });

  // â”€â”€ Callback query (inline buttons) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  bot.on("callback_query", async (query) => {
    if (!query.message || !query.from) return;
    const chatId     = query.message.chat.id;
    const telegramId = String(query.from.id);
    const data       = query.data || "";

    // Always answer callback_query immediately to remove button loading state
    const safeAnswer = (text?: string) =>
      bot.answerCallbackQuery(query.id, text ? { text, show_alert: false } : {}).catch(() => {});

    try {
      if (data === "check_joined") {
        await safeAnswer("Checking join status...");

        // Live membership check
        const joined    = await checkMembership(bot, telegramId);
        const joinCount = joined.filter(Boolean).length;
        const total     = requiredChannels().length;
        const allJoined = joinCount === total;

        if (!allJoined) {

          // Edit the message to refresh join status — raw HTTP preserves icon_custom_emoji_id
          try {
            const editPayload = {
              chat_id:      chatId,
              message_id:   query.message.message_id,
              text:         sc(forceJoinMessage(joined)),
              parse_mode:   "HTML",
              reply_markup: buildChannelKeyboard(joined, false),
            };
            const r = await rawTelegramRequest("editMessageText", editPayload);
            if (!r.ok) await rawTelegramRequest("editMessageText", stripKeyboardIcons(editPayload));
          } catch { /* message might not be editable */ }
          return;
        }

        // All joined — create/get user and open bot
        let [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) {
          const [newUser] = await db.insert(botUsersTable).values({
            telegramId,
            username:           query.from.username || null,
            firstName:          query.from.first_name || "User",
            referralCode:       generateReferralCode(telegramId),
            referredBy:         null,
            smsCredits:         FREE_START_CREDITS,
          }).returning();
          user = newUser;
        }

        // Delete the force-join verification message — it's no longer needed
        try {
          await bot.deleteMessage(chatId, query.message.message_id);
        } catch { /* ignore if already deleted */ }

        await streamAiDraft(
          chatId,
          welcomeMessage(user.firstName, user.smsCredits),
          { parse_mode: "HTML", reply_markup: { remove_keyboard: true } }
        );

        await send(
          chatId,
          forceJoinMessage(joined),
          { parse_mode: "HTML" }
        );

        await send(
          chatId,
 `${em(E.lightning, "")} <b>BOT READY! USE THE BUTTONS BELOW.</b>`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
        );
        return;
      }

      if (!data.startsWith("pay_") && data !== "noop") {
        const joined = await checkMembership(bot, telegramId);
        if (!joined.every(Boolean)) {
          await safeAnswer("Join required");
          try {
            const editPayload = {
              chat_id:      chatId,
              message_id:   query.message.message_id,
              text:         sc(forceJoinMessage(joined)),
              parse_mode:   "HTML",
              reply_markup: buildChannelKeyboard(joined, false),
            };
            const r = await rawTelegramRequest("editMessageText", editPayload);
            if (!r.ok) await rawTelegramRequest("editMessageText", stripKeyboardIcons(editPayload));
          } catch {
            await send(
              chatId,
              forceJoinMessage(joined),
              { parse_mode: "HTML", reply_markup: buildChannelKeyboard(joined, false) }
            );
          }
          return;
        }
      }

      if (data === "open_wp_plans") {
        await safeAnswer("Web Panel Plans");
        await sendWebPanelPlans(chatId);
        return;
      }

      if (data === "buymenu_credits") {
        await safeAnswer("Credits");
        await sendCreditPackages(chatId);
        return;
      }

      if (data === "buymenu_webpanel") {
        await safeAnswer("Web Panel Access");
        await sendWebPanelPlans(chatId);
        return;
      }

      if (data.startsWith("wp_plan_")) {
        const planId = data.slice("wp_plan_".length);
        await safeAnswer("Payment method choose karo");
        await sendWebPanelMethods(chatId, planId);
        return;
      }

      if (data.startsWith("wppay_upi_") || data.startsWith("wppay_usdt_")) {
        const isUpi = data.startsWith("wppay_upi_");
        const planId = data.slice(isUpi ? "wppay_upi_".length : "wppay_usdt_".length);
        await safeAnswer(isUpi ? "UPI selected" : "USDT selected");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        const plan = WEB_PANEL_PLANS.find((p) => p.id === planId);
        if (!plan) {
          await send(chatId, `${em(E.warn, "")} PLAN NOT FOUND. BUY CREDIT → WEB PANEL ACCESS DOBARA OPEN KARO.`, { parse_mode: "HTML" });
          return;
        }
        const paymentSettings = await getPaymentSettings();
        if (isUpi && !isUpiAvailable(paymentSettings)) {
          await send(chatId, `${em(E.warn, "")} <b>UPI TEMPORARILY UNAVAILABLE</b>\n${divider()}\n\nThodi der baad try karo ya USDT choose karo.`, { parse_mode: "HTML" });
          return;
        }
        if (!isUpi && !isUsdtAvailable(paymentSettings)) {
          await send(chatId, `${em(E.warn, "")} <b>USDT TEMPORARILY UNAVAILABLE</b>\n${divider()}\n\nThodi der baad try karo ya UPI choose karo.`, { parse_mode: "HTML" });
          return;
        }
        const auto = isUpi ? await autoVerifyOn() : false;
        let order: Record<string, any> | null = null;
        try {
          const created = await createBillingOrder({
            telegramId,
            orderType: "web_panel",
            planId: plan.id,
            roundAmount: !auto,
            firstName: query.from.first_name || user.firstName,
            username: query.from.username || user.username,
          });
          order = created.order as Record<string, any> | null;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : "Could not create plan order.";
          await send(chatId, `${em(E.warn, "")} ${escapeTelegramHtml(errMsg)}`, { parse_mode: "HTML" });
          return;
        }
        if (!order) return;

        if (isUpi) {
          await sendBillingOrderQr(chatId, order, { auto });
          return;
        }

        // USDT is checked by the admin; the screenshot goes with this order, so APPROVE activates the plan.
        const proofState: PendingCreditPayment = {
          type: "billing_proof",
          orderId: String(order.id),
          orderCode: String(order.orderCode || ""),
          orderType: "web_panel",
          packLabel: String(order.packLabel || plan.label),
          amount: Number(order.payableAmount || plan.rupees),
          credits: 0,
        };
        await db
          .update(botUsersTable)
          .set({ state: "pending_credit_payment", stateData: JSON.stringify(proofState) })
          .where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
          `${em(E.usdt, "")} <b>USDT PAYMENT</b>\n${divider()}\n\n` +
          `${em(E.crown, "")} <b>PLAN:</b> ${planName(plan)} ACCESS (${planValidity(plan)})\n` +
          `${em(E.money, "")} <b>AMOUNT:</b> ${inr(plan.rupees)}\n` +
          `${em(E.id, "")} <b>ORDER:</b> <code>${escapeTelegramHtml(String(order.orderCode || ""))}</code>\n\n` +
          `${em(E.binance, "")} <b>BINANCE ID</b>\n<code>${paymentSettings.usdtBinanceId}</code>\n\n` +
          `${em(E.star, "")} <b>BSC / BNB - BEP20</b>\n<code>${paymentSettings.usdtBep20Address}</code>\n\n` +
          `${em(E.star, "")} <b>TRX / TRON - TRC20</b>\n<code>${paymentSettings.usdtTrc20Address}</code>\n\n` +
          `${em(E.star, "")} <b>ETH / ETHEREUM - ERC20</b>\n<code>${paymentSettings.usdtErc20Address}</code>\n\n` +
          `${em(E.history, "")} Address copy karo, payment complete karo, phir screenshot yahi bot mein bhejo for approval.`,
          { parse_mode: "HTML", reply_markup: usdtKeyboard(paymentSettings) as any }
        );
        return;
      }

      if (data.startsWith("pack_")) {
        const packId = data.slice("pack_".length);
        await safeAnswer("Generating UPI QR...");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        try {
          const { order } = await createBillingOrder({
            telegramId,
            orderType: "credits",
            packId,
            firstName: query.from.first_name || user.firstName,
            username: query.from.username || user.username,
          });
          if (order) await sendBillingOrderQr(chatId, order);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : "Could not create credit order.";
          await send(chatId, `${em(E.warn, "")} ${escapeTelegramHtml(errMsg)}`, { parse_mode: "HTML" });
        }
        return;
      }

      if (data.startsWith("verify_order_")) {
        const orderId = data.slice("verify_order_".length);
        await safeAnswer("Checking Gmail payment inbox...");
        const existing = await findBillingOrderById(orderId);
        if (!existing || existing.telegram_id !== telegramId) {
          await send(chatId, `${em(E.warn, "")} ORDER NOT FOUND.`, { parse_mode: "HTML" });
          return;
        }
        if (existing.status === "verified" || existing.status === "paid") {
          await send(chatId, `${em(E.check, "")} ORDER <code>${escapeTelegramHtml(existing.order_code)}</code> IS ALREADY VERIFIED & PAID!`, { parse_mode: "HTML" });
          return;
        }
        if (existing.status !== "pending") {
          await send(chatId, `${em(E.warn, "")} ORDER STATUS: <b>${existing.status.toUpperCase()}</b>`, { parse_mode: "HTML" });
          return;
        }
        const syncRes = await runGmailPaymentSync({ force: true, trigger: "bot_verify" });
        const refreshed = await findBillingOrderById(orderId);
        if (refreshed && (refreshed.status === "verified" || refreshed.status === "paid")) {
          return; // telegramNotifyHandler already sends the confirmation message
        }
        await send(
          chatId,
          `${em(E.refresh, "")} <b>PAYMENT NOT MATCHED YET</b>\n${divider()}\n\n` +
          `ORDER: <code>${escapeTelegramHtml(existing.order_code)}</code> • EXACT: <code>₹${Number(existing.payable_amount_rupees).toFixed(2)}</code>\n` +
          `${syncRes.ok ? "Gmail inbox checked just now — agar abhi pay kiya hai to 30–60s baad dobara CHECK dabao." : "Auto-verify abhi unavailable hai — UPLOAD SCREENSHOT use karo."}`,
          { parse_mode: "HTML" }
        );
        return;
      }

      if (data.startsWith("manual_order_")) {
        const orderId = data.slice("manual_order_".length);
        await safeAnswer("Send payment screenshot");
        const existing = await findBillingOrderById(orderId);
        if (!existing || existing.telegram_id !== telegramId) {
          await send(chatId, `${em(E.warn, "")} ORDER NOT FOUND.`, { parse_mode: "HTML" });
          return;
        }
        if (existing.status !== "pending") {
          await send(chatId, `${em(E.warn, "")} ORDER IS ${existing.status.toUpperCase()}.`, { parse_mode: "HTML" });
          return;
        }
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        const proofState: PendingCreditPayment = {
          type: "billing_proof",
          orderId: String(existing.id),
          orderCode: existing.order_code,
          orderType: existing.order_type === "web_panel" ? "web_panel" : "credits",
          packLabel: existing.pack_label,
          amount: Number(existing.payable_amount_rupees),
          credits: Number(existing.credits || 0),
        };
        await db.update(botUsersTable).set({ state: "pending_credit_payment", stateData: JSON.stringify(proofState) }).where(eq(botUsersTable.id, user.id));
        await send(
          chatId,
          `${em(E.buy, "")} <b>UPLOAD PAYMENT SCREENSHOT</b>\n${divider()}\n\n` +
          `ORDER: <code>${escapeTelegramHtml(existing.order_code)}</code>\n` +
          `ITEM: <b>${escapeTelegramHtml(existing.pack_label)}</b>\n` +
          `AMOUNT: <b>₹${Number(existing.payable_amount_rupees).toFixed(2)}</b>\n\n` +
          `Screenshot yahi chat mein bhejo for owner approval.`,
          { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
        );
        return;
      }

      if (data.startsWith("cancel_order_")) {
        const orderId = data.slice("cancel_order_".length);
        await safeAnswer("Order cancelled");
        await pool.query(
          "UPDATE billing_orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND telegram_id = $2 AND status = 'pending'",
          [orderId, telegramId],
        );
        await send(chatId, `${em(E.check, "")} ORDER CANCELLED.`, { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any });
        return;
      }

      if (data.startsWith("usdt_order_")) {
        const parts = data.split("_");
        const credits = parseInt(parts[2] || "0", 10);
        const price = parseInt(parts[3] || "0", 10) || null;
        await safeAnswer("USDT selected");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        const paymentSettings = await getPaymentSettings();
        if (!isUsdtAvailable(paymentSettings)) {
          await send(chatId, `${em(E.warn, "")} USDT TEMPORARILY UNAVAILABLE.`, { parse_mode: "HTML" });
          return;
        }
        const selectedPending: PendingCreditPayment = { type: "credit_payment", credits, price, method: "usdt" };
        await db.update(botUsersTable).set({ state: "pending_credit_payment", stateData: JSON.stringify(selectedPending) }).where(eq(botUsersTable.id, user.id));
        await streamAiDraft(
          chatId,
          `${em(E.usdt, "")} <b>USDT PAYMENT</b>\n${divider()}\n\n` +
          `${em(E.credits, "")} <b>PACKAGE:</b> ${credits} CREDITS\n` +
          `${em(E.money, "")} <b>AMOUNT:</b> ${price !== null ? `₹${price}` : "CUSTOM / MANUAL"}\n\n` +
          `${em(E.binance, "")} <b>BINANCE ID</b>\n<code>${paymentSettings.usdtBinanceId}</code>\n\n` +
          `${em(E.star, "")} <b>BSC / BNB - BEP20</b>\n<code>${paymentSettings.usdtBep20Address}</code>\n\n` +
          `${em(E.star, "")} <b>TRX / TRON - TRC20</b>\n<code>${paymentSettings.usdtTrc20Address}</code>\n\n` +
          `${em(E.star, "")} <b>ETH / ETHEREUM - ERC20</b>\n<code>${paymentSettings.usdtErc20Address}</code>\n\n` +
          `${em(E.history, "")} Address copy karo, payment complete karo, phir screenshot yahi bot mein bhejo for approval.`,
          { parse_mode: "HTML", reply_markup: usdtKeyboard(paymentSettings) as any }
        );
        return;
      }

      if (data === "buy_custom") {
        await safeAnswer("Custom credits");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        await db.update(botUsersTable).set({ state: "custom_credit_amount", stateData: null }).where(eq(botUsersTable.id, user.id));
        await send(
          chatId,
          `${em(E.buy, "")} <b>CUSTOM CREDITS</b>\n${divider()}\n\nCREDIT AMOUNT SEND KARO.\nEXAMPLE: <code>250</code>`,
          { parse_mode: "HTML", reply_markup: cancelKeyboard() as any }
        );
        return;
      }

      const botPackage = BOT_CREDIT_PACKAGES.find((p) => p.cb === data);
      if (botPackage) {
        await safeAnswer("Payment method choose karo");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        const pending: PendingCreditPayment = { type: "credit_payment", credits: botPackage.credits, price: botPackage.price };
        await db
          .update(botUsersTable)
          .set({ state: "pending_credit_method", stateData: JSON.stringify(pending) })
          .where(eq(botUsersTable.id, user.id));

        const paymentSettings = await getPaymentSettings();
        await send(chatId, paymentMethodMessage(pending, paymentSettings), { parse_mode: "HTML", reply_markup: paymentMethodKeyboard(paymentSettings) as any });
        return;
      }

      if (data === "paymethod_upi" || data === "paymethod_usdt") {
        await safeAnswer(data === "paymethod_upi" ? "UPI selected" : "USDT selected");
        const [user] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, telegramId));
        if (!user) return;
        const pending = parseStateData<PendingCreditPayment>(user.stateData);
        if (user.state !== "pending_credit_method" || !pending || pending.type !== "credit_payment") {
          await send(chatId, `${em(E.warn, "")} PAYMENT SESSION EXPIRED. BUY CREDIT DOBARA TRY KARO.`, { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any });
          return;
        }

        const selectedPending: PendingCreditPayment = { ...pending, method: data === "paymethod_upi" ? "upi" : "usdt" };
        const paymentSettings = await getPaymentSettings();
        if (data === "paymethod_upi" && !isUpiAvailable(paymentSettings)) {
          await streamAiDraft(
            chatId,
            `${em(E.warn, "")} <b>UPI TEMPORARILY UNAVAILABLE</b>\n${divider()}\n\n` +
            `Admin ne abhi UPI payment info blank rakhi hai. Thodi der baad try karo ya doosra payment method choose karo.`,
            { parse_mode: "HTML", reply_markup: paymentMethodKeyboard(paymentSettings) as any },
          );
          return;
        }
        if (data === "paymethod_usdt" && !isUsdtAvailable(paymentSettings)) {
          await streamAiDraft(
            chatId,
            `${em(E.warn, "")} <b>USDT TEMPORARILY UNAVAILABLE</b>\n${divider()}\n\n` +
            `Admin ne abhi USDT/Binance payment info complete nahi rakhi hai. Thodi der baad try karo ya doosra payment method choose karo.`,
            { parse_mode: "HTML", reply_markup: paymentMethodKeyboard(paymentSettings) as any },
          );
          return;
        }

        // Fixed-price package + Gmail auto-verify configured in admin → unique-amount order that verifies itself.
        if (data === "paymethod_upi" && selectedPending.type === "credit_payment" && selectedPending.price !== null && await autoVerifyOn()) {
          try {
            const { order } = await createBillingOrder({
              telegramId,
              orderType: "credits",
              fixedCredits: { credits: selectedPending.credits, rupees: selectedPending.price, label: `${selectedPending.credits} Credits` },
              firstName: query.from.first_name || user.firstName,
              username: query.from.username || user.username,
            });
            if (order) {
              await db.update(botUsersTable).set({ state: "main_menu", stateData: null }).where(eq(botUsersTable.id, user.id));
              await sendBillingOrderQr(chatId, order as Record<string, any>, { auto: true });
              return;
            }
          } catch (err) {
            logger.warn({ err, telegramId }, "Auto-verify credit order failed, falling back to manual QR");
          }
        }

        await db
          .update(botUsersTable)
          .set({ state: "pending_credit_payment", stateData: JSON.stringify(selectedPending) })
          .where(eq(botUsersTable.id, user.id));

        if (data === "paymethod_upi") {
          await sendPhoto(chatId, await paymentQrPhoto(paymentSettings, selectedPending.credits, selectedPending.price), {
          caption:
            `${em(E.buy, "")} <b>PAYMENT QR</b>\n${divider()}\n\n` +
            `${em(E.credits, "")} <b>PACKAGE:</b> ${selectedPending.credits} CREDITS\n` +
            `${em(E.money, "")} <b>AMOUNT:</b> ${selectedPending.price !== null ? `₹${selectedPending.price}` : "CUSTOM / MANUAL"}\n` +
            `${em(E.upi, "")} <b>UPI:</b> <code>${paymentSettings.upiId}</code>\n\n` +
            `${em(E.history, "")} Complete the payment and send the screenshot in this bot for manual approval.`,
          parse_mode: "HTML",
          reply_markup: cancelKeyboard() as any,
          });
        } else {
          await streamAiDraft(
            chatId,
            `${em(E.usdt, "")} <b>USDT PAYMENT</b>\n${divider()}\n\n` +
            `${em(E.credits, "")} <b>PACKAGE:</b> ${selectedPending.credits} CREDITS\n` +
            `${em(E.money, "")} <b>AMOUNT:</b> ${selectedPending.price !== null ? `₹${selectedPending.price}` : "CUSTOM / MANUAL"}\n\n` +
            `${em(E.binance, "")} <b>BINANCE ID</b>\n<code>${paymentSettings.usdtBinanceId}</code>\n\n` +
            `${em(E.star, "")} <b>BSC / BNB - BEP20</b>\n<code>${paymentSettings.usdtBep20Address}</code>\n\n` +
            `${em(E.star, "")} <b>TRX / TRON - TRC20</b>\n<code>${paymentSettings.usdtTrc20Address}</code>\n\n` +
            `${em(E.star, "")} <b>ETH / ETHEREUM - ERC20</b>\n<code>${paymentSettings.usdtErc20Address}</code>\n\n` +
            `${em(E.history, "")} Address copy karo, payment complete karo, phir screenshot yahi bot mein bhejo for approval.`,
            { parse_mode: "HTML", reply_markup: usdtKeyboard(paymentSettings) as any }
          );
        }
        return;
      }

      if (data.startsWith("pay_ord_approve_") || data.startsWith("pay_ord_decline_")) {
        if (telegramId !== String(OWNER_CHAT_ID)) {
          await safeAnswer("Owner only");
          return;
        }
        const approved = data.startsWith("pay_ord_approve_");
        const orderId = data.slice(approved ? "pay_ord_approve_".length : "pay_ord_decline_".length);
        await safeAnswer(approved ? "Approving..." : "Declining...");
        if (approved) {
          try {
            const res = await approveBillingOrderAtomic({ orderId, source: "telegram_owner" });
            if (query.message) {
              const label = res.alreadyVerified ? ownerStatusLabel(String((res.order as any)?.verificationSource || "")) : "APPROVED BY ADMIN";
              await setOwnerCardStatus(query.message.chat.id, query.message.message_id, label);
            }
            await send(
              chatId,
              `${em(E.check, "")} <b>${res.alreadyVerified ? "ALREADY PAID" : "ORDER APPROVED"}:</b> <code>${escapeTelegramHtml(String((res.order as any)?.orderCode || orderId))}</code>`,
              { parse_mode: "HTML" }
            );
          } catch (err) {
            await send(chatId, `${em(E.warn, "")} ${escapeTelegramHtml(err instanceof Error ? err.message : "Approve failed")}`, { parse_mode: "HTML" });
          }
        } else {
          const upd = await pool.query(
            "UPDATE billing_orders SET status = 'rejected', updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING telegram_id, order_code",
            [orderId],
          );
          if (upd.rows.length) {
            const row = upd.rows[0] as { telegram_id: string; order_code: string };
            if (query.message) await setOwnerCardStatus(query.message.chat.id, query.message.message_id, "DECLINED BY ADMIN", false);
            await send(
              Number(row.telegram_id),
              `${em(E.warn, "")} <b>PAYMENT DECLINED.</b>\nORDER: <code>${escapeTelegramHtml(row.order_code)}</code>\n\nScreenshot/amount check karke dobara try karo ya @indiaAicoder se contact karo.`,
              { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
            ).catch(() => {});
            await send(chatId, `${em(E.warn, "")} ORDER DECLINED: <code>${escapeTelegramHtml(row.order_code)}</code>`, { parse_mode: "HTML" });
          } else {
            const current = await findBillingOrderById(orderId).catch(() => null);
            if (current && query.message && (current.status === "verified" || current.status === "paid")) {
              await setOwnerCardStatus(query.message.chat.id, query.message.message_id, ownerStatusLabel(String(current.verification_source || "")));
            }
            await send(chatId, `${em(E.warn, "")} ORDER NOT PENDING OR NOT FOUND.`, { parse_mode: "HTML" });
          }
        }
        return;
      }

      if (data.startsWith("pay_approve_") || data.startsWith("pay_decline_")) {
        if (telegramId !== String(OWNER_CHAT_ID)) {
          await safeAnswer("Owner only");
          return;
        }
        const approved = data.startsWith("pay_approve_");
        const [, , targetTelegramId, creditsText] = data.split("_");
        const credits = parseInt(creditsText, 10);
        await safeAnswer(approved ? "Approved" : "Declined");
        if (!targetTelegramId || !Number.isFinite(credits) || credits <= 0) return;

        const [targetUser] = await db.select().from(botUsersTable).where(eq(botUsersTable.telegramId, targetTelegramId));
        if (!targetUser) return;
        if (query.message) {
          await setOwnerCardStatus(query.message.chat.id, query.message.message_id, approved ? "APPROVED BY ADMIN" : "DECLINED BY ADMIN", approved);
        }

        if (approved) {
          const newCredits = targetUser.smsCredits + credits;
          await db.update(botUsersTable).set({ smsCredits: newCredits }).where(eq(botUsersTable.id, targetUser.id));
          await send(
            Number(targetTelegramId),
            `${em(E.check, "")} <b>PAYMENT APPROVED!</b>\n\n${em(E.credits, "")} <b>${credits} CREDITS</b> ADD HO GAYE.\nTOTAL CREDITS: <b>${newCredits}</b>`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          ).catch(() => {});
        } else {
          await send(
            Number(targetTelegramId),
            `${em(E.warn, "")} <b>PAYMENT DECLINED.</b>\n\nSCREENSHOT/AMOUNT CHECK KARKE DOBARA TRY KARO.`,
            { parse_mode: "HTML", reply_markup: mainMenuKeyboard() as any }
          ).catch(() => {});
        }
        return;
      }

      if (data === "noop") {
        await safeAnswer();
        return;
      }

      // Fallback answer for any unhandled callback
      await safeAnswer();
    } catch (err) {
      logger.error({ err }, "Callback query error");
      await safeAnswer(); // always clear loading state even on error
    }
  });

  logger.info("Bot handlers set up");
}
