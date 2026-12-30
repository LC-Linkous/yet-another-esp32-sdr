// SPDX-License-Identifier: GPL-3.0-only
/**
 * LTE cell search: which cell a downlink carrier belongs to, from the two
 * synchronization signals every LTE cell sends every 5 ms in the middle
 * 0.93 MHz of its carrier (3GPP TS 36.211, 6.11).
 *
 *   PSS  one of three Zadoff-Chu sequences on 62 subcarriers: gives the
 *        cell's number within its group (0 to 2) and where a symbol begins
 *   SSS  one of 168 x 2 sequences, one OFDM symbol before the PSS (FDD) or
 *        three before (TDD): gives the group (0 to 167) and which half of the
 *        10 ms frame this is
 *
 * Physical cell identity = 3 x group + number: 0 to 503.
 *
 * A capture is one window of 0.2 to 4 ms and the signals come every 5 ms, so
 * most captures hold none: on a 1 ms window about one in five does. When one
 * does, the decoder finds the PSS by sliding the three sequences over the
 * capture, measures the carrier's frequency from it, then reads the SSS at
 * each of the four places it can be (FDD or TDD, normal or extended prefix)
 * and takes the best fit.
 *
 * The radio tunes in whole megahertz and LTE carriers sit on a 100 kHz grid,
 * so the carrier's center is looked for on that grid up to searchKHz either
 * side of where the board is tuned. An LTE base station holds its frequency
 * to 0.05 parts in a million, far better than the board's crystal, so the
 * distance left over between the carrier and the grid is the board's own
 * tuning error, which is shown.
 *
 * Read: the cell's identity, duplex, prefix, half-frame and frequency. Not
 * read: anything the cell broadcasts (its bandwidth, operator, system
 * information), and 5G NR, whose synchronization block is a different signal.
 */
import { channelize } from './dsp.js';

const FS = 2e6, DF = 15000, L = Math.round(FS / DF), CUTOFF = 0.55e6, SEG = 8;
const ROOTS = [25, 29, 34];
const SC = Array.from({ length: 62 }, (_, n) => (n < 31 ? n - 31 : n - 30));       // subcarrier of sequence element n: -31..-1, 1..31

/** The PSS for N_ID2 (0 to 2): 62 values as { re, im } arrays. */
export function pss(nid2) {
  const u = ROOTS[nid2], re = new Float64Array(62), im = new Float64Array(62);
  for (let n = 0; n < 62; n++) { const a = -Math.PI * u * (n < 31 ? n * (n + 1) : (n + 1) * (n + 2)) / 63; re[n] = Math.cos(a); im[n] = Math.sin(a); }
  return { re, im };
}
const mseq = taps => { const x = [0, 0, 0, 0, 1]; for (let i = 0; i < 26; i++) x.push(taps.reduce((s, t) => s ^ x[i + t], 0)); return x.map(b => 1 - 2 * b); };
const S = mseq([2, 0]), C = mseq([3, 0]), Z = mseq([4, 2, 1, 0]);
/** The two indices an SSS is built from, for a cell group (TS 36.211 table 6.11.2.1-1). */
export function sssIndices(nid1) { const qp = Math.floor(nid1 / 30), q = Math.floor((nid1 + qp * (qp + 1) / 2) / 30), mp = nid1 + q * (q + 1) / 2, m0 = mp % 31; return [m0, (m0 + Math.floor(mp / 31) + 1) % 31]; }
/** The SSS for a cell group and number, in subframe 0 (half 0) or subframe 5 (half 1): 62 values of +1 or -1. */
export function sss(nid1, nid2, half) {
  const [m0, m1] = sssIndices(nid1), d = new Int8Array(62);
  for (let n = 0; n < 31; n++) {
    const c0 = C[(n + nid2) % 31], c1 = C[(n + nid2 + 3) % 31];
    d[2 * n] = (half ? S[(n + m1) % 31] : S[(n + m0) % 31]) * c0;
    d[2 * n + 1] = half ? S[(n + m0) % 31] * c1 * Z[(n + (m1 % 8)) % 31] : S[(n + m1) % 31] * c1 * Z[(n + (m0 % 8)) % 31];
  }
  return d;
}
const sssTable = [];
const sssFor = nid2 => (sssTable[nid2] ||= Array.from({ length: 336 }, (_, k) => sss(k >> 1, nid2, k & 1)));

