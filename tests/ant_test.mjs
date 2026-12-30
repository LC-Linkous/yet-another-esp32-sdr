// SPDX-License-Identifier: GPL-3.0-only
// ANT+: the packet reader in every bit order it tries, and made-up captures on 2457 MHz.
//   node tests/ant_test.mjs
import assert from 'node:assert/strict';
import { decodeAnt, VARIANTS, packetBits, readPacket, readPayload, crc16, DEVICE_TYPES, ANT_PLUS_MHZ } from '../web/js/decode/ant.js';
import { decodeFrame, DECODERS } from '../web/js/decode/pipeline.js';
import { scrubber } from '../web/js/ui/sessionreport.js';
import { StandIns } from '../web/js/ui/eventlog.js';
import { noise, addGfsk, noiseFor, rng } from './helpers/synth_rf.mjs';

assert.equal(crc16([...'123456789'].map(c => c.charCodeAt(0))), 0x29b1, 'CRC-16/CCITT from FFFF'); assert.equal(ANT_PLUS_MHZ, 2457); assert.equal(DEVICE_TYPES[120], 'heart rate');
assert.equal(VARIANTS.length, 12); assert.equal(new Set(VARIANTS.map(v => v.name)).size, 12);

// ---- a packet as bits, in each order: read back as itself, and as the order it was made in ----
const HR = { device: 0x1234, type: 120, trans: 1, payload: [4, 0, 0, 0, 0x10, 0x20, 7, 72] };
for (const v of VARIANTS) {
  const bits = packetBits(v, HR); assert.equal(bits.length, 8 + 17 * 8); for (let k = 1; k <= 8; k++) assert.notEqual(bits[k], bits[k - 1], 'the preamble alternates into the first network bit');
  const r = readPacket(bits.subarray(8)); assert.ok(r, v.name); assert.equal(r.variant, v.name); assert.equal(r.device, 0x1234); assert.equal(r.type, 120); assert.equal(r.trans, 1); assert.deepEqual([...r.payload], HR.payload);
  // one wrong bit anywhere after the network bytes: not a packet in any order
  for (const k of [8 + 16, 8 + 40, 8 + 100, 8 + 135]) { const b = bits.slice(); b[k] ^= 1; assert.equal(readPacket(b.subarray(8)), null, `${v.name}, bit ${k}`); }
}
assert.equal(readPacket(packetBits(VARIANTS[0], HR).subarray(8, 100)), null);
// the pairing bit is the top of the device type; the payloads that are read
{ const r = readPacket(packetBits(VARIANTS[0], { ...HR, type: 0x80 | 11 }).subarray(8)); assert.equal(r.type, 11); assert.equal(r.pairing, true); }
assert.deepEqual(readPayload(120, HR.payload), { heartRate: 72, beats: 7, text: '72 beats a minute' }); assert.deepEqual(readPayload(11, [0x10, 5, 0xff, 90, 0, 0, 250, 0]), { watts: 250, cadence: 90, text: '250 W, 90 rpm' });
assert.equal(readPayload(11, [0x10, 5, 0xff, 0xff, 0, 0, 0x2c, 0x01]).text, '300 W'); assert.equal(readPayload(11, [0x50, 0, 0, 0, 0, 0, 0, 0]), null, 'only the main power page'); assert.equal(readPayload(121, HR.payload), null);
// random bits that begin with the network bytes are not packets: 12 orders tried, 200000 times
{ const u = rng(3).u; let hits = 0; const b = new Uint8Array(136); for (let t = 0; t < 200000; t++) { const v = VARIANTS[t % 12], sync = packetBits(v, HR).subarray(8, 24); b.set(sync); for (let k = 16; k < 136; k++) b[k] = u() < 0.5 ? 1 : 0; if (readPacket(b)) hits++; } assert.ok(hits <= 60, `${hits} chance packets in 200000 that already had the network bytes right`); }

