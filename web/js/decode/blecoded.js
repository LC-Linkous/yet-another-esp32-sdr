// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Bluetooth LE Coded PHY ("long range", Bluetooth 5): the same 1 Msym/s
 * GFSK as ordinary BLE, with every bit sent as 2 or 8 symbols so that it
 * reaches about four times as far (Core Vol 6 Part B 2.2 and 3.3).
 *
 *   preamble 80 symbols (00111100 ten times)
 *   block 1, always 8 symbols a bit:  access address 32 bits | rate 2 bits | 3 zero bits
 *   block 2, 8 or 2 symbols a bit:    PDU | CRC 24 bits | 3 zero bits
 *
 * Each block goes through a convolutional code (every bit becomes two: the
 * sum of it and the last three bits, and the sum of it and the two before the
 * last), and at 8 symbols a bit each of those becomes four symbols: 0 as
 * 0011, 1 as 1100. Whitening and the CRC are as on the other PHYs and are
 * done before the coding.
 *
 * This file finds such packets in a channel's discriminator output and takes
 * the coding off; what the bits mean is ble.js's business. Finding is by
 * the 336 symbols every advertising packet begins with (the preamble and the
 * coded advertising access address); the coding is taken off with a Viterbi
 * decoder on the symbols' values, not on bits already decided.
 *
 * A packet at 8 symbols a bit is long: 0.4 ms before the PDU begins and
 * 64 µs for each of its bytes, so a typical extended advertisement lasts
 * 1.2 to 1.6 ms. It is read whole only where the capture is that long (an
 * ESP32-C5 at 8 or 4 MS/s). Elsewhere it is found and reported as cut off.
 */

const SPS = 4;
/** The convolutional code: bits in, twice as many out, from the all-zero state. */
export function fecEncode(bits) {
  const out = new Uint8Array(bits.length * 2); let s = 0;                 // s: the last three bits, the newest lowest
  for (let k = 0; k < bits.length; k++) { const b = bits[k], d1 = s & 1, d2 = (s >> 1) & 1, d3 = (s >> 2) & 1; out[2 * k] = b ^ d1 ^ d2 ^ d3; out[2 * k + 1] = b ^ d2 ^ d3; s = ((s << 1) | b) & 7; }
  return out;
}
const spread = coded => { const out = new Uint8Array(coded.length * 4); for (let k = 0; k < coded.length; k++) out.set(coded[k] ? [1, 1, 0, 0] : [0, 0, 1, 1], 4 * k); return out; };
const PREAMBLE = Uint8Array.from({ length: 80 }, (_, k) => [0, 0, 1, 1, 1, 1, 0, 0][k % 8]);
const bitsLsb = (value, n) => Uint8Array.from({ length: n }, (_, k) => (value >>> k) & 1);

/**
 * The symbols of a whole coded packet, for tests and for the finder's own template.
 * aa: access address. body: the PDU and CRC bits as they go into the coder (whitened). s: 8 or 2.
 */
export function codedSymbols(aa, body, s = 8) {
  const block1 = spread(fecEncode(Uint8Array.from([...bitsLsb(aa, 32), s === 2 ? 1 : 0, 0, 0, 0, 0])));
  const coded2 = fecEncode(Uint8Array.from([...body, 0, 0, 0])), block2 = s === 8 ? spread(coded2) : coded2;
  return Uint8Array.from([...PREAMBLE, ...block1, ...block2]);
}

// the code's states and what each step puts out, worked out once
const NEXT = [], OUT0 = [], OUT1 = []; for (let s = 0; s < 8; s++) for (let b = 0; b < 2; b++) { const d1 = s & 1, d2 = (s >> 1) & 1, d3 = (s >> 2) & 1; NEXT[s * 2 + b] = ((s << 1) | b) & 7; OUT0[s * 2 + b] = b ^ d1 ^ d2 ^ d3; OUT1[s * 2 + b] = b ^ d2 ^ d3; }
/**
 * Viterbi: soft[2k], soft[2k+1] are the two coded bits of input bit k, positive for a 1. Starts in the all-zero
 * state; ends there too when `ended` (the three zero bits are then part of the input and of the result).
 */
export function viterbi(soft, nBits, ended = true) {
  let metric = new Float64Array(8).fill(-Infinity); metric[0] = 0; const from = new Uint8Array(nBits * 8);
  for (let k = 0; k < nBits; k++) {
    const a = soft[2 * k], b = soft[2 * k + 1], next = new Float64Array(8).fill(-Infinity);
    for (let s = 0; s < 8; s++) { if (metric[s] === -Infinity) continue; for (let bit = 0; bit < 2; bit++) { const e = s * 2 + bit, m = metric[s] + (OUT0[e] ? a : -a) + (OUT1[e] ? b : -b), t = NEXT[e]; if (m > next[t]) { next[t] = m; from[k * 8 + t] = s; } } }
    metric = next;
  }
  let state = 0; if (!ended) for (let s = 1; s < 8; s++) if (metric[s] > metric[state]) state = s;
  const bits = new Uint8Array(nBits); for (let k = nBits - 1; k >= 0; k--) { bits[k] = state & 1; state = from[k * 8 + state]; }
  return bits;
}

