// SPDX-License-Identifier: GPL-3.0-only
/**
 * ANT+: heart-rate straps, bike power meters, speed and cadence sensors,
 * trainers. GFSK at 1 Mbit/s on one frequency, 2457 MHz. A sensor sends one
 * short packet a few times a second (a heart-rate strap about four).
 *
 * The radio layer of ANT is not published by its owner. What is used here is
 * what others have measured and written up (R. Cayre and others, "ESPwn32",
 * WOOT 2023, and the description in the WHAD project):
 *
 *   preamble 1 byte | network 2 bytes | device number 2 | device type 1 |
 *   transmission type 1 | flags 1 | payload 8 | CRC 2
 *
 * The two network bytes are worked out from the network key; for ANT+ they
 * are A6 C5, and they are what the decoder looks for. The CRC is CRC-16/CCITT
 * started at FFFF over everything from the network bytes to the payload.
 *
 * Those descriptions come from receivers that hand bytes over in their own
 * bit order, and do not say which bit goes on the air first. Rather than
 * guess, the decoder tries the orders that fit them (which bit of a byte is
 * first, which network byte is first, which CRC byte is first) and takes a
 * packet only when its CRC is right in one of them. The order that fitted is
 * kept with the packet (fields.variant), so the first real sensor decoded
 * says which it is, and the others can then be removed.
 *
 * What is read from the payload: the heart rate of a heart-rate sensor, and
 * power and cadence from a power meter's main page. Other device types are
 * named and their eight bytes shown.
 *
 * Not read: ANT on other networks (other network bytes, other frequencies),
 * and ANT-FS file transfer.
 */
import { channelize, fmDemod, burstBits, powerRange } from './dsp.js';

export const ANT_PLUS_MHZ = 2457;
const OUT_RATE = 4e6, SPS = 4, CUTOFF = 0.6e6, BYTES = 17;      // network bytes to CRC

export const DEVICE_TYPES = { 11: 'bike power', 15: 'multi-sport speed and distance', 16: 'controls', 17: 'fitness equipment', 18: 'blood pressure', 19: 'geocache', 20: 'light electric vehicle', 25: 'environment', 26: 'racquet', 27: 'control hub',
  31: 'muscle oxygen', 34: 'shifting', 35: 'bike radar', 36: 'bike light', 40: 'bike aero', 115: 'dropper seatpost', 116: 'suspension', 119: 'weight scale', 120: 'heart rate', 121: 'bike speed and cadence', 122: 'bike cadence', 123: 'bike speed', 124: 'stride-based speed and distance' };

