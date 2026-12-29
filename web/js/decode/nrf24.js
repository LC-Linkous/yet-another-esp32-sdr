// SPDX-License-Identifier: GPL-3.0-only
/**
 * nRF24-style links (Nordic Enhanced ShockBurst): wireless mice and keyboards
 * of the pre-Bluetooth kind, toy and model radio control, many small sensor
 * and hobby links. GFSK at 1 or 2 Mbit/s on any whole megahertz from 2400 to
 * 2525.
 *
 * On the air (nRF24L01+ product specification, 7.3):
 *
 *   preamble 1 byte | address 3 to 5 bytes | control 9 bits | payload 0 to 32 bytes | CRC 1 or 2 bytes
 *
 * everything most significant bit first. The preamble is 0xAA or 0x55,
 * whichever continues the alternation into the address's first bit. The
 * control field is 6 bits of payload length, 2 of packet number and a
 * no-acknowledge flag. The CRC is x^16 + x^12 + x^5 + 1 from 0xFFFF (or
 * x^8 + x^2 + x + 1 from 0xFF) over address, control and payload.
 *
 * There is no sync word to look for: the address is the sync word, and it
 * is not known beforehand. So the decoder goes by energy. It finds where a
 * burst begins and ends on a channel, and takes it for a packet only if all
 * of these hold: a preamble that alternates; a length field that makes the
 * packet exactly as long as the burst was; and a CRC that is right. Other
 * signals on the same frequencies fail one of the three.
 *
 * Not read: the older fixed-length ShockBurst format (no control field), the
 * 250 kbit/s rate, and links set to the one-byte CRC.
 */
import { channelize, fmDemod } from './dsp.js';

export const NRF_CHANNELS = Array.from({ length: 126 }, (_, ch) => ({ ch, mhz: 2400 + ch }));
const PASSES = [{ rate: '1M', out: 4e6, cutoff: 0.6e6 }, { rate: '2M', out: 8e6, cutoff: 1.2e6 }], SPS = 4;

export function crc16(bits, n = bits.length) { let c = 0xffff; for (let i = 0; i < n; i++) { const fb = ((c >> 15) & 1) ^ bits[i]; c = (c << 1) & 0xffff; if (fb) c ^= 0x1021; } return c; }
export function crc8(bits, n = bits.length) { let c = 0xff; for (let i = 0; i < n; i++) { const fb = ((c >> 7) & 1) ^ bits[i]; c = (c << 1) & 0xff; if (fb) c ^= 0x07; } return c; }
const num = (bits, at, n) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | bits[at + i]; return v; };

/**
 * Try to read one packet from bits that start at a preamble's first bit. burstBits: how many bit times the burst
 * lasted, to within a few. Returns { address, addressBytes, length, pid, noAck, payload (Uint8Array), crcBytes } or null.
 */
export function readPacket(bits, burstBits, slack = 5, shortCrc = false) {
  if (bits.length < 8 + 24 + 9 + 8) return null;
  // the preamble alternates, and the address's first bit goes on alternating after it. The very first bit is not
  // asked to: the transmitter is still coming up to power in it.
  for (let k = 2; k <= 8; k++) if (bits[k] === bits[k - 1]) return null;
  // The one-byte CRC is only tried when asked for: eight bits are too few to tell a packet from noise when the address
  // is not known (random bursts passed about once in 200000), and the links this is for use two bytes.
  for (const addressBytes of [5, 4, 3]) for (const crcBytes of shortCrc ? [2, 1] : [2]) {
    const a = 8, ctl = a + addressBytes * 8; if (ctl + 9 > bits.length) continue;
    const length = num(bits, ctl, 6); if (length > 32) continue;
    const end = ctl + 9 + length * 8, total = end + crcBytes * 8; if (total > bits.length || Math.abs(total - burstBits) > slack) continue;
    const body = bits.subarray(a, end), got = num(bits, end, crcBytes * 8);
    if (got !== (crcBytes === 2 ? crc16(body) : crc8(body))) continue;
    const payload = new Uint8Array(length); for (let i = 0; i < length; i++) payload[i] = num(bits, ctl + 9 + i * 8, 8);
    const address = []; for (let i = 0; i < addressBytes; i++) address.push(num(bits, a + i * 8, 8));
    return { address, addressBytes, length, pid: num(bits, ctl + 6, 2), noAck: !!bits[ctl + 8], payload, crcBytes, totalBits: total };
  }
  return null;
}

