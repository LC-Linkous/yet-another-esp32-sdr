// SPDX-License-Identifier: GPL-3.0-only
// Bluetooth Classic: the sync word made from an address's lower half, finding it in bits, and in made-up captures.
//   node tests/btclassic_test.mjs
import assert from 'node:assert/strict';
import { syncWord, syncWordSlow, findAccessCodes, decodeBtClassic, lapKind, BT_CHANNELS } from '../web/js/decode/btclassic.js';
import { decodeFrame, DECODERS } from '../web/js/decode/pipeline.js';
import { noise, addGfsk, noiseFor, rng } from './helpers/synth_rf.mjs';

// ---- the sync word ----
// Two published values: the Bluetooth specification's sample data gives, for LAP 000000 and for the general inquiry
// LAP 9E8B33, the sync words 7E7041E3 4000000D and 475C58CC 73345E72, written first bit leftmost. Here bit 0 is the first sent.
const firstLeft = hex => { let v = BigInt('0x' + hex), o = 0n; for (let k = 0n; k < 64n; k++) o = (o << 1n) | ((v >> k) & 1n); return o; };
assert.equal(syncWordSlow(0), firstLeft('7e7041e34000000d')); assert.equal(syncWordSlow(0x9e8b33), firstLeft('475c58cc73345e72'));
// the table gives what the long way gives, for LAPs of every shape
{ const u = rng(5).u; for (const lap of [0, 1, 0x800000, 0xffffff, 0x9e8b33, ...Array.from({ length: 200 }, () => Math.floor(u() * 0x1000000))]) { const [lo, hi] = syncWord(lap); assert.equal((BigInt(hi) << 32n) | BigInt(lo), syncWordSlow(lap), lap.toString(16)); } }
assert.equal(lapKind(0x9e8b33), 'general inquiry'); assert.equal(lapKind(0x9e8b00), 'inquiry'); assert.equal(lapKind(0x9e8b40), 'device'); assert.equal(BT_CHANNELS.length, 79); assert.equal(BT_CHANNELS[78].mhz, 2480);

// ---- in bits ----
const accessCode = (lap, tail = []) => { const [lo, hi] = syncWord(lap), b0 = lo & 1, s = []; for (let k = 0; k < 32; k++) s.push((lo >>> k) & 1); for (let k = 0; k < 32; k++) s.push((hi >>> k) & 1); return [...(b0 ? [1, 0, 1, 0] : [0, 1, 0, 1]), ...s, ...tail]; };
{ const bits = Uint8Array.from([1, 1, 0, 1, 0, 0, ...accessCode(0x5a11c3), 0, 1, 1]); assert.deepEqual(findAccessCodes(bits), [{ at: 10, lap: 0x5a11c3, errors: 0 }]);
  const one = bits.slice(); one[10 + 7] ^= 1; assert.deepEqual(findAccessCodes(one), [{ at: 10, lap: 0x5a11c3, errors: 1 }], 'one wrong parity bit is allowed');
  const two = one.slice(); two[10 + 20] ^= 1; assert.deepEqual(findAccessCodes(two), [], 'two are not');
  const lapBit = bits.slice(); lapBit[10 + 40] ^= 1; assert.deepEqual(findAccessCodes(lapBit), [], 'a wrong address bit makes it another address, whose parity does not fit');
  assert.deepEqual(findAccessCodes(two, 2), [{ at: 10, lap: 0x5a11c3, errors: 2 }]); assert.deepEqual(findAccessCodes(bits.subarray(0, 60)), []); }
// random bits are not access codes: 4 million positions
{ const u = rng(77).u, b = new Uint8Array(4e6); for (let k = 0; k < b.length; k++) b[k] = u() < 0.5 ? 1 : 0; assert.equal(findAccessCodes(b).length, 0); }

