'use strict';

/*
 * ble.js — BLE advertising decoder (LE 1M PHY, the three advertising
 * channels). One burst in, zero or more packets out.
 *
 * Pipeline per advertising channel inside the capture's span:
 *   channelize to 4 MS/s → FM discriminator → for each of the 4 sample
 *   phases, slide the 32-bit access address (0x8E89BED6, sent LSB first)
 *   over the sliced bits with an adaptive threshold (the window mean, which
 *   absorbs carrier offset) → on a hit, dewhiten header + payload + CRC,
 *   check CRC-24, dissect the PDU.
 *
 * Honesty rules: a packet whose CRC fails is never reported as valid (it
 * only bumps the crcFail counter); a packet whose length runs past the end
 *of the burst is reported as truncated with crcOk:false.
 *
 * Bit conventions (Bluetooth Core Vol 6 Part B): everything is transmitted
 * LSB first except the 24-bit CRC, which goes MSB first. Whitening runs over
 * PDU + CRC in transmission order: 7-bit LFSR, x^7 + x^4 + 1, seeded from
 * the channel index (see whitenBits).
 */

import { channelize, fmDemod, mean } from './dsp.js';
import { dissectAdv } from './bleadv.js';
import { findCoded } from './blecoded.js';

export const ADV_CHANNELS = [
  { ch: 37, mhz: 2402 },
  { ch: 38, mhz: 2426 },
  { ch: 39, mhz: 2480 },
];
/** The 37 other channels, by index: where extended advertising (Bluetooth 5) continues after its pointer on 37, 38 or 39. */
export const DATA_CHANNELS = Array.from({ length: 37 }, (_, ch) => ({ ch, mhz: ch <= 10 ? 2404 + 2 * ch : 2428 + 2 * (ch - 11) }));
export const channelMHz = ch => (ch >= 37 ? ADV_CHANNELS[ch - 37]?.mhz : DATA_CHANNELS[ch]?.mhz) ?? null;
export const ACCESS_ADDRESS = 0x8e89bed6;
const OUT_RATE = 4e6, SPS = 4;                 // 4 MS/s, 4 samples per 1 µs symbol
const MAX_ERRS = 1;                            // AA bit errors tolerated at detection

export const PDU_TYPES = ['ADV_IND', 'ADV_DIRECT_IND', 'ADV_NONCONN_IND', 'SCAN_REQ', 'SCAN_RSP', 'CONNECT_IND', 'ADV_SCAN_IND', 'ADV_EXT_IND'];
const COMPANIES = { 0x0006: 'Microsoft', 0x004c: 'Apple', 0x0075: 'Samsung', 0x00e0: 'Google', 0x02e5: 'Espressif', 0x0059: 'Nordic', 0x0087: 'Garmin', 0x012d: 'Sony', 0x0499: 'Ruuvi' };

/** Whiten/dewhiten a bit array (transmission order) in place. */
export function whitenBits(bits, channel) {
  // Seed (Core Vol 6 Part B 3.2): position 0 is 1, positions 1 to 6 hold the
  // channel index with its most significant bit in position 1. This register
  // shifts towards bit 6 and outputs bit 6, so bit k is position k and the
  // channel goes in bit-reversed. (Until December 2026 this was 0x40 | channel,
  // and the fixture generator had the same seed, so the tests passed and no
  // real packet ever passed its CRC. Found from a recording on an ESP32-S3:
  // 100 access addresses found, 0 good CRCs; with the seed fixed, 30 of the
  // 50 kept captures hold a packet with a good CRC-24.)
  let rev = 0; for (let k = 0; k < 6; k++) rev |= ((channel >> k) & 1) << (5 - k);
  let lfsr = 1 | (rev << 1);
  for (let k = 0; k < bits.length; k++) {
    if (lfsr & 0x40) { bits[k] ^= 1; lfsr = ((lfsr << 1) ^ 0x11) & 0x7f; }
    else lfsr = (lfsr << 1) & 0x7f;
  }
  return bits;
}

/** CRC-24 over bytes (processed LSB first), init 0x555555 for advertising. */
export function crc24(bytes, init = 0x555555) {
  let crc = init;
  for (const byte of bytes) {
    for (let i = 0; i < 8; i++) {
      const fb = ((byte >> i) & 1) ^ ((crc >> 23) & 1);
      crc = (crc << 1) & 0xffffff;
      if (fb) crc ^= 0x00065b;
    }
  }
  return crc >>> 0;
}