// each PSS as it looks in time at 2 MS/s, conjugated, ready to slide over a capture
const TEMPLATES = ROOTS.map((_, nid2) => {
  const p = pss(nid2), re = new Float32Array(L), im = new Float32Array(L); let e = 0;
  for (let m = 0; m < L; m++) { let a = 0, b = 0; for (let n = 0; n < 62; n++) { const w = 2 * Math.PI * SC[n] * DF * m / FS, c = Math.cos(w), s = Math.sin(w); a += p.re[n] * c - p.im[n] * s; b += p.re[n] * s + p.im[n] * c; } re[m] = a; im[m] = -b; e += a * a + b * b; }
  return { re, im, energy: e };
});
const BOUNDS = Array.from({ length: SEG + 1 }, (_, s) => Math.round(s * L / SEG));

/** Where the SSS's symbol begins before the PSS's, in seconds, for each arrangement. */
export const LAYOUTS = [
  { duplex: 'FDD', cp: 'normal', gap: (2048 + 144) / 30.72e6 },
  { duplex: 'FDD', cp: 'extended', gap: (2048 + 512) / 30.72e6 },
  { duplex: 'TDD', cp: 'normal', gap: (3 * 2048 + 2 * 144 + 160) / 30.72e6 },
  { duplex: 'TDD', cp: 'extended', gap: 3 * (2048 + 512) / 30.72e6 },
];

/** How well each PSS fits at sample m0 of (i, q): in SEG pieces, so that a carrier some kilohertz off still adds up. Returns { rho (0 to 1), cfoHz }. */
function fitAt(i, q, m0, t, energyR) {
  let sum = 0, xr = 0, xi = 0, pr = 0, pi = 0;
  for (let s = 0; s < SEG; s++) {
    let a = 0, b = 0; for (let m = BOUNDS[s]; m < BOUNDS[s + 1]; m++) { const x = i[m0 + m], y = q[m0 + m]; a += x * t.re[m] - y * t.im[m]; b += x * t.im[m] + y * t.re[m]; }
    sum += a * a + b * b; if (s) { xr += a * pr + b * pi; xi += b * pr - a * pi; } pr = a; pi = b;
  }
  return { rho: energyR > 0 ? sum * SEG / (energyR * t.energy) : 0, cfoHz: Math.atan2(xi, xr) / (2 * Math.PI * (L / SEG) / FS) };
}

/** The 62 subcarriers of the symbol that begins `start` samples in (it need not be a whole number). */
function subcarriers(i, q, start) {
  const m0 = Math.round(start), frac = m0 - start, re = new Float64Array(62), im = new Float64Array(62);
  for (let n = 0; n < 62; n++) {
    const w = -2 * Math.PI * SC[n] * DF / FS, cw = Math.cos(w), sw = Math.sin(w); let c = Math.cos(w * frac), s = Math.sin(w * frac), a = 0, b = 0;
    for (let m = 0; m < L; m++) { const x = i[m0 + m], y = q[m0 + m]; a += x * c - y * s; b += x * s + y * c; const c2 = c * cw - s * sw; s = c * sw + s * cw; c = c2; }
    re[n] = a; im[n] = b;
  }
  return { re, im };
}

/**
 * Is there OFDM with LTE's symbol length anywhere in the capture? Every symbol begins with a copy of its own end (the
 * cyclic prefix), so the capture resembles itself 66.7 µs later by about a fifteenth where LTE fills it, and not at all
 * where there is only noise. Cheap, and needs no frequency: used to skip the long search on an empty span.
 */
export function prefixFit(iq, rateHz, lagSeconds = 1 / DF) {
  const n = iq.length >> 1, lag = Math.round(rateHz * lagSeconds); if (n < 2 * lag) return 0;
  let re = 0, im = 0, e = 0; for (let k = 0; k + lag < n; k++) { const a = iq[2 * k], b = iq[2 * k + 1], c = iq[2 * (k + lag)], d = iq[2 * (k + lag) + 1]; re += a * c + b * d; im += b * c - a * d; e += a * a + b * b; }
  return e > 0 ? Math.hypot(re, im) / e : 0;
}
/** LTE-like: resembles itself one symbol later, and not at some other distance (a steady carrier or a spur resembles itself at any). */
export const looksLikeLte = (iq, rateHz) => { const fit = prefixFit(iq, rateHz); return fit >= 0.02 && prefixFit(iq, rateHz, 0.61 / DF) < 0.5 * fit; };

const locks = new Map();      // per tuned frequency: the grid step the carrier was last found on, so the whole search is not repeated on every capture

/**
 * @param frame { iq, rateHz, centerHz, t }
 * options.searchKHz: how far either side of the tuned frequency to look for the carrier's center, on the 100 kHz grid (default 500)
 * options.minPss, minSss: how good a fit must be (0 to 1)
 */
