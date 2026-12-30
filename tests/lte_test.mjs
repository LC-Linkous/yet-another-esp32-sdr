// SPDX-License-Identifier: GPL-3.0-only
// LTE cell search: the sequences, and made-up downlinks at every arrangement the search has to tell apart.
//   node tests/lte_test.mjs
import assert from 'node:assert/strict';
import { decodeLte, pss, sss, sssIndices, LAYOUTS, forgetLteLocks, lteLock, prefixFit, looksLikeLte } from '../web/js/decode/lte.js';
import { decodeFrame, DECODERS } from '../web/js/decode/pipeline.js';
import { lteSignal } from './helpers/synth_lte.mjs';
import { noise } from './helpers/synth_rf.mjs';

// ---- the sequences ----
// TS 36.211 table 6.11.2.1-1, some of its rows: cell group -> (m0, m1)
for (const [g, m0, m1] of [[0, 0, 1], [1, 1, 2], [29, 29, 30], [30, 0, 2], [58, 28, 30], [59, 0, 3], [167, 2, 9]]) assert.deepEqual(sssIndices(g), [m0, m1], `group ${g}`);
// a Zadoff-Chu sequence has the same size everywhere and is far from the other two roots
{ const p = [0, 1, 2].map(pss); for (const x of p) for (let n = 0; n < 62; n++) assert.ok(Math.abs(Math.hypot(x.re[n], x.im[n]) - 1) < 1e-12);
  const dot = (a, b) => { let re = 0, im = 0; for (let n = 0; n < 62; n++) { re += a.re[n] * b.re[n] + a.im[n] * b.im[n]; im += a.im[n] * b.re[n] - a.re[n] * b.im[n]; } return Math.hypot(re, im) / 62; };
  assert.ok(Math.abs(dot(p[0], p[0]) - 1) < 1e-12); for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) assert.ok(dot(p[a], p[b]) < 0.5, `roots ${a} and ${b}: ${dot(p[a], p[b])}`);
  for (let n = 0; n < 62; n++) { assert.ok(Math.abs(p[1].re[n] - p[2].re[n]) < 1e-9 && Math.abs(p[1].im[n] + p[2].im[n]) < 1e-9, 'roots 29 and 34 add up to 63, so one sequence is the other\'s conjugate'); } }
// every SSS is 62 values of +1 or -1, the two halves of a frame differ, and no two of the 1008 are close
{ const all = []; for (let n2 = 0; n2 < 3; n2++) for (let g = 0; g < 168; g++) for (let h = 0; h < 2; h++) all.push(sss(g, n2, h)); assert.ok(all.every(d => d.length === 62 && d.every(v => v === 1 || v === -1)));
  let worst = 0; for (let a = 0; a < 336; a++) for (let b = a + 1; b < 336; b++) { let s = 0; for (let k = 0; k < 62; k++) s += all[a][k] * all[b][k]; worst = Math.max(worst, Math.abs(s)); } assert.ok(worst <= 40, `two sequences of one cell number agree in all but ${(62 - worst) / 2} places`); }
assert.equal(LAYOUTS.length, 4); assert.ok(Math.abs(LAYOUTS[0].gap - 71.354e-6) < 1e-8); assert.ok(Math.abs(LAYOUTS[2].gap - 214.583e-6) < 1e-8);