// The AA as transmitted: 32 bits, bytes D6 BE 89 8E, each LSB first.
let N1 = 0, N0 = 0;   // ones / zeros in the AA bit pattern (set below)
const AA_BITS = (() => {
  const bits = new Uint8Array(32);
  const bytes = [0xd6, 0xbe, 0x89, 0x8e];
  for (let b = 0; b < 4; b++) for (let i = 0; i < 8; i++) bits[b * 8 + i] = (bytes[b] >> i) & 1;
  return bits;
})();
for (const b of AA_BITS) b ? N1++ : N0++;

const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
/** AdvA is over the air LSB-byte first; display reversed, colon-separated. */
const macStr = bytes => [...bytes].reverse().map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');

/** Parse AD structures (flags, names, manufacturer, …) out of ADV payload bytes. */
export function parseAdFields(bytes) {
  const out = {}, service = [];
  let k = 0, maker = null;
  while (k + 1 < bytes.length) {
    const len = bytes[k]; if (len === 0 || k + 1 + len > bytes.length + 0) break;
    const type = bytes[k + 1], data = bytes.subarray(k + 2, k + 1 + len);
    if (type === 0x08 || type === 0x09) {
      try { out.name = new TextDecoder().decode(data); } catch { out.name = hex(data); }
    } else if (type === 0xff && data.length >= 2) {
      const id = data[0] | (data[1] << 8);
      out.company = COMPANIES[id] || '0x' + id.toString(16).padStart(4, '0');
      maker ??= { id, data: data.subarray(2) };
    } else if (type === 0x16 && data.length >= 2) service.push({ uuid: data[0] | (data[1] << 8), data: data.subarray(2) });   // service data, 16-bit UUID
    else if (type === 0x01 && data.length) out.flags = data[0];
    else if (type === 0x0a && data.length) out.txPower = data[0] << 24 >> 24;
    k += 1 + len;
  }
  // an open format that says something readable (a sensor's readings, a beacon's identity): see bleadv.js
  const payload = dissectAdv({ service, maker }); if (payload) out.payload = payload;
  return out;
}

/** Matched-filter the discriminator: a centred [1,2,1]/4, about the shape of
 * the BT=0.5 frequency pulse at 4 samples/symbol. Averages discriminator
 * noise without smearing neighbouring symbols. */
function smooth(d) {
  const out = new Float32Array(d.length);
  out[0] = d[0]; out[d.length - 1] = d[d.length - 1];
  for (let k = 1; k < d.length - 1; k++) out[k] = (d[k - 1] + 2 * d[k] + d[k + 1]) / 4;
  return out;
}

/** Symbol stream at one sample phase of the matched-filtered discriminator. */
function bitsAt(d, phase) {
  const n = Math.floor((d.length - phase) / SPS);
  return { n, at: j => d[phase + j * SPS] };
}

/**
 * Decode one burst. frame = {iq, rateHz, centerHz, t}. Returns
 * { packets, detections, crcFails } — packets only holds CRC-valid or
 * explicitly truncated entries (truncated ones have crcOk:false).
 */
// Noise-floor power from the channelized stream: windowed |x|² over ~8-symbol
// blocks, 15th percentile — low enough to sit between packets even in a busy
// channel, high enough to be a real noise sample.
function noiseFloorPow(i, q) {
  const B = SPS * 8, pows = [];
  for (let b = 0; b + B <= i.length; b += B) {
    let p = 0; for (let k = b; k < b + B; k++) p += i[k] * i[k] + q[k] * q[k];
    pows.push(p / B);
  }
  if (!pows.length) return 1e-12;
  pows.sort((a, b) => a - b);
  return Math.max(pows[Math.floor(pows.length * 0.15)], 1e-12);
}

// Mean |x|² over a sample span → RSSI (relative dBFS) and SNR (dB) for a packet.
function measure(i, q, s0, nSym, noisePow) {
  const a = Math.max(0, s0), b = Math.min(i.length, s0 + nSym * SPS);
  let p = 0; for (let k = a; k < b; k++) p += i[k] * i[k] + q[k] * q[k];
  const sig = b > a ? p / (b - a) : 0;
  return {
    rssiDbfs: +(10 * Math.log10(Math.max(sig, 1e-12))).toFixed(1),
    snrDb: +(10 * Math.log10(Math.max(sig - noisePow, 1e-12) / noisePow)).toFixed(1),
  };
}

/**
 * @param {{iq,rateHz,centerHz,t}} frame
 * @param {import('./pipeline.js').DecodeContext} [ctx]  shared channelizer cache
 */
