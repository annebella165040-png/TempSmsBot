// Telegram messages with a real table in them.
//
// A message is described once, as { icon, title, lead, rows, text, foot }, and can be drawn two ways:
//   asTable()  a rich message (Bot API 10.1, June 2026): bordered rows and columns, the screenshot inside it
//   asLines()  the classic message, one line per row, for the day Telegram refuses the rich one
// post() starts with the table and steps down only when Telegram itself turned the message down, so a payment
// card always arrives, and a timeout never makes it arrive twice. repaint() shows a card's new state.
// This file is the same in every site that posts to the group.
import { premium, refused, off, state } from './premium.js';

const CAPS = { A:'ᴀ',B:'ʙ',C:'ᴄ',D:'ᴅ',E:'ᴇ',F:'ꜰ',G:'ɢ',H:'ʜ',I:'ɪ',J:'ᴊ',K:'ᴋ',L:'ʟ',M:'ᴍ',N:'ɴ',O:'ᴏ',P:'ᴘ',Q:'ǫ',R:'ʀ',S:'ꜱ',T:'ᴛ',U:'ᴜ',V:'ᴠ',W:'ᴡ',X:'x',Y:'ʏ',Z:'ᴢ' };
export const smallCaps = (v) => [...String(v ?? '').toUpperCase()].map((c) => CAPS[c] || c).join('');
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const wave = '〰️'.repeat(9);
const LOST = 'Screenshot could not be shown here. Open it on the admin page.';

/**
 * msg.icon, msg.title   the heading
 * msg.lead              [icon, text] under the heading (optional)
 * msg.rows              [[icon, label, value, copy], …]; empty entries are skipped, copy = tap the value to copy it
 * msg.text              one plain sentence (optional)
 * msg.foot              [icon, text] at the end (optional)
 * msg.lost              what to say when the screenshot could not be shown (optional)
 * All of it is plain text; it is escaped here.
 */
const line = ([icon, text], plain) => `${icon ? `${premium(icon, plain)} ` : ''}<b>${esc(smallCaps(text))}</b>`;

export function asTable(msg, plain, { photo = false, lost = false } = {}) {
  const cell = (tag, html) => `<${tag} align="center">${html}</${tag}>`;
  const rows = msg.rows.filter(Boolean).map(([icon, label, value, copy]) =>
    `<tr>${cell('td', `${premium(icon, plain)} <b>${esc(smallCaps(label))}</b>`)}${cell('td', copy ? `<code>${esc(value)}</code>` : esc(value))}</tr>`).join('');
  return [
    photo && '<img src="tg://photo?id=proof"/>',
    `<p>${line([msg.icon, msg.title], plain)}</p>`,
    `<p>${wave}</p>`,
    msg.lead && `<p>${line(msg.lead, plain)}</p>`,
    `<table bordered striped><tr>${cell('th', smallCaps('Detail'))}${cell('th', smallCaps('Value'))}</tr>${rows}</table>`,
    msg.text && `<p>${esc(msg.text)}</p>`,
    lost && `<p><i>${esc(msg.lost || LOST)}</i></p>`,
    `<p>${wave}</p>`,
    msg.foot && `<p>${line(msg.foot, plain)}</p>`,
  ].filter(Boolean).join('');
}

export function asLines(msg, plain, { lost = false } = {}) {
  const rows = msg.rows.filter(Boolean).map(([icon, label, value]) => `${premium(icon, plain)} <b>${esc(smallCaps(label))}:</b> <code>${esc(value)}</code>`).join('\n');
  return [
    `${line([msg.icon, msg.title], plain)}\n${wave}`,
    msg.lead && line(msg.lead, plain),
    rows,
    msg.text && esc(msg.text),
    lost && `<i>${esc(msg.lost || LOST)}</i>`,
    wave + (msg.foot ? `\n${line(msg.foot, plain)}` : ''),
  ].filter(Boolean).join('\n\n');
}

// JSON, or a form when a picture travels with it
function body(fields, photo, name) {
  if (!photo) return fields;
  if (photo.file) return name === 'photo' ? { ...fields, photo: photo.file } : fields; // already on Telegram's servers
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  form.set(name, new Blob([photo.image], { type: photo.mime }), `payment.${photo.mime.split('/')[1]}`);
  return form;
}
const richMessage = (msg, plain, pic, lost) => ({
  html: asTable(msg, plain, { photo: !!pic, lost }),
  skip_entity_detection: true, // a UTR is not a phone number
  ...(pic ? { media: [{ id: 'proof', media: { type: 'photo', media: pic.file || 'attach://proof' } }] } : {}),
});

const badPhoto = (e) => /image|photo|media|file|dimension/i.test(e.message);
const wrongKind = (e) => /there is no (text|caption)/i.test(e.message); // an older card, sent before the table

