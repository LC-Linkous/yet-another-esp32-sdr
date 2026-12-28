// SPDX-License-Identifier: GPL-3.0-only
// The Firmware page's one connection: a tab that takes the port makes the others let go.
//   node tests/portdesk_test.mjs
import assert from 'node:assert/strict';
import { registerHolder, takePort, deskState } from '../web/js/ui/portdesk.js';
import { verdictLine } from '../web/js/ui/hwcheckpanel.js';

const made = name => { const h = { tab: name, on: false, released: 0, chip: null, holding() { return this.on; }, board() { return this.chip; }, async release(why) { this.on = false; this.released++; this.why = why; } }; return registerHolder(h); };
const a = made('Check a board'), b = made('Check hardware'), c = made('Sniffer');

assert.deepEqual(deskState(), { connected: false, tab: null, board: null }, 'nothing held at the start');
b.on = true; b.chip = 'ESP32-S3';
assert.deepEqual(deskState(), { connected: true, tab: 'Check hardware', board: 'ESP32-S3' });

// the reported case: Check hardware is connected, then Check a board wants the board
assert.deepEqual(await takePort(a), ['Check hardware'], 'the other tab is told to let go');
assert.equal(b.on, false); assert.equal(b.released, 1); assert.equal(b.why, ': the "Check a board" tab took the board.'); assert.equal(a.released, 0, 'the taker is left alone');
a.on = true;
assert.deepEqual(deskState(), { connected: true, tab: 'Check a board', board: null }, 'a board not yet identified has no name');

// taking again while already holding releases nobody; the flasher (no holder of its own) releases everyone
assert.deepEqual(await takePort(a), []); assert.equal(a.on, true);
c.on = true; assert.deepEqual(await takePort(), ['Check a board', 'Sniffer']); assert.equal(c.why, ': a flash needs the port.'); assert.equal(deskState().connected, false);

// a tab whose release throws does not stop the others
const bad = registerHolder({ tab: 'broken', holding: () => true, board: () => null, release: async () => { throw new Error('gone'); } });
b.on = true; assert.deepEqual(await takePort(a), ['Check hardware']); assert.equal(b.on, false);
holdersCleanup(bad);
function holdersCleanup(h) { h.holding = () => false; }

// ---- the antenna verdict as bullets ----
const luck = c => `luck ${Math.round(c * 100)} in 100`, band = { name: 'Wi-Fi, 2.4 GHz', first: 2400 };
assert.deepEqual(verdictLine(band, { kind: 'quiet' }, luck), { kind: 'quiet', name: 'Wi-Fi, 2.4 GHz', result: 'no signal here to test with', detail: [] });
const likely = verdictLine(band, { kind: 'likely', riseDb: 7.2, cell: 7, readings: [4, 3], signals: 6, chance: 0.171, need: 5 }, luck);
assert.equal(likely.result, 'follows so far');
assert.deepEqual(likely.detail, ['7.2 dB at 2407 MHz', '4 of 5 readings in place, 3 of 5 after the change', '6 signals in the band: luck 17 in 100']);
const unsteady = verdictLine(band, { kind: 'unsteady', riseDb: 12.7, cell: 36, readings: [6, 4], signals: 3, chance: 0.014, need: 4 }, luck);
assert.deepEqual(unsteady.detail, ['12.7 dB at 2436 MHz', '6 readings in place, 4 after the change'], 'no luck figure for a rise that is not there every time');
assert.equal(verdictLine(band, { kind: 'follows', riseDb: 13.3, cell: 14, readings: [4, 3], signals: 1, chance: 0.029, need: 3 }, luck).detail.length, 3);
console.log('portdesk: ok');
