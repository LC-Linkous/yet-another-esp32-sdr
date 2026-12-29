// SPDX-License-Identifier: GPL-3.0-only
// Measurements with a transmitting board: finding the tone, gain steps, passband, sweeps, and the share of source packets caught.
//   node tests/bench_test.mjs
import assert from 'node:assert/strict';
import { identify, toneGrid, tonePeak, settle, gainTable, passband, sweepAgainst, sweepNote, sweepFrequencies, passbandOffsets, gainSteps, catchTable, MIN_SNR_DB } from '../web/js/ui/bench.js';

assert.deepEqual(identify('XWTONE 2 esp32c6'), { kind: 'tone', version: 2, chip: 'esp32c6', id: null }); assert.deepEqual(identify('XWSRC 1 esp32c5 7'), { kind: 'source', version: 1, chip: 'esp32c5', id: 7 });
assert.equal(identify('S3SDR 6 burst 16380'), null); assert.equal(identify(''), null); assert.equal(identify(undefined), null);
assert.deepEqual([2401, 2440.9, 2441.2, 2500, 2403].map(toneGrid), [2402, 2440, 2442, 2480, 2404]);
assert.deepEqual(sweepFrequencies().length, 40); assert.equal(sweepFrequencies()[0], 2402); assert.equal(sweepFrequencies().at(-1), 2480); assert.deepEqual(sweepFrequencies(2440, 2444), [2440, 2442, 2444]);
{ const o = passbandOffsets(16e6); assert.ok(o[0] === -7.2 && o.at(-1) === 7.2 && o.every(x => Math.abs(x) >= 0.4) && o.length >= 16); }
assert.deepEqual(gainSteps(0, 60, 1), [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60]); assert.deepEqual(gainSteps(0, 10, 1), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); assert.deepEqual(gainSteps(0, 62, 4).at(-1), 62);

// ---- finding the tone ----
let seed = 77; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
// a capture's spectrum: noise at floorDb per bin, a tone at toneMHz spread over a Hann window's three bins, the receiver's centre spike
function spectrum(centre, rate, toneMHz, toneDb, { n = 1024, floorDb = -95 } = {}) {
  const bins = new Float32Array(n), per = rate / 1e6 / n, pos = (toneMHz - (centre - rate / 2e6)) / per;
  for (let k = 0; k < n; k++) { let p = 10 ** (floorDb / 10) * (0.6 + 0.8 * rnd()); if (toneDb != null) { const d = Math.abs(k - pos); if (d < 2) p += 10 ** (toneDb / 10) * Math.cos(Math.PI * d / 4) ** 4 / 1.5; } if (k === n >> 1) p += 1e-3; bins[k] = 10 * Math.log10(p); }
  return bins;
}
let pk = tonePeak(spectrum(2441, 16e6, 2440.012, -40), 2441, 16e6, 2440);
assert.equal(pk.found, true); assert.ok(Math.abs(pk.levelDb + 40) < 1.5, `level ${pk.levelDb}`); assert.ok(Math.abs(pk.offsetKHz - 12) < 5, `offset ${pk.offsetKHz} kHz, a bin is 15.6`); assert.ok(Math.abs(pk.floorDb + 95) < 1.5); assert.ok(pk.snrDb > 50);
// the receiver's own centre spike is never taken for the tone, even when the tone is expected right beside it
pk = tonePeak(spectrum(2440, 16e6, null, null), 2440, 16e6, 2440); assert.equal(pk.found, false, 'only the spike is there'); assert.ok(pk.snrDb == null || pk.snrDb < MIN_SNR_DB);
// no tone: not found, and the floor is still reported
pk = tonePeak(spectrum(2441, 16e6, null, null), 2441, 16e6, 2440); assert.equal(pk.found, false); assert.ok(Math.abs(pk.floorDb + 95) < 1.5);
// a strong signal elsewhere in the span is not mistaken for it
pk = tonePeak(spectrum(2441, 16e6, 2445, -30), 2441, 16e6, 2440); assert.equal(pk.found, false);
// several looks: the middle, and found only if most found it
const looks = [-40.2, -39.8, -40.1, -47].map(l => tonePeak(spectrum(2441, 16e6, 2440, l), 2441, 16e6, 2440));
let s = settle(looks); assert.equal(s.found, true); assert.ok(Math.abs(s.levelDb + 40) < 1.5); assert.ok(s.spreadDb > 5, 'the odd one out shows in the spread');
s = settle([looks[0], tonePeak(spectrum(2441, 16e6, null, null), 2441, 16e6, 2440), tonePeak(spectrum(2441, 16e6, null, null), 2441, 16e6, 2440)]); assert.equal(s.found, false); assert.equal(s.looks, 3);

