// SPDX-License-Identifier: GPL-3.0-only
// Bluetooth LE Coded PHY (long range): the code, and made-up packets at 8 and at 2 symbols a bit.
//   node tests/blecoded_test.mjs
import assert from 'node:assert/strict';
import { fecEncode, viterbi, codedSymbols, findCoded } from '../web/js/decode/blecoded.js';
import { whitenBits, crc24, decodeBle, channelMHz, pduFromBits } from '../web/js/decode/ble.js';
import { decodeFrame } from '../web/js/decode/pipeline.js';
import { packetKind, exercised } from '../web/js/ui/sessionreport.js';
import { noise, addGfsk, noiseFor, rng } from './helpers/synth_rf.mjs';

// ---- the code ----
// Core Vol 6 Part B 3.3.1: a0 = the bit and the three before it, a1 = the bit, the second and the third before it.
// A single 1 followed by zeros therefore gives 11, 10, 11, 11, then nothing.
assert.deepEqual([...fecEncode([1, 0, 0, 0, 0])], [1, 1, 1, 0, 1, 1, 1, 1, 0, 0]); assert.deepEqual([...fecEncode([0, 0, 0])], [0, 0, 0, 0, 0, 0]);
{ const u = rng(4).u; for (let t = 0; t < 20; t++) { const b = Uint8Array.from({ length: 80 }, () => (u() < 0.5 ? 1 : 0)), coded = fecEncode([...b, 0, 0, 0]), soft = Float32Array.from(coded, x => (x ? 1 : -1));
  assert.deepEqual([...viterbi(soft, 83).subarray(0, 80)], [...b]);
  for (const k of [10 + t, 55, 90, 140]) soft[k] *= -1; soft[120] = 0; assert.deepEqual([...viterbi(soft, 83).subarray(0, 80)], [...b], 'four wrong coded bits well apart, and one unknown, are put right');
  assert.deepEqual([...viterbi(Float32Array.from(fecEncode(b), x => (x ? 1 : -1)), 80, false).subarray(0, 66)], [...b.subarray(0, 66)], 'without an ending, all but the last bits are sure'); } }
// a packet's symbols: 80 of preamble, 296 for block 1, then 8 or 2 for each bit and for the three that end it
{ const body = new Uint8Array(40), s8 = codedSymbols(0x8e89bed6, body, 8), s2 = codedSymbols(0x8e89bed6, body, 2); assert.equal(s8.length, 80 + 296 + 43 * 8); assert.equal(s2.length, 80 + 296 + 43 * 2);
  assert.deepEqual([...s8.subarray(0, 16)], [0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0]); assert.deepEqual([...s8.subarray(0, 80 + 256)], [...s2.subarray(0, 80 + 256)], 'the same up to the two bits that say which rate follows'); assert.notDeepEqual([...s8.subarray(336, 376)], [...s2.subarray(336, 376)]); }