const ALL_BLE_CHANNELS = [...ADV_CHANNELS, ...DATA_CHANNELS];
/**
 * options.secondary: also look on the 37 other channels inside the span, where extended advertising continues.
 * Off by default: every channel looked at costs time, and a decoder slower than the captures arrive drops captures.
 * options.coded: also look for the Coded PHY ("long range") on the channels looked at (blecoded.js). Off by default
 * for the same reason.
 */
export function decodeBle(frame, ctx, { maxPackets = 8, secondary = false, coded = false } = {}) {
  const { iq, rateHz, centerHz, t } = frame;
  const packets = []; let detections = 0, crcFails = 0;
  // 37, 38 and 39 first; then, when asked, the other channels inside the span, where extended advertising continues:
  // at 1 Msym/s, and again at 2 Msym/s (the 2M PHY: the same packet format at twice the speed, so the same search
  // on a channel filtered twice as wide and sampled twice as fast).
  const passes = [{ phy: '1M', out: OUT_RATE, cutoff: 0.65e6, channels: secondary ? ALL_BLE_CHANNELS : ADV_CHANNELS }];
  if (secondary) passes.push({ phy: '2M', out: 2 * OUT_RATE, cutoff: 1.3e6, channels: DATA_CHANNELS });
  for (const pass of passes) {
    if (rateHz % pass.out !== 0) continue;                  // the working rate must divide the capture's
    for (const { ch, mhz } of pass.channels) {
      const off = mhz * 1e6 - centerHz;
      if (Math.abs(off) > rateHz / 2 - pass.out / 4) continue;        // channel not (wholly) inside the span
      const { i, q } = ctx ? ctx.channel(off, pass.out, pass.cutoff) : channelize(iq, rateHz, off, pass.out, pass.cutoff);
      const d = fmDemod(i, q);
      const found = scanChannel(d, ch);
      if (pass.phy === '1M') { detections += found.detections; crcFails += found.crcFails; }      // the 2M look at the same air is not counted twice: only what it reads is
      if (coded && pass.phy === '1M') {
        // the Coded PHY on the same channel: found by its own long beginning, so a packet is never read twice
        const floor = noiseFloorPow(i, q);
        const lengthOf = head => { whitenBits(head, ch); let len = 0; for (let k = 0; k < 8; k++) len |= head[8 + k] << k; return len; };
        for (const c of findCoded(d, { lengthOf })) {
          detections++;
          const phy = c.s ? `coded S=${c.s}` : 'coded';
          let p = c.bits.length >= 16 ? pduFromBits(c.bits.slice(), ch) : null;
          if (!p) p = { pduType: null, type: 'coded, cut off', len: null, bits: 0, crcOk: false, truncated: true, addr: null, fields: {}, raw: null };
          if (!p.crcOk && !p.truncated) { crcFails++; continue; }
          const symbols = Math.min(c.symbols, 376 + (p.bits || 0) * (c.s === 2 ? 2 : 8) + (c.s === 2 ? 6 : 24));
          Object.assign(p, { t, channel: ch, mhz, phy, s0: c.s0 }, measure(i, q, c.s0, symbols, floor));
          p.fields = { ...p.fields, phy, codedFit: c.fit };
          if (p.truncated) p.fields.summary = `long-range packet${c.s ? `, ${c.s} symbols a bit` : ''}: ${p.len != null ? `${p.type}, ${p.len} bytes, ` : ''}${Math.round(c.symbols)} µs of it in the capture`;
          packets.push(p);
          if (packets.length >= maxPackets) return { packets, detections, crcFails };
        }
      }
      const noise = found.packets.length ? noiseFloorPow(i, q) : 0;
      for (const p of found.packets) {
        if (pass.phy !== '1M' && !p.crcOk) continue;        // at the wrong speed nearly everything fails: only a packet that checks is one
        p.t = t; p.channel = ch; p.mhz = mhz; if (pass.phy !== '1M') { p.phy = pass.phy; detections++; }
        // packet spans AA (32 symbols) + PDU + CRC (p.bits symbols) from p.s0
        Object.assign(p, measure(i, q, p.s0 ?? 0, 32 + (p.bits || 0), noise));
        // The mean frequency over the packet, against where this board thinks the channel is. It holds the board's
        // tuning error and the sender's, plus a part that depends on the packet's own bits; two boards that decode
        // the same packet share the last two, so the difference between them is the difference in their tuning.
        { const a = Math.max(1, p.s0 ?? 0), b = Math.min(d.length, a + (32 + (p.bits || 0)) * SPS); if (b - a >= 64) { let sum = 0; for (let k = a; k < b; k++) sum += d[k]; p.meanKHz = +(sum / (b - a) * pass.out / (2 * Math.PI) / 1000).toFixed(2); } }
        p.s0 = Math.round((p.s0 ?? 0) * OUT_RATE / pass.out);       // where it began, in 4 MS/s samples whatever the pass
        if (p.phy && p.fields) p.fields.phy = p.phy;
        packets.push(p);
        if (packets.length >= maxPackets) return { packets, detections, crcFails };
      }
    }
  }
  return { packets, detections, crcFails };
}