// ---- gain steps: a receiver whose index is 0.5 dB, lost in the floor at the bottom and compressing at the top ----
const law = g => Math.min(-12, -70 + 0.5 * g * 2), pts = gainSteps(0, 60, 1).map(g => { const level = law(g), floor = -95 + g * 0.1; return { x: g, found: level - floor > MIN_SNR_DB + 6 || g > 8, levelDb: level + (rnd() - 0.5) * 0.3, floorDb: floor, snrDb: level - floor }; });
pts[0].found = false; pts[1].found = false;
let gt = gainTable(pts); assert.ok(Math.abs(gt.dbPerStep - 1) < 0.1, `1 dB per index: ${gt.dbPerStep}`); assert.equal(gt.from, 8); assert.equal(gt.to, 56, 'the level stops following at 58 dB of the way'); assert.ok(Math.abs(gt.rangeDb - 48) < 1.5);
assert.deepEqual(gt.rows.slice(0, 2).map(r => r.state), ['weak', 'weak']); assert.equal(gt.rows.at(-1).state, 'flat'); assert.match(gt.note, /^One gain index is [01]\.\d+ dB, from index 8 to 56 .* From index 60 the level stops following.* Below index 8 the readings are not usable: the tone is too close to the floor there\.$/);
assert.match(gainTable(pts.map(p => ({ ...p, found: false }))).note, /not found at any gain/); assert.match(gainTable(pts.map(p => ({ ...p, levelDb: -40 }))).note, /did not rise with the gain/);
// a receiver with no bad ends gets a plain sentence
// a tone climbing out of the floor at the bottom: those steps are too large, and are left out of the figure
{ const g2 = gainTable([0, 4, 8, 12, 16, 20, 24, 28].map((g, i) => ({ x: g, found: true, levelDb: -70 + g + (i < 2 ? -12 + 6 * i : 0), floorDb: -95, snrDb: 20 }))); assert.equal(g2.dbPerStep, 1); assert.equal(g2.from, 12); assert.equal(g2.to, 28); assert.equal(g2.rangeDb, 16); assert.deepEqual(g2.rows.slice(1, 3).map(r => r.state), ['steep', 'steep']); }
gt = gainTable([0, 10, 20, 30].map(g => ({ x: g, found: true, levelDb: -60 + 0.75 * g, floorDb: -95, snrDb: 30 }))); assert.equal(gt.dbPerStep, 0.75); assert.equal(gt.note, 'One gain index is 0.75 dB, from index 0 to 30 (22.5 dB in all).');

// ---- passband: flat in the middle, 3 dB down at ±6.5 MHz of a 16 MHz span, a 1 dB tilt ----
const shape = x => -3 * (Math.abs(x) / 6.5) ** 6 + x / 16, pb = passband(passbandOffsets(16e6).map(x => ({ x, found: true, levelDb: -40 + shape(x) + (rnd() - 0.5) * 0.1 })), 16e6);
assert.ok(Math.abs(pb.width3Db - 13) < 0.7, `3 dB width ${pb.width3Db}`); assert.ok(pb.lowEdge < -6 && pb.highEdge > 6); assert.ok(pb.rippleDb < 1); assert.ok(Math.abs(pb.tiltDb - 0.5) < 0.4, `tilt ${pb.tiltDb}`); assert.match(pb.note, /^The response is 3 dB down at -6\.\d and \+6\.\d MHz: 1[23]\.\d+ MHz wide, of a 16 MHz span\. Over the middle half it varies by 0\.\d+ dB\.$/);
assert.equal(pb.rows.length, passbandOffsets(16e6).length); assert.ok(Math.abs(pb.rows.find(r => Math.abs(r.offsetMHz) < 1).relDb) < 0.3, 'referred to the middle');
assert.match(passband(passbandOffsets(16e6).map(x => ({ x, found: true, levelDb: -40 })), 16e6).note, /did not fall 3 dB/); assert.match(passband([{ x: 1, found: true, levelDb: -40 }], 16e6).note, /too few offsets/);

