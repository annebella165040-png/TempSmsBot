import { eq } from "drizzle-orm";
import { db, botUsersTable } from "@workspace/db";
import { getBot } from "./bot";
import { logger } from "./logger";
import type { FirebaseDevice } from "./firebase";
import * as S from "./screens";
import { caps, richToClassic } from "./tgformat";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";

// Sends a screen (rich-message HTML) to one chat, in the Firebase-bot style, and drops to a classic message if
// Telegram refuses the rich format or an emoji — so a broadcast always arrives.
async function richSend(chatId: number | string, rawHtml: string): Promise<void> {
  const html = caps(rawHtml);
  if (BOT_TOKEN) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendRichMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, rich_message: { html, skip_entity_detection: true } }),
      });
      const data = (await res.json()) as { ok: boolean };
      if (data.ok) return;
    } catch {
      // fall through to a classic message
    }
  }
  const bot = getBot();
  if (bot) await bot.sendMessage(Number(chatId), richToClassic(rawHtml), { parse_mode: "HTML" });
}

async function notifyUsers(rawHtml: string): Promise<{ sent: number; failed: number; total: number }> {
  const bot = getBot();
  if (!bot) return { sent: 0, failed: 0, total: 0 };

  const users = await db
    .select({ telegramId: botUsersTable.telegramId })
    .from(botUsersTable)
    .where(eq(botUsersTable.isBanned, false));

  let sent = 0;
  let failed = 0;
  for (const user of users) {
    try {
      await richSend(user.telegramId, rawHtml);
      sent++;
    } catch {
      failed++;
    }
    await new Promise((resolve) => setTimeout(resolve, 45));
  }

  return { sent, failed, total: users.length };
}

export async function notifyNewPanel(panelName: string, devices: FirebaseDevice[]): Promise<void> {
  const total = devices.length;
  const online = devices.filter((device) => device.status).length;
  const offline = Math.max(0, total - online);
  try {
    const result = await notifyUsers(S.newNumbersCard(panelName, total, online, offline));
    logger.info({ result, panelName, total, online, offline }, "New panel notification sent");
  } catch (err) {
    logger.error({ err, panelName }, "Failed to send new panel notification");
  }
}

export async function notifyBulkPanelsAdded(items: Array<{ panelName: string; devices: FirebaseDevice[] }>): Promise<void> {
  const totalPanels = items.length;
  const total = items.reduce((sum, item) => sum + item.devices.length, 0);
  const online = items.reduce((sum, item) => sum + item.devices.filter((device) => device.status).length, 0);
  const offline = Math.max(0, total - online);
  const lines = items.slice(0, 12).map((item) => ({
    name: item.panelName,
    total: item.devices.length,
    online: item.devices.filter((device) => device.status).length,
  }));
  const more = totalPanels > 12 ? totalPanels - 12 : 0;
  try {
    const result = await notifyUsers(S.bulkNumbersCard(totalPanels, total, online, offline, lines, more));
    logger.info({ result, totalPanels, total, online, offline }, "Bulk panel notification sent");
  } catch (err) {
    logger.error({ err, totalPanels }, "Failed to send bulk panel notification");
  }
}

export async function notifyGiftCardCreated(code: string, type: string, value: number): Promise<void> {
  const unit = type === "credits" ? "credits" : "hours";
  try {
    const result = await notifyUsers(S.giftCardCard(code, value, unit));
    logger.info({ result, code, type, value }, "Gift card notification sent");
  } catch (err) {
    logger.error({ err, code }, "Failed to send gift card notification");
  }
}

export async function notifyCreditsUpdated(telegramId: string, previousCredits: number, nextCredits: number): Promise<void> {
  const diff = nextCredits - previousCredits;
  const change = diff >= 0 ? `+${diff}` : String(diff);
  try {
    await richSend(telegramId, S.creditsUpdatedCard(change, nextCredits, diff >= 0));
  } catch (err) {
    logger.warn({ err, telegramId }, "Failed to send credit update notification");
  }
}