// ---- on the air ----
// snr is over the 1.08 MHz the made-up carrier fills
const run = (o, { snr = 20, seed = 1, opts = {} } = {}) => { const rate = o.rate || 16e6, n = 16380, iq = lteSignal({ rate, n, amp: 0.1, seed, ...o }), nz = noise(n, 0.1 / Math.SQRT2 * 10 ** (-snr / 20) * Math.sqrt(rate / 1.08e6), seed + 77); for (let k = 0; k < iq.length; k++) iq[k] += nz[k]; forgetLteLocks(); return decodeLte({ iq, rateHz: rate, centerHz: (o.centre || 2145) * 1e6, t: 2 }, null, opts); };
// FDD, normal prefix, the carrier exactly where the board is tuned: the first half-frame's signals are 0.43 ms into the frame
let out = run({ nid1: 77, nid2: 1, startUs: 100 }); assert.equal(out.packets.length, 1, JSON.stringify(out)); let p = out.packets[0];
assert.equal(p.type, 'LTE cell'); assert.equal(p.addr, 'cell-232'); assert.equal(p.fields.pci, 232); assert.equal(p.fields.group, 77); assert.equal(p.fields.number, 1); assert.equal(p.fields.duplex, 'FDD'); assert.equal(p.fields.prefix, 'normal'); assert.equal(p.fields.halfFrame, 0);
assert.equal(p.mhz, 2145); assert.ok(Math.abs(p.fields.boardErrorKHz) < 0.5, p.fields.boardErrorKHz); assert.equal(p.crcOk, true); assert.equal(out.detections, 1); assert.match(p.fields.summary, /^cell 232 \(group 77, number 1\) · FDD, normal prefix · carrier 2145\.0 MHz · this board reads it 0\.\d kHz (high|low) \(0\.\d ppm\)$/);
assert.ok(Math.abs(p.s0 / 4e6 - (13312 / 30.72 - 100) * 1e-6) < 1e-6, `the PSS begins ${p.s0 / 4} µs in`);      // six symbols and its own prefix into the frame: 13312 sample periods of 1/30.72 µs
// the arrangements: second half-frame, extended prefix, TDD; the carrier on another step of the 100 kHz grid; the board's crystal off by up to 22 kHz (10 ppm at 2.1 GHz)
const CASES = [
  [{ nid1: 167, nid2: 2, startUs: 5100, offsetHz: 300e3 + 9e3 }, { pci: 503, duplex: 'FDD', prefix: 'normal', halfFrame: 1, carrier: 2145.3, err: 9 }],
  [{ nid1: 0, nid2: 0, startUs: 0, offsetHz: -200e3 - 21e3 }, { pci: 0, duplex: 'FDD', prefix: 'normal', halfFrame: 0, carrier: 2144.8, err: -21 }],
  [{ nid1: 100, nid2: 1, cp: 'extended', startUs: 5050, offsetHz: 14e3 }, { pci: 301, duplex: 'FDD', prefix: 'extended', halfFrame: 1, carrier: 2145, err: 14 }],
  [{ nid1: 13, nid2: 2, duplex: 'TDD', startUs: 500, offsetHz: -4e3 }, { pci: 41, duplex: 'TDD', prefix: 'normal', halfFrame: 0, carrier: 2145, err: -4 }],
  [{ nid1: 150, nid2: 0, duplex: 'TDD', cp: 'extended', startUs: 5600, offsetHz: 100e3 }, { pci: 450, duplex: 'TDD', prefix: 'extended', halfFrame: 1, carrier: 2145.1, err: 0 }],
  [{ nid1: 55, nid2: 1, rate: 4e6, startUs: 7000, offsetHz: 400e3 - 17e3, centre: 1960 }, { pci: 166, duplex: 'FDD', prefix: 'normal', halfFrame: 0, carrier: 1960.4, err: -17 }],      // an ESP32-C5's 4 ms window, running over the frame's end
  [{ nid1: 91, nid2: 2, rate: 20e6, startUs: 4900, offsetHz: -500e3 + 6e3, centre: 2620 }, { pci: 275, duplex: 'FDD', prefix: 'normal', halfFrame: 1, carrier: 2619.5, err: 6 }],
];
for (const snr of [20, 5]) for (const [o, want] of CASES) {
  out = run(o, { snr, seed: 3 + o.nid1 }); p = out.packets[0]; const what = `${JSON.stringify(o)} at ${snr} dB: ${p ? p.fields.summary : 'nothing'}`;
  assert.ok(p && p.type === 'LTE cell', what); assert.equal(p.fields.pci, want.pci, what); assert.equal(p.fields.duplex, want.duplex, what); assert.equal(p.fields.prefix, want.prefix, what); assert.equal(p.fields.halfFrame, want.halfFrame, what);
  assert.equal(p.mhz, want.carrier, what); assert.ok(Math.abs(p.fields.boardErrorKHz - want.err) < 1.5, what); assert.ok(Math.abs(p.fields.boardPpm + want.err * 1e3 / (want.carrier * 1e6) * 1e6) < 0.8, what);
}
// a weak cell: found most of the time, and never named wrongly
{ let ok = 0; for (let s = 0; s < 12; s++) { const r = run({ nid1: 40 + s, nid2: s % 3, startUs: 100 + 20 * s, offsetHz: (s % 5 - 2) * 4e3 }, { snr: 3, seed: 400 + s }), c = r.packets.find(x => x.type === 'LTE cell'); if (c) { assert.equal(c.fields.pci, 3 * (40 + s) + (s % 3)); ok++; } } assert.ok(ok >= 9, `${ok} of 12 at 3 dB`); }
// most captures hold no sync signal: nothing is claimed from the data between them, at any level; nor from noise
{ let n = 0; for (let s = 0; s < 12; s++) n += run({ nid1: 5, nid2: 0, startUs: 1500 + 150 * s }, { snr: s % 2 ? 25 : 8, seed: 200 + s }).packets.length; assert.equal(n, 0, 'data symbols are not sync signals'); }
{ let n = 0; for (let s = 0; s < 12; s++) { forgetLteLocks(); n += decodeLte({ iq: noise(16380, 0.05, 300 + s), rateHz: 16e6, centerHz: 1960e6, t: 1 }).packets.length; } assert.equal(n, 0); }
// the PSS in view but the SSS before the capture's start: a cell is there, unnamed, and no frequency is claimed
out = run({ nid1: 77, nid2: 1, startUs: 400 }); assert.equal(out.packets.length, 1); p = out.packets[0]; assert.equal(p.type, 'LTE sync'); assert.equal(p.addr, null); assert.equal(p.crcOk, false); assert.equal(p.fields.number, 1); assert.equal(p.fields.boardErrorKHz, undefined); assert.match(p.fields.summary, /too near the start of the capture/);
// a carrier outside the search is not found; a wider search finds it. A rate that does not divide down to 2 MS/s: nothing
assert.equal(run({ nid1: 9, nid2: 0, startUs: 100, offsetHz: 800e3 }).packets.filter(x => x.type === 'LTE cell').length, 0); assert.equal(run({ nid1: 9, nid2: 0, startUs: 100, offsetHz: 800e3 }, { opts: { searchKHz: 900 } }).packets[0].fields.pci, 27);
assert.equal(decodeLte({ iq: noise(16380, 0.05, 1), rateHz: 6.4e6, centerHz: 1960e6, t: 1 }).packets.length, 0);
// once found, the carrier's place is remembered for that tuning, so the next capture there looks in one place only; through the page's decoder list
{ assert.ok(DECODERS.lte); forgetLteLocks(); const mk = seed => { const iq = lteSignal({ nid1: 20, nid2: 2, startUs: 150, offsetHz: -300e3 + 5e3, seed }), nz = noise(16380, 0.01, seed + 1); for (let k = 0; k < iq.length; k++) iq[k] += nz[k]; return { iq, rateHz: 16e6, centerHz: 2125e6, t: 1 }; };
  assert.equal(lteLock(2125e6), null); const a = decodeFrame(mk(1), 'lte'); assert.equal(lteLock(2125e6), -300e3); assert.equal(lteLock(2126e6), null); const b = decodeFrame(mk(2), 'lte');
  assert.equal(a.packets[0].addr, 'cell-62'); assert.equal(b.packets[0].addr, 'cell-62'); assert.equal(a.packets[0].decoder, 'lte'); assert.equal(a.interesting, true); forgetLteLocks(); assert.equal(lteLock(2125e6), null); }