// ---- on the air ----
const body = (pdu, ch) => { const c = crc24(pdu), bits = []; for (const b of pdu) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1); for (let k = 23; k >= 0; k--) bits.push((c >> k) & 1); return whitenBits(bits, ch); };
const ADVA = [0x50, 0x89, 0xf7, 0x4d, 0xba, 0xc6];
const EXT = Uint8Array.from([0x07, 13, 12, 0x19, ...ADVA, 0x34, 0x52, 21, 40, 0x40]);      // ADV_EXT_IND: address, set 5, continues on channel 21 on the coded PHY
const capture = (pdu, ch, { rate = 8e6, s = 8, snrDb = 20, at = 1000, seed = 1, cfo = 18e3 } = {}) => { const centre = channelMHz(ch) + (rate >= 8e6 ? 2 : 1), iq = noise(16380, noiseFor(snrDb, rate), seed); addGfsk(iq, rate, codedSymbols(0x8e89bed6, body(pdu, ch), s), { at, offsetHz: (channelMHz(ch) - centre) * 1e6 + cfo, dev: 250e3 }); return { iq, rateHz: rate, centerHz: centre * 1e6, t: 6 }; };
// 8 symbols a bit, in a 2 ms capture (an ESP32-C5 at 8 MS/s): read whole
let out = decodeBle(capture(EXT, 37), null, { coded: true }); assert.equal(out.packets.length, 1, JSON.stringify(out)); let p = out.packets[0];
assert.equal(p.type, 'ADV_EXT_IND'); assert.equal(p.phy, 'coded S=8'); assert.equal(p.crcOk, true); assert.equal(p.addr, 'C6:BA:4D:F7:89:50'); assert.equal(p.channel, 37); assert.equal(p.mhz, 2402); assert.equal(p.fields.ext.aux.channel, 21); assert.equal(p.fields.ext.aux.phy, 'coded (long range)');
assert.ok(p.fields.codedFit > 0.9); assert.ok(Math.abs(p.s0 / 4e6 - 1000 / 8e6) < 2e-6, `began at ${p.s0}`); assert.ok(p.snrDb > 14, p.snrDb); assert.equal(out.detections, 1); assert.equal(out.crcFails, 0);
// not looked for unless asked; and the ordinary search does not see it
assert.equal(decodeBle(capture(EXT, 37)).packets.length, 0);
// far below where ordinary BLE stops reading: 4 dB in the channel; on each advertising channel; at 4 MS/s; the carrier off either way
{ let ok = 0; for (let k = 0; k < 12; k++) { const r = decodeBle(capture(EXT, 37 + (k % 3), { snrDb: 4, seed: 20 + k, at: 400 + 173 * k, cfo: (k % 3 - 1) * 40e3, rate: k % 4 === 3 ? 4e6 : 8e6 }), null, { coded: true }), q = r.packets[0]; if (q && q.crcOk && q.addr === 'C6:BA:4D:F7:89:50') ok++; else assert.ok(!q || !q.crcOk, 'never a wrong packet'); } assert.ok(ok >= 10, `${ok} of 12 at 4 dB`); }
// 2 symbols a bit: short enough for a 1 ms capture (16 MS/s, every board)
out = decodeBle(capture(EXT, 38, { rate: 16e6, s: 2, at: 300, snrDb: 12, seed: 4 }), null, { coded: true }); p = out.packets[0]; assert.ok(p && p.crcOk, JSON.stringify(out)); assert.equal(p.phy, 'coded S=2'); assert.equal(p.addr, 'C6:BA:4D:F7:89:50');
// 8 symbols a bit in a 1 ms capture: found, named from its header, and said to be cut off; never counted as a failed check
out = decodeBle(capture(EXT, 39, { rate: 16e6, at: 300, seed: 5 }), null, { coded: true }); assert.equal(out.packets.length, 1); p = out.packets[0];
assert.equal(p.truncated, true); assert.equal(p.crcOk, false); assert.equal(p.type, 'ADV_EXT_IND'); assert.equal(p.len, 13); assert.equal(p.phy, 'coded S=8'); assert.equal(p.addr, null); assert.equal(out.crcFails, 0); assert.match(p.fields.summary, /^long-range packet, 8 symbols a bit: ADV_EXT_IND, 13 bytes, \d+ µs of it in the capture$/);
// begun too late for even its header
out = decodeBle(capture(EXT, 37, { rate: 16e6, at: 16380 - 6200, seed: 6 }), null, { coded: true }); assert.equal(out.packets.length, 1); assert.equal(out.packets[0].truncated, true); assert.equal(out.packets[0].type, 'coded, cut off'); assert.equal(out.packets[0].phy, 'coded S=8');
// begun too late for even the bits that say which rate follows
out = decodeBle(capture(EXT, 37, { rate: 16e6, at: 16380 - 16 * 350, seed: 6 }), null, { coded: true }); assert.equal(out.packets.length, 1); assert.equal(out.packets[0].phy, 'coded'); assert.equal(out.packets[0].truncated, true); assert.match(out.packets[0].fields.summary, /^long-range packet: 3\d\d µs of it in the capture$/);
// a damaged packet (a stretch of its symbols turned over): found, fails its check, not shown
{ const c = capture(EXT, 37, { seed: 7 }), sym = codedSymbols(0x8e89bed6, body(EXT, 37), 8); for (let k = 700; k < 760; k++) sym[k] ^= 1; const iq = noise(16380, noiseFor(20, 8e6), 7); addGfsk(iq, 8e6, sym, { at: 1000, offsetHz: -2e6, dev: 250e3 });
  out = decodeBle({ ...c, iq }, null, { coded: true }); assert.equal(out.packets.length, 0); assert.equal(out.detections, 1); assert.equal(out.crcFails, 1); }
// what is not one: noise, and ordinary BLE-like GFSK filling the capture
{ let n = 0; for (let s = 0; s < 20; s++) { const iq = noise(16380, 0.02, 500 + s), u = rng(40 + s).u; if (s % 2) addGfsk(iq, 8e6, Uint8Array.from({ length: 1900 }, () => (u() < 0.5 ? 1 : 0)), { at: 100, offsetHz: -2e6, dev: 250e3 }); n += decodeBle({ iq, rateHz: 8e6, centerHz: 2404e6, t: 1 }, null, { coded: true }).packets.filter(x => /coded/.test(x.phy || '')).length; } assert.equal(n, 0); }
// the finder by itself, on another access address; and a PDU from bits
{ const aa = 0x50654321, bits = body(Uint8Array.from([0x02, 3, 1, 2, 3]), 12), d = new Float32Array(4000), sym = codedSymbols(aa, bits, 2); for (let k = 0; k < sym.length * 4; k++) d[600 + k] = sym[k >> 2] ? 0.3 : -0.3;
  const found = findCoded(d, { aa, lengthOf: head => { whitenBits(head, 12); let len = 0; for (let k = 0; k < 8; k++) len |= head[8 + k] << k; return len; } }); assert.equal(found.length, 1); assert.equal(found[0].s, 2); assert.equal(found[0].complete, true); assert.equal(found[0].length, 3);
  const pdu = pduFromBits(found[0].bits.slice(), 12); assert.equal(pdu.crcOk, true); assert.equal(pdu.len, 3); assert.equal(findCoded(d, { lengthOf: () => 0 }).length, 0, 'not the advertising address'); }
// the option reaches the decoder through the page's list, and the session report counts these apart from ordinary BLE
out = decodeFrame(capture(EXT, 37), 'ble-adv', { coded: true }); assert.equal(out.packets[0].decoder, 'ble-adv'); assert.equal(packetKind(out.packets[0]), 'BLE coded S=8: ADV_EXT_IND');
{ const cut = decodeFrame(capture(EXT, 39, { rate: 16e6, at: 300, seed: 5 }), 'ble-adv', { coded: true }).packets[0], kinds = { [packetKind(out.packets[0])]: 2, [packetKind(cut)]: 3 }, items = Object.fromEntries(exercised({ decoded: kinds }).map(i => [i.id, i]));
  assert.equal(items.blecodedseen.done, true); assert.equal(items.blecodedseen.detail, '5'); assert.equal(items.blecoded.done, true); assert.equal(items.blecoded.detail, '2'); assert.equal(items.ble2m.done, false); assert.equal(exercised({ decoded: { [packetKind(cut)]: 3 } }).find(i => i.id === 'blecoded').done, false); }
console.log('blecoded: ok');