/** Tries the best version first; each time Telegram says no, gives up one thing and tries again. */
async function stepDown(photo, attempt) {
  let table = true, plain = false, pic = photo || null;
  for (;;) {
    try { return await attempt({ table, plain, pic, lost: !!photo && !pic }); }
    catch (e) {
      // Only a message Telegram read and refused is tried again. After a timeout nobody knows if it arrived.
      if (e.movedTo || e.retryAfter || (e.code !== 400 && e.code !== 404)) throw e;
      if (/not modified/i.test(e.message)) return null;
      if (refused(e)) off(e.message);
      if (table && (e.code === 404 || wrongKind(e))) { table = false; plain = false; pic = photo || null; }
      else if (pic && badPhoto(e)) pic = null;
      else if (!plain) plain = true;
      else if (table) { table = false; plain = false; pic = photo || null; }
      else throw e;
    }
  }
}

const looks = new Map(); // `chat:message` -> how that card looks now, so the same thing is never drawn twice
const lookOf = (card) => JSON.stringify([card.msg, !!card.buttons]);
function remember(chat, id, look) {
  looks.set(`${chat}:${id}`, look);
  if (looks.size > 300) looks.delete(looks.keys().next().value);
}

/**
 * Sends a card { chat, msg, buttons, photo, silent }. `call(method, body)` talks to Telegram and throws errors with
 * code, retryAfter and movedTo. buttons(plain) gives the inline keyboard (null = none), photo is { image, mime } or
 * { file }, the file_id of a picture the bot was sent. The answer has photoShown: false when the picture was refused.
 */
export async function post(call, card) {
  const { chat, msg, buttons, photo, silent } = card;
  let shown = false;
  const sent = await stepDown(photo, ({ table, plain, pic, lost }) => {
    shown = !!pic;
    const to = { chat_id: chat, ...(buttons ? { reply_markup: buttons(plain) } : {}), ...(silent ? { disable_notification: true } : {}) };
    if (table) return call('sendRichMessage', body({ ...to, rich_message: richMessage(msg, plain, pic, lost) }, pic, 'proof'));
    return pic
      ? call('sendPhoto', body({ ...to, caption: asLines(msg, plain), parse_mode: 'HTML' }, pic, 'photo'))
      : call('sendMessage', { ...to, text: asLines(msg, plain, { lost }), parse_mode: 'HTML', disable_web_page_preview: true });
  });
  remember(sent.chat?.id ?? chat, sent.message_id, lookOf(card));
  return { ...sent, photoShown: shown };
}

// Draws over the message that is there.
const edit = (call, { chat, id, msg, buttons, photo }) => stepDown(photo, async ({ table, plain, pic, lost }) => {
  const at = { chat_id: chat, message_id: id, reply_markup: buttons ? buttons(plain) : { inline_keyboard: [] } };
  if (table) return call('editMessageText', body({ ...at, rich_message: richMessage(msg, plain, pic, lost) }, pic, 'proof'));
  const text = () => call('editMessageText', { ...at, text: asLines(msg, plain, { lost: !!photo }), parse_mode: 'HTML' });
  if (!photo) return text();
  return call('editMessageCaption', { ...at, caption: asLines(msg, plain), parse_mode: 'HTML' }).catch((e) => { if (wrongKind(e)) return text(); throw e; });
});

/**
 * Shows a card's new state after a decision. card.id is the message in the group now; card.save(id) stores the new one.
 *
 * Telegram takes the custom emoji out of a rich message when it is edited, however the edit is written (tried on
 * 27 December 2026), but leaves them in a message it is sent. So the card is sent again, without a sound once it is
 * decided, and the old one is deleted. It is drawn over the old one where there are no custom emoji to lose, or when
 * the new one could not be sent.
 */
export async function repaint(call, card) {
  const { chat, id } = card, look = lookOf(card);
  if (looks.get(`${chat}:${id}`) === look) return;
  if (state().on) {
    const fresh = await post(call, { ...card, silent: !card.buttons }).catch((e) => { console.error('[telegram] new card:', String(e.message).replace(/bot\d+:[\w-]+/g, 'bot…')); return null; });
    if (fresh) {
      await card.save?.(fresh.message_id);
      // Telegram keeps messages older than two days: that one stays, without buttons
      await call('deleteMessage', { chat_id: chat, message_id: id })
        .catch(() => call('editMessageReplyMarkup', { chat_id: chat, message_id: id, reply_markup: { inline_keyboard: [] } }))
        .catch(() => undefined);
      return;
    }
  }
  await edit(call, card);
  remember(chat, id, look);
}

const turns = new Map();
/** Work on one card waits for the work before it, so a double tap or Gmail and an admin at once leave one card. */
export function inTurn(key, work) {
  const run = (turns.get(key) || Promise.resolve()).then(work, work);
  turns.set(key, run);
  const done = () => { if (turns.get(key) === run) turns.delete(key); };
  run.then(done, done);
  return run;
}