export function decodeLte(frame, _ctx, { searchKHz = 500, minPss = 0.4, minSss = 0.5, remember = true } = {}) {
  const { rateHz, centerHz, t } = frame, packets = [], none = { packets, detections: 0, crcFails: 0 };
  if (rateHz % FS !== 0 || frame.iq.length < 2 * 4 * L * rateHz / FS) return none;
  // the chip's own DC offset sits at the tuned frequency, inside the band looked at: take it out first
  const n0 = frame.iq.length >> 1, iq = new Float32Array(frame.iq.length); let mi = 0, mq = 0; for (let k = 0; k < n0; k++) { mi += frame.iq[2 * k]; mq += frame.iq[2 * k + 1]; } mi /= n0; mq /= n0;
  for (let k = 0; k < n0; k++) { iq[2 * k] = frame.iq[2 * k] - mi; iq[2 * k + 1] = frame.iq[2 * k + 1] - mq; }
  const steps = Math.floor(Math.min(searchKHz * 1e3, rateHz / 2 - CUTOFF) / 100e3), lock = remember ? locks.get(centerHz) : null;
  let grid = []; for (let k = 0; k <= steps; k++) { grid.push(k * 100e3); if (k) grid.push(-k * 100e3); }
  if (lock && lock.misses % 8 !== 7) grid = [lock.off];
  // a wide search (more than a megahertz either side) is long: not worth starting where nothing in the span looks like LTE
  if (grid.length > 24 && !looksLikeLte(iq, rateHz)) return none;
  // 1) for each step of the grid, the best place and sequence: every second sample first, then the samples either side
  const perStep = [];
  for (const off of grid) {
    const { i, q } = channelize(iq, rateHz, off, FS, CUTOFF), n = i.length, pre = new Float64Array(n + 1); for (let k = 0; k < n; k++) pre[k + 1] = pre[k] + i[k] * i[k] + q[k] * q[k];
    let best = null; const look = m0 => { const e = pre[m0 + L] - pre[m0]; for (let u = 0; u < 3; u++) { const f = fitAt(i, q, m0, TEMPLATES[u], e); if (!best || f.rho > best.rho) best = { ...f, m0, nid2: u, off }; } };
    for (let m0 = 0; m0 + L <= n; m0 += 2) look(m0);
    if (best) { for (const m0 of [best.m0 - 1, best.m0 + 1]) if (m0 >= 0 && m0 + L <= n) look(m0); perStep.push(best); }
  }
  perStep.sort((a, b) => b.rho - a.rho);
  const tries = perStep.filter(c => c.rho >= minPss).slice(0, 4);
  if (!tries.length) { if (lock) lock.misses++; return none; }
  // 2) A Zadoff-Chu sequence moved by a whole number of subcarriers looks like itself moved in time, so the PSS alone
  // cannot tell a carrier 15 kHz off from one on time. The SSS can: it only reads at the right one. So for each
  // candidate, and for the frequencies one and two subcarriers either side of it: take that frequency out, find the PSS
  // again as one whole piece, take the channel on each subcarrier from it, and read the SSS at each place it can be.
  let pick = null, second = 0, reachable = 0;
  for (const c of tries) for (let shift = -2; shift <= 2; shift++) {
    const offHz = c.off + c.cfoHz + shift * DF; if (Math.abs(offHz) > rateHz / 2 - CUTOFF) continue;
    const { i, q } = channelize(iq, rateHz, offHz, FS, CUTOFF), n = i.length, tpl = TEMPLATES[c.nid2];
    let m0 = -1, top = -1; for (let m = Math.max(0, c.m0 - (L >> 1)); m <= Math.min(n - L, c.m0 + (L >> 1)); m++) { let a = 0, b = 0; for (let k = 0; k < L; k++) { a += i[m + k] * tpl.re[k] - q[m + k] * tpl.im[k]; b += i[m + k] * tpl.im[k] + q[m + k] * tpl.re[k]; } if (a * a + b * b > top) { top = a * a + b * b; m0 = m; } }
    if (m0 < 0) continue;
    let sig = 0; for (let k = m0; k < m0 + L; k++) sig += i[k] * i[k] + q[k] * q[k];
    const rho = top / (sig * tpl.energy || 1), P = subcarriers(i, q, m0), ref = pss(c.nid2), hr = new Float64Array(62), hi = new Float64Array(62);
    for (let k = 0; k < 62; k++) { hr[k] = P.re[k] * ref.re[k] + P.im[k] * ref.im[k]; hi[k] = P.im[k] * ref.re[k] - P.re[k] * ref.im[k]; }
    const table = sssFor(c.nid2);
    for (const layout of LAYOUTS) {
      const start = m0 - layout.gap * FS; if (start < 0) continue; if (c === tries[0] && shift === 0) reachable++;
      const X = subcarriers(i, q, start), yr = new Float64Array(62), yi = new Float64Array(62); let norm = 0;
      for (let k = 0; k < 62; k++) { yr[k] = X.re[k] * hr[k] + X.im[k] * hi[k]; yi[k] = X.im[k] * hr[k] - X.re[k] * hi[k]; norm += Math.hypot(yr[k], yi[k]); }
      for (let code = 0; code < 336; code++) {
        const d = table[code]; let a = 0, b = 0; for (let k = 0; k < 62; k++) { a += yr[k] * d[k]; b += yi[k] * d[k]; }
        const score = Math.hypot(a, b) / (norm || 1);
        if (!pick || score > pick.score) { if (pick && (pick.nid1 !== (code >> 1) || pick.nid2 !== c.nid2)) second = pick.score; pick = { score, nid1: code >> 1, half: code & 1, layout, offHz, m0, rho, sig: sig / L, nid2: c.nid2, off: c.off }; }
        else if (score > second && (pick.nid1 !== (code >> 1) || pick.nid2 !== c.nid2)) second = score;
      }
    }
  }
  const first = tries[0], sure = pick && pick.score >= minSss && pick.score >= 1.3 * second;
  if (!sure && first.rho < Math.max(minPss, 0.6)) { if (lock) lock.misses++; return { packets, detections: 1, crcFails: 0 }; }
  const common = { channel: null, len: null, truncated: false, bits: null, t, raw: null };
  if (sure) {
    // what is left between the carrier and the 100 kHz grid is this board's tuning error
    const carrierHz = Math.round((centerHz + pick.offHz) / 100e3) * 100e3, errHz = centerHz + pick.offHz - carrierHz, ppm = -errHz / carrierHz * 1e6, pci = 3 * pick.nid1 + pick.nid2;
    if (remember) locks.set(centerHz, { off: carrierHz - centerHz, misses: 0 });
    packets.push({ ...common, mhz: carrierHz / 1e6, type: 'LTE cell', addr: 'cell-' + pci, crcOk: true, s0: Math.round(pick.m0 * 4e6 / FS), meanKHz: +(errHz / 1000).toFixed(2),
      rssiDbfs: +(10 * Math.log10(Math.max(pick.sig, 1e-12))).toFixed(1), snrDb: +(10 * Math.log10(Math.max(pick.rho, 1e-3) / Math.max(1 - pick.rho, 1e-3))).toFixed(1),
      fields: { proto: 'LTE', pci, group: pick.nid1, number: pick.nid2, duplex: pick.layout.duplex, prefix: pick.layout.cp, halfFrame: pick.half, carrierMHz: carrierHz / 1e6, offsetKHz: +(pick.offHz / 1000).toFixed(2), boardErrorKHz: +(errHz / 1000).toFixed(2), boardPpm: +ppm.toFixed(2), pssFit: +pick.rho.toFixed(2), sssFit: +pick.score.toFixed(2),
        summary: `cell ${pci} (group ${pick.nid1}, number ${pick.nid2}) · ${pick.layout.duplex}, ${pick.layout.cp} prefix · carrier ${(carrierHz / 1e6).toFixed(1)} MHz · this board reads it ${Math.abs(errHz / 1000).toFixed(1)} kHz ${errHz >= 0 ? 'high' : 'low'} (${Math.abs(ppm).toFixed(1)} ppm)` } });
    return { packets, detections: 1, crcFails: 0 };
  }
  if (lock) lock.misses++;
  // the PSS alone: a cell is there, and which of its group's three it is; its frequency is known only to a whole number of subcarriers
  packets.push({ ...common, mhz: +((centerHz + first.off) / 1e6).toFixed(1), type: 'LTE sync', addr: null, crcOk: false, s0: Math.round(first.m0 * 4e6 / FS),
    rssiDbfs: null, snrDb: +(10 * Math.log10(Math.max(first.rho, 1e-3) / Math.max(1 - first.rho, 1e-3))).toFixed(1),
    fields: { proto: 'LTE', number: first.nid2, pssFit: +first.rho.toFixed(2), sssFit: pick ? +pick.score.toFixed(2) : null,
      summary: `a cell's sync signal (number ${first.nid2} of its group) near ${((centerHz + first.off) / 1e6).toFixed(1)} MHz, ${reachable ? 'but the part that names the cell did not read' : 'too near the start of the capture to read the part that names the cell'}` } });
  return { packets, detections: 1, crcFails: 1 };
}
/** Forget where carriers were found (for tests, and when the board is changed). */
export const forgetLteLocks = () => locks.clear();
/** Where the carrier was last found for a tuning, in Hz from it; null when not found yet. */
export const lteLock = centerHz => locks.get(centerHz)?.off ?? null;
