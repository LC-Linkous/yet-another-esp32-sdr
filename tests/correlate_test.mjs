// SPDX-License-Identifier: GPL-3.0-only
// Several boards, one list: which decodes are one transmission, and what each board covered.
//   node tests/correlate_test.mjs
import assert from 'node:assert/strict';
import { Matcher, Coverage, placeInTime, MATCH_MARGIN_MS } from '../web/js/ui/correlate.js';
import { compile, conditionFor } from '../web/js/ui/pktfilter.js';

let n = 0;
const pkt = (board, tc, o = {}) => { const p = { board, tc, tcUnc: 0.5, crcOk: true, raw: 'd6be898e4025aabbccddeeff', channel: 37, decoder: 'ble-adv', rssiDbfs: -50 - n++, ...o }; return p; };
const feed = (m, c, p) => { const first = m.take(p); if (first) c.again(first, p.board); else c.fresh(p); return first; };

// ---- placing a packet in time ----
{ const p = placeInTime({ s0: 8000, t: 5 }, { board: 'B', tc: 1000, tcUnc: 0.8, durMs: 4.1 }, 'ble-adv');      // 8000 samples at 4 MS/s: 2 ms in
  assert.deepEqual([p.board, p.tc, p.tcUnc], ['B', 1000.002, 0.81]);
  const w = placeInTime({ t: 5 }, { board: 'A', tc: 1000, tcUnc: 0.8, durMs: 1.02 }, 'wifi-dsss');             // no position known: the capture's length is added
  assert.deepEqual([w.tc, w.tcUnc], [1000, 1.82]);
  const old = placeInTime({ t: 7 }, undefined, 'ble-adv'); assert.deepEqual([old.board, old.tc, old.tcUnc], [null, 7, null]); }

// ---- the same transmission on two boards ----
let m = new Matcher(), c = new Coverage();
const a1 = pkt('A', 100.0000); assert.equal(feed(m, c, a1), null); assert.deepEqual(a1.heard.map(h => h.board), ['A']);
const b1 = pkt('B', 100.0008); assert.equal(feed(m, c, b1), a1, 'B heard what A has'); assert.deepEqual(a1.heard.map(h => h.board), ['A', 'B']);
assert.equal(a1.heard[1].rssiDbfs, b1.rssiDbfs); assert.equal(a1.heard[1].tc, 100.0008);
// a third board joins the same packet
const c1 = pkt('C', 99.9995); assert.equal(feed(m, c, c1), a1); assert.equal(a1.heard.length, 3);
// the same board again is a new transmission, never a second hearing
const a2 = pkt('A', 100.0009); assert.equal(feed(m, c, a2), null, 'A already has that one');
// outside what the clocks allow: 0.5 + 0.5 + margin
const far = pkt('D', 100.0009 + (1 + MATCH_MARGIN_MS + 0.2) / 1000); assert.equal(feed(m, c, far), null, 'further from a1 and a2 than two clocks of ±0.5 ms and the margin allow');
const near = pkt('D2', 100.0009 + (1 + MATCH_MARGIN_MS - 0.2) / 1000); assert.equal(feed(m, c, near), a2, 'just inside: the second transmission, which A alone had');
// a wide uncertainty (arrival time only) reaches further
const loose = pkt('E', 100.020, { tcUnc: 25 }); assert.equal(feed(m, c, loose), a1, 'within 25.5 ms + margin of a1');
// different bytes, a different channel, a different decoder: different packets
for (const o of [{ raw: 'd6be898e4025aabbccddee00' }, { channel: 38 }, { decoder: 'ieee802154' }]) assert.equal(feed(m, c, pkt('F', 100.0001, o)), null, JSON.stringify(o));
// a damaged or truncated packet is never merged, and never merged into
const bad = pkt('G', 200, { crcOk: false }); assert.equal(feed(m, c, bad), null); assert.equal(feed(m, c, pkt('H', 200, {})), null); assert.equal(feed(m, c, pkt('G', 200.0001, { crcOk: false })), null);
assert.equal(feed(m, c, pkt('H', 300, { raw: undefined })), null); assert.equal(feed(m, c, pkt('I', 300, { raw: undefined })), null, 'no bytes, nothing to compare');
// no board (an old recording), or no time: left alone
assert.equal(m.take(pkt(null, 400)), null); assert.equal(m.take(pkt(null, 400)), null); assert.equal(m.take(pkt('A', NaN)), null);
// _decoder (what the table notes, hidden from exports) is used when there
{ const k = new Matcher(), x = pkt('A', 1, { decoder: undefined }), y = pkt('B', 1, { decoder: undefined }); Object.defineProperty(x, '_decoder', { value: 'ble-adv' }); Object.defineProperty(y, '_decoder', { value: 'wifi-dsss' }); assert.equal(k.take(x), null); assert.equal(k.take(y), null); }