function scanChannel(dRaw, channel) {
  const d = smooth(dRaw);
  // 1) every AA hit at every sample phase, with its correlation margin
  const cands = [];
  for (let phase = 0; phase < SPS; phase++) {
    const { n, at } = bitsAt(d, phase);
    if (n < 80) continue;
    for (let j0 = 0; j0 + 32 <= n; j0++) {
      // unbiased threshold: midway between the mean of the AA's 1-symbols
      // and the mean of its 0-symbols (the AA is not bit-balanced)
      let s1 = 0, s0sum = 0;
      for (let k = 0; k < 32; k++) { if (AA_BITS[k]) s1 += at(j0 + k); else s0sum += at(j0 + k); }
      const m = (s1 / N1 + s0sum / N0) / 2;
      let errs = 0, margin = 0;
      for (let k = 0; k < 32; k++) {
        const v = at(j0 + k) - m;
        errs += (v > 0 ? 1 : 0) ^ AA_BITS[k];
        margin += AA_BITS[k] ? v : -v;
      }
      if (errs <= MAX_ERRS) cands.push({ phase, j0, s0: phase + j0 * SPS, m, margin });
    }
  }
  // 2) cluster hits that point at the same packet (within 2 symbols)
  cands.sort((a, b) => a.s0 - b.s0);
  const clusters = [];
  for (const c of cands) {
    const last = clusters[clusters.length - 1];
    if (last && c.s0 - last[last.length - 1].s0 <= 2 * SPS) last.push(c);
    else clusters.push([c]);
  }
  // 3) decode each cluster once, best correlation first
  const packets = []; let detections = 0, crcFails = 0;
  for (const cl of clusters) {
    detections++;
    cl.sort((a, b) => b.margin - a.margin);
    let truncated = null, decoded = false;
    for (const c of cl) {
      const r = readPdu(d, c.phase, c.j0 + 32, c.m, channel);
      if (!r) continue;
      r.s0 = c.s0;                               // AA start sample, for power/SNR
      if (r.crcOk) { packets.push(r); decoded = true; break; }
      if (r.truncated && !truncated) truncated = r;
    }
    if (!decoded) {
      if (truncated) packets.push(truncated);
      else crcFails++;
    }
  }
  return { packets, detections, crcFails };
}

const AUX_PHY = ['1M', '2M', 'coded (long range)'];
/**
 * The payload of an extended advertising PDU (type 7: ADV_EXT_IND on 37 to 39, AUX_ADV_IND and its relatives on the
 * other channels; Core Vol 6 Part B 2.3.4). Returns null when the header does not fit the payload.
 * { mode, advA, targetA, adi: { set, dataId }, aux: { channel, mhz, phy, offsetUs }, txPower, periodic, data (the advertising data after the header) }
 */
export function parseExtended(payload) {
  if (payload.length < 1) return null;
  const hlen = payload[0] & 0x3f, mode = payload[0] >> 6; if (1 + hlen > payload.length) return null;
  const out = { mode: ['not connectable, not scannable', 'connectable', 'scannable', 'reserved'][mode], advA: null, targetA: null, adi: null, aux: null, txPower: null, periodic: false, data: payload.subarray(1 + hlen) };
  if (hlen === 0) return out;
  const flags = payload[1]; let k = 2; const end = 1 + hlen, need = n => { if (k + n > end) throw new Error('short'); const at = k; k += n; return at; };
  try {
    if (flags & 0x01) out.advA = macStr(payload.subarray(need(6), k));
    if (flags & 0x02) out.targetA = macStr(payload.subarray(need(6), k));
    if (flags & 0x04) need(1);                                                    // CTEInfo
    if (flags & 0x08) { const a = need(2), v = payload[a] | (payload[a + 1] << 8); out.adi = { dataId: v & 0x0fff, set: v >> 12 }; }
    if (flags & 0x10) { const a = need(3), ch = payload[a] & 0x3f, units = payload[a] & 0x80 ? 300 : 30, off = payload[a + 1] | ((payload[a + 2] & 0x1f) << 8); out.aux = { channel: ch, mhz: channelMHz(ch), phy: AUX_PHY[payload[a + 2] >> 5] ?? 'reserved', offsetUs: off * units }; }
    if (flags & 0x20) { need(18); out.periodic = true; }                          // SyncInfo: periodic advertising follows
    if (flags & 0x40) out.txPower = (payload[need(1)] << 24) >> 24;
  } catch { return null; }
  return out;
}
const extSummary = e => [e.aux ? `continues on channel ${e.aux.channel}${e.aux.mhz ? ` (${e.aux.mhz} MHz)` : ''}, ${e.aux.phy}, ${e.aux.offsetUs >= 1000 ? (e.aux.offsetUs / 1000).toFixed(1) + ' ms' : e.aux.offsetUs + ' µs'} later` : null,
  e.adi ? `set ${e.adi.set}` : null, e.periodic ? 'periodic advertising follows' : null, e.mode !== 'not connectable, not scannable' ? e.mode : null].filter(Boolean).join(' · ');

