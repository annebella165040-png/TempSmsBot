// Shared formatting for the bot's rich messages — the same look as the Firebase bot (@AnnebellaPanelBot):
// real bordered tables, premium emoji, small caps, tap-to-copy numbers/codes, reader-local times, and a plain
// fallback so a message always arrives if Telegram refuses the rich format or an emoji.
//
// Every premium emoji id here is one of THIS bot's own saved ids (the same ids the bot already uses for its
// buttons, kept in step with bot.ts). Each entry is [id, glyph]: apps that cannot draw the animated emoji show
// the glyph, so both say the same thing. No invented ids.

export type Emo = [id: string, glyph: string];

export const EMO: Record<string, Emo> = {
  brand: ["5289722755871162900", "✨"],
  lightning: ["5224607267797606837", "⚡"],
  rocket: ["5372917041193828849", "🚀"],
  phone: ["6206446249181189526", "📱"],
  sim: ["6269085886177087845", "📲"],
  india: ["5291933173674957761", "🇮🇳"],
  sms: ["5453900977432188793", "💬"],
  key: ["5249273776079640466", "🔑"],
  timer: ["5246842176050046092", "⏱️"],
  clock: ["5312361253610475399", "⌛"],
  calendar: ["5195033767969839232", "📅"],
  credits: ["5253742260054409879", "💎"],
  coin: ["5253742260054409879", "💎"],
  money: ["6206378324273403309", "💰"],
  buy: ["5395358455768837479", "💳"],
  upi: ["6019521004647223512", "💸"],
  gift: ["5359664288241829619", "🎁"],
  star: ["6204162490515855272", "⭐"],
  crown: ["6206343625232619150", "👑"],
  fire: ["6206080502651164081", "🔥"],
  check: ["6206479140040743133", "✅"],
  tick: ["5863980370340351884", "✔️"],
  warn: ["6206174450765796040", "⚠️"],
  stop: ["5332296662142434561", "🛑"],
  lock: ["6206404510689007446", "🔒"],
  online: ["5440621591387980068", "🟢"],
  offline: ["6206174450765796040", "⚠️"],
  eye: ["6206155797722830770", "👁"],
  history: ["6206497372176913599", "📋"],
  refresh: ["5339233635620899144", "🔄"],
  search: ["5368309348739074032", "🔎"],
  globe: ["5372849966689566579", "🌐"],
  profile: ["5206318837489743801", "👤"],
  name: ["5190806721286657692", "📛"],
  id: ["5404561694510833322", "🆔"],
  referral: ["5197269100878907942", "👥"],
  link: ["5339286072876614251", "🔗"],
  panel: ["6035152649790164056", "🖥️"],
  support: ["6026056450223116307", "🖥️"],
  device: ["5237761614458933049", "📟"],
  db: ["5235588635885054955", "🗄️"],
  total: ["5246772116543512028", "📊"],
  battery: ["5246772116543512028", "📊"],
  usdt: ["6035152649790164056", "🖥️"],
  binance: ["6035152649790164056", "🖥️"],
  status_ok: ["6019476152303750898", "🔵"],
  newnum: ["5319160079465857105", "🆕"],
};

const KEEP_FE = /\uFE0F/g;
const bare = (g: string) => g.replace(KEEP_FE, "");

/** A premium emoji tag in rich HTML; the glyph is its own fallback for apps that cannot draw it. */
export function em(key: keyof typeof EMO | Emo): string {
  const e = Array.isArray(key) ? key : EMO[key];
  if (!e) return "";
  return `<tg-emoji emoji-id="${e[0]}">${e[1]}</tg-emoji>`;
}
/** The plain glyph for an emoji (used in the classic fallback). */
export const glyph = (key: keyof typeof EMO | Emo): string => {
  const e = Array.isArray(key) ? key : EMO[key];
  return e ? e[1] : "";
};

export const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

// ── Small caps ──
const CAPS: Record<string, string> = {
  A: "ᴀ", B: "ʙ", C: "ᴄ", D: "ᴅ", E: "ᴇ", F: "ꜰ", G: "ɢ", H: "ʜ", I: "ɪ", J: "ᴊ", K: "ᴋ", L: "ʟ", M: "ᴍ",
  N: "ɴ", O: "ᴏ", P: "ᴘ", Q: "ǫ", R: "ʀ", S: "ꜱ", T: "ᴛ", U: "ᴜ", V: "ᴠ", W: "ᴡ", X: "x", Y: "ʏ", Z: "ᴢ",
};
/** Plain-text small caps: only letters change. */
export const sct = (v: unknown): string =>
  [...String(v ?? "").toUpperCase()].map((c) => CAPS[c] || c).join("");

