// Every user-facing screen of the bot, built as rich-message HTML in the Firebase-bot style: a heading, a bordered
// DETAIL | VALUE table, spoilers for OTPs, tap-to-copy numbers/codes, and a footer. The send() helper in bot.ts adds
// the reply keyboard and steps down to a plain message if Telegram refuses the rich format or an emoji.
//
// These builders only FORMAT data — they never change prices, credits, flow or any behaviour.
import { WAVE, copyBtnTag, copyCode, em, esc, row, when } from "./tgformat";

// ── Small pieces ──
const h2 = (icon: string, title: string) => `<h2>${em(icon)} ${title}</h2>`;
const h3 = (icon: string, title: string) => `<h3>${em(icon)} ${title}</h3>`;
const p = (html: string) => `<p>${html}</p>`;
const note = (html: string) => `<blockquote>${html}</blockquote>`;
const foot = (html: string) => `<footer>${html}</footer>`;
// The owner's signature wavy divider — kept as decoration under the heading of every main card.
const wv = () => `<p>${WAVE}</p>`;
const table = (rows: string[]) =>
  `<table bordered striped><tr><th align="left">Detail</th><th align="left">Value</th></tr>${rows.join("")}</table>`;
const bar = (pct: number) => { const k = Math.round(Math.max(0, Math.min(100, pct)) / 10); return "■".repeat(k) + "□".repeat(10 - k); };

export type CardDevice = {
  id: string; name?: string; model?: string; provider?: string; networkType?: string;
  androidVersion?: string; panelName: string; status?: boolean; battery?: string;
};

// ─── THE number card: the main screen, like the Firebase bot's device card ───
export function numberCard(d: CardDevice, phone: string, creditsAfter: number, refundCredits: number): string {
  const net = [d.provider, d.networkType].filter((x) => x && x !== "—").join(" · ") || "—";
  return [
    h2("lightning", "Random number generated"),
    wv(),
    p(`${em("india")} <b>Real Indian SIM number</b> · ${em(d.status === false ? "offline" : "online")} <b>${d.status === false ? "Offline" : "Online"}</b>`),
    table([
      row("phone", "Number", copyBtnTag(phone)),
      row("device", "Device", esc(d.name || d.model || d.id)),
      row("sim", "Operator", esc(d.provider || "—")),
      row("panel", "Android", esc(d.androidVersion || "—")),
      row("db", "Database", esc(d.panelName)),
      row("globe", "Network", esc(net)),
      row("battery", "Battery", esc(d.battery || "—")),
      row("status_ok", "Status", `<b>${d.status === false ? "Offline" : "Online"}</b>`),
    ]),
    note(`${em("eye")} Tap <b>Watch SMS</b> and the OTP lands here the moment it arrives. ${em("key")} Codes come out in a spoiler, tap-to-copy.`),
    p(`${em("credits")} Credits left: <b>${creditsAfter}</b>`),
    note(`${em("refresh")} Cancel before the first live SMS and your <b>${refundCredits} credits</b> come back. ${em("history")} Saved in <b>Numbers History</b>.`),
    foot(`${em("clock")} ${when(Date.now(), "wDT")}`),
  ].join("");
}

// ─── Welcome ───
export function welcomeCard(firstName: string, credits: number, numberCost: number, referReward: number): string {
  return [
    h2("lightning", "Annebella SMS Bot"),
    wv(),
    p(`${em("rocket")} <b>Welcome, ${esc(firstName)}!</b><br>${em("india")} <i>Real Indian virtual numbers, with full SMS access.</i>`),
    wv(),
    `<table bordered compact><tr><th align="left">Why Annebella</th><th align="left">What you get</th></tr>` +
      `<tr><td>${em("sim")} <b>Real numbers</b></td><td>Indian SIMs, 6–9 series</td></tr>` +
      `<tr><td>${em("sms")} <b>Live SMS</b></td><td>Every OTP on the same number</td></tr>` +
      `<tr><td>${em("lightning")} <b>Fast OTP</b></td><td>Delivered in seconds</td></tr>` +
      `<tr><td>${em("lock")} <b>Private</b></td><td>Secure, only for you</td></tr>` +
      `<tr><td>${em("gift")} <b>Free start</b></td><td>No card needed</td></tr></table>`,
    table([
      row("credits", "Free bonus", `<b>${credits}</b> credits in your account`),
      row("phone", "Get a number", `<b>${numberCost}</b> credits`),
      row("referral", "Refer a friend", `<b>+${referReward}</b> credits`),
    ]),
    p(`${em("rocket")} <i>Choose an option from the menu below.</i>`),
  ].join("");
}

