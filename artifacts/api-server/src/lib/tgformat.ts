// Shared formatting for the bot's rich messages — the same look as the Firebase bot (@AnnebellaPanelBot):
// real bordered tables, premium emoji, small caps, tap-to-copy numbers/codes, reader-local times, and a plain
// fallback so a message always arrives if Telegram refuses the rich format or an emoji.
//
// Every premium emoji id here is one of THIS bot's own saved ids (the same ids the bot already uses for its
// buttons, kept in step with bot.ts). Each entry is [id, glyph]: apps that cannot draw the animated emoji show
// the glyph, so both say the same thing. No invented ids.

export type Emo = [id: string, glyph: string];

// Premium emoji from the owner's Firebase bot pack (UI_Icons), matched to each
// concept by its glyph. Two emoji are kept as the owner asked: india (🇮🇳) and
// lightning (⚡). Each glyph is the base emoji of its UI_Icons id so non-premium
// users see the same symbol the premium animates.
export const EMO: Record<string, Emo> = {
  brand: ["5260681660189408650", "💎"],
  lightning: ["5224607267797606837", "⚡"],
  rocket: ["5447425115937602108", "☀️"],
  phone: ["5445046442789999895", "📲"],
  sim: ["5445046442789999895", "📲"],
  india: ["5291933173674957761", "🇮🇳"],
  sms: ["5445371412900508977", "💬"],
  key: ["5445373775132522312", "🔑"],
  timer: ["5445350406215465190", "⏰"],
  clock: ["5445350406215465190", "⏰"],
  calendar: ["5444933979071348347", "🗓️"],
  credits: ["5260681660189408650", "💎"],
  coin: ["5447629406057034342", "🪙"],
  money: ["5444860552310457690", "💰"],
  buy: ["5447453226498552490", "💳"],
  upi: ["5447579253723918909", "💲"],
  gift: ["5447387942995655277", "🛍️"],
  star: ["5444939047132755535", "⭐"],
  crown: ["5444931419270839381", "🏅"],
  fire: ["5445388803223091254", "⚡"],
  check: ["5444987348334965906", "✅"],
  tick: ["5447242579827523388", "✔️"],
  warn: ["5445092669522996408", "❌"],
  stop: ["5447385112612208213", "🚫"],
  lock: ["5447385112612208213", "🚫"],
  online: ["5445279663809130789", "🔛"],
  offline: ["5445349654596189741", "📴"],
  eye: ["5447448489149625830", "📡"],
  history: ["5445203741672243391", "📑"],
  refresh: ["5445365692004071819", "↪️"],
  search: ["5445023138297447592", "🔎"],
  globe: ["5445027583588593750", "🌐"],
  profile: ["5445224894386172410", "👩‍💻"],
  name: ["5445137435967126342", "🔠"],
  id: ["5447460764166158313", "🔖"],
  referral: ["5445372439397691719", "🫂"],
  link: ["5447479640547428304", "🔗"],
  panel: ["5447190164046639079", "🖥️"],
  support: ["5445276884965291212", "🎧"],
  device: ["5447604619800770047", "📟"],
  db: ["5447257461889202335", "🗄️"],
  total: ["5445146408153806223", "📊"],
  battery: ["5445146408153806223", "📊"],
  usdt: ["5447629406057034342", "🪙"],
  binance: ["5447629406057034342", "🪙"],
  status_ok: ["5445279663809130789", "🔛"],
  newnum: ["5447224884562263112", "➕"],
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