// ---- sweeps: an antenna pair with a dip, against a cable-through reference ----
const ref = sweepFrequencies().map(f => ({ x: f, found: true, levelDb: -30 - (f - 2402) * 0.02 })), dut = ref.map(p => ({ ...p, levelDb: p.levelDb - 20 - (Math.abs(p.x - 2450) < 5 ? 8 : 0), found: p.x !== 2460 }));
const dl = sweepAgainst(dut, ref); assert.equal(dl.length, 39); assert.equal(dl.find(p => p.x === 2440).deltaDb, -20); assert.equal(dl.find(p => p.x === 2450).deltaDb, -28);
assert.match(sweepNote(dut, dl), /Not found at 1 of 40 frequencies\. Against the reference: -20\.0 dB in the middle, from -28\.0 to -20\.0 dB\.$/); assert.match(sweepNote(ref), /^Level from -31\.6 dBFS \(at 2480 MHz\) to -30\.0 dBFS \(at 2402 MHz\), 1\.6 dB across the band\.$/); assert.match(sweepNote(ref.map(p => ({ ...p, found: false }))), /not found at any/);

// ---- signal source packets, per board ----
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const blePacket = (id, seq) => hex([0x42, 0x25, 1, 2, 3, 4, 5, 6, 0x0f, 0xff, 0xff, 0xff, 0x58, 0x57, 1, 1, id & 255, id >> 8, seq & 255, (seq >> 8) & 255, (seq >> 16) & 255, seq >>> 24, 0, 37]);
const packets = [];
for (let q = 100; q < 300; q++) { const heard = []; if (q % 4 === 0) heard.push({ board: 'A', rssiDbfs: -50 + (q % 3) }); if (q % 10 === 0) heard.push({ board: 'B', rssiDbfs: -62 + (q % 3) }); if (heard.length) packets.push({ raw: blePacket(7, q), decoder: 'ble-adv', board: heard[0].board, rssiDbfs: heard[0].rssiDbfs, heard }); }
packets.push({ raw: blePacket(9, 5), decoder: 'ble-adv', board: 'B', rssiDbfs: -70 }, { raw: 'd6be898e4025aabbccddeeff', decoder: 'ble-adv', board: 'A', rssiDbfs: -40 });   // another source, and somebody's phone
const ct = catchTable(packets); assert.deepEqual(ct.map(r => `${r.source}/${r.kind}/${r.board}`), ['7/ble/A', '7/ble/B', '9/ble/B']);
assert.equal(ct[0].seen, 50); assert.equal(ct[0].sent, 197); assert.ok(Math.abs(ct[0].share - 0.254) < 0.01); assert.equal(ct[1].seen, 20); assert.ok(Math.abs(ct[1].share - 0.1) < 0.01);
assert.equal(ct[0].againstBest, 0); assert.equal(ct[1].againstBest, -12, 'B hears source 7 twelve dB under A'); assert.equal(ct[2].seen, 1); assert.equal(ct[2].againstBest, 0);
assert.deepEqual(catchTable([{ raw: 'd6be898e4025aabbccddeeff', decoder: 'ble-adv', board: 'A' }]), []); assert.deepEqual(catchTable([]), []);
// the command is the one the Firmware page sends
{ const { toneCommand } = await import('../web/js/ui/bench.js'), panel = await import('../web/js/ui/tonepanel.js'); for (const [f, a] of [[2440, 20], [2402, 0], [2480, 12.25]]) assert.equal(toneCommand(f, a), panel.toneCommand(f, a)); assert.equal(toneCommand(2440, 20), 'TONE MHZ 2440 80'); }
console.log('bench: ok');
