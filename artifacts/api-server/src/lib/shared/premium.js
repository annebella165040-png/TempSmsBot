// The premium look of the Telegram cards: animated custom emoji, and buttons Telegram paints.
//
// Telegram draws a custom emoji only for apps that can, so every entry below is a pair: the custom
// emoji id, and the plain glyph that same id actually draws. Every other app falls back to the
// glyph, so both say the same thing. The ids were picked by reading the packs this bot can open
// (getStickerSet) and keeping only stickers whose own `emoji` matches the glyph here.
//
// verify() checks that again each time the site starts, so an id that is withdrawn, re-drawn or
// closed to this bot quietly drops to its glyph instead of showing the wrong picture. And if
// Telegram refuses a whole message because the bot may not use custom emoji at all, off() switches
// the layer off for good, so a payment card is never lost to a decoration.
//
// Buttons carry `style` ("success" green, "danger" red) and `icon_custom_emoji_id`, both Bot API 9.4
// (9 February 2026). Apps older than that ignore the two fields and show a plain button, so there is
// nothing to fall back to - but the glyph is put in the label when the icon cannot be drawn.

/** key -> [custom emoji id, the glyph that id draws] */
export const EMOJI = {
  payment: ['6206233180148603109', '💳'], // card
  money:   ['6190336264940559752', '💰'], // money bag
  user:    ['6307777408300753473', '👤'], // person
  id:      ['6206139863394162614', '🔖'], // bookmark, for a reference number
  method:  ['6206405459876779229', '💸'], // money with wings
  time:    ['5247209275494769660', '🕓'], // clock
  check:   ['5395616325605287913', '✅'], // green tick
  deny:    ['6206285149252883826', '⛔️'], // red stop
  bank:    ['6205988689135277308', '🏦'], // bank
  warn:    ['5395358455768837479', '⚠️'], // warning
  bell:    ['6206508629286196237', '🔔'], // bell
  cart:    ['6019608914037837714', '🛒'], // trolley
  chart:   ['6206445639295834047', '📈'], // graph going up
};

const blocked = new Set(); // ids Telegram would not confirm for this bot
let on = true;             // the whole layer, switched off once Telegram refuses custom emoji

const bare = (g) => String(g).replace(/\uFE0F/g, '');
const flat = ([id], plain) => plain || !on || blocked.has(id);

/** The glyph on its own, or wrapped so premium apps draw the animated one. */
export const premium = (entry, plain) => (flat(entry, plain) ? entry[1] : `<tg-emoji emoji-id="${entry[0]}">${entry[1]}</tg-emoji>`);

/**
 * One button of the approve/reject row. It is painted green or red wherever Telegram is new enough;
 * the emoji rides as the button's own icon, or in the label where the icon cannot be drawn.
 */
export const decorate = (button, entry, style, plain) => (flat(entry, plain)
  ? { ...button, text: `${button.text} ${entry[1]}`, style }
  : { ...button, style, icon_custom_emoji_id: entry[0] });

export const actionButton = (label, callback_data, entry, style, plain) => decorate({ text: label, callback_data }, entry, style, plain);

/** True when Telegram turned a message down because of the custom emoji in it. */
export const refused = (e) => /custom[_ ]?emoji|CUSTOM_EMOJI/i.test(String(e?.message || e));

/** Stops using custom emoji for the rest of this run (after Telegram refused them). */
export function off(why) {
  if (!on) return;
  on = false;
  console.error(`[premium] custom emoji switched off, plain emoji from now on: ${why}`);
}

export const state = () => ({ on, blocked: [...blocked] });

/**
 * Asks Telegram what each id really draws and drops the ones that do not match.
 * `read` takes the ids and gives back getCustomEmojiStickers' answer.
 */
export async function verify(read) {
  const ids = [...new Set(Object.values(EMOJI).map(([id]) => id))];
  let stickers;
  try { stickers = await read(ids); }
  catch (e) { return; } // Telegram unreachable: leave it on, a refused send still switches it off
  const drawn = new Map((stickers || []).map((s) => [s.custom_emoji_id, s.emoji]));
  for (const [key, [id, glyph]] of Object.entries(EMOJI)) {
    const shows = drawn.get(id);
    if (!shows) { blocked.add(id); console.error(`[premium] ${key}: this bot cannot use ${id}, showing ${glyph}`); }
    else if (bare(shows) !== bare(glyph)) { blocked.add(id); console.error(`[premium] ${key}: ${id} now draws ${shows}, not ${glyph} - showing the plain one`); }
  }
}
