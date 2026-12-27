// Why a payment is verified or not, in the words the Telegram card shows.
// The same file in every project that takes payments: change it in all of them.

const plain = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const rs = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
export const at = (date) => new Date(date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/**
 * The UTR names the payment on its own: the bank email calls it a UTR, and it is a real one of 12 digits. (A long
 * number found anywhere in the email is not enough: a helpline number stands in every email of a bank.)
 */
export const sameUtr = (email, reference) => /^\d{12}$/.test(plain(reference)) && plain(email.utr) === plain(reference);

/** For the card and the customer, when the bank got another amount than the form said. */
export const paidNote = (got, asked, added = got) => `UTR matched. The bank got ${rs(got)}, not ${rs(asked)}, so ${rs(added)} was added`;

/**
 * A pending UPI payment { amount, reference, createdMs } that no bank email confirmed. `used` maps the emails that
 * already paid for something to the name of that payment. sure = more waiting will not change it, so say it at once.
 * null when there is nothing to say yet.
 */
export function whyNotMatched({ amount, reference, createdMs }, emails, { used = new Map(), windowMs }) {
  const ref = plain(reference);
  if (ref.length < 10) return { sure: true, text: `UTR is too short: ${ref.length} characters, a UPI UTR has 12` };
  const paid = (e) => Math.abs(Number(e.amountRupees) - Number(amount)) < 0.005;
  const near = (e) => !(Math.abs(Date.parse(e.date) - createdMs) > windowMs); // no date counts as near, as in the matching
  const all = emails.filter(Boolean);

  const same = all.filter((e) => plain(e.utr) === ref || (e.tokens || []).includes(ref));
  if (same.length) {
    const e = same.find(paid) || same[0];
    if (used.has(e.messageKey)) return { sure: true, text: `This UTR was already used for payment ${used.get(e.messageKey)}` };
    if (!paid(e)) return { sure: true, text: `UTR found, but the bank email says ${rs(e.amountRupees)}, not ${rs(amount)}` };
    if (!near(e)) return { sure: true, text: `UTR found, but that money came on ${at(e.date)}, more than a day apart` };
    return null; // it fits: the next check approves it
  }
  const far = (e) => Math.abs(Date.parse(e.date) - createdMs) || 0;
  const [money] = all.filter((e) => paid(e) && near(e) && !used.has(e.messageKey)).sort((a, b) => far(a) - far(b));
  if (money) {
    const utr = plain(money.utr), came = `${rs(amount)} came${money.date ? ` on ${at(money.date)}` : ''}`;
    return { sure: false, text: utr ? `${came}, but with another UTR (ends ${utr.slice(-4)})` : `${came}, but that bank email shows no UTR` };
  }
  return { sure: false, text: 'No bank email with this UTR or this amount' };
}

/** The inbox itself could not be read. */
export const whyUnread = (error) => (/login failed/i.test(String(error?.message))
  ? { sure: true, text: 'Gmail login failed, so the bank emails could not be read' }
  : { sure: false, text: 'Gmail did not answer, so the bank emails could not be read' });

/** A payment Gmail will not look at when it is sent in. */
export const whyUnchecked = ({ upi, connected }) => (!upi ? 'Gmail checks UPI payments only' : connected ? 'Gmail check is switched off' : 'Gmail is not connected yet');

/** Whether a payment's stored reason should change to `why`. Later guesses do not replace the first one: each change is a new card. */
export function newReason({ state, note, ageMs }, why, waitMs) {
  if (!why || (!why.sure && ageMs < waitMs)) return false;
  if (state !== 'not_found' || !note) return true;
  return note !== why.text && (why.sure || /^Gmail (login|did not)/.test(note)) && !/^Gmail /.test(why.text);
}

/** The card's two lines: what Gmail says, and the reason. `adminNote` is what an admin wrote by hand, or paidNote(). */
export function gmailLines({ status, source, state, note, adminNote }) {
  if (status === 'approved' && source === 'gmail') return ['Verified', adminNote || 'Bank email has the same UTR and amount'];
  const open = status === 'pending';
  const gmail = state === 'checking' && open ? 'Checking now' : state ? 'Not verified' : 'Not checked';
  const reason = note || (state === 'checking' ? (open ? 'Looking for the bank email with this UTR' : 'Decided by hand before a bank email was found')
    : state ? 'No bank email with this UTR and amount' : 'Gmail check was off for this payment');
  return [gmail, adminNote || reason];
}