// ---- on the air ----
const capture = (list, centreMHz, { rate = 16e6, snrDb = 20, seed = 1 } = {}) => { const iq = noise(16380, noiseFor(snrDb, rate), seed); for (const { bits, mhz, at, dev = 160e3, cfo = 0 } of list) addGfsk(iq, rate, bits, { at, offsetHz: (mhz - centreMHz) * 1e6 + cfo, dev }); return { iq, rateHz: rate, centerHz: centreMHz * 1e6, t: 5 }; };
// an ID packet (the access code and nothing more) on 2437 MHz, the board tuned to 2440
let out = decodeBtClassic(capture([{ bits: accessCode(0x5a11c3), mhz: 2437, at: 3000, cfo: 20e3 }], 2440)); assert.equal(out.packets.length, 1, JSON.stringify(out));
let p = out.packets[0]; assert.equal(p.addr, 'bt-5A11C3'); assert.equal(p.mhz, 2437); assert.equal(p.channel, 35); assert.equal(p.type, 'ID'); assert.equal(p.crcOk, true); assert.equal(p.fields.syncErrors, 0); assert.ok(p.snrDb > 12, p.snrDb);
assert.ok(Math.abs(p.s0 / 4e6 - (3000 + 4 * 16) / 16e6) < 4e-6, `began at ${p.s0}`); assert.ok(Math.abs(p.meanKHz - 20) < 25, p.meanKHz); assert.doesNotMatch(p.fields.summary, /5A:11|5a11c3/i, 'the address is in one place only, where stand-ins can replace it');
// a packet that goes on after the access code (trailer, then 300 bits), an inquiry, and two links at once on different channels
{ const u = rng(8).u, more = [0, 1, 0, 1, ...Array.from({ length: 300 }, () => (u() < 0.5 ? 1 : 0))];
  out = decodeBtClassic(capture([{ bits: accessCode(0x00f1e2, more), mhz: 2445, at: 2000 }, { bits: accessCode(0x9e8b33), mhz: 2434, at: 9000 }], 2440, { seed: 3 }));
  assert.deepEqual(out.packets.map(x => [x.addr, x.type, x.mhz]).sort(), [['bt-00F1E2', 'Packet', 2445], ['bt-9E8B33', 'Inquiry', 2434]]); const data = out.packets.find(x => x.type === 'Packet'); assert.ok(data.fields.airUs > 300 && data.fields.airUs < 420, data.fields.airUs); assert.match(out.packets.find(x => x.type === 'Inquiry').fields.summary, /looking for others/); }
// every LAP shape reads at a good level, long runs of one value included; and most still do at 15 dB
for (const [snr, least] of [[25, 40], [15, 34]]) { let ok = 0; const u = rng(31).u; for (let s = 0; s < 40; s++) { const lap = s < 4 ? [0, 0xffffff, 0x000001, 0x800000][s] : Math.floor(u() * 0x1000000), mhz = 2434 + (s % 13); const r = decodeBtClassic(capture([{ bits: accessCode(lap), mhz, at: 1000 + 331 * s, cfo: (s % 5 - 2) * 15e3 }], 2440, { snrDb: snr, seed: 50 + s })); if (r.packets.length === 1 && r.packets[0].addr === 'bt-' + lap.toString(16).toUpperCase().padStart(6, '0') && r.packets[0].mhz === mhz) ok++; else assert.equal(r.packets.length, 0, 'never a wrong address'); } assert.ok(ok >= least, `${ok} of 40 at ${snr} dB`); }
// at 20 MS/s (an ESP32-C5), and through the page's decoder list
assert.ok(DECODERS['bt-classic']); out = decodeFrame(capture([{ bits: accessCode(0x123456), mhz: 2478, at: 4000 }], 2472, { rate: 20e6, seed: 6 }), 'bt-classic'); assert.equal(out.packets.length, 1); assert.equal(out.packets[0].decoder, 'bt-classic'); assert.equal(out.interesting, true);
// a rate that does not divide down to 4 MS/s: nothing, quietly. And only the channels asked for are looked at
assert.equal(decodeBtClassic(capture([{ bits: accessCode(0x123456), mhz: 2440, at: 4000 }], 2440, { rate: 10e6 })).packets.length, 0);
{ const c = capture([{ bits: accessCode(0x123456), mhz: 2437, at: 4000 }], 2440); assert.equal(decodeBtClassic(c, null, { channels: [2441, 2444] }).packets.length, 0); assert.equal(decodeBtClassic(c, null, { channels: [2437] }).packets.length, 1); }
// other signals are not taken for it: BLE-like bursts of random bits on its channels, and plain noise
{ const u = rng(12).u; let n = 0; for (let s = 0; s < 30; s++) { const junk = Uint8Array.from({ length: 400 }, () => (u() < 0.5 ? 1 : 0)); n += decodeBtClassic(capture([{ bits: junk, mhz: 2438 + (s % 5), at: 3000, dev: 250e3 }, { bits: junk, mhz: 2444, at: 9000, dev: 160e3 }], 2440, { seed: 100 + s })).packets.length; } assert.equal(n, 0); assert.equal(decodeBtClassic(capture([], 2440)).packets.length, 0); }
console.log('btclassic: ok');
