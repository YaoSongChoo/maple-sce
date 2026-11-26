import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMeso, parseSgd, shortMeso, fullMeso, netAfterFee, splitDrop, weekStart } from '../public/money.js';

test('parseMeso', () => {
  assert.equal(parseMeso('1.2b'), 1_200_000_000);
  assert.equal(parseMeso('350m'), 350_000_000);
  assert.equal(parseMeso('80k'), 80_000);
  assert.equal(parseMeso('1,555,555,555'), 1_555_555_555);
  assert.equal(parseMeso('1.555555555b'), 1_555_555_555);
  assert.equal(parseMeso('.5b'), 500_000_000);
  assert.equal(parseMeso('12 B'), 12_000_000_000);
  assert.equal(parseMeso(''), null);
  assert.equal(parseMeso('abc'), null);
  assert.equal(parseMeso('1.2.3m'), null);
});

test('parseSgd', () => {
  assert.equal(parseSgd('12.5'), 1250);
  assert.equal(parseSgd('S$100'), 10000);
  assert.equal(parseSgd('0.99'), 99);
  assert.equal(parseSgd('1.234'), null);
});

test('display', () => {
  assert.equal(shortMeso(1_555_555_555), '1.56b');
  assert.equal(shortMeso(359_666_666), '359.67m');
  assert.equal(shortMeso(1_000_000_000), '1b');
  assert.equal(shortMeso(950), '950');
  assert.equal(fullMeso(1_555_555_555), '1,555,555,555');
});

test('netAfterFee rounds down', () => {
  assert.equal(netAfterFee(1_000_000_000, 5), 950_000_000);
  assert.equal(netAfterFee(999, 5), 949);
  assert.equal(netAfterFee(100, 0), 100);
});

test('splitDrop: equal shares, remainder to holder, sums to net', () => {
  const drop = { status: 'sold', price: 10_000_000_000, fee_applied: 5, holder_id: 1 };
  const r = splitDrop(drop, [{ person_id: 1 }, { person_id: 2 }, { person_id: 3 }]);
  assert.equal(r.net, 9_500_000_000);
  assert.equal(r.perPerson.get(2), 3_166_666_666);
  assert.equal(r.perPerson.get(3), 3_166_666_666);
  assert.equal(r.perPerson.get(1), 3_166_666_668);
  assert.equal([...r.perPerson.values()].reduce((a, b) => a + b), r.net);
});

test('splitDrop: weighted shares', () => {
  const r = splitDrop({ status: 'sold', price: 300, fee_applied: 0, holder_id: 1 },
    [{ person_id: 1, shares: 1 }, { person_id: 2, shares: 2 }]);
  assert.equal(r.perPerson.get(1), 100);
  assert.equal(r.perPerson.get(2), 200);
});

test('splitDrop: pending drop is not split', () => {
  assert.equal(splitDrop({ status: 'pending', price: 100, holder_id: 1 }, [{ person_id: 1 }]), null);
});

test('weekStart: Thursday 00:00 UTC reset', () => {
  // 2026-11-26 is a Thursday.
  assert.equal(weekStart('2026-11-26T05:00:00Z', 4, 0).toISOString(), '2026-11-26T00:00:00.000Z');
  assert.equal(weekStart('2026-11-25T23:59:00Z', 4, 0).toISOString(), '2026-11-19T00:00:00.000Z');
  assert.equal(weekStart('2026-11-30T10:00:00Z', 4, 0).toISOString(), '2026-11-26T00:00:00.000Z');
  // Reset hour later than the time of day on reset day -> previous week.
  assert.equal(weekStart('2026-11-26T05:00:00Z', 4, 8).toISOString(), '2026-11-19T08:00:00.000Z');
});