// a wide search (a scan) is not started on a span that does not look like LTE: noise, or a steady carrier
{ const cw = noise(16380, 0.01, 4); for (let k = 0; k < 16380; k++) { cw[2 * k] += 0.2 * Math.cos(2 * Math.PI * 1.23e6 * k / 16e6); cw[2 * k + 1] += 0.2 * Math.sin(2 * Math.PI * 1.23e6 * k / 16e6); }
  assert.equal(looksLikeLte(noise(16380, 0.05, 2), 16e6), false); assert.equal(looksLikeLte(cw, 16e6), false); assert.ok(prefixFit(cw, 16e6) > 0.5, 'a carrier resembles itself at any distance, which is how it is told apart');
  const iq = lteSignal({ nid1: 9, nid2: 1, startUs: 100, offsetHz: 3.3e6 + 8e3 }), nz = noise(16380, 0.01, 5); for (let k = 0; k < iq.length; k++) iq[k] += nz[k]; assert.equal(looksLikeLte(iq, 16e6), true);
  forgetLteLocks(); const far = decodeLte({ iq, rateHz: 16e6, centerHz: 2140e6, t: 1 }, null, { searchKHz: 7400 }); assert.equal(far.packets[0].fields.pci, 28); assert.equal(far.packets[0].mhz, 2143.3); forgetLteLocks(); }
console.log('lte: ok');