/**
 * Where the energy is, cheaply: for each whole megahertz of the span, the strongest short stretch of the capture.
 * Each stretch is four pieces of one microsecond; a piece is summed in step with the channel's frequency (one
 * megahertz wide, as a packet is) and the pieces' powers are added, since the signal's own frequency shifts
 * turn its phase over anything longer.
 */
function busyChannels(iq, rateHz, centerHz, limit) {
  const n = iq.length >> 1, lo = Math.ceil((centerHz - rateHz / 2 + 1e6) / 1e6), hi = Math.floor((centerHz + rateHz / 2 - 1e6) / 1e6), out = [], piece = Math.max(4, Math.round(rateHz / 1e6)), hop = 16 * piece;
  for (let mhz = lo; mhz <= hi; mhz++) {
    if (mhz < 2400 || mhz > 2525) continue;
    const w = -2 * Math.PI * (mhz * 1e6 - centerHz) / rateHz, cw = Math.cos(w), sw = Math.sin(w); let best = 0;
    for (let b = 0; b + 4 * piece <= n; b += hop) {
      let p = 0;
      for (let part = 0; part < 4; part++) { let re = 0, im = 0, c = 1, sn = 0; const a = b + part * piece; for (let k = 0; k < piece; k++) { const x = iq[2 * (a + k)], y = iq[2 * (a + k) + 1]; re += x * c - y * sn; im += x * sn + y * c; const c2 = c * cw - sn * sw; sn = c * sw + sn * cw; c = c2; } p += re * re + im * im; }
      if (p > best) best = p;
    }
    out.push({ mhz, p: best });
  }
  const sorted = out.map(o => o.p).sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.3)] || 0;
  return out.filter(o => o.p > floor * 4).sort((a, b) => b.p - a.p).slice(0, limit);
}

/**
 * @param frame { iq, rateHz, centerHz, t }
 * options.channels: MHz to look at instead of choosing by energy (for tests and for a known link)
 */