// ---- on the air ----
const capture = (list, centreMHz, { rate = 16e6, snrDb = 22, seed = 1 } = {}) => { const iq = noise(16380, noiseFor(snrDb, rate), seed); for (const { bits, mhz = 2457, at, cfo = 0 } of list) addGfsk(iq, rate, bits, { at, offsetHz: (mhz - centreMHz) * 1e6 + cfo, dev: 160e3 }); return { iq, rateHz: rate, centerHz: centreMHz * 1e6, t: 4 }; };
let out = decodeAnt(capture([{ bits: packetBits(VARIANTS[0], HR), at: 4000, cfo: -12e3 }], 2459)); assert.equal(out.packets.length, 1, JSON.stringify(out));
let p = out.packets[0]; assert.equal(p.addr, 'ant-4660'); assert.equal(p.type, 'ANT+ heart rate'); assert.equal(p.mhz, 2457); assert.equal(p.channel, 57); assert.equal(p.crcOk, true); assert.equal(p.fields.heartRate, 72); assert.equal(p.fields.variant, VARIANTS[0].name);
assert.match(p.fields.summary, /^heart rate · 72 beats a minute$/); assert.ok(Math.abs(p.s0 / 4e6 - (4000 + 8 * 16) / 16e6) < 4e-6, `began at ${p.s0}`); assert.ok(p.snrDb > 12); assert.equal(p.raw.length, 34);
// every order, three places each, read as the order it was sent in; a power meter this time
for (const [k, v] of VARIANTS.entries()) for (let s = 0; s < 3; s++) {
  out = decodeAnt(capture([{ bits: packetBits(v, { device: 40000 + k, type: 11, payload: [0x10, 1, 2, 90, 0, 0, 250, 0] }), at: 2000 + 37 * s, cfo: 15e3 }], 2459, { seed: 50 + 3 * k + s }));
  assert.equal(out.packets.length, 1, `${v.name}: ${JSON.stringify(out)}`); assert.equal(out.packets[0].addr, 'ant-' + (40000 + k)); assert.equal(out.packets[0].fields.watts, 250); assert.equal(out.packets[0].fields.variant, v.name);
}
// a type that is only named, at 8 MS/s (an ESP32-C5), through the page's decoder list; two sensors in one capture
assert.ok(DECODERS.ant); out = decodeFrame(capture([{ bits: packetBits(VARIANTS[5], { device: 7, type: 121, payload: [1, 2, 3, 4, 5, 6, 7, 8] }), at: 3000 }, { bits: packetBits(VARIANTS[5], HR), at: 9000 }], 2459, { rate: 8e6, seed: 9 }), 'ant');
assert.deepEqual(out.packets.map(x => [x.addr, x.type, x.decoder]), [['ant-7', 'ANT+ bike speed and cadence', 'ant'], ['ant-4660', 'ANT+ heart rate', 'ant']]); assert.match(out.packets[0].fields.summary, /^bike speed and cadence · 0102030405060708$/); assert.equal(out.interesting, true);
// a damaged packet: counted as found and failed, not shown. One cut off by the capture's end: not counted as failed
{ const b = packetBits(VARIANTS[0], HR); b[70] ^= 1; out = decodeAnt(capture([{ bits: b, at: 4000 }], 2459)); assert.equal(out.packets.length, 0); assert.equal(out.detections, 1); assert.equal(out.crcFails, 1); }
out = decodeAnt(capture([{ bits: packetBits(VARIANTS[0], HR), at: 16380 - 1500 }], 2459)); assert.equal(out.packets.length, 0); assert.equal(out.crcFails, 0);
// off 2457 MHz, at a rate that does not divide, on noise, and on other packets at the same frequency: nothing
assert.equal(decodeAnt(capture([{ bits: packetBits(VARIANTS[0], HR), mhz: 2450, at: 4000 }], 2452)).packets.length, 0); assert.equal(decodeAnt(capture([{ bits: packetBits(VARIANTS[0], HR), at: 4000 }], 2459, { rate: 10e6 })).packets.length, 0); assert.equal(decodeAnt(capture([], 2459)).detections, 0);
{ const u = rng(12).u; let n = 0, d = 0; for (let s = 0; s < 40; s++) { const junk = Uint8Array.from({ length: 300 }, () => (u() < 0.5 ? 1 : 0)), r = decodeAnt(capture([{ bits: junk, at: 3000 }], 2459, { seed: 100 + s })); n += r.packets.length; d += r.detections; } assert.equal(n, 0); assert.ok(d <= 1, `${d} chance sightings of the network bytes in 40 captures`); }

// ---- a sensor's number is somebody's device: stand-ins replace it, and Bluetooth Classic address halves, wherever addresses are replaced ----
assert.equal(scrubber()('[follow] ant-4660 then bt-5A11C3, ant-4660 again, bt-5a11c3 too; cell-301 is a mast, not a person'), '[follow] device-1 then device-2, device-1 again, device-2 too; cell-301 is a mast, not a person');
{ const ids = new StandIns(); assert.equal(ids.scrub('ant-4660 · bt-5A11C3 · nrf-E73C5A1142 · ant-4660 · quant-12 · abt-123456'), 'device-1 · device-2 · device-3 · device-1 · quant-12 · abt-123456'); }
console.log('ant: ok');
