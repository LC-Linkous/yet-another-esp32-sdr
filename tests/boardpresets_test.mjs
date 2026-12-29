// SPDX-License-Identifier: GPL-3.0-only
// Presets for several boards, and the Boards view's shared axis.
//   node tests/boardpresets_test.mjs
import assert from 'node:assert/strict';
import { PRESETS, plan } from '../web/js/ui/boardpresets.js';
import { stretches, layout, columns, levelRange, JOIN_MHZ } from '../web/js/plot/boardsaxis.js';

const R3 = [80e6, 40e6, 16e6, 8e6, 4e6], R5 = [40e6, 20e6, 10e6, 5e6, 4e6];
const bd = (id, family, o = {}) => ({ id, family, rates: family === 'C5' ? R5 : R3, frequency: 2440, rate: family === 'C5' ? 20e6 : 16e6, fixed: false, ...o });
const opts = { rateFor: (decoder, rates) => decoder === 'ble-adv' ? Math.min(...rates.filter(r => r % 4e6 === 0)) : decoder === 'wifi-ofdm' ? Math.min(...rates.filter(r => r % 20e6 === 0)) : 16e6, offsetFor: d => d === 'wifi-ofdm' ? 0 : 2 };
const at = (p, id) => p.boards.find(b => b.id === id);

assert.deepEqual(PRESETS.map(p => p.id), ['ble3', 'wifi3', 'same', 'row', 'split']); assert.ok(PRESETS.every(p => p.label && p.help));
// fewer than two real boards: nothing to set up
assert.equal(plan('ble3', [bd('A', 'S3')], 'A', opts).ok, false); assert.equal(plan('ble3', [bd('A', 'S3'), bd('B', 'S3', { fixed: true })], 'A', opts).ok, false);
assert.equal(plan('nope', [bd('A', 'S3'), bd('B', 'C3')], 'A', opts).ok, false);

// BLE: 37, 38, 39 with the decoder's offset and its preferred rate; a fourth board starts again at 37
let p = plan('ble3', [bd('A', 'S3'), bd('B', 'C5'), bd('C', 'C6'), bd('D', 'C3')], 'B', opts);
assert.equal(p.ok, true); assert.equal(p.decoder, 'ble-adv');
assert.deepEqual(p.boards, [{ id: 'A', frequency: 2404, rate: 4e6 }, { id: 'B', frequency: 2428, rate: 4e6 }, { id: 'C', frequency: 2482, rate: 4e6 }, { id: 'D', frequency: 2404, rate: 4e6 }]); assert.deepEqual(p.notes, []);
p = plan('ble3', [bd('A', 'S3'), bd('B', 'C5')], 'A', opts); assert.deepEqual(p.boards.map(b => b.frequency), [2404, 2428]); assert.match(p.notes[0], /2 boards cover 2 of the 3 channels/);
// Wi-Fi 1/6/11
p = plan('wifi3', [bd('A', 'S3'), bd('B', 'C5'), bd('C', 'C6')], 'A', opts); assert.equal(p.decoder, 'wifi-dsss'); assert.deepEqual(p.boards.map(b => [b.frequency, b.rate]), [[2414, 16e6], [2439, 16e6], [2464, 16e6]]);
// a simulated board is passed over
p = plan('wifi3', [bd('A', 'S3'), bd('B', 'S3', { fixed: true }), bd('C', 'C6')], 'A', opts); assert.deepEqual(p.boards.map(b => b.id), ['A', 'C']); assert.deepEqual(p.boards.map(b => b.frequency), [2414, 2439]);

// all on the selected board's frequency; a board without that rate keeps its own, and says so
p = plan('same', [bd('A', 'S3', { frequency: 2462, rate: 16e6 }), bd('B', 'C5'), bd('C', 'C3')], 'A', opts);
assert.equal(p.decoder, null); assert.deepEqual(p.boards, [{ id: 'A', frequency: 2462, rate: 16e6 }, { id: 'B', frequency: 2462, rate: 20e6 }, { id: 'C', frequency: 2462, rate: 16e6 }]); assert.match(p.notes[0], /^B keeps 20 MS\/s/);
// ...but never where the chip has not been seen to receive: a C5 at 5 GHz selected, an S3 cannot follow
p = plan('same', [bd('A', 'S3'), bd('B', 'C5', { frequency: 5180 }), bd('C', 'C5')], 'B', opts);
assert.deepEqual(p.boards.map(b => [b.id, b.frequency]), [['B', 5180], ['C', 5180]]); assert.match(p.notes[0], /^A stays at 2440 MHz: its chip has not been seen to receive 5180 MHz/);