// ─── Force join ───
export function forceJoinCard(channels: { label: string }[], joined: boolean[]): string {
  const count = joined.filter(Boolean).length, total = channels.length;
  if (count === total) {
    return [
      h2("check", "Force join verified"),
      p(`${em("rocket")} All required channels joined.<br>${em("lightning")} Your bot access is now unlocked.`),
    ].join("");
  }
  const rows = channels.map((c, i) => row(joined[i] ? "check" : "stop", c.label, joined[i] ? "<b>Joined</b>" : "Not joined"));
  return [
    h2("lock", "Force join required"),
    wv(),
    p(`${em("globe")} <b>Progress:</b> <code>${bar(Math.round((count / total) * 100))}</code> ${count}/${total}`),
    table(rows),
    note(`${em("link")} Join every channel, then tap <b>Check joined</b>.`),
  ].join("");
}

// ─── Watch / live SMS ───
export const watchingCard = (phone: string): string => [
  h2("eye", "Watching for OTPs"),
    wv(),
  table([row("phone", "Number", copyBtnTag(phone)), row("refresh", "Checking", "every 10 seconds")]),
  note(`${em("lightning")} A new SMS or OTP is forwarded here the moment it arrives.<br>${em("stop")} Tap <b>Stop Watch</b> to stop.`),
].join("");

export function liveSmsCard(sender: string, time: string, text: string, otp: string | null): string {
  return [
    h2("sms", "Live SMS received"),
    wv(),
    table([row("profile", "From", copyCode(sender)), row("timer", "Time", esc(time || "—"))]),
    `<blockquote>${WAVE}<br>${esc(text)}</blockquote>`,
    otp ? note(`${em("key")} <b>OTP</b>: <tg-spoiler>${copyCode(otp)}</tg-spoiler>`) : "",
    foot(`${em("clock")} ${when(Date.now())}`),
  ].join("");
}

// ─── SMS history ───
export const smsHistoryHeader = (total: number, shown: number): string =>
  [h2("history", "SMS History"), p(`${em("sms")} <b>${total}</b> total · showing ${shown} latest, newest first`)].join("");
export function smsHistoryItem(n: number, sender: string, time: string, text: string, otp: string | null): string {
  return [
    h3("sms", `${n}. ${esc(sender)}`),
    p(`${em("timer")} ${esc(time || "—")}`),
    `<blockquote>${esc(text)}</blockquote>`,
    otp ? note(`${em("key")} <b>OTP</b>: <tg-spoiler>${copyCode(otp)}</tg-spoiler>`) : "",
  ].join("");
}
export const smsHistoryEmpty = (): string =>
  [h2("history", "No SMS yet"), p("No SMS has arrived on this number so far. Tap <b>Watch SMS</b> and wait for an OTP.")].join("");

// ─── Numbers history ───
export function numbersHistoryCard(
  entries: { phoneNumber: string; deviceName: string; panelName: string; takenAt: number }[],
  total: number,
): string {
  if (!entries.length) {
    return [h2("phone", "Numbers History"), p("No number generated yet. Tap <b>Get Number</b> first!")].join("");
  }
  const rows = entries.map((h) =>
    `<tr><td align="left"><b>${em("phone")} ${copyCode(h.phoneNumber)}</b><br>${em("profile")} ${esc(h.deviceName)} · ${em("db")} ${esc(h.panelName)}</td><td>${when(h.takenAt)}</td></tr>`);
  return [
    h2("phone", "Numbers History"),
    p(`${em("history")} <b>${total}</b> total · showing ${entries.length} latest`),
    `<table bordered striped><tr><th align="left">Number</th><th align="left">Taken</th></tr>${rows.join("")}</table>`,
    foot(`${em("clock")} Numbers are tap-to-copy.`),
  ].join("");
}