// caps(html): render every visible word in small caps, leaving tags and entities alone, and never touching text
// inside <code>/<pre>/<a>/<tg-emoji>/<tg-time>/<tg-spoiler>/<tg-button> — numbers, OTPs, links, times and copy
// values stay exact. Same idea as the Firebase bot's caps().
const KEEP = /<(code|pre|a|tg-emoji|tg-time|tg-button)\b[^>]*>[\s\S]*?<\/\1>/gi;
const capText = (t: string) => t.replace(/&[a-zA-Z]+;|&#\d+;|[A-Za-z]+/g, (x) => (x[0] === "&" ? x : sct(x)));
export function caps(html: string): string {
  const held: string[] = [];
  let s = String(html).replace(KEEP, (m) => { held.push(m); return `\u0001${held.length - 1}\u0001`; });
  s = s.replace(/>([^<]+)</g, (_, t) => `>${capText(t)}<`);
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => held[Number(i)]);
}

// ── Reader-local time ──
const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const IST_YEAR = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const DAY = 86_400_000;
/** A date in the reader's own time zone. A date far from now is shown as plain text, because a far <tg-time>
 *  makes Telegram refuse the whole rich message (RICH_MESSAGE_DATE_INVALID) — same guard as the Firebase bot. */
export function when(ms: number | string | Date | null | undefined, format = "r"): string {
  const t = ms instanceof Date ? ms.getTime() : typeof ms === "string" ? Date.parse(ms) : Number(ms);
  if (!Number.isFinite(t) || t <= 0) return "—";
  const now = Date.now();
  if (t < now - 400 * DAY || t > now + 2 * DAY) return esc(IST_YEAR.format(t));
  return `<tg-time unix="${Math.floor(t / 1000)}" format="${format}">${esc(IST.format(t))}</tg-time>`;
}

// ── Tap-to-copy ──
/** A value shown as tap-to-copy <code>. */
export const copyCode = (v: unknown): string => (v == null || v === "" ? "—" : `<code>${esc(v)}</code>`);
/** A value as a tap-to-copy button inside the text (Bot API rich copy_text); its label is the value itself. */
export const copyBtnTag = (v: unknown): string =>
  v == null || v === "" ? "—" : `<tg-button type="copy_text" text="${esc(String(v).slice(0, 256))}">${esc(v)}</tg-button>`;
/** The same screen with every copy button turned into <code> (still tap-to-copy): the retry when Telegram refuses a button. */
export const copyAsCode = (html: string): string =>
  String(html).replace(/<tg-button\b[^>]*\btext="([^"]*)"[^>]*>[\s\S]*?<\/tg-button>/g, "<code>$1</code>");

// ── A DETAIL | VALUE table row ──
export const row = (icon: keyof typeof EMO | Emo, label: string, value: string): string =>
  `<tr><td>${em(icon)} ${esc(label)}</td><td>${value}</td></tr>`;

export const WAVE = "〰️".repeat(9);

// ── Classic fallback ──
/** Rich-message HTML turned into a classic sendMessage body, for the rare time Telegram refuses a rich message.
 *  Strips premium emoji to their glyph too (so the line still reads). Same shape as the Firebase bot's toClassic(). */
export function richToClassic(html: string): string {
  return copyAsCode(html)
    .replace(/<tg-emoji emoji-id="[^"]*">([^<]*)<\/tg-emoji>/g, "$1")
    .replace(/<tg-time\b[^>]*>([\s\S]*?)<\/tg-time>/g, "$1")
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g, "<b>$1</b>\n")
    .replace(/<summary>([\s\S]*?)<\/summary>/g, "<b>$1</b>\n")
    .replace(/<caption>([\s\S]*?)<\/caption>/g, "<i>$1</i>\n")
    .replace(/<tg-spoiler>([\s\S]*?)<\/tg-spoiler>/g, "$1")
    .replace(/<li[^>]*>/g, "• ").replace(/<\/li>/g, "\n")
    .replace(/<th[^>]*>([\s\S]*?)<\/th>/g, "$1 · ").replace(/<td[^>]*>([\s\S]*?)<\/td>/g, "$1 · ")
    .replace(/ · <\/tr>/g, "\n").replace(/<\/tr>/g, "\n")
    .replace(/<hr\s*\/?>/g, `${WAVE}\n`).replace(/<br\s*\/?>/g, "\n")
    .replace(/<\/(p|footer|aside|pre)>/g, (m) => (m === "</pre>" ? "</pre>\n" : "\n"))
    .replace(/<\/?(details|ul|ol|table|tr|p|footer|aside|figure|figcaption)(\s[^>]*)?>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