// side by side: spans touch with a fifth overlapping, upward from the selected board, each at its own rate
p = plan('row', [bd('A', 'S3', { frequency: 2410, rate: 16e6 }), bd('B', 'C5', { rate: 20e6 }), bd('C', 'C6', { rate: 16e6 })], 'A', opts);
assert.deepEqual(p.boards.map(b => b.frequency), [2410, 2424, 2438]);          // 2410 + 6.4 + 8 = 2424.4 -> 2424; 2424 + 8 + 6.4 = 2438.4
for (let i = 1; i < 3; i++) { const a = p.boards[i - 1], b = p.boards[i]; assert.ok(a.frequency + a.rate / 2e6 >= b.frequency - b.rate / 2e6, 'no gap between neighbours'); }
// the selected board need not be the first letter: it is still where the row starts
p = plan('row', [bd('A', 'S3'), bd('B', 'S3', { frequency: 2402, rate: 8e6 })], 'B', opts); assert.deepEqual(p.boards, [{ id: 'A', frequency: 2412, rate: 16e6 }, { id: 'B', frequency: 2402, rate: 8e6 }]);
// a row that runs off a chip's range stops there for that board
p = plan('row', [bd('A', 'C5', { frequency: 2640, rate: 20e6 }), bd('B', 'C5', { rate: 20e6 }), bd('C', 'C6', { rate: 16e6 })], 'A', opts);
assert.deepEqual(p.boards.map(b => b.id), ['A', 'C']); assert.match(p.notes[0], /^B stays at 2440 MHz/); assert.equal(at(p, 'C').frequency, 2654);

// 2.4 and 5 GHz by chip
p = plan('split', [bd('A', 'S3'), bd('B', 'C5'), bd('C', 'C5'), bd('D', 'C6'), bd('E', 'C3')], 'A', opts);
assert.deepEqual(p.boards.map(b => [b.id, b.frequency, b.rate]), [['A', 2412, 16e6], ['B', 5180, 20e6], ['C', 5200, 20e6], ['D', 2437, 16e6], ['E', 2462, 16e6]]); assert.equal(p.decoder, null);
p = plan('split', [bd('A', 'S3'), bd('B', 'C6')], 'A', opts); assert.equal(p.ok, false); assert.match(p.why, /ESP32-C5/);
p = plan('split', [bd('A', 'C5'), bd('B', 'C5')], 'A', opts); assert.equal(p.ok, true); assert.match(p.notes[0], /none is left on 2\.4 GHz/);
// an unknown chip is not refused anything (no claim either way)
p = plan('same', [bd('A', 'C5', { frequency: 5180 }), bd('B', 'X9')], 'A', opts); assert.deepEqual(p.boards.map(b => b.frequency), [5180, 5180]);

// ---- the shared axis ----
const span = (id, f, rate) => ({ id, lo: f - rate / 2e6, hi: f + rate / 2e6 });
let st = stretches([span('B', 2437, 16e6), span('A', 2412, 16e6), span('C', 2462, 16e6)]);          // 9 MHz apart: one stretch, gaps kept
assert.deepEqual(st, [{ lo: 2404, hi: 2470, ids: ['A', 'B', 'C'] }]); assert.ok(JOIN_MHZ >= 9);
st = stretches([span('A', 2412, 16e6), span('B', 5180, 20e6), span('C', 2412, 16e6), span('D', 2480, 4e6)]);
assert.deepEqual(st.map(s => [s.lo, s.hi, s.ids.join('')]), [[2404, 2420, 'AC'], [2478, 2482, 'D'], [5170, 5190, 'B']]);
assert.deepEqual(stretches([{ id: 'A', lo: NaN, hi: 1 }, { id: 'B', lo: 5, hi: 5 }]), []);
const ax = layout(st, 50, 850, 20);                                       // 16 + 4 + 20 = 40 MHz over 800 - 40 px
assert.deepEqual(ax.parts.map(q => [Math.round(q.x0), Math.round(q.x1)]), [[50, 354], [374, 450], [470, 850]]);
assert.equal(ax.x(2404), 50); assert.equal(Math.round(ax.x(2412)), 202); assert.equal(Math.round(ax.x(5190)), 850); assert.equal(ax.x(3000), null);
assert.equal(Math.round(ax.mhz(202)), 2412); assert.equal(ax.mhz(360), null, 'in a break'); assert.equal(ax.mhz(10), null); assert.equal(Math.round(ax.mhz(660)), 5180);
for (const f of [2405.5, 2419, 2479, 5171.25, 5189]) assert.ok(Math.abs(ax.mhz(ax.x(f)) - f) < 1e-6, 'there and back');
assert.deepEqual(layout([], 0, 100).parts, []); assert.equal(layout([], 0, 100).x(5), null);
// drawing small keeps peaks
const bins = new Float32Array(1024).fill(-90); bins[517] = -20; const col = columns(bins, 100); assert.equal(col.length, 100); assert.equal(Math.max(...col), -20); assert.equal(col[Math.floor(517 / 10.24)], -20);
assert.equal(columns(new Float32Array([1, 5, 2]), 6).length, 6, 'more columns than bins is allowed');
assert.deepEqual(levelRange([bins]), { min: -100, max: -10 }); assert.deepEqual(levelRange([]), { min: -100, max: 0 }); assert.deepEqual(levelRange([new Float32Array(64).fill(-70)]), { min: -80, max: -50 }, 'a flat trace still gets room');
console.log('boardpresets: ok');
