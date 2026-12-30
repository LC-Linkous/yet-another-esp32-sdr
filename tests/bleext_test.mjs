// SPDX-License-Identifier: GPL-3.0-only
// Bluetooth extended advertising: the pointer on 37 to 39, and the advertisement itself on another channel.
//   node tests/bleext_test.mjs
import assert from 'node:assert/strict';
import { parseExtended, whitenBits, crc24, DATA_CHANNELS, channelMHz, decodeBle } from '../web/js/decode/ble.js';
import { decodeFrame } from '../web/js/decode/pipeline.js';
import { compile } from '../web/js/ui/pktfilter.js';
import { rng } from './helpers/synth_track.mjs';

// ---- channels ----
assert.equal(DATA_CHANNELS.length, 37); assert.deepEqual([0, 10, 11, 36].map(channelMHz), [2404, 2424, 2428, 2478]); assert.deepEqual([37, 38, 39].map(channelMHz), [2402, 2426, 2480]); assert.equal(channelMHz(40), null);
{ const all = [...DATA_CHANNELS.map(c => c.mhz), 2402, 2426, 2480].sort((a, b) => a - b); assert.deepEqual(all, Array.from({ length: 40 }, (_, k) => 2402 + 2 * k), 'forty channels, 2 MHz apart, none twice'); }

// ---- the extended header ----
const adva = [0x50, 0x89, 0xf7, 0x4d, 0xba, 0xc6];                                   // C6:BA:4D:F7:89:50, as sent (low byte first)
// ADV_EXT_IND on a primary channel: no address, a set identifier and a pointer. channel 21, offsets in 30 µs units, 40 units (1.2 ms), on the 2M PHY
let e = parseExtended(Uint8Array.from([6, 0x18, 0x34, 0x52, 21, 40, 0x20]));
assert.deepEqual(e.aux, { channel: 21, mhz: 2448, phy: '2M', offsetUs: 1200 }); assert.deepEqual(e.adi, { dataId: 0x234, set: 5 }); assert.equal(e.advA, null); assert.equal(e.mode, 'not connectable, not scannable'); assert.equal(e.data.length, 0);
// offsets in 300 µs units, 13 bits; the coded PHY
e = parseExtended(Uint8Array.from([4, 0x10, 0x80 | 3, 0xff, 0x40 | 0x1f])); assert.deepEqual(e.aux, { channel: 3, mhz: 2410, phy: 'coded (long range)', offsetUs: 8191 * 300 });
// AUX_ADV_IND: address, set, transmit power, then ordinary advertising data
e = parseExtended(Uint8Array.from([0x40 | 10, 0x49, ...adva, 0x34, 0x52, 0xf8, 3, 0x09, 0x68, 0x69]));
assert.equal(e.advA, 'C6:BA:4D:F7:89:50'); assert.equal(e.txPower, -8); assert.equal(e.mode, 'connectable'); assert.deepEqual([...e.data], [3, 0x09, 0x68, 0x69]); assert.equal(e.aux, null);
// everything at once, in the order the standard gives; periodic advertising
e = parseExtended(Uint8Array.from([1 + 6 + 6 + 1 + 2 + 3 + 18 + 1, 0x7f, ...adva, 1, 2, 3, 4, 5, 6, 0x00, 0x01, 0x10, 7, 1, 0, ...new Array(18).fill(0), 4]));
assert.equal(e.targetA, '06:05:04:03:02:01'); assert.equal(e.periodic, true); assert.equal(e.txPower, 4); assert.deepEqual(e.adi, { dataId: 1, set: 1 }); assert.equal(e.aux.channel, 7);
// a header that claims more than there is, or parts that do not fit in it: not read
assert.equal(parseExtended(Uint8Array.from([20, 0x01, 1, 2])), null); assert.equal(parseExtended(Uint8Array.from([3, 0x01, 1, 2, 3, 4, 5, 6, 7])), null); assert.equal(parseExtended(new Uint8Array(0)), null);
assert.equal(parseExtended(Uint8Array.from([0, 3, 9, 65, 66])).data.length, 4, 'no header at all is allowed');

