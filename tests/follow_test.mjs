// SPDX-License-Identifier: GPL-3.0-only
// Follow: one device singled out, and the strict rule for carrying over to a changed address.
import assert from 'node:assert/strict';
import { Follower, payloadOf, CARRY_MIN_BYTES } from '../web/js/ui/follow.js';

const DATA = '0201061aff4c000215aabbccddeeff00112233445566778899';       // 25 bytes of advertising data
const adv = (addr, t, o = {}) => ({ t, type: 'ADV_IND', addr, txAdd: 1, crcOk: true, channel: 37, mhz: 2402, rssiDbfs: -40, _decoder: 'ble-adv', fields: { name: 'strap' }, raw: '4025' + addr.replace(/:/g, '') + (o.data ?? DATA), ...o });
// a little world: remembers when each address was last heard, as the page's device list does
function world(f) { const last = new Map(); return p => { const r = f.note(p, k => last.get(k) ?? null); last.set(p.addr, p.t); return r; }; }
const A = 'c0:00:00:00:00:0a', B = 'c0:00:00:00:00:0b', C = 'c0:00:00:00:00:0c', X = 'd1:11:11:11:11:11';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// nothing followed: everything is "mine"
{ const f = new Follower(); ok(!f.active); ok(f.owns(adv(A, 0))); eq(f.note(adv(A, 0)), { mine: true, carried: null }); eq(f.summary(1), null); eq(f.key, null); }
eq(payloadOf(adv(A, 0)), DATA); eq(payloadOf({ type: 'Data', raw: 'aabbccddeeff00112233', _decoder: 'ieee802154' }), null); eq(payloadOf({ type: 'ADV_IND', raw: '4006aabbccddeeff' }), null, 'no data after the address');

// by address only (the default): its packets are its own, others are not, and a new address is never adopted
{
  const f = new Follower(), see = world(f); f.start(adv(A, 0));
  for (let t = 0; t <= 5; t++) ok(see(adv(A, t)).mine);
  ok(!see(adv(X, 5.5, { data: '0201061107aabbccddeeff0011' })).mine); ok(f.owns(adv(A, 9)) && !f.owns(adv(X, 9)));
  for (let t = 20; t < 40; t += 1) eq(see(adv(B, t)), { mine: false, carried: null }, 'carry is off');
  const s = f.summary(41); eq([s.key, s.count, s.carried, s.gapS, s.name, s.channels, s.mhz], [A, 7, 0, 1, 'strap', [37], 2402]); ok(s.agoS === 36 && s.canCarry && s.whyNotCarry == null);
  f.stop(); ok(!f.active && f.owns(adv(X, 50)));
}

// carry over: the address changes, everything else agrees
{
  const f = new Follower({ carry: true }), see = world(f); f.start(adv(A, 0));
  for (let t = 0; t <= 10; t++) see(adv(A, t));                                  // one packet a second
  eq(see(adv(B, 11)), { mine: false, carried: null }, 'first sight of a new address: not yet');
  eq(see(adv(B, 12)).mine, false, 'A has been silent for 2 s; three of its gaps are needed');
  const r = see(adv(B, 13.5));
  ok(r.mine && r.carried, 'silent for 3.5 s, heard three times, same data: carried');
  eq([r.carried.from, r.carried.to], [A, B]); ok(/same advertising data \(25 bytes\), same name, level within 0 dB, c0:00:00:00:00:0a silent for 3\.5 s/.test(r.carried.why), r.carried.why);
  ok(f.owns(adv(A, 14)) && f.owns(adv(B, 14)), 'both addresses are the followed device now'); eq(f.key, B); ok(see(adv(B, 14.5)).mine);
  const s = f.summary(15); eq([s.keys, s.carried, s.count], [[A, B], 1, 14]);
  // and again, later
  for (let t = 15; t <= 20; t++) see(adv(B, t));
  see(adv(C, 21)); see(adv(C, 22)); ok(see(adv(C, 23)).carried, 'three seconds of silence, three gaps'); eq(f.summary(25).keys, [A, B, C]);
}

