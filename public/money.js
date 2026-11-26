// Pure money + week helpers. No DOM. Tested by test/money.test.js.
// Meso amounts are whole meso. SGD amounts are cents. Both are plain integers.

const UNITS = { '': 0, k: 3, m: 6, b: 9 };

/** "1.2b" | "350m" | "1,200,000" -> integer meso, or null if not a valid amount. */
export function parseMeso(input) {
  const s = String(input ?? '').trim().toLowerCase().replace(/,/g, '').replace(/\s+/g, '');
  const m = /^(\d*)(?:\.(\d*))?([kmb]?)$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const zeros = UNITS[m[3]];
  const frac = (m[2] || '').slice(0, zeros).padEnd(zeros, '0');
  const n = BigInt((m[1] || '0') + frac);
  return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
}

/** "12.5" -> 1250 cents, or null. */
export function parseSgd(input) {
  const s = String(input ?? '').trim().replace(/^s?\$/i, '').replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || '0') * 100 + Number((m[2] || '').padEnd(2, '0'));
}

export const parseAmount = (input, currency) => (currency === 'SGD' ? parseSgd(input) : parseMeso(input));

/** Full number with commas: 1555555555 -> "1,555,555,555". */
export const fullMeso = (n) => Math.trunc(n).toLocaleString('en-US');

/** Short meso, 2 decimals max, trailing zeros trimmed: 1555555555 -> "1.56b". */
export function shortMeso(n) {
  const a = Math.abs(n);
  const [div, unit] = a >= 1e9 ? [1e9, 'b'] : a >= 1e6 ? [1e6, 'm'] : a >= 1e3 ? [1e3, 'k'] : [1, ''];
  const v = div === 1 ? String(Math.trunc(n)) : (n / div).toFixed(2).replace(/\.?0+$/, '');
  return v + unit;
}

export const fmtSgd = (cents) => 'S$' + (cents / 100).toFixed(2);

/** Short display for any currency. */
export const fmtShort = (n, currency) => (currency === 'SGD' ? fmtSgd(n) : shortMeso(n));
/** Exact display for any currency (what you type in game). */
export const fmtExact = (n, currency) => (currency === 'SGD' ? fmtSgd(n) : fullMeso(n));

/** Price after fee, rounded down. feePct like 5 or 3.5. */
export function netAfterFee(price, feePct) {
  const bp = BigInt(Math.round((feePct || 0) * 100)); // basis points
  return Number((BigInt(price) * (10000n - bp)) / 10000n);
}

/**
 * Split one sold drop.
 * members: [{ person_id, shares }] (shares default 1).
 * Returns { net, fee, perPerson: Map(person_id -> amount) } where amounts add up to net exactly;
 * the rounding remainder stays with the holder. Returns null if the drop is not splittable yet.
 */
export function splitDrop(drop, members) {
  if (drop.status !== 'sold' || drop.price == null || drop.holder_id == null || members.length === 0) return null;
  const fee = drop.fee_applied ?? 0;
  const net = netAfterFee(drop.price, fee);
  const total = members.reduce((s, m) => s + (m.shares || 1), 0);
  const perPerson = new Map();
  let given = 0;
  for (const m of members) {
    const amt = Number((BigInt(net) * BigInt(m.shares || 1)) / BigInt(total));
    perPerson.set(m.person_id, amt);
    given += amt;
  }
  const rest = net - given;
  if (perPerson.has(drop.holder_id)) perPerson.set(drop.holder_id, perPerson.get(drop.holder_id) + rest);
  else perPerson.set(drop.holder_id, rest); // holder not in member list (should not happen) keeps leftover
  return { net, fee, perPerson };
}

/**
 * Start of the Maple week containing `date`.
 * resetDow 0=Sun..6=Sat, resetHourUtc 0-23.
 */
export function weekStart(date, resetDow, resetHourUtc) {
  const d = new Date(date);
  const s = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), resetHourUtc));
  const back = (s.getUTCDay() - resetDow + 7) % 7;
  s.setUTCDate(s.getUTCDate() - back);
  if (s > d) s.setUTCDate(s.getUTCDate() - 7);
  return s;
}