// ---- one device advertising every 100 ms, three boards that each catch some of it ----
m = new Matcher(); c = new Coverage(); let rows = 0, sent = 0, s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const caught = { A: 0, B: 0 };
for (let i = 0; i < 2000; i++) {
  sent++; const t = 500 + i * 0.1;
  for (const [id, share] of [['A', 0.30], ['B', 0.20]]) if (rnd() < share) { caught[id]++; if (!feed(m, c, pkt(id, t + (rnd() - 0.5) * 0.0006))) rows++; }
}
let sum = c.summary();
assert.equal(sum.unique, rows); assert.equal(sum.boards.find(b => b.id === 'A').heard, caught.A); assert.equal(sum.boards.find(b => b.id === 'B').heard, caught.B);
assert.equal(sum.unique, caught.A + caught.B - sum.shared, 'every transmission once');
assert.equal(sum.boards[0].only + sum.boards[1].only + sum.shared, sum.unique);
assert.ok(Math.abs(sum.shared - 2000 * 0.06) < 40, `about 6 % heard by both: ${sum.shared}`);
assert.ok(Math.abs(sum.estimate - sent) < sent * 0.2, `n1·n2/n12 lands near what was sent: ${sum.estimate} of ${sent}`);
assert.match(c.text(), /^A \d+ \(\d+ only here\) · B \d+ \(\d+ only here\) · \d+ heard by more than one · about \d+ sent/);
assert.ok(m.recent.size <= 4000);
// no estimate from a handful, nor with three boards
{ const k = new Coverage(), mm = new Matcher(); for (let i = 0; i < 5; i++) { feed(mm, k, pkt('A', i)); feed(mm, k, pkt('B', i)); } assert.equal(k.estimate(), null); assert.equal(k.summary().shared, 5); assert.deepEqual(k.summary().boards, [{ id: 'A', heard: 5, only: 0 }, { id: 'B', heard: 5, only: 0 }]);
  for (let i = 0; i < 20; i++) { feed(mm, k, pkt('A', 10 + i)); feed(mm, k, pkt('B', 10 + i)); } assert.equal(k.estimate(), 25); feed(mm, k, pkt('C', 99)); assert.equal(k.estimate(), null); }
assert.equal(new Coverage().text(), ''); { const k = new Coverage(); k.fresh(pkt('A', 1)); assert.equal(k.text(), '', 'one board: nothing to compare'); }
// long runs: old packets are let go
{ const k = new Matcher(); for (let i = 0; i < 9000; i++) k.take(pkt('A', i, { raw: 'aa' + i.toString(16).padStart(6, '0') })); assert.ok(k.recent.size < 4100, String(k.recent.size)); k.clear(); assert.equal(k.recent.size, 0); }

// ---- the filter knows boards ----
const two = pkt('A', 1); new Matcher().take(two); two.heard.push({ board: 'B', rssiDbfs: -70, snrDb: 9, tc: 1 });
const one = pkt('C', 1); new Matcher().take(one);
const pass = (text, p) => { const f = compile(text); assert.ok(f.ok, `${text}: ${f.error}`); return f.test(p, [], {}); };
assert.equal(pass('board == A', two), true); assert.equal(pass('board == b', two), true, 'any board that has it'); assert.equal(pass('board == C', two), false);
assert.equal(pass('board != b', two), false); assert.equal(pass('board == c', one), true); assert.equal(pass('boards > 1', two), true); assert.equal(pass('boards > 1', one), false);
assert.equal(pass('boards == 2 && board == a', two), true); assert.equal(pass('has board', { type: 'ADV_IND' }), false, 'a packet from before boards had letters');
assert.equal(conditionFor('board', one), 'board == c'); assert.equal(conditionFor('board', { type: 'x' }), null);
console.log('correlate: ok');
