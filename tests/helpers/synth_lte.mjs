// SPDX-License-Identifier: GPL-3.0-only
// A made-up LTE downlink for the cell search test: 72 subcarriers (the narrowest carrier, 1.4 MHz) with the two
// synchronization signals where TS 36.211 puts them and random QPSK everywhere else. It uses the decoder's own
// sequence functions, so it shows the search finds what it is built to find; only a real cell shows the sequences are right.
import { pss, sss } from '../../web/js/decode/lte.js';
import { rng } from './synth_track.mjs';

const TS = 1 / 30.72e6, DF = 15000;
/**
 * { rate, n, nid1, nid2, duplex 'FDD'|'TDD', cp 'normal'|'extended', startUs (where in the 10 ms frame the capture begins),
 *   offsetHz (carrier against the capture's center, board error included), amp (rms of the signal), seed }
 * Returns interleaved I/Q of n samples (signal only: add noise to taste).
 */
export function lteSignal({ rate = 16e6, n = 16380, nid1 = 0, nid2 = 0, duplex = 'FDD', cp = 'normal', startUs = 0, offsetHz = 0, amp = 0.1, seed = 1 } = {}) {
  const g = rng(seed), perSlot = cp === 'normal' ? 7 : 6, symbols = [];
  let tt = 0;
  for (let slot = 0; slot < 20; slot++) for (let l = 0; l < perSlot; l++) {
    const cpLen = (cp === 'normal' ? (l === 0 ? 160 : 144) : 512) * TS, a = new Float32Array(144);          // re, im for k = -36..-1, 1..36
    for (let k = 0; k < 72; k++) { a[2 * k] = (g.u() < 0.5 ? 1 : -1) * Math.SQRT1_2; a[2 * k + 1] = (g.u() < 0.5 ? 1 : -1) * Math.SQRT1_2; }
    const half = slot >= 10 ? 1 : 0, s = slot % 10;
    const isPss = duplex === 'FDD' ? s === 0 && l === perSlot - 1 : s === 2 && l === 2, isSss = duplex === 'FDD' ? s === 0 && l === perSlot - 2 : s === 1 && l === perSlot - 1;
    if (isPss || isSss) { a.fill(0); const p = isPss ? pss(nid2) : null, d = isSss ? sss(nid1, nid2, half) : null; for (let m = 0; m < 62; m++) { const k = 5 + m; a[2 * k] = isPss ? p.re[m] : d[m]; a[2 * k + 1] = isPss ? p.im[m] : 0; } }
    symbols.push({ t0: tt, cp: cpLen, a }); tt += cpLen + 2048 * TS;
  }
  const iq = new Float32Array(n * 2), scale = amp / Math.sqrt(72), frame = 10e-3; let si = 0;
  for (let m = 0; m < n; m++) {
    const tf = ((startUs * 1e-6 + m / rate) % frame + frame) % frame; if (tf < symbols[si].t0) si = 0;
    while (si + 1 < symbols.length && symbols[si + 1].t0 <= tf) si++;
    const sym = symbols[si], tu = tf - sym.t0 - sym.cp; let re = 0, im = 0;
    for (let k = 0; k < 72; k++) { const sc = k < 36 ? k - 36 : k - 35, w = 2 * Math.PI * sc * DF * tu, c = Math.cos(w), s = Math.sin(w); re += sym.a[2 * k] * c - sym.a[2 * k + 1] * s; im += sym.a[2 * k] * s + sym.a[2 * k + 1] * c; }
    const w = 2 * Math.PI * offsetHz * m / rate, c = Math.cos(w), s = Math.sin(w); iq[2 * m] = scale * (re * c - im * s); iq[2 * m + 1] = scale * (re * s + im * c);
  }
  return iq;
}