// what must NOT be carried
const fresh = () => { const f = new Follower({ carry: true }), see = world(f); f.start(adv(A, 0)); for (let t = 0; t <= 10; t++) see(adv(A, t)); return { f, see }; };
const never = (name, run) => { const { f, see } = fresh(); run(see, f); eq(f.summary(99).keys, [A], name); };
never('different advertising data', see => { for (let t = 11; t < 30; t++) see(adv(B, t, { data: DATA.slice(0, -2) + '00' })); });
never('a different packet type', see => { for (let t = 11; t < 30; t++) see(adv(B, t, { type: 'ADV_NONCONN_IND' })); });
never('a fixed (public) address', see => { for (let t = 11; t < 30; t++) see(adv(B, t, { txAdd: 0 })); });
never('a packet whose checksum failed', see => { for (let t = 11; t < 30; t++) see(adv(B, t, { crcOk: false })); });
never('a level far from the followed device\'s', see => { for (let t = 11; t < 30; t++) see(adv(B, t, { rssiDbfs: -70 })); });
{ // an address that was already around while the followed one was
  const f = new Follower({ carry: true }), see = world(f); f.start(adv(A, 0)); for (let t = 0; t <= 5; t++) see(adv(A, t)); see(adv(B, 5.5)); for (let t = 6; t <= 10; t++) see(adv(A, t)); for (let t = 11; t < 30; t++) see(adv(B, t));
  eq(f.summary(30).keys, [A]);
  // and one that was around before the follow began: the page's device list knows it
  const g = new Follower({ carry: true }); g.start(adv(A, 0)); for (let t = 0; t <= 10; t++) g.note(adv(A, t), () => null); for (let t = 11; t < 30; t++) g.note(adv(B, t), k => k === B ? -50 : null);
  eq(g.summary(30).keys, [A], 'heard before the follow began');
}
never('the followed address is still heard', see => { for (let t = 11; t < 30; t++) { see(adv(B, t)); see(adv(A, t + 0.5)); } });
never('it came back once: that candidate is dropped for good', see => { see(adv(B, 11)); see(adv(B, 12)); see(adv(A, 12.5)); for (let t = 13; t < 40; t++) see(adv(B, t)); });
never('two new addresses with the same data (a fleet)', see => { for (let t = 11; t < 30; t++) { see(adv(B, t)); see(adv(C, t + 0.3)); } });
never('heard only once', see => { see(adv(B, 30)); });
never('another protocol', see => { for (let t = 11; t < 30; t++) see({ ...adv(B, t), _decoder: 'ieee802154', type: 'Data' }); });
{ // data too short to recognise anything by
  const short = '0201060303aafe'; ok(short.length / 2 < CARRY_MIN_BYTES);
  const f = new Follower({ carry: true }), see = world(f); f.start(adv(A, 0, { data: short })); for (let t = 0; t <= 10; t++) see(adv(A, t, { data: short })); for (let t = 11; t < 30; t++) see(adv(B, t, { data: short }));
  eq(f.summary(30).keys, [A]); ok(!f.summary(30).canCarry && /too short/.test(f.summary(30).whyNotCarry));
}
{ // the bar can say why carrying is not on offer
  const f = new Follower({ carry: true }); f.start(adv(A, 0, { txAdd: 0 })); ok(/fixed \(public\) address/.test(f.summary(1).whyNotCarry));
  f.start({ t: 0, type: 'Data', addr: '0x1a2b', _decoder: 'ieee802154', crcOk: true, raw: 'aabb' }); ok(/only BLE/.test(f.summary(1).whyNotCarry)); eq(f.key, '0x1a2b');
  f.start({ t: 0, type: 'OFDM 6M', addr: '—', channel: 44, crcOk: true }); eq(f.key, 'OFDM 6M · ch 44', 'a device without an address is its type and channel');
}
{ // a device heard rarely: the silence needed grows with its usual gap
  const f = new Follower({ carry: true }), see = world(f); f.start(adv(A, 0)); for (let t = 0; t <= 40; t += 10) see(adv(A, t));
  see(adv(B, 45)); see(adv(B, 55)); eq(f.summary(56).keys, [A], '15 s of silence is less than three gaps of 10 s'); ok(see(adv(B, 71)).carried, '31 s is more');
}
console.log(`follow_test: ${n} checks passed`);
