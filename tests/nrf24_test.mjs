// SPDX-License-Identifier: GPL-3.0-only
// nRF24 Enhanced ShockBurst: the packet reader, and whole captures with made-up packets among other signals.
//   node tests/nrf24_test.mjs
import assert from 'node:assert/strict';
import { readPacket, crc16, crc8, decodeNrf24, NRF_CHANNELS } from '../web/js/decode/nrf24.js';
import { decodeFrame, DECODERS } from '../web/js/decode/pipeline.js';
import { rng } from './helpers/synth_track.mjs';

// CRC-16/CCITT-FALSE of "123456789" is 0x29B1; the CRC-8 with this polynomial and start is 0xF4 for the same bytes
const bitsOf = bytes => { const b = []; for (const x of bytes) for (let k = 7; k >= 0; k--) b.push((x >> k) & 1); return b; };
const text = bitsOf([...'123456789'].map(c => c.charCodeAt(0))); assert.equal(crc16(text), 0x29b1);
assert.equal(NRF_CHANNELS.length, 126); assert.equal(NRF_CHANNELS[76].mhz, 2476);

// ---- a packet as bits ----
function packetBits(address, payload, { pid = 1, noAck = false, crcBytes = 2 } = {}) {
  const body = [...bitsOf(address), ...[5, 4, 3, 2, 1, 0].map(k => (payload.length >> k) & 1), (pid >> 1) & 1, pid & 1, noAck ? 1 : 0, ...bitsOf(payload)];
  const c = crcBytes === 2 ? crc16(body) : crc8(body), crcBits = []; for (let k = crcBytes * 8 - 1; k >= 0; k--) crcBits.push((c >> k) & 1);
  return Uint8Array.from([...bitsOf([address[0] & 0x80 ? 0xaa : 0x55]), ...body, ...crcBits]);
}
const ADDR = [0xe7, 0x3c, 0x5a, 0x11, 0x42], PAY = [0x01, 0x02, 0xfe, 0x80, 0x33, 0x99];
let bits = packetBits(ADDR, PAY), r = readPacket(bits, bits.length);
assert.deepEqual(r.address, ADDR); assert.deepEqual([...r.payload], PAY); assert.equal(r.pid, 1); assert.equal(r.noAck, false); assert.equal(r.crcBytes, 2); assert.equal(r.addressBytes, 5); assert.equal(r.totalBits, bits.length);
// an address that starts with a 0 bit: the other preamble
bits = packetBits([0x35, 0xc3, 0x11], [], { crcBytes: 1, noAck: true, pid: 3 }); assert.equal(readPacket(bits, bits.length), null, 'the one-byte CRC is not accepted unless asked for'); r = readPacket(bits, bits.length, 5, true); assert.deepEqual(r.address, [0x35, 0xc3, 0x11]); assert.equal(r.length, 0); assert.equal(r.crcBytes, 1); assert.equal(r.noAck, true); assert.equal(r.pid, 3);
// one wrong bit anywhere: not a packet. A burst of the wrong length: not a packet, even with a right check sum
bits = packetBits(ADDR, PAY); { const b = bits.slice(); b[0] ^= 1; assert.ok(readPacket(b, b.length), 'the first preamble bit may be lost to the power coming up'); }
for (const k of [3, 9, 50, 60, bits.length - 1]) { const b = bits.slice(); b[k] ^= 1; assert.equal(readPacket(b, b.length), null, `bit ${k}`); }
assert.equal(readPacket(bits, bits.length + 20), null); assert.ok(readPacket(bits, bits.length + 3)); assert.equal(readPacket(bits.subarray(0, 40), 40), null);
// noise is not a packet: 200000 tries at random bits of a likely length
{ const u = rng(9).u; let hits = 0; const b = new Uint8Array(160); for (let t = 0; t < 200000; t++) { for (let k = 0; k < 160; k++) b[k] = u() < 0.5 ? 1 : 0; if (readPacket(b, 113 + (t % 40))) hits++; } assert.equal(hits, 0, `${hits} false packets in 200000 random bursts`); }

