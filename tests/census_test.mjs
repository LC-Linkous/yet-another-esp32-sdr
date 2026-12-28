// SPDX-License-Identifier: GPL-3.0-only
// The census: addresses, devices after joining, arrivals and departures, and undoing a join by hand.
import assert from 'node:assert/strict';
import { Census } from '../web/js/ui/census.js';

const DATA = '0201061aff4c000215aabbccddeeff00112233445566778899', OTHER = '0201060bff0600aabbccddeeff0011';
const adv = (addr, t, o = {}) => ({ t, type: 'ADV_IND', addr, txAdd: 1, crcOk: true, channel: 37, rssiDbfs: -40, _decoder: 'ble-adv', fields: {}, raw: '4025' + addr.replace(/:/g, '') + (o.data ?? DATA), ...o });
const A = 'c0:00:00:00:00:0a', B = 'c0:00:00:00:00:0b', C = 'c0:00:00:00:00:0c', X = 'd1:11:11:11:11:11', Y = 'd2:22:22:22:22:22';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const kinds = ev => ev.map(e => e.kind);

// ---- by address only (the default) ----
{
  const c = new Census({ windowS: 30 });
  eq(kinds(c.note(adv(A, 0))), ['arrived']); eq(c.note(adv(A, 1)), [], 'already here'); eq(kinds(c.note(adv(X, 2, { data: OTHER }))), ['arrived']);
  eq(c.summary(), { addresses: 2, devices: 2, here: 2, joins: 0, arrived: 2, left: 0, waiting: 0 });
  eq(c.tick(20), [], 'within the window'); const left = c.tick(40);
  eq(left.map(e => [e.kind, e.key, e.after_s]), [['left', A, 39], ['left', X, 38]]); eq(c.summary().here, 0); eq(c.tick(50), [], 'said once');
  eq(kinds(c.note(adv(A, 60))), ['returned'], 'the same address again is a return, not a new device'); eq(c.summary().devices, 2);
  // a changed address is a new device when joining is off
  for (let t = 61; t < 70; t++) c.note(adv(A, t)); for (let t = 80; t < 95; t++) c.note(adv(B, t));
  eq([c.summary().addresses, c.summary().devices, c.summary().joins], [3, 3, 0]);
  eq(c.list()[0].keys, [B], 'those here come first, most recently heard first'); ok(c.list().at(-1).keys[0] === X && !c.list().at(-1).here);
  // a device without an address is its type and channel
  c.note({ t: 100, type: 'OFDM 6M', addr: '—', channel: 44, crcOk: true, decoder: 'wifi-ofdm' }); ok(c.byKey.has('OFDM 6M · ch 44'));
}

// ---- joining changed addresses ----
const settle = (c, addr, from, to) => { for (let t = from; t <= to; t++) c.note(adv(addr, t)); };
{
  const c = new Census({ join: true, windowS: 60 }); settle(c, A, 0, 10);
  eq(c.note(adv(B, 11)), [], 'first sight: waiting, and not counted as a device of its own'); eq([c.summary().addresses, c.summary().devices, c.summary().waiting], [1, 1, 1]);
  c.note(adv(B, 12)); const ev = c.note(adv(B, 13.5));
  eq(kinds(ev), ['joined']); eq([ev[0].from, ev[0].to], [A, B]); ok(/same advertising data \(25 bytes\), c0:00:00:00:00:0a silent for 3\.5 s/.test(ev[0].why), ev[0].why);
  eq(c.summary(), { addresses: 2, devices: 1, here: 1, joins: 1, arrived: 1, left: 0, waiting: 0 }, 'two addresses, one device, and no departure or arrival for the change');
  settle(c, B, 14, 20); c.note(adv(C, 21)); c.note(adv(C, 22)); ok(kinds(c.note(adv(C, 23.5))).includes('joined')); eq(c.list()[0].keys, [A, B, C]); eq(c.summary().devices, 1);

  // undo a join by hand: the address is its own device again, and that pair is not joined again
  const u = c.unjoin(C); eq([u.kind, u.key, u.from], ['unjoined', C, B]); eq([c.summary().devices, c.summary().joins, c.summary().addresses], [2, 1, 3]); eq(c.list().map(t => t.keys).sort(), [[A, B], [C]]);
  eq(c.unjoin(C), null, 'nothing left to undo'); eq(c.unjoin('never:seen'), null);
  ok(c.refused.has(Census.pair(A, C)) && c.refused.has(Census.pair(B, C)));
}
// what must not be joined (the same cases as Follow, across everything heard)
const never = (name, run) => { const c = new Census({ join: true }); settle(c, A, 0, 10); run(c); eq(c.summary().joins, 0, name); };
never('different advertising data', c => { for (let t = 11; t < 30; t++) c.note(adv(B, t, { data: OTHER })); });
never('a fixed address', c => { for (let t = 11; t < 30; t++) c.note(adv(B, t, { txAdd: 0 })); });
never('a failed checksum', c => { for (let t = 11; t < 30; t++) c.note(adv(B, t, { crcOk: false })); });
never('far weaker', c => { for (let t = 11; t < 30; t++) c.note(adv(B, t, { rssiDbfs: -70 })); });
never('the old address is still heard', c => { for (let t = 11; t < 30; t++) { c.note(adv(B, t)); c.note(adv(A, t + 0.5)); } });
never('two new addresses with the same data', c => { for (let t = 11; t < 30; t++) { c.note(adv(B, t)); c.note(adv(C, t + 0.3)); } });
never('two old devices it could be', c => { settle(c, X, 0, 10); for (let t = 11; t < 30; t++) c.note(adv(B, t)); });
never('heard once', c => { c.note(adv(B, 30)); });
{ // an address that waited and was never joined does not stay "waiting" for ever
  const c = new Census({ join: true, windowS: 30 }); settle(c, A, 0, 10); c.note(adv(B, 11, { rssiDbfs: -70 })); eq(c.summary().waiting, 1); c.tick(100); eq(c.summary().waiting, 0);
  eq(c.note(adv(B, 101, { rssiDbfs: -70 })).map(e => e.kind), ['arrived'], 'and its next packet makes it a device of its own'); eq(c.summary().devices, 2); }
{ // the old address came back once: that pair is refused, and the newcomer is counted as its own device from then on
  const c = new Census({ join: true }); settle(c, A, 0, 10); c.note(adv(B, 11)); c.note(adv(A, 11.5)); for (let t = 12; t < 30; t++) c.note(adv(B, t));
  eq([c.summary().joins, c.summary().devices, c.summary().addresses], [0, 2, 2]); }
{ // events are kept in order and bounded
  const c = new Census({ windowS: 1 }); for (let i = 0; i < 700; i++) { c.note(adv(X, i * 3, { data: OTHER })); c.tick(i * 3 + 2); } ok(c.events.length <= 500 && c.events.at(-1).kind === 'left'); eq(c.summary().devices, 1); eq(c.list()[0].visits, 700); }
{ const c = new Census({ join: true }); settle(c, A, 0, 5); c.clear(); eq(c.summary(), { addresses: 0, devices: 0, here: 0, joins: 0, arrived: 0, left: 0, waiting: 0 }); }
console.log(`census_test: ${n} checks passed`);
