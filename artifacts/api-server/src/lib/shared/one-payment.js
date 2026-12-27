// One bank payment pays for one request, on all Annebella sites together.
// - Every UPI request asks for an amount of its own: ₹200 becomes ₹200.23, the next one ₹200.71.
// - A bank payment that was used on one site is not used again on another.
// The sites share one folder on the server for this. Without that folder each site knows its own requests only.
// The same file in every project that takes payments: change it in all of them.
import { createHash, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.PAY_SHARED_DIR || '/var/lib/annebella-pay';
const DAY = 86400e3;

// ---------- the shared list: one small file per amount and per used payment ----------
const alone = new Map(); // used without the folder, or when it cannot be written
const file = (name) => path.join(DIR, name);
const shared = () => { try { return fs.statSync(DIR).isDirectory(); } catch { return false; } };

const read = (name) => {
  if (alone.has(name)) return alone.get(name);
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; }
};
/** With isNew it gives false when the name is taken; the system decides that, so two sites never both get it. */
function write(name, value, isNew) {
  if (shared()) {
    try { fs.writeFileSync(file(name), JSON.stringify(value), { flag: isNew ? 'wx' : 'w', mode: 0o640 }); return true; }
    catch (error) {
      if (error.code === 'EEXIST') return false;
      console.error(`Shared payment list: ${error.message}`); // a payment is never held up by this
    }
  }
  if (isNew && alone.has(name)) return false;
  alone.set(name, value);
  return true;
}
const drop = (name) => { alone.delete(name); try { fs.unlinkSync(file(name)); } catch { /* already gone */ } };
function names(prefix) {
  let list = [];
  try { list = fs.readdirSync(DIR); } catch { /* no folder */ }
  return [...new Set([...list, ...alone.keys()])].filter((name) => name.startsWith(prefix));
}

// ---------- amounts ----------
/**
 * An amount for one request: the same rupees with .10 to .90 paise that no open request asks for. `busy` are amounts
 * the site knows to be open. With an `owner` the customer gets the same amount again until the payment is sent in,
 * because phones reload the page when the customer comes back from the UPI app.
 */
export function takeAmount({ site, owner = '', base, busy = [], minutes = 30 }) {
  const rupees = Math.floor(Number(base)), now = Date.now(), until = now + minutes * 60e3;
  const taken = new Set([...busy].map((n) => Number(n).toFixed(2)));
  let mine = '';
  for (const name of names('amount-')) {
    const amount = name.slice(7), held = read(name);
    if (held && held.until < now) { drop(name); continue; }
    if (owner && held?.site === site && String(held.owner) === String(owner) && Math.floor(Number(amount)) === rupees && !taken.has(amount)) mine = amount;
    taken.add(amount);
  }
  if (mine) { write(`amount-${mine}`, { site, owner, until }); return Number(mine); }
  const free = Array.from({ length: 81 }, (_, i) => `${rupees}.${i + 10}`).filter((amount) => !taken.has(amount));
  while (free.length) {
    const [amount] = free.splice(randomInt(free.length), 1);
    if (write(`amount-${amount}`, { site, owner, until }, true)) return Number(amount);
  }
  return rupees; // all 81 are in use: the UTR alone tells the payments apart
}

/** The payment was sent in: nobody else gets this amount for a day, and the customer's next payment gets a new one. */
export function keepAmount({ site, amount }) {
  if (!(Number(amount) % 1)) return;
  const name = `amount-${Number(amount).toFixed(2)}`, held = read(name);
  if (!held || held.site === site) write(name, { site, owner: '', until: Date.now() + DAY });
}

// ---------- used payments ----------
const marks = ({ email = '', utrs = [] }) => {
  const known = utrs.map((v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter((v) => v.length >= 10).map((v) => `utr:${v}`);
  if (email && !email.startsWith('uid:')) known.push(`mail:${email}`); // "uid:" is only a number inside one mailbox
  return [...new Set(known)].map((v) => `paid-${createHash('sha256').update(v).digest('hex').slice(0, 32)}`);
};

/** The request a bank payment { email: its message id, utrs } was already used for, like "Annebella Cloud #12", or ''. */
export const paidFor = (payment) => marks(payment).map((name) => read(name)?.by).find(Boolean) || '';

let tidied = 0;
/** Uses a bank payment for the request `by`. Gives '' when it worked, or the request that used it before. */
export function claimPayment(by, payment) {
  const now = Date.now();
  if (now - tidied > DAY) {
    tidied = now;
    for (const name of names('paid-')) if (read(name)?.until < now) drop(name);
  }
  const mine = [];
  for (const name of marks(payment)) {
    if (write(name, { by, until: now + 90 * DAY }, true)) { mine.push(name); continue; }
    const before = read(name)?.by;
    if (before === by) continue;
    mine.forEach(drop);
    return before || 'another request';
  }
  return '';
}