/** CRC-16/CCITT from 0xFFFF over bytes, most significant bit of each byte first. */
export function crc16(bytes, n = bytes.length) { let c = 0xffff; for (let k = 0; k < n; k++) { c ^= bytes[k] << 8; for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; }
const rev8 = x => { let r = 0; for (let k = 0; k < 8; k++) r |= ((x >> k) & 1) << (7 - k); return r; };
const rev16 = x => (rev8(x & 0xff) << 8) | rev8(x >> 8);

// The orders tried. first: which bit of a byte is sent first. net: the network bytes in the order sent.
// crc: how the two CRC bytes relate to the value ('be' high byte first, 'le' low byte first); 'air' computes the
// CRC over the bits in the order sent whatever the byte order (the same thing as 'bytes' when the high bit is first).
export const VARIANTS = [];
for (const first of ['msb', 'lsb']) for (const net of [[0xa6, 0xc5], [0xc5, 0xa6]]) for (const crc of ['be', 'le']) for (const over of first === 'msb' ? ['bytes'] : ['bytes', 'air'])
  VARIANTS.push({ first, net, crc, over, name: `${first}-first, network ${net.map(b => b.toString(16)).join(' ')}, crc ${crc}${over === 'air' ? ' over air bits' : ''}` });
const syncBits = v => { const out = []; for (const byte of v.net) for (let k = 0; k < 8; k++) out.push(v.first === 'msb' ? (byte >> (7 - k)) & 1 : (byte >> k) & 1); return out; };
const SYNCS = []; for (const v of VARIANTS) { const key = syncBits(v).join(''); let s = SYNCS.find(x => x.key === key); if (!s) SYNCS.push(s = { key, bits: syncBits(v), variants: [] }); s.variants.push(v); }

/** Bits of a packet (network bytes to CRC) as sent, for a variant: what a transmitter of that kind would put on the air. For tests and for telling variants apart. */
export function packetBits(variant, { device = 1, type = 120, trans = 1, flags = 0, payload = [0, 0, 0, 0, 0, 0, 0, 0] } = {}) {
  const body = [...variant.net, device & 0xff, device >> 8, type, trans, flags, ...payload];
  let c = crc16(variant.over === 'air' ? body.map(rev8) : body); if (variant.over === 'air') c = rev16(c);
  const bytes = [...body, ...(variant.crc === 'be' ? [c >> 8, c & 0xff] : [c & 0xff, c >> 8])], bits = [];
  for (const byte of bytes) for (let k = 0; k < 8; k++) bits.push(variant.first === 'msb' ? (byte >> (7 - k)) & 1 : (byte >> k) & 1);
  const pre = []; for (let k = 0; k < 8; k++) pre.unshift(k % 2 ? bits[0] : 1 - bits[0]);           // alternates into the first bit
  return Uint8Array.from([...pre, ...bits]);
}

/** Read a packet from bits that begin at the first network bit. Returns { variant, device, type, pairing, trans, flags, payload } or null when no order gives a right CRC. */
export function readPacket(bits, variants = VARIANTS) {
  if (bits.length < BYTES * 8) return null;
  for (const v of variants) {
    const bytes = new Uint8Array(BYTES); for (let o = 0; o < BYTES; o++) { let x = 0; for (let k = 0; k < 8; k++) x |= bits[o * 8 + k] << (v.first === 'msb' ? 7 - k : k); bytes[o] = x; }
    if (bytes[0] !== v.net[0] || bytes[1] !== v.net[1]) continue;
    let c = crc16(v.over === 'air' ? bytes.subarray(0, 15).map(rev8) : bytes, 15); if (v.over === 'air') c = rev16(c);
    const got = v.crc === 'be' ? (bytes[15] << 8) | bytes[16] : (bytes[16] << 8) | bytes[15];
    if (c !== got) continue;
    return { variant: v.name, device: bytes[2] | (bytes[3] << 8), type: bytes[4] & 0x7f, pairing: !!(bytes[4] & 0x80), trans: bytes[5], flags: bytes[6], payload: bytes.slice(7, 15), bytes };
  }
  return null;
}

/** What the eight payload bytes say, for the device types read: { text, ...values } or null. */
export function readPayload(type, p) {
  if (type === 120) return p[7] ? { heartRate: p[7], beats: p[6], text: `${p[7]} beats a minute` } : null;
  if (type === 11 && p[0] === 0x10) { const watts = p[6] | (p[7] << 8), cadence = p[3] === 0xff ? null : p[3]; return { watts, cadence, text: `${watts} W${cadence != null ? `, ${cadence} rpm` : ''}` }; }
  return null;
}

/**
 * @param frame { iq, rateHz, centerHz, t }
 * options.mhz: the frequency to look on (default 2457, ANT+)
 */
export function decodeAnt(frame, ctx, { maxPackets = 8, mhz = ANT_PLUS_MHZ } = {}) {
  const { iq, rateHz, centerHz, t } = frame, packets = []; let detections = 0, crcFails = 0;
  const off = mhz * 1e6 - centerHz;
  if (rateHz % OUT_RATE !== 0 || Math.abs(off) > rateHz / 2 - 0.9e6) return { packets, detections, crcFails };
  const { i, q } = ctx ? ctx.channel(off, OUT_RATE, CUTOFF) : channelize(iq, rateHz, off, OUT_RATE, CUTOFF), { floor, top } = powerRange(i, q, 16 * SPS);
  if (top < floor * 4) return { packets, detections, crcFails };
  const d = fmDemod(i, q), seen = [];
  for (let phase = 0; phase < SPS; phase++) {
    for (const burst of burstBits(d, i, q, phase, SPS, floor, 100, 144).bursts) {
      const b = burst.bits;
      for (let at = 6; at + 16 <= b.length; at++) {
        for (const sync of SYNCS) {
          let k = 0; while (k < 16 && b[at + k] === sync.bits[k]) k++; if (k < 16) continue;
          let alt = 0; for (let j = 1; j <= 6; j++) if (b[at - j] !== b[at - j + 1]) alt++; if (alt < 5) continue;       // the radio's preamble: alternating bits before the network bytes
          const s0 = phase + (burst.from + at) * SPS, prev = seen.find(o => Math.abs(o.s0 - s0) <= 2 * SPS);
          if (prev?.r) continue;
          const r = at + BYTES * 8 <= b.length ? readPacket(b.subarray(at, at + BYTES * 8), sync.variants) : null;
          if (prev) { if (r) { prev.r = r; prev.s0 = s0; } } else seen.push({ s0, r, cut: at + BYTES * 8 > b.length && burst.from + b.length >= Math.floor((i.length - phase - 2) / SPS) - 3 });
        }
      }
    }
  }
  const hex = a => [...a].map(x => x.toString(16).padStart(2, '0')).join('');
  for (const o of seen) {
    detections++;
    if (!o.r) { if (!o.cut) crcFails++; continue; }
    const r = o.r, len = BYTES * 8 * SPS; let sig = 0, m = 0, mean = 0; for (let k = o.s0; k < Math.min(i.length, o.s0 + len); k++) { sig += i[k] * i[k] + q[k] * q[k]; mean += d[k]; m++; } sig /= Math.max(1, m); mean /= Math.max(1, m);
    const kind = DEVICE_TYPES[r.type] || `device type ${r.type}`, said = readPayload(r.type, r.payload);
    packets.push({
      channel: mhz - 2400, mhz, type: 'ANT+ ' + kind, addr: 'ant-' + r.device, len: 8, crcOk: true, truncated: false, raw: hex(r.bytes), s0: o.s0, bits: BYTES * 8, t,
      rssiDbfs: +(10 * Math.log10(Math.max(sig, 1e-12))).toFixed(1), snrDb: +(10 * Math.log10(Math.max(sig - floor, 1e-12) / floor)).toFixed(1), meanKHz: +(mean * OUT_RATE / (2 * Math.PI) / 1000).toFixed(1),
      fields: { proto: 'ANT+', deviceNumber: r.device, deviceType: r.type, kind, pairing: r.pairing, transmissionType: r.trans, flags: r.flags, payload: hex(r.payload), variant: r.variant, ...(said || {}),
        summary: `${kind} · ${said ? said.text : hex(r.payload)}${r.pairing ? ' · pairing' : ''}` },
    });
    if (packets.length >= maxPackets) break;
  }
  return { packets, detections, crcFails };
}