// ─── Status ───
export function statusCard(panels: number, total: number, online: number, offline: number): string {
  const rate = total ? Math.round((online / total) * 100) : 0;
  return [
    h2("check", "Status report"),
    wv(),
    table([
      row("panel", "Panels", `<b>${panels}</b>`),
      row("total", "Total devices", `<b>${total}</b>`),
      row("online", "Online", `<b>${online}</b>`),
      row("offline", "Offline", `<b>${offline}</b>`),
      row("status_ok", "Active rate", `<b>${rate}%</b>`),
    ]),
    p(`${em("online")} <code>${bar(rate)}</code> <b>${rate}%</b> online`),
    note(`${em("refresh")} Live inventory from every connected panel. Tap <b>Get Number</b> for an active number.`),
    foot(`${em("clock")} ${when(Date.now())}`),
  ].join("");
}

// ─── Search ───
export const searchPrompt = (online: number): string => [
  h2("search", "Search Number"),
  p(`${em("globe")} All panels connected · <b>${online}</b> online numbers loaded.`),
  p(`Enter the phone number to search:<br>Example: <code>9876543210</code>`),
  note("Tap <b>Cancel</b> to go back."),
].join("");
export const searchFound = (phone: string, panelName: string, battery: string, online: boolean): string => [
  h2("check", "Number found"),
  table([
    row("phone", "Phone", copyBtnTag(phone)),
    row("db", "Panel", esc(panelName)),
    row("battery", "Battery", esc(battery || "—")),
    row("status_ok", "Status", `<b>${online ? "Online" : "Offline"}</b>`),
  ]),
].join("");
export const searchNotFound = (text: string): string =>
  [h2("offline", "Not found"), p(`Number <code>${esc(text)}</code> is not in any panel right now.`)].join("");

// ─── Refer & earn ───
export function referCard(opts: {
  link: string; count: number; numberReady: boolean; credits: number; numberCost: number;
  webActive: boolean; webLabel: string; freeStart: number; referReward: number;
}): string {
  return [
    h2("coin", "Refer & Earn"),
    wv(),
    p(`${em("link")} <b>Your referral link</b>`),
    `<pre>${esc(opts.link)}</pre>`,
    table([
      row("referral", "Total referrals", `<b>${opts.count}</b>`),
      row("lightning", "Get Number", opts.numberReady ? `${em("check")} Ready · ${opts.credits} credits` : `${em("lock")} Need more credits`),
      row("panel", "Web Panel", opts.webActive ? `${em("check")} ${esc(opts.webLabel)}` : `${em("lock")} Locked`),
    ]),
    note(`${em("star")} <b>Rules:</b> new user = ${opts.freeStart} free credits · 1 number = ${opts.numberCost} credits · each referral = +${opts.referReward} credits.`),
  ].join("");
}

// ─── Gift card ───
export const giftPrompt = (): string => [
  h2("gift", "Gift Card Redeem"),
  p(`Send your gift code:<br>Example: <code>GIFT-AB3X7K</code>`),
  note(`${em("check")} A valid code unlocks Get Number access or adds credits.`),
].join("");
export const giftRedeemed = (reward: string): string =>
  [h2("gift", "Gift code redeemed"), table([row("check", "Reward", `<b>${esc(reward)}</b>`)])].join("");

// ─── Web panel ───
export function webPanelActiveCard(credits: number, validLabel: string): string {
  return [
    h2("check", "Web Panel access active"),
    table([row("credits", "Credits", `<b>${credits}</b>`), row("timer", "Valid", `<b>${esc(validLabel)}</b>`)]),
    note(`${em("link")} Open the Mini App from the button below.`),
  ].join("");
}

// ─── Send SMS ───
export const sendSmsPrompt = (credits: number): string => [
  h2("phone", "Send SMS"),
    wv(),
  table([row("credits", "Your credits", `<b>${credits}</b>`)]),
  p(`Format: <code>NUMBER|MESSAGE</code><br>Example: <code>9876543210|Hello, test message</code>`),
  note("Tap <b>Cancel</b> to go back."),
].join("");
export const sendSmsSent = (to: string, message: string, credits: number): string => [
  h2("check", "SMS sent"),
  table([row("phone", "To", copyCode(to)), row("sms", "Message", esc(message)), row("credits", "Credits left", `<b>${credits}</b>`)]),
].join("");