// ---- on the air: a made-up capture at 16 MS/s holding one packet on one channel ----
function onAir(pdu, channel, centreMHz, { rate = 16e6, snrDb = 20, at = 3000, seed = 1, phy = 1 } = {}) {
  const c = crc24(pdu), body = []; for (const b of pdu) for (let i = 0; i < 8; i++) body.push((b >> i) & 1); for (let k = 23; k >= 0; k--) body.push((c >> k) & 1);
  whitenBits(body, channel);
  const bits = []; for (const b of [...(phy === 2 ? [0xaa] : []), 0xaa, 0xd6, 0xbe, 0x89, 0x8e]) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1); bits.push(...body);
  const sps = rate / 1e6 / phy, n = 16380, r = rng(seed), iq = new Float32Array(n * 2), nrz = new Float32Array(bits.length * sps + 8 * sps); bits.forEach((b, k) => nrz.fill(b ? 1 : -1, k * sps, (k + 1) * sps));
  const ker = [], sig = 0.375 * sps; for (let k = -2 * sps; k <= 2 * sps; k++) ker.push(Math.exp(-k * k / (2 * sig * sig))); const ks = ker.reduce((a, b) => a + b, 0);
  const off = (channelMHz(channel) - centreMHz) * 1e6, noise = 0.3 * 10 ** (-snrDb / 20) / Math.SQRT2 * Math.sqrt(rate / 1e6); let ph = 0;
  for (let k = 0; k < n; k++) { iq[2 * k] = noise * r.g(); iq[2 * k + 1] = noise * r.g(); }
  for (let k = 0; k < bits.length * sps; k++) { let f = 0; for (let j = 0; j < ker.length; j++) { const x = k + j - 2 * sps; if (x >= 0 && x < nrz.length) f += nrz[x] * ker[j]; } ph += 2 * Math.PI * (f / ks * 250e3 * phy + off) / rate; iq[2 * (at + k)] += 0.3 * Math.cos(ph); iq[2 * (at + k) + 1] += 0.3 * Math.sin(ph); }
  return { iq, rateHz: rate, centerHz: centreMHz * 1e6, t: 5 };
}
const pduOf = (type, payload, txAdd = 1) => Uint8Array.from([type | (txAdd << 6), payload.length, ...payload]);
// the pointer, on channel 37
let r = decodeBle(onAir(pduOf(7, [6, 0x18, 0x34, 0x52, 21, 40, 0x00]), 37, 2404));
assert.equal(r.packets.length, 1); let p = r.packets[0];
assert.equal(p.type, 'ADV_EXT_IND'); assert.equal(p.channel, 37); assert.equal(p.crcOk, true); assert.equal(p.addr, null);
assert.deepEqual(p.fields.ext.aux, { channel: 21, mhz: 2448, phy: '1M', offsetUs: 1200 }); assert.equal(p.fields.summary, 'continues on channel 21 (2448 MHz), 1M, 1.2 ms later · set 5');
// the advertisement, on channel 21, with a board tuned 2 MHz above it: a name and a BTHome temperature
const btHome = [0x16, 0xd2, 0xfc, 0x40, 0x02, 0xca, 0x09], nameAd = [0x09, ...'Shed'.split('').map(ch => ch.charCodeAt(0))];
const AUX = pduOf(7, [9, 0x09, ...adva, 0x34, 0x52, nameAd.length, ...nameAd, btHome.length, ...btHome]), EXT = { secondary: true };
assert.equal(decodeBle(onAir(AUX, 21, 2450, { seed: 3 })).packets.length, 0, 'the other channels are looked at only when asked');
r = decodeBle(onAir(AUX, 21, 2450, { seed: 3 }), undefined, EXT);
assert.equal(r.packets.length, 1, `found ${r.packets.length}`); p = r.packets[0];
assert.equal(p.type, 'AUX_ADV_IND'); assert.equal(p.channel, 21); assert.equal(p.mhz, 2448); assert.equal(p.addr, 'C6:BA:4D:F7:89:50'); assert.equal(p.fields.name, 'Shed'); assert.equal(p.fields.payload?.kind, 'bthome');
assert.match(p.fields.summary, /^“Shed” · BTHome: 25\.\d+ °C · set 5$/); assert.ok(p.meanKHz != null && p.rssiDbfs != null);
// through the page's decode path, and the filter
r = decodeFrame(onAir(AUX, 5, 2414, { seed: 4 }), 'ble-adv', EXT); assert.equal(r.packets[0]?.channel, 5); assert.equal(r.packets[0].mhz, 2414, 'even on the center frequency of the board');
for (const [text, want] of [['type == aux', true], ['ch == 5', true], ['proto == ble', true], ['name == shed', true], ['payload == bthome', true], ['type == adv', false]]) assert.equal(compile(text).test({ ...r.packets[0], _decoder: 'ble-adv' }, [], {}), want, text);
// a scan request to an extended advertiser, on a data channel
r = decodeBle(onAir(pduOf(3, [1, 2, 3, 4, 5, 6, ...adva]), 30, 2466, { seed: 5 }), undefined, EXT); assert.equal(r.packets[0].type, 'AUX_SCAN_REQ'); assert.equal(r.packets[0].addr, 'C6:BA:4D:F7:89:50');
// a channel outside the span is not looked for; whitened for another channel, a packet does not pass
assert.equal(decodeBle(onAir(pduOf(7, [0]), 21, 2402), undefined, EXT).packets.length, 0);
{ const f = onAir(pduOf(7, [6, 0x18, 0x34, 0x52, 21, 40, 0x00]), 20, 2448); f.centerHz = 2450e6; const x = decodeBle(f, undefined, EXT); assert.equal(x.packets.filter(q => q.crcOk).length, 0, 'sent as channel 20 but heard where 21 is: the check sum fails'); }
// the 2M PHY: the same packet at twice the speed, read on the other channels when asked
r = decodeBle(onAir(AUX, 21, 2450, { seed: 7, phy: 2 }), undefined, EXT); assert.equal(r.packets.length, 1, `2M: found ${r.packets.length}`); p = r.packets[0];
assert.equal(p.phy, '2M'); assert.equal(p.type, 'AUX_ADV_IND'); assert.equal(p.channel, 21); assert.equal(p.addr, 'C6:BA:4D:F7:89:50'); assert.equal(p.fields.name, 'Shed'); assert.equal(p.fields.phy, '2M'); assert.equal(p.crcOk, true);
assert.ok(Math.abs(p.s0 / 4e6 - (3000 / 16e6 + 16e-6 / 2)) < 30e-6, `where it began: ${p.s0}`); assert.ok(Math.abs(p.meanKHz) < 40, `mean frequency ${p.meanKHz}`);
assert.equal(decodeBle(onAir(AUX, 21, 2450, { seed: 7, phy: 2 })).packets.length, 0, 'not looked for unless asked');
// a 1M packet is not also reported as a 2M one, nor the other way about
r = decodeBle(onAir(AUX, 21, 2450, { seed: 3 }), undefined, EXT); assert.deepEqual(r.packets.map(x => x.phy), [undefined]);
// at 4 MS/s there is no room for 2 Msym/s: nothing is claimed
assert.equal(decodeBle(onAir(AUX, 21, 2448, { seed: 8, phy: 2, rate: 4e6, at: 800 }), undefined, EXT).packets.filter(x => x.crcOk).length, 0);
{ const { packetKind } = await import('../web/js/ui/sessionreport.js'); assert.equal(packetKind({ ...p, _decoder: 'ble-adv' }), 'BLE 2M: AUX_ADV_IND'); }
// ordinary advertising still reads as it did
r = decodeBle(onAir(pduOf(0, [...adva, 2, 1, 6, ...[nameAd.length, ...nameAd]]), 38, 2428, { seed: 6 })); assert.equal(r.packets[0].type, 'ADV_IND'); assert.equal(r.packets[0].fields.name, 'Shed'); assert.equal(r.packets[0].fields.summary, undefined); assert.equal(r.packets[0].fields.ext, undefined);
console.log('bleext: ok');