const templates = new Map();
function templateFor(aa) {
  let t = templates.get(aa); if (t) return t;
  const sym = codedSymbols(aa, [], 8).subarray(0, 80 + 256); let sum = 0; t = new Int8Array(sym.length); for (let k = 0; k < sym.length; k++) { t[k] = sym[k] ? 1 : -1; sum += t[k]; }
  t.sum = sum; templates.set(aa, t); return t;
}

/**
 * Find coded packets in one channel.
 * d: the discriminator's output at 4 samples a symbol.
 * lengthOf(first 16 decoded bits) -> the PDU's length in bytes, which says how many bits to decode.
 * Returns [{ s0 (sample where the preamble begins), s (8 or 2), fit, bits (the decoded PDU and CRC bits, still whitened;
 * fewer than a whole packet when cut), complete, symbols (how many symbols of the packet are in the capture) }]
 */
export function findCoded(d, { aa = 0x8e89bed6, lengthOf, minFit = 0.55 } = {}) {
  const n = d.length, t = templateFor(aa), N = t.length, out = [];
  // one value per sample: the three samples round it, so that x[n0 + 4j] is symbol j when n0 is the middle of symbol 0
  const x = new Float32Array(n); for (let k = 1; k < n - 1; k++) x[k] = d[k - 1] + d[k] + d[k + 1];
  let last = -1e9, best = null;
  const flush = () => { if (best) { const r = read(x, best.n0, lengthOf, n); if (r) out.push({ ...r, fit: +best.fit.toFixed(2) }); best = null; } };
  for (let n0 = 2; n0 + (N - 1) * SPS < n - 1; n0++) {
    let r = 0, sx = 0, sxx = 0; for (let j = 0, k = n0; j < N; j++, k += SPS) { const v = x[k]; r += t[j] * v; sx += v; sxx += v * v; }
    const fit = (r - t.sum * sx / N) / Math.sqrt(Math.max(1e-20, (sxx - sx * sx / N) * (N - t.sum * t.sum / N)));
    if (fit < minFit) continue;
    if (n0 - last > 2 * SPS) flush();
    if (!best || fit > best.fit) best = { n0, fit }; last = n0;
  }
  flush();
  return out;
}

function read(x, n0, lengthOf, n) {
  const sym = j => x[n0 + j * SPS], avail = Math.floor((n - 2 - n0) / SPS);               // symbols of this packet inside the capture
  if (avail < 80 + 296) return { s0: n0 - 2, s: null, bits: new Uint8Array(0), complete: false, symbols: avail };
  // block 1: 37 bits at 8 symbols a bit. A coded bit is four symbols, 1100 for a 1: the first two minus the last two
  const soft1 = new Float32Array(74); for (let m = 0; m < 74; m++) { const j = 80 + 4 * m; soft1[m] = sym(j) + sym(j + 1) - sym(j + 2) - sym(j + 3); }
  const b1 = viterbi(soft1, 37), ci = b1[32] | (b1[33] << 1); if (ci > 1) return null;
  const s = ci ? 2 : 8, start = 80 + 296, room = Math.floor((avail - start) / s);       // whole bits of block 2 in the capture: each is s symbols
  // at 2 symbols a bit a coded bit is one symbol, judged against the carrier's offset: the mean over block 1, whose patterns hold as many ones as zeros
  let dc = 0; for (let j = 0; j < start; j++) dc += sym(j); dc /= start;
  const softFor = nBits => { const soft = new Float32Array(nBits * 2); for (let m = 0; m < nBits * 2; m++) { const j = start + (s === 8 ? 4 * m : m); soft[m] = s === 8 ? sym(j) + sym(j + 1) - sym(j + 2) - sym(j + 3) : sym(j) - dc; } return soft; };
  const base = { s0: n0 - 2, s, symbols: avail };
  if (room < 16) return { ...base, bits: new Uint8Array(0), complete: false };
  // the header first, to learn the length: 16 bits and some more for the decoder to settle on
  const lead = Math.min(room, 16 + 14), head = viterbi(softFor(lead), lead, false).subarray(0, 16), len = lengthOf(head.slice());
  const need = (2 + len + 3) * 8;
  if (need + 3 > room) return { ...base, bits: head.slice(), complete: false, length: len };
  return { ...base, bits: viterbi(softFor(need + 3), need + 3).subarray(0, need), complete: true, length: len };
}