// ─── Profile ───
export function profileCard(opts: {
  name: string; username: string; telegramId: string; joined: string; getNumber: string;
  webPanel: string; sendSms: string; referrals: number; credits: number;
}): string {
  return [
    h2("profile", "My Profile"),
    wv(),
    table([
      row("name", "Name", esc(opts.name)),
      row("link", "Username", esc(opts.username)),
      row("id", "Telegram ID", copyCode(opts.telegramId)),
      row("calendar", "Joined on", esc(opts.joined)),
      row("lightning", "Get Number", esc(opts.getNumber)),
      row("panel", "Web Panel", esc(opts.webPanel)),
      row("phone", "Send SMS", esc(opts.sendSms)),
      row("referral", "Referrals", `<b>${opts.referrals}</b>`),
      row("credits", "Credits", `<b>${opts.credits}</b>`),
    ]),
    foot(`${em("refresh")} Referral rewards and approved payments are added automatically.`),
  ].join("");
}

// ─── Small notices ───
export const insufficientCredits = (need: number, have: number): string => [
  h2("clock", "Not enough credits"),
  table([row("phone", "Number costs", `<b>${need}</b> credits`), row("credits", "You have", `<b>${have}</b>`)]),
  note("Use <b>Refer & Earn</b> or <b>Buy Credit</b> to top up."),
].join("");
export const noActiveNumbers = (): string =>
  [h2("offline", "No active numbers right now"), note(`${em("refresh")} Try again in a little while — numbers go active regularly.`)].join("");
export const generating = (): string => p(`${em("lightning")} <i>Generating a random number…</i>`);

// ─── Buy credit ───
export const buyMenuCard = (): string => [
  h2("buy", "Buy Credit"),
    wv(),
  p(`${em("lightning")} <b>What do you want to buy?</b>`),
  `<table bordered striped><tr><th align="left">Option</th><th align="left">For</th></tr>` +
    `<tr><td>${em("credits")} <b>Credits</b></td><td>OTP numbers</td></tr>` +
    `<tr><td>${em("crown")} <b>Web Panel</b></td><td>Mini App access</td></tr></table>`,
  note(`${em("history")} Choose an option below.`),
].join("");
export function creditPackagesCard(packs: { credits: number; price: number }[], auto: boolean): string {
  const rows = packs.map((p2) => `<tr><td align="left"><b>${p2.credits}</b> credits</td><td>₹${p2.price}</td></tr>`);
  return [
    h2("buy", "Buy Credits"),
    wv(),
    `<table bordered striped><tr><th align="left">Credits</th><th align="left">Price</th></tr>${rows.join("")}</table>`,
    note(auto
      ? `${em("lightning")} UPI payment auto-approves by Gmail. Send a USDT screenshot in this bot.`
      : `${em("history")} Pay, then send the screenshot in this bot for approval.`),
  ].join("");
}
export function webPanelPlansCard(plans: { name: string; price: string; validity: string }[], auto: boolean): string {
  const rows = plans.map((pl) => `<tr><td align="left"><b>${esc(pl.name)}</b></td><td>${esc(pl.price)}</td><td>${esc(pl.validity)}</td></tr>`);
  return [
    h2("crown", "Web Panel Access"),
    wv(),
    `<table bordered striped><tr><th align="left">Plan</th><th align="left">Price</th><th align="left">Validity</th></tr>${rows.join("")}</table>`,
    note(auto
      ? `${em("lightning")} UPI payment activates in 30–60 seconds by Gmail auto-verify.`
      : `${em("history")} Pay, then send the screenshot in this bot for approval.`),
  ].join("");
}
export function paymentMethodCard(item: string, amount: string, upi: string, usdt: string): string {
  return [
    h2("buy", "Select payment method"),
    table([
      row(item.toLowerCase().includes("credit") ? "credits" : "crown", "Item", esc(item)),
      row("money", "Amount", esc(amount)),
      row("upi", "UPI", esc(upi)),
      row("usdt", "USDT", esc(usdt)),
    ]),
  ].join("");
}
export function qrCaption(item: string, amount: string, upiId: string, orderCode: string | null, auto: boolean): string {
  return [
    h2("buy", "Payment QR"),
    wv(),
    table([
      row(item.toLowerCase().includes("credit") ? "credits" : "crown", "Item", esc(item)),
      row("money", "Pay exact", copyCode(amount)),
      row("upi", "UPI", copyCode(upiId)),
      ...(orderCode ? [row("id", "Order", copyCode(orderCode))] : []),
    ]),
    note(auto
      ? `${em("lightning")} Pay the exact amount (with paise). It auto-approves in 30–60 seconds. If not, tap <b>Check Payment</b> or <b>Upload Screenshot</b>.`
      : `${em("history")} Pay, then send the screenshot here with the 12-digit UTR in the caption.`),
  ].join("");
}
export function usdtCard(item: string, amount: string, binance: string, bep20: string, trc20: string, erc20: string, orderCode?: string): string {
  return [
    h2("usdt", "USDT Payment"),
    wv(),
    table([
      row(item.toLowerCase().includes("credit") ? "credits" : "crown", "Item", esc(item)),
      row("money", "Amount", esc(amount)),
      ...(orderCode ? [row("id", "Order", copyCode(orderCode))] : []),
    ]),
    p(`${em("star")} <b>Binance ID</b><br>${copyCode(binance)}`),
    p(`${em("star")} <b>BSC / BNB — BEP20</b><br>${copyCode(bep20)}`),
    p(`${em("star")} <b>TRX / TRON — TRC20</b><br>${copyCode(trc20)}`),
    p(`${em("star")} <b>ETH — ERC20</b><br>${copyCode(erc20)}`),
    note(`${em("history")} Copy an address, pay, then send the screenshot here for approval.`),
  ].join("");
}

