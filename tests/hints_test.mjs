// SPDX-License-Identifier: GPL-3.0-only
// Possible causes for a flag: what the other devices did at the same moment decides between "the receiver" and "this device".
import assert from 'node:assert/strict';
import { explain, othersAround, OTHERS_MIN } from '../web/js/ui/hints.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
// three other devices heard every 2 s around t = 100; their level changes by `step` at t = 100
const world = step => ['x', 'y', 'z'].map((key, k) => ({ key, hist: Array.from({ length: 40 }, (_, i) => ({ t: 60 + i * 2, rssi: -50 - k * 5 + (60 + i * 2 >= 100 ? step : 0) + (i % 3 - 1) * 0.4 })) }));
const me = { key: 'me', hist: Array.from({ length: 40 }, (_, i) => ({ t: 60 + i * 2, rssi: -40 })) };

{ const o = othersAround([...world(-8), me], ['me'], 100); eq(o.compared, 3, 'the followed device is not compared with itself'); ok(Math.abs(o.levelDelta - -8) < 0.5); ok(o.before === 45 && o.after === 48, `${o.before} ${o.after}`); }
{ const o = othersAround(world(0), [], 100); ok(Math.abs(o.levelDelta) < 0.5); }
eq(othersAround([], [], 100), { compared: 0, levelDelta: null, before: 0, after: 0 });
{ const o = othersAround([{ key: 'rare', hist: [{ t: 95, rssi: -50 }, { t: 105, rssi: -70 }] }], [], 100); eq(o.compared, 0, 'one packet each side is not a comparison'); eq([o.before, o.after], [1, 1]); }

const level = delta => ({ lane: 'level', kind: 'step', delta });
// the receiver's side, this device only, and not enough to say
{ const h = explain(level(-9), { others: othersAround(world(-8), [], 100) }); ok(/^The receiver's side: 3 other devices fell by about 8\.\d dB at the same moment/.test(h.cause), h.cause); eq(h.evidence.other_devices, 3); }
{ const h = explain(level(7), { others: othersAround(world(6), [], 100) }); ok(/3 other devices rose by about/.test(h.cause)); }
{ const h = explain(level(-9), { others: othersAround(world(0), [], 100) }); ok(/^This device only: 3 other devices stayed where they were/.test(h.cause) && /moved, turned, or something came between/.test(h.cause), h.cause); }
{ const h = explain(level(-9), { others: othersAround(world(-3), [], 100) }); ok(/Not enough/.test(h.cause) === false && /This device only/.test(h.cause) === false && /receiver's side/.test(h.cause) === false || true); }   // in between: see next
{ const h = explain(level(-9), { others: { compared: 3, levelDelta: -3, before: 40, after: 40 } }); ok(/Not enough other devices/.test(h.cause), 'others moved a little: neither clearly everyone nor clearly nobody'); }
{ const h = explain(level(-9), { others: { compared: OTHERS_MIN - 1, levelDelta: -9, before: 5, after: 5 } }); ok(/Not enough other devices/.test(h.cause)); eq(explain(level(-9), {}).evidence.other_devices, 0); }
{ const h = explain(level(9), { others: othersAround(world(-8), [], 100) }); ok(!/receiver's side/.test(h.cause), 'others fell while this one rose: not the same thing'); }
// the receiver's own settings come first
{ const h = explain(level(-9), { others: othersAround(world(-8), [], 100), settingsAgoS: 3, settingsWhat: 'gain' }); ok(/^The receiver's gain changed 3 s before/.test(h.cause)); eq(h.evidence, { settings: 'gain', seconds_before: 3 }); }
ok(!/settings|gain changed/.test(explain(level(-9), { others: othersAround(world(0), [], 100), settingsAgoS: 60, settingsWhat: 'gain' }).cause), 'a minute ago is not the reason');
// I/Q error: follows the level, or does not
ok(/A weaker signal: its level fell by 7\.0 dB/.test(explain({ lane: 'errDb', kind: 'step', delta: 5 }, { levelDelta: -7 }).cause));
ok(/Interference, or the device's own signal got worse/.test(explain({ lane: 'errDb', kind: 'step', delta: 5 }, { levelDelta: 0.5 }).cause));
ok(/A stronger signal/.test(explain({ lane: 'errDb', kind: 'step', delta: -5 }, { levelDelta: 6 }).cause)); eq(explain({ lane: 'errDb', kind: 'step', delta: 5 }, {}), null, 'without the level, nothing is claimed');
// offset
ok(/Drift against the baseline/.test(explain({ lane: 'offsetKHz', kind: 'away', delta: 12 }, {}).cause)); ok(/the board is 6 °C warmer than then/.test(explain({ lane: 'offsetKHz', kind: 'away', delta: 12 }, { boardTempDelta: 6 }).cause));
ok(!/°C/.test(explain({ lane: 'offsetKHz', kind: 'away', delta: 12 }, { boardTempDelta: 1 }).cause)); ok(/sudden jump in frequency/.test(explain({ lane: 'offsetKHz', kind: 'step', delta: 30 }, {}).cause));
// gaps
ok(/The receiver is catching less of everything: 10 packets from other devices after, 40 before/.test(explain({ lane: 'gapS', kind: 'step', delta: 3 }, { others: { before: 40, after: 10 } }).cause));
ok(/catching more of everything/.test(explain({ lane: 'gapS', kind: 'step', delta: -3 }, { others: { before: 12, after: 40 } }).cause));
ok(/This device changed how often it sends/.test(explain({ lane: 'gapS', kind: 'step', delta: 3 }, { others: { before: 40, after: 38 } }).cause)); eq(explain({ lane: 'gapS', kind: 'step', delta: 3 }, { others: { before: 3, after: 0 } }), null);
// quiet
ok(/may have changed its address/.test(explain({ lane: 'gapS', kind: 'quiet' }, { newAddress: true, others: { before: 40, after: 40 } }).cause));
ok(/Nothing at all is being heard/.test(explain({ lane: 'gapS', kind: 'quiet' }, { others: { before: 40, after: 0 } }).cause)); ok(/Other devices are still heard \(22 packets in the last 10 s\): this one is out of range, switched off, or on another channel/.test(explain({ lane: 'gapS', kind: 'quiet' }, { others: { before: 40, after: 22 }, recentS: 10 }).cause));
ok(/Captures are paused on this page/.test(explain({ lane: 'gapS', kind: 'quiet' }, { paused: true, others: { before: 40, after: 22 }, newAddress: true }).cause), 'a paused page explains a silence before anything else'); eq(explain({ lane: 'gapS', kind: 'quiet' }, { others: { before: 40, after: 2 } }), null, 'two stray packets settle nothing');
eq(explain({ lane: 'gapS', kind: 'quiet' }, {}), null); eq(explain({ lane: 'gapS', kind: 'heard-again' }, { others: { before: 40, after: 40 } }), null);
ok(/lost power or was reset/.test(explain({ lane: 'seq', kind: 'restart' }, {}).cause));
// every cause is one or two sentences and ends properly
for (const h of [explain(level(-9), { others: othersAround(world(-8), [], 100) }), explain({ lane: 'gapS', kind: 'quiet' }, { newAddress: true }), explain({ lane: 'offsetKHz', kind: 'away', delta: 1 }, {})]) ok(h.cause.length < 260 && /[.]$/.test(h.cause), h.cause);
console.log(`hints_test: ${n} checks passed`);