export function decodeNrf24(frame, ctx, { maxPackets = 8, channels = null, maxChannels = 3 } = {}) {
  const { iq, rateHz, centerHz, t } = frame, packets = []; let detections = 0, crcFails = 0;
  // with a step of 1 a thinned look aliases, so the ranking is only used to choose where to spend the real work
  const where = channels ? channels.map(mhz => ({ mhz })) : rateHz <= 8e6 ? NRF_CHANNELS.filter(c => Math.abs(c.mhz * 1e6 - centerHz) <= rateHz / 2 - 1e6) : busyChannels(iq, rateHz, centerHz, maxChannels);
  for (const { mhz } of where) {
    const off = mhz * 1e6 - centerHz;
    for (const pass of PASSES) {
      if (rateHz % pass.out !== 0 || Math.abs(off) > rateHz / 2 - pass.out / 4) continue;
      const { i, q } = ctx ? ctx.channel(off, pass.out, pass.cutoff) : channelize(iq, rateHz, off, pass.out, pass.cutoff), n = i.length;
      // bursts: stretches where the power, smoothed over two bits, stands well over the channel's floor
      const pow = new Float32Array(n); let acc = 0; const w = 2 * SPS; for (let k = 0; k < n; k++) { acc += i[k] * i[k] + q[k] * q[k]; if (k >= w) acc -= i[k - w] * i[k - w] + q[k - w] * q[k - w]; pow[k] = acc / w; }
      const sorted = Float32Array.from(pow).sort(), floor = sorted[Math.floor(n * 0.25)], top = sorted[Math.floor(n * 0.995)]; if (top < floor * 8) continue;
      const thr = Math.max(floor * 5, top * 0.25), d = fmDemod(i, q);
      for (let k = w; k < n; k++) {
        if (pow[k] < thr) continue;
        let e = k; while (e < n && pow[e] >= thr) e++;
        const start = k - w + 1, lenBits = (e - k - w * 0.5) / SPS; k = e;
        if (lenBits < 8 + 24 + 9 + 8 - 6 || lenBits > 8 + 40 + 9 + 256 + 16 + 8 || e >= n - 2) continue;   // not a packet's length, or cut off by the capture's end
        // bits at every sample phase and a few starting points round where the power came up
        let found = null, preamble = false;
        for (let s0 = Math.max(1, start - 2 * SPS); s0 <= start + 3 * SPS && !found; s0++) {
          const nb = Math.min(Math.floor((n - s0) / SPS), Math.ceil(lenBits) + 8); if (nb < 49) continue;
          // the preamble's own mean is the dividing line between 0 and 1: it alternates, so that mean is the carrier, whatever its offset
          // each bit is judged on the middle three of its four samples together: with this modulation's small frequency
          // shift an alternating run barely swings, and one sample alone is too easily tipped by noise
          const val = b => { const c = s0 + b * SPS + (SPS >> 1); return d[c - 1] + d[c] + (d[c + 1] || 0); };
          let mid = 0; for (let b = 1; b <= 8; b++) mid += val(b); mid /= 8;                // seven preamble bits and the address's first: four of each kind
          const bits = new Uint8Array(nb); for (let b = 0; b < nb; b++) bits[b] = val(b) > mid ? 1 : 0;
          let alt = true; for (let b = 2; b <= 8; b++) if (bits[b] === bits[b - 1]) { alt = false; break; }
          if (!alt) continue; preamble = true;
          const r = readPacket(bits, lenBits, 6); if (r) found = { r, s0 };
        }
        // a burst counts as a detection only if it began like one of these packets; other signals' bursts are passed over in silence
        if (!found) { if (preamble) { detections++; crcFails++; } continue; }
        detections++;
        const { r, s0 } = found; let sig = 0, m = 0; for (let x = s0; x < Math.min(n, s0 + r.totalBits * SPS); x++) { sig += i[x] * i[x] + q[x] * q[x]; m++; } sig /= Math.max(1, m);
        const hex = a => [...a].map(b => b.toString(16).padStart(2, '0')).join('');
        packets.push({
          channel: mhz - 2400, mhz, type: `ESB ${r.length} B`, addr: 'nrf-' + hex(r.address).toUpperCase(), len: r.length, crcOk: true, truncated: false, phy: pass.rate,
          raw: hex(r.address) + hex([(r.length << 2) | r.pid, r.noAck ? 0x80 : 0]) + hex(r.payload),
          s0: Math.round(s0 * 4e6 / pass.out), bits: r.totalBits, t,
          rssiDbfs: +(10 * Math.log10(Math.max(sig, 1e-12))).toFixed(1), snrDb: +(10 * Math.log10(Math.max(sig - floor, 1e-12) / Math.max(floor, 1e-12))).toFixed(1),
          fields: { proto: 'nRF24', rate: pass.rate, packetNumber: r.pid, noAck: r.noAck, addressBytes: r.addressBytes, crcBytes: r.crcBytes, payload: hex(r.payload),
            summary: `${pass.rate}bit/s · packet ${r.pid}${r.noAck ? ' · no acknowledgement asked' : ''} · ${r.length ? hex(r.payload) : 'empty (an acknowledgement)'}` },
        });
        if (packets.length >= maxPackets) return { packets, detections, crcFails };
      }
      if (packets.some(p => p.mhz === mhz)) break;                 // read at this speed: the other speed is not tried on the same channel
    }
  }
  return { packets, detections, crcFails };
}