function readPdu(d, phase, jStart, thresh, channel) {
  const { n, at } = bitsAt(d, phase);
  const avail = n - jStart;
  if (avail < 16) return null;
  const take = Math.min(avail, (2 + 255 + 3) * 8);
  const bits = new Uint8Array(take);
  for (let k = 0; k < take; k++) bits[k] = at(jStart + k) > thresh ? 1 : 0;
  return pduFromBits(bits, channel);
}

/**
 * A PDU from its bits as received (whitened, at least the 16 of the header), in the order sent: dewhitened here, its
 * CRC checked, its contents read. Bits that stop before the packet's end give a truncated result. Changes `bits`.
 */
export function pduFromBits(bits, channel) {
  const take = bits.length; if (take < 16) return null;
  whitenBits(bits, channel);
  const byteAt = o => { let b = 0; for (let i = 0; i < 8; i++) b |= bits[o * 8 + i] << i; return b; };
  const h0 = byteAt(0), len = byteAt(1);
  const needBits = (2 + len + 3) * 8;
  const pduType = h0 & 0x0f;
  // on the 37 other channels type 7 is the continuation of an extended advertisement, 3 and 5 the requests made to it
  const name = channel < 37 ? ({ 7: 'AUX_ADV_IND', 3: 'AUX_SCAN_REQ', 5: 'AUX_CONNECT_REQ' }[pduType] || '0x' + pduType.toString(16)) : PDU_TYPES[pduType] || '0x' + pduType.toString(16);
  const base = { pduType, type: name, len, bits: needBits };
  if (needBits > take) {
    return { ...base, crcOk: false, truncated: true, addr: null, fields: {}, raw: null };
  }
  const pdu = new Uint8Array(2 + len);
  for (let o = 0; o < pdu.length; o++) pdu[o] = byteAt(o);
  // CRC is transmitted MSB first
  let crcRx = 0;
  for (let k = 0; k < 24; k++) crcRx = (crcRx << 1) | bits[(2 + len) * 8 + k];
  const crcOk = crc24(pdu) === (crcRx >>> 0);
  if (!crcOk) return { ...base, crcOk: false, truncated: false, addr: null, fields: {}, raw: null };
  const txAdd = (h0 >> 6) & 1;
  let addr = null, fields = {};
  const payload = pdu.subarray(2);
  if ([0, 1, 2, 4, 6].includes(pduType) && len >= 6) {
    addr = macStr(payload.subarray(0, 6));
    fields = parseAdFields(payload.subarray(6));
  } else if (pduType === 3 && len >= 12) {               // SCAN_REQ: ScanA + AdvA
    addr = macStr(payload.subarray(6, 12));
  } else if (pduType === 7) {                            // extended advertising: a header of optional parts, then the advertising data
    const ext = parseExtended(payload);
    if (ext) {
      addr = ext.advA; fields = parseAdFields(ext.data);
      const { data: _data, ...shown } = ext; fields.ext = shown; if (ext.txPower != null && fields.txPower == null) fields.txPower = ext.txPower;
      // the Info column: what the advertisement says where it says anything, then where it continues
      const said = [fields.name && `“${fields.name}”`, fields.payload ? fields.payload.text : fields.company].filter(Boolean).join(' · '), where = extSummary(ext);
      fields.summary = [said, where].filter(Boolean).join(' · ') || 'extended advertisement';
    }
  }
  return { ...base, crcOk: true, truncated: false, addr, txAdd, fields, raw: hex(pdu), crc: crcRx >>> 0 };
}