// ─── Payment results (to the customer) ───
export function creditsAddedCard(orderCode: string, paid: string, added: number, balance: number): string {
  return [
    h2("check", "Payment verified — credits added"),
    wv(),
    table([
      row("id", "Order", copyCode(orderCode)),
      row("money", "Paid", esc(paid)),
      row("credits", "Added", `<b>+${added}</b> credits`),
      row("star", "New balance", `<b>${balance}</b> credits`),
    ]),
  ].join("");
}
export function webPanelActivatedCard(plan: string, orderCode: string, paid: string, validity: string): string {
  return [
    h2("check", "Web Panel access activated"),
    wv(),
    table([
      row("crown", "Plan", esc(plan)),
      row("id", "Order", copyCode(orderCode)),
      row("money", "Paid", esc(paid)),
      row("timer", "Validity", `<b>${esc(validity)}</b>`),
    ]),
    note(`${em("link")} Open the Web Panel / Mini App from the button below.`),
  ].join("");
}

// ─── Broadcast notices (notifications.ts) ───
export function newNumbersCard(panelName: string, total: number, online: number, offline: number): string {
  return [
    h2("sms", "New Indian numbers added"),
    table([
      row("panel", "Panel", esc(panelName)),
      row("total", "Total", `<b>${total}</b>`),
      row("online", "Online", `<b>${online}</b>`),
      row("offline", "Offline", `<b>${offline}</b>`),
    ]),
    note(`${em("lightning")} Open the bot and tap <b>Get Number</b> to use an available number.`),
  ].join("");
}
export function bulkNumbersCard(panels: number, total: number, online: number, offline: number, lines: { name: string; total: number; online: number }[], more: number): string {
  const rows = lines.map((l) => `<tr><td align="left">${esc(l.name)}</td><td><b>${l.online}</b>/${l.total}</td></tr>`);
  return [
    h2("sms", "Bulk Indian numbers added"),
    table([
      row("panel", "Panels", `<b>${panels}</b>`),
      row("total", "Total", `<b>${total}</b>`),
      row("online", "Online", `<b>${online}</b>`),
      row("offline", "Offline", `<b>${offline}</b>`),
    ]),
    `<table bordered striped compact><tr><th align="left">Panel</th><th align="left">On/Total</th></tr>${rows.join("")}</table>`,
    more ? p(`<i>+${more} more panels added</i>`) : "",
    note(`${em("lightning")} Open the bot and tap <b>Get Number</b>.`),
  ].join("");
}
export function giftCardCard(code: string, value: number, unit: string): string {
  return [
    h2("gift", "New gift card available"),
    table([row("key", "Code", copyCode(code)), row("credits", "Value", `<b>${value}</b> ${esc(unit)}`)]),
    note(`${em("lightning")} Open the bot and tap <b>Gift Card</b> to redeem.`),
  ].join("");
}
export function creditsUpdatedCard(change: string, balance: number, added: boolean): string {
  return [
    h2("check", added ? "Credits added" : "Credits updated"),
    table([row("credits", "Change", `<b>${change}</b> credits`), row("total", "Balance", `<b>${balance}</b> credits`)]),
    note(`${em("lightning")} Open the bot to use your updated balance.`),
  ].join("");
}
