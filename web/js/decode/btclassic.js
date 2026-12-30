// SPDX-License-Identifier: GPL-3.0-only
/**
 * Bluetooth Classic (BR/EDR): headsets, speakers, car kits, keyboards. GFSK
 * at 1 Mbit/s on 79 channels, 2402 to 2480 MHz, changing channel 1600 times a
 * second (3200 while looking for or calling another device).
 *
 * What is read: the access code that starts every packet (Bluetooth Core
 * Vol 2 Part B 6.3):
 *
 *   preamble 4 bits | sync word 64 bits | trailer 4 bits (when a header follows)
 *
 * The sync word is made from the lower 24 bits of a device's address, the LAP:
 * the LAP and six fixed bits are the 30 information bits of a (64,30) block
 * code, and the other 34 bits are its parity. So no address has to be known
 * beforehand. At every bit position the decoder takes the 24 bits where a LAP
 * would be, works out the sync word that LAP would give, and compares. A match
 * is a packet, and its LAP is the part of the address every packet carries: of
 * the master of the link, or a reserved value while devices search for each
 * other (9E8B33 is the general inquiry).
 *
 * What is not read: anything after the access code. The header is scrambled
 * with the master's clock and checked with the next 8 bits of its address,
 * neither of which is in the packet; a capture holds one or two packets of a
 * link that has already moved on. So this shows that Bluetooth Classic devices
 * are near, how many, how strong and on which channels, and nothing they send.
 *
 * A capture covers as many channels as its span is megahertz wide, so the
 * share of packets caught is about span / 79.
 */
import { channelize, fmDemod, burstBits, powerRange } from './dsp.js';

export const BT_CHANNELS = Array.from({ length: 79 }, (_, ch) => ({ ch, mhz: 2402 + ch }));
const OUT_RATE = 4e6, SPS = 4, CUTOFF = 0.6e6;

// ---- the sync word ----
// Bit k of a sync word is the k-th bit sent. Bits 0 to 33 are parity, 34 to 57 the LAP (its lowest bit first),
// 58 to 63 are 001101 when the LAP's top bit is 0 and 110010 when it is 1.
const PN = 0x83848d96bbcc54fcn, GEN = 0o260534236651n;                 // Core Vol 2 Part B 6.3.3.1: p, and g(D) with its highest power leftmost

/** The sync word of a LAP as a BigInt (bit k = k-th bit on the air). The specification's own steps, used once to build the table below. */
export function syncWordSlow(lap) {
  const a23 = (lap >> 23) & 1;
  let info = BigInt(lap & 0xffffff); const tail = a23 ? [1, 1, 0, 0, 1, 0] : [0, 0, 1, 1, 0, 1];
  tail.forEach((b, k) => { if (b) info |= 1n << BigInt(24 + k); });
  const x = info ^ (PN >> 34n);                                        // the information, scrambled with p34..p63
  let rem = x << 34n;                                                  // parity = remainder of D^34 x(D) by g(D)
  for (let k = 63n; k >= 34n; k--) if ((rem >> k) & 1n) rem ^= GEN << (k - 34n);
  return ((x << 34n) | rem) ^ PN;
}
// The sync word is the LAP's bits put through steps that only add (exclusive or), so the word for any LAP is the
// word for LAP 0 with one fixed pattern added for each bit that is set.
const split = v => [Number(v & 0xffffffffn) >>> 0, Number(v >> 32n) >>> 0];
const BASE = split(syncWordSlow(0)), ROWS = Array.from({ length: 24 }, (_, k) => split(syncWordSlow(1 << k) ^ syncWordSlow(0)));
/** The sync word of a LAP as [low 32 bits, high 32 bits]. */
export function syncWord(lap) { let lo = BASE[0], hi = BASE[1]; for (let k = 0; k < 24; k++) if ((lap >> k) & 1) { lo ^= ROWS[k][0]; hi ^= ROWS[k][1]; } return [lo >>> 0, hi >>> 0]; }
const ones = v => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

/** Reserved LAPs: 9E8B00 to 9E8B3F are for inquiry (devices looking for others), 9E8B33 for the general one. */
export const lapKind = lap => (lap === 0x9e8b33 ? 'general inquiry' : (lap & 0xffffc0) === 0x9e8b00 ? 'inquiry' : 'device');

/**
 * Look for access codes in bits (one per element, in the order sent). Returns [{ at (index of the sync word's
 * first bit), lap, errors }]. A position counts when the six fixed bits fit the LAP's top bit and, of the 34 parity
 * bits and the four preamble bits before them (0101 or 1010, ending opposite to the sync word's first bit), at most
 * maxErrors differ from what that LAP gives. By chance that happens about once in 10^11 positions at one error.
 */
