// SPDX-License-Identifier: GPL-3.0-only
// The rack: the boards the page holds, their letters, and which one is selected.
//   node tests/rack_test.mjs
import assert from 'node:assert/strict';
import { Rack, Board, MAX_BOARDS } from '../web/js/device/rack.js';

const eq = assert.deepEqual, radio = (extra = {}) => ({ label: null, ...extra }), events = [];
const rack = new Rack({ onChange: (what, b) => events.push(what + ' ' + (b ? b.id : '-')) });
eq([rack.size, rack.selected, rack.full], [0, null, false]);

// letters: the lowest free one, kept for as long as the board is in the rack
const a = rack.add(radio(), 'board'), b = rack.add(radio(), 'sim'), c = rack.add(radio(), 'board');
eq([a.id, b.id, c.id], ['A', 'B', 'C']); eq(rack.selected, null, 'adding selects nothing by itself');
eq([a.kind, a.simulated, a.replay, b.simulated, b.replay], ['board', false, false, true, false]);
eq(new Board({ id: 'A', radio: radio(), kind: 'replay' }).replay, true); eq(new Board({ id: 'A', radio: radio(), kind: 'replay' }).simulated, true, 'a recording has no board behind it either');
assert.throws(() => new Board({ id: 'A', radio: radio(), kind: 'tone' }), /unknown kind/);
eq(rack.get('B'), b); eq(rack.get('Z'), null); eq(rack.of(c.radio), c); eq(rack.of({}), null);

// selecting: the board left keeps running with the settings handed over; the one taken follows the controls again
eq(rack.select(a), null); eq(a.settings, null);
eq(rack.select(b, { frequency: 2402e6 }), null); eq(a.settings, { frequency: 2402e6 }, 'A carries on where the controls stood'); eq(b.settings, null);
eq(rack.select(a, { frequency: 2480e6 }), { frequency: 2402e6 }, 'what A had been running with comes back, for the controls'); eq(b.settings, { frequency: 2480e6 }); eq(a.settings, null);
eq(rack.select(a, { frequency: 1 }), null, 'selecting the selected board changes nothing'); eq(a.settings, null);
assert.throws(() => rack.select(new Board({ id: 'Q', radio: radio() })), /not in the rack/);

// removing: a freed letter is used again; removing the selected board selects its neighbour
eq(rack.remove(b), null, 'a board that was not selected: nothing to choose'); eq(rack.boards.map(x => x.id), ['A', 'C']); eq(rack.selected, a);
const d = rack.add(radio(), 'board'); eq(d.id, 'B', 'the gap is filled');
c.settings = { frequency: 7 }; rack.select(d, { frequency: 5 });
eq(rack.boards.map(x => x.id), ['A', 'B', 'C'], 'kept in letter order, so the list does not shuffle');
eq(rack.remove(d), a, 'the selected board goes: the page is told which to select next, the one before it in the rack'); eq(rack.selected, null, 'and selects it itself');
eq(a.settings, { frequency: 5 }, 'what that board has been running with is still there, for the controls'); eq(c.settings, { frequency: 7 });
eq(rack.select(a), { frequency: 5 }); eq(a.settings, null);
eq(rack.remove(a), c, 'the first in the rack goes: the first one left'); eq(rack.select(c), { frequency: 7 }); eq(rack.remove(c), null, 'the last board: nothing left to select'); eq([rack.selected, rack.size], [null, 0]); eq(rack.remove(a), null, 'removing twice is harmless');
eq(events.slice(0, 5), ['add A', 'add B', 'add C', 'select A', 'select B']); assert.ok(events.includes('remove B'));

// the ceiling
const full = new Rack(); for (let i = 0; i < MAX_BOARDS; i++) full.add(radio(), 'sim');
eq(full.boards.map(x => x.id).join(''), 'ABCDEFGHIJ'); eq(full.full, true); assert.throws(() => full.add(radio(), 'sim'), /at most 10 boards/);

// how a board is named, and what it counts
const s3 = new Board({ id: 'B', radio: radio({ label: 'window' }), kind: 'board' }); s3.info = { device: 'ESP32-S3', label: null };
eq(s3.title, 'B · ESP32-S3 “window”'); eq(s3.role, 'receiver'); eq(new Board({ id: 'C', radio: radio() }).title, 'C');
s3.connected = true; eq(s3.live, true); eq(new Board({ id: 'D', radio: radio(), kind: 'sim' }).live, false);
for (let i = 0; i < 40; i++) s3.note({ t: 100 + i * 0.05, frequency: 2440e6, rate: 16e6, peakDb: -30 - i });
eq(s3.stats.captures, 40); assert.ok(Math.abs(s3.stats.perSecond - 20) < 0.01, 'twenty a second'); eq([s3.stats.frequency, s3.stats.peakDb], [2440e6, -69]);
s3.note({ t: 100 }); eq(s3.stats.captures, 41, 'a clock that steps back is counted and does not upset the rate'); assert.ok(Math.abs(s3.stats.perSecond - 20) < 0.01);
// each board measures and tallies its own waits for a signal
assert.notEqual(a.gateCal, c.gateCal); eq(a.gateCal, { key: null, ceilings: [], bests: [] });
console.log('rack: ok');
