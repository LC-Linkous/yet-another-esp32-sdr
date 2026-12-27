// SPDX-License-Identifier: GPL-3.0-only
// The track view's arithmetic: what is measured from a packet, the points kept, stepping, and where things land on the canvas.
import assert from 'node:assert/strict';
import { Track, measure, thin, LANES, MAX_POINTS } from '../web/js/ui/track.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }, near = (a, b, tol, m) => { assert.ok(Math.abs(a - b) <= tol, `${m || ''} ${a} vs ${b}`); n++; };

// ---- measuring a packet ----
// a tone at a known offset, constant envelope, inside noise-free "kept" samples
const tone = (rate, hz, count, amp = () => 1) => { const I = new Float32Array(count), Q = new Float32Array(count); for (let k = 0; k < count; k++) { const a = amp(k), ph = 2 * Math.PI * hz * k / rate; I[k] = a * Math.cos(ph); Q[k] = a * Math.sin(ph); } return { channelI: I, channelQ: Q, rate, gated: true, keptIndex: Array.from({ length: count }, (_, k) => k) }; };
{ const m = measure(tone(4e6, 21000, 2000)); near(m.offsetKHz, 21, 0.01, 'offset of a +21 kHz tone'); ok(m.errDb <= -70, 'a perfect envelope has almost no error: ' + m.errDb); }
near(measure(tone(2e6, -150000, 1000)).offsetKHz, -150, 0.01, 'negative offsets too'); near(measure(tone(4e6, 0, 500)).offsetKHz, 0, 0.001);
{ // an envelope that wobbles by 10 %: sd/mean = 0.1/sqrt(2) -> -23 dB
  const m = measure(tone(4e6, 5000, 4000, k => 1 + 0.1 * Math.sin(k / 7))); near(m.errDb, 20 * Math.log10(0.1 / Math.SQRT2), 0.3, 'envelope error'); near(m.offsetKHz, 5, 0.05); }
{ // the size of the samples does not matter
  near(measure(tone(4e6, 5000, 2000, () => 0.01)).offsetKHz, 5, 0.01); ok(measure(tone(4e6, 5000, 2000, () => 0.01)).errDb <= -60); }
{ // kept samples with a hole in them: the jump across the hole is not counted as a phase step
  const s = tone(4e6, 30000, 3000); s.keptIndex = [...s.keptIndex.slice(0, 1000), ...s.keptIndex.slice(2200)]; near(measure(s).offsetKHz, 30, 0.01, 'a gap in the kept samples'); }
eq(measure(null), { offsetKHz: null, errDb: null }); eq(measure({ ...tone(4e6, 1, 100), gated: false }), { offsetKHz: null, errDb: null }, 'a packet that did not stand out is not measured'); eq(measure(tone(4e6, 1, 20)), { offsetKHz: null, errDb: null }, 'too few samples');
near(measure({ ...tone(4e6, 8000, 1000), gated: false }, true).offsetKHz, 8, 0.01, 'a strong packet that fills the capture is measured all the same');
{ const t = thin(Float32Array.from({ length: 2000 }, (_, i) => i), 100); eq([t.length, t[0], t[1], t[2], t[3]], [200, 0, 1, 20, 21], 'every tenth pair'); eq(thin(new Float32Array(8), 100).length, 8); eq(thin(new Float32Array(0)).length, 0); }

// ---- the points ----
const tr = new Track(), P = Array.from({ length: 6 }, (_, i) => ({ id: i }));
ok(tr.step(null, -1) === null && tr.size === 0);
[100, 101, 101.4, 104, 104.1, 110].forEach((t, i) => tr.add({ t, level: -40 - i, offsetKHz: i % 2 ? 12 + i : null, errDb: -20 + i, packet: P[i], trail: new Float32Array([i, i]) }));
eq(tr.points.map(p => p.gapS == null ? null : +p.gapS.toFixed(2)), [null, 1, 0.4, 2.6, 0.1, 5.9], 'the gap is worked out from the times');
eq(tr.indexOf(P[3]), 3); eq(tr.indexOf({}), -1);
ok(tr.step(P[3], -1).packet === P[2] && tr.step(P[3], 1).packet === P[4] && tr.step(P[0], -1).packet === P[0] && tr.step(P[5], 1).packet === P[5], 'steps stop at the ends');
ok(tr.step(null, -1).packet === P[5] && tr.step(null, 1).packet === P[0], 'from nothing selected: the newest, or the oldest');
eq(tr.within(110, 7).map(p => p.packet.id), [3, 4, 5]); eq(tr.within(110, 0).length, 6); eq(tr.within(200, 30).length, 0);
eq(tr.trailBefore(P[4], 2).map(t => t[0]), [2, 3], 'the two packets before it, oldest first'); eq(tr.trailBefore(P[0]).length, 0); eq(tr.trailBefore(null, 30).length, 5, 'nothing selected: before the newest');
eq(Track.stats(tr.points, 'level'), { min: -45, max: -40, median: -42, n: 6 }); eq(Track.stats(tr.points, 'offsetKHz'), { min: 13, max: 17, median: 15, n: 3 }, 'missing values are left out'); eq(Track.stats([], 'level'), null);
{ const big = new Track(); for (let i = 0; i < MAX_POINTS + 50; i++) big.add({ t: i, level: 0, packet: {} }); eq(big.size, MAX_POINTS, 'the oldest points go'); eq(big.points[0].t, 50); }

// ---- where things land ----
{
  const L = tr.layout(800, 300, 110, 20);
  eq(L.lanes.map(l => l.key), LANES.map(l => l.key)); eq([L.t0, L.t1], [90, 110]); near(L.x(110), L.plotRight, 1e-9); near(L.x(90), L.plotLeft, 1e-9); near(L.x(100), (L.plotLeft + L.plotRight) / 2, 1e-9);
  ok(L.lanes.every((l, i) => i === 0 || Math.abs(l.top - (L.lanes[i - 1].top + L.lanes[i - 1].height)) < 1e-9), 'lanes stack without gaps');
  const lv = L.lanes[0]; ok(lv.lo < -45 && lv.hi > -40, 'the scale has room above and below'); eq(L.lanes[3].lo, 0, 'gaps are drawn from zero');
  ok(Track.pick(L, L.x(104.08)).packet === P[4], 'the nearest point'); ok(Track.pick(L, L.x(104) - 1).packet === P[3]); eq(Track.pick(L, L.x(95)), null, 'nothing near');
  eq(tr.layout(800, 300, 110, 0).t0, 100, 'no window: from the first point'); eq(new Track().layout(800, 300, 110, 0).points.length, 0);
}
// ---- drawing does not throw, with and without data, on a stand-in canvas ----
{
  const calls = []; const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (...a) => { calls.push(k); return undefined; }, set: (t, k, v) => { t[k] = v; return true; } });
  const colors = { text: '#fff', muted: '#888', grid: '#333', accent: '#0cf', panel: '#000', band: '#024' };
  const L = tr.draw(ctx, 800, 300, { now: 110, windowS: 20, selected: P[4], colors }); ok(L.points.length === 6 && calls.includes('arc') && calls.includes('fillText'));
  new Track().draw(ctx, 800, 300, { now: 5, windowS: 60, selected: null, colors }); ok(true, 'an empty track draws');
}
console.log(`track_test: ${n} checks passed`);