export function findAccessCodes(bits, maxErrors = 1) {
  const out = [], n = bits.length; if (n < 68) return out;
  let lo = 0, hi = 0;                                                  // the last 64 bits: lo holds the first 32 sent
  for (let k = 0; k < n; k++) {
    lo = ((lo >>> 1) | ((hi & 1) << 31)) >>> 0; hi = ((hi >>> 1) | (bits[k] << 31)) >>> 0;
    if (k < 67) continue;
    const top = hi >>> 26, a23 = (hi >>> 25) & 1; if (top !== (a23 ? 0b010011 : 0b101100)) continue;       // bits 58..63, bit 58 lowest
    const lap = (hi >>> 2) & 0xffffff, want = syncWord(lap); let errors = ones(lo ^ want[0]) + ones((hi ^ want[1]) & 3);
    if (errors > maxErrors) continue;
    const at = k - 63, b0 = want[0] & 1;
    errors += (bits[at - 1] === b0) + (bits[at - 2] !== b0) + (bits[at - 3] === b0) + (bits[at - 4] !== b0);
    if (errors <= maxErrors) out.push({ at, lap, errors });
  }
  return out;
}

/**
 * @param frame { iq, rateHz, centerHz, t }
 * options.channels: MHz to look at (default: every channel inside the span)
 */
export function decodeBtClassic(frame, ctx, { maxPackets = 16, channels = null, maxErrors = 1 } = {}) {
  const { iq, rateHz, centerHz, t } = frame, packets = []; let detections = 0;
  if (rateHz % OUT_RATE !== 0) return { packets, detections, crcFails: 0 };
  const where = (channels ? channels.map(mhz => ({ ch: mhz - 2402, mhz })) : BT_CHANNELS).filter(c => Math.abs(c.mhz * 1e6 - centerHz) <= rateHz / 2 - 0.9e6);
  for (const { ch, mhz } of where) {
    const off = mhz * 1e6 - centerHz, { i, q } = ctx ? ctx.channel(off, OUT_RATE, CUTOFF) : channelize(iq, rateHz, off, OUT_RATE, CUTOFF), n = i.length;
    // is anything there? power over 16 µs stretches: the strongest against the quiet quarter
    const blk = 16 * SPS, { floor, top } = powerRange(i, q, blk);
    if (top < floor * 4) continue;
    const d = fmDemod(i, q), seen = [];
    for (let phase = 0; phase < SPS; phase++) {
      // bits burst by burst, each with its own line between 0 and 1 (a sync word can hold long runs of one value)
      const hits = [];
      for (const burst of burstBits(d, i, q, phase, SPS, floor, 66).bursts) for (const hit of findAccessCodes(burst.bits, maxErrors)) hits.push({ ...hit, at: hit.at + burst.from });
      for (const hit of hits) {
        const s0 = phase + hit.at * SPS; let sig = 0; for (let k = s0; k < s0 + 64 * SPS; k++) sig += i[k] * i[k] + q[k] * q[k]; sig /= 64 * SPS;
        if (sig < floor * 3) continue;                                                           // a match in the noise between packets is chance
        const prev = seen.find(o => Math.abs(o.s0 - s0) <= 2 * SPS && o.lap === hit.lap);
        if (prev) { if (hit.errors < prev.errors || (hit.errors === prev.errors && sig > prev.sig)) Object.assign(prev, { s0, sig, errors: hit.errors, phase, at: hit.at }); continue; }
        // does the packet go on after the access code? 68 bits and silence is an ID packet (inquiry, paging); otherwise a header and perhaps data follow
        let end = s0 + 64 * SPS; while (end + blk <= n) { let s = 0; for (let k = end; k < end + blk; k++) s += i[k] * i[k] + q[k] * q[k]; if (s / blk < Math.max(floor * 3, sig * 0.25)) break; end += blk; }
        let mean = 0; for (let k = s0; k < s0 + 64 * SPS; k++) mean += d[k]; mean /= 64 * SPS;
        seen.push({ s0, sig, lap: hit.lap, errors: hit.errors, phase, at: hit.at, us: Math.round((end - s0) / SPS) + 4, cut: end + blk > n, meanKHz: +(mean * OUT_RATE / (2 * Math.PI) / 1000).toFixed(1) });
      }
    }
    for (const o of seen) {
      detections++;
      const lap = o.lap.toString(16).toUpperCase().padStart(6, '0'), kind = lapKind(o.lap), id = o.us <= 84;
      const type = kind !== 'device' ? (id ? 'Inquiry' : 'Inquiry reply') : id ? 'ID' : 'Packet';
      packets.push({
        channel: ch, mhz, type, addr: 'bt-' + lap, len: null, crcOk: true, truncated: false, raw: lap.toLowerCase(), s0: o.s0, bits: 64, t,
        rssiDbfs: +(10 * Math.log10(Math.max(o.sig, 1e-12))).toFixed(1), snrDb: +(10 * Math.log10(Math.max(o.sig - floor, 1e-12) / floor)).toFixed(1), meanKHz: o.meanKHz,
        fields: { proto: 'Bluetooth Classic', lap, kind, syncErrors: o.errors, airUs: o.cut ? null : o.us,
          summary: (kind === 'general inquiry' ? 'a device is looking for others (general inquiry)' : kind === 'inquiry' ? 'a device is looking for others (limited or dedicated inquiry)' : 'a link; these six digits end its master\'s address')
            + (id ? ' · access code only' : o.cut ? ' · runs past the capture' : ` · ${o.us} µs on the air`) + (o.errors ? ` · ${o.errors} bit corrected` : '') },
      });
      if (packets.length >= maxPackets) return { packets, detections, crcFails: 0 };
    }
  }
  return { packets, detections, crcFails: 0 };
}