// ---- on the air ----
function capture(list, centreMHz, { rate = 16e6, snrDb = 20, seed = 1 } = {}) {
  const n = 16380, g = rng(seed), iq = new Float32Array(n * 2), noise = 0.25 * 10 ** (-snrDb / 20) / Math.SQRT2 * Math.sqrt(rate / 1e6);
  for (let k = 0; k < n * 2; k++) iq[k] = noise * g.g();
  for (const { bits, mhz, at, speed = 1, dev = 160e3 } of list) {
    const sps = rate / 1e6 / speed, len = Math.round(bits.length * sps), nrz = new Float32Array(len + 64); for (let k = 0; k < len; k++) nrz[k] = bits[Math.min(bits.length - 1, Math.floor(k / sps))] ? 1 : -1;
    const ker = [], sig = 0.375 * sps; for (let k = -Math.ceil(2 * sps); k <= 2 * sps; k++) ker.push(Math.exp(-k * k / (2 * sig * sig))); const ks = ker.reduce((a, b) => a + b, 0), h = (ker.length - 1) >> 1;
    let ph = 0; for (let k = 0; k < len; k++) { let f = 0; for (let j = 0; j < ker.length; j++) { const x = k + j - h; f += (x >= 0 && x < len ? nrz[x] : 0) * ker[j]; } ph += 2 * Math.PI * (f / ks * dev * speed + (mhz - centreMHz) * 1e6) / rate; const a = 0.25 * Math.min(1, k / 8, (len - k) / 8); iq[2 * (at + k)] += a * Math.cos(ph); iq[2 * (at + k) + 1] += a * Math.sin(ph); }
  }
  return { iq, rateHz: rate, centerHz: centreMHz * 1e6, t: 3 };
}
// one packet on 2476 MHz (channel 76), the board tuned 2 MHz above
let out = decodeNrf24(capture([{ bits: packetBits(ADDR, PAY), mhz: 2476, at: 4000 }], 2478));
assert.equal(out.packets.length, 1, `found ${out.packets.length}, ${out.detections} bursts`); let p = out.packets[0];
assert.equal(p.addr, 'nrf-E73C5A1142'); assert.equal(p.channel, 76); assert.equal(p.mhz, 2476); assert.equal(p.type, 'ESB 6 B'); assert.equal(p.fields.payload, '0102fe803399'); assert.equal(p.phy, '1M'); assert.equal(p.crcOk, true);
assert.ok(Math.abs(p.s0 / 4e6 - 4000 / 16e6) < 20e-6, `began at ${p.s0}`); assert.ok(p.snrDb > 12); assert.match(p.fields.summary, /^1Mbit\/s · packet 1 · 0102fe803399$/);
// at 2 Mbit/s, and an acknowledgement (no payload) coming right after a packet on another channel
out = decodeNrf24(capture([{ bits: packetBits(ADDR, PAY, { pid: 2 }), mhz: 2440, at: 2000, speed: 2, dev: 160e3 }, { bits: packetBits([0xc2, 0xc2, 0xc2, 0xc2, 0xc2], []), mhz: 2444, at: 9000 }], 2442, { seed: 4 }));
assert.deepEqual(out.packets.map(x => [x.addr, x.phy, x.len]).sort(), [['nrf-C2C2C2C2C2', '1M', 0], ['nrf-E73C5A1142', '2M', 6]]);
// through the page's decoder list
assert.ok(DECODERS.nrf24); out = decodeFrame(capture([{ bits: packetBits(ADDR, PAY), mhz: 2402, at: 5000 }], 2404, { rate: 8e6, seed: 6 }), 'nrf24'); assert.equal(out.packets.length, 1); assert.equal(out.packets[0].decoder, 'nrf24'); assert.equal(out.interesting, true);
// a packet cut off by the end of the capture, and one with a damaged bit: counted, not shown
out = decodeNrf24(capture([{ bits: packetBits(ADDR, PAY), mhz: 2476, at: 16380 - 600 }], 2478)); assert.equal(out.packets.length, 0);
{ const b = packetBits(ADDR, PAY); b[70] ^= 1; out = decodeNrf24(capture([{ bits: b, mhz: 2476, at: 4000 }], 2478)); assert.equal(out.packets.length, 0); assert.ok(out.detections >= 1 && out.crcFails >= 1); }
// other signals on the band are not taken for it: a BLE-like burst (random bits at 250 kHz deviation) and plain noise
{ const u = rng(12).u, junk = Uint8Array.from({ length: 300 }, () => (u() < 0.5 ? 1 : 0)); let n = 0; for (let s = 0; s < 30; s++) n += decodeNrf24(capture([{ bits: junk, mhz: 2426, at: 3000, dev: 250e3 }], 2428, { seed: 100 + s })).packets.length; assert.equal(n, 0); assert.equal(decodeNrf24(capture([], 2440)).packets.length, 0); }
console.log('nrf24: ok');
