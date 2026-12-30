// SPDX-License-Identifier: GPL-3.0-only
// The anomaly watcher, measured on made-up packet histories with known things planted in them (tests/helpers/synth_track.mjs).
// The bounds below are loose versions of what was measured on December 27, 2026, over 60 runs each; docs/manual.md quotes those.
import assert from 'node:assert/strict';
import { Watcher, summarize, median, spread, SENSITIVITY, WATCHED, PERSIST, MIN_PACKETS, ANOMALY_FORMAT } from '../web/js/ui/anomaly.js';
import { synth } from './helpers/synth_track.mjs';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const T = 25;
const run = (o, sensitivity = 'medium', setup = () => {}) => { const { points, truth } = synth(o), w = new Watcher({ sensitivity }), flags = []; points.forEach((p, i) => { setup(w, i); flags.push(...w.add(p).map(f => ({ ...f, i }))); }); return { flags, truth, points, w }; };

// ---- the arithmetic ----
eq(median([3, 1, 2]), 2); eq(median([4, 1, 2, 3]), 2.5); eq(median([]), null); eq(median([1, null, NaN, 3]), 2);
ok(Math.abs(spread([1, 2, 3, 4, 5, 6, 7, 8, 9]) - 1.4826 * 2) < 1e-9); ok(spread([5, 5, 5, 5, 500]) === 0, 'one wild value does not inflate the spread');
{ const s = summarize([{ level: -40, offsetKHz: 10, errDb: -20, gapS: 1 }, { level: -40, offsetKHz: 10, errDb: null, gapS: 3 }, { level: -42, offsetKHz: 12, errDb: -18, gapS: 2 }]);
  eq(s.level, { median: -40, spread: 1, n: 3 }, 'the spread is never taken to be below the lane\'s floor'); eq(s.errDb.n, 2); eq(s.gapS, { median: 2, n: 3 }); eq(summarize([]).level, null); }

// ---- a steady device is left alone ----
for (const [sens, most] of [['low', 0.5], ['medium', 3], ['high', 25]]) for (const heard of [0.05, 0.3, 0.8]) {
  let flags = 0; for (let s = 1; s <= T; s++) flags += run({ seed: s, packets: 300, heard }, sens).flags.length;
  ok(flags / (T * 300) * 1000 <= most, `steady device, ${Math.round(heard * 100)} % of packets caught, ${sens}: ${(flags / (T * 300) * 1000).toFixed(2)} false flags per 1000 packets (allowed ${most})`);
}
{ // and what false flags there are come from the gap lane, which is the erratic one
  const kinds = new Set(); for (let s = 1; s <= T; s++) for (const f of run({ seed: s, packets: 300, heard: 0.05 }, 'high').flags) kinds.add(f.lane); ok([...kinds].every(k => k === 'gapS'), [...kinds].join()); }

// ---- planted changes are found ----
const caught = (event, mine, sens, extra = {}, setup) => { let hit = 0, delay = 0; for (let s = 1; s <= T; s++) { const f = run({ seed: s, packets: 300, heard: 0.3, events: [{ at: 150, ...event }], ...extra }, sens, setup).flags.find(f => f.i >= 150 && mine(f)); if (f) { hit++; delay += f.i - 150; } } return { share: hit / T, delay: hit ? delay / hit : null }; };
const lane = (k, kind = 'step') => f => f.lane === k && f.kind === kind;
{ const r = caught({ kind: 'step', lane: 'level', by: -10 }, lane('level'), 'low'); ok(r.share >= 0.9 && r.delay <= 4, `a 10 dB drop at low sensitivity: ${r.share}, after ${r.delay} packets`); }
{ const r = caught({ kind: 'step', lane: 'level', by: -6 }, lane('level'), 'medium'); ok(r.share >= 0.6, `a 6 dB drop at medium: ${r.share}`); }
{ const r = caught({ kind: 'step', lane: 'level', by: -6 }, lane('level'), 'high'); ok(r.share >= 0.95 && r.delay <= 4, `a 6 dB drop at high: ${r.share}`); }
{ const r = caught({ kind: 'step', lane: 'level', by: 3 }, lane('level'), 'low'); ok(r.share <= 0.05, `a 3 dB rise is inside the noise at low sensitivity, and is left alone: ${r.share}`); }
{ const r = caught({ kind: 'step', lane: 'offsetKHz', by: 15 }, lane('offsetKHz'), 'medium'); ok(r.share >= 0.85, `a 15 kHz jump in offset at medium: ${r.share}`); }
{ const r = caught({ kind: 'step', lane: 'errDb', by: 6 }, lane('errDb'), 'medium'); ok(r.share >= 0.9, `I/Q error 6 dB worse at medium: ${r.share}`); }
{ const r = caught({ kind: 'interval', times: 4 }, f => f.lane === 'gapS' && f.kind === 'step' && f.delta > 0, 'medium'); ok(r.share >= 0.75 && r.delay <= 20, `the device sending four times less often, at medium: ${r.share} after ${r.delay} packets`); }
for (const sens of ['low', 'medium', 'high']) { const r = caught({ kind: 'restart' }, f => f.kind === 'restart', sens); ok(r.share === 1 && r.delay === 0, `a restart of a source board is seen at once (${sens})`); }
for (const sens of ['low', 'medium', 'high']) ok(caught({ kind: 'spike', lane: 'level', by: -15 }, f => f.lane === 'level', sens).share === 0, `one packet 15 dB off is not a change (${sens})`);
// a slow drift: the recent baseline follows it and says nothing; a frozen one does not move, and catches it
{ const slow = { kind: 'drift', lane: 'level', per: -0.08 };
  ok(caught(slow, f => f.lane === 'level', 'medium').share <= 0.1, 'recent baseline: a slow drift goes unnoticed');
  const r = caught(slow, lane('level', 'away'), 'medium', {}, (w, i) => { if (i === 60) w.freeze('start'); }); ok(r.share >= 0.95, `frozen baseline: found (${r.share}, after ${r.delay} packets)`); }

// ---- what a flag says ----
{
  const r = run({ seed: 3, packets: 220, heard: 0.5, events: [{ at: 120, kind: 'step', lane: 'level', by: -12 }] }, 'medium'), f = r.flags.find(lane('level'));
  ok(f && f.delta < -9 && f.delta > -15 && f.baseline === 'recent' && f.n === PERSIST && f.spreads > 4.5, JSON.stringify(f)); ok(/^level fell by \d+\.\d dB, from about -4\d\.\d to -5\d\.\d, and stayed there for 5 packets \(usual spread \d\.\d dB\)\.$/.test(f.text), f.text);
  eq(r.flags.filter(lane('level')).length, 1, 'a change that stays is flagged once, not again with every packet'); ok(r.w.flags.length === r.flags.length);
}
// ---- going quiet, and coming back ----
{
  const { points } = synth({ seed: 5, packets: 80, heard: 0.5 }), w = new Watcher(); for (const p of points) w.add(p);
  const last = points.at(-1).t; eq(w.tick(last + 3), null, 'three seconds is not silence'); const q = w.tick(last + 60);
  ok(q && q.kind === 'quiet' && /^Not heard for 60 s; it was usually heard every \d/.test(q.text), q && q.text); eq(w.tick(last + 90), null, 'said once');
  const back = w.add({ ...points.at(-1), t: last + 100, gapS: 100 }); ok(back.some(f => f.kind === 'heard-again' && /after 100 s of silence/.test(f.text)));
  const few = new Watcher(); few.add(points[0]); eq(few.tick(points[0].t + 999), null, 'too few packets to know what quiet is');
  // a device that is only heard every 20 s needs a longer silence
  const slow = new Watcher(); for (let i = 0; i < 40; i++) slow.add({ t: i * 20, level: -40, offsetKHz: 0, errDb: -20, gapS: i ? 20 : null }); eq(slow.tick(39 * 20 + 100), null); ok(slow.tick(39 * 20 + 200));
}
// ---- learning: history is taken in without raising anything ----
{ const { points } = synth({ seed: 9, packets: 200, heard: 0.5, events: [{ at: 100, kind: 'step', lane: 'level', by: -12 }] }), w = new Watcher(); for (const p of points) w.add(p, true); eq(w.flags.length, 0); eq(w.points.length, 200); }

// ---- frozen baselines: several, one in use, exported and loaded ----
{
  const w = new Watcher(); eq(w.freeze('too early'), null, `needs ${MIN_PACKETS} packets`);
  const { points } = synth({ seed: 11, packets: 260, heard: 0.5, events: [{ at: 130, kind: 'step', lane: 'level', by: -9 }, { at: 200, kind: 'step', lane: 'level', by: 9 }] }); const flags = [];
  points.forEach((p, i) => { if (i === 60) w.freeze('near', { device: 'aa:bb' }); if (i === 180) w.freeze('far'); if (i === 181) w.use('near'); flags.push(...w.add(p).map(f => ({ ...f, i }))); });
  eq(w.baselines.map(b => b.name), ['near', 'far']); eq(w.inUse.name, 'near'); ok(Math.abs(w.baselines[0].lanes.level.median - -45) < 1 && Math.abs(w.baselines[1].lanes.level.median - -54) < 1.5);
  const away = flags.filter(f => f.kind === 'away' && f.lane === 'level'), back = flags.filter(f => f.kind === 'back' && f.lane === 'level');
  ok(away.length >= 1 && away[0].i >= 130 && away[0].i < 145 && away[0].baseline === 'near' && /below the baseline "near"/.test(away[0].text), JSON.stringify(away[0]));
  ok(back.length >= 1 && back.at(-1).i >= 200 && /back within the baseline "near"/.test(back.at(-1).text), 'and back when the level returned');
  // export and load: the same numbers, in another watcher
  const file = JSON.parse(JSON.stringify(w.baselines[0])); eq([file.format, file.kind, file.name, file.device, file.packets], [ANOMALY_FORMAT, 'ya-esp32-sdr-baseline', 'near', 'aa:bb', 40]); ok(!isNaN(Date.parse(file.taken)));
  const w2 = new Watcher(), b = w2.load(file); eq(b.lanes, w.baselines[0].lanes); ok(w2.use('near') && w2.inUse.name === 'near');
  for (const bad of [null, {}, { kind: 'ya-esp32-sdr-baseline', format: 99, lanes: {} }, { kind: 'self-test', format: 1, lanes: {} }, { kind: 'ya-esp32-sdr-baseline', format: 1 }]) assert.throws(() => w2.load(bad), /not a baseline/), n++;
  eq(w2.load({ kind: 'ya-esp32-sdr-baseline', format: 1, name: 'x', lanes: { level: { median: 'a' }, offsetKHz: { median: 5, spread: 0.1, n: 3 } } }).lanes, { level: null, offsetKHz: { median: 5, spread: 3, n: 3 }, errDb: null, gapS: null }, 'a damaged lane is dropped; a spread below the floor is raised to it');
  w2.remove('near'); eq(w2.inUse, null); w.freeze('near'); eq(w.baselines.map(b => b.name), ['far', 'near'], 'freezing under a name again replaces it');
  w.reset(); eq([w.points.length, w.flags.length, w.baselines.length], [0, 0, 2], 'a new device starts afresh; the baselines are kept');
}
ok(Object.keys(SENSITIVITY).join() === 'low,medium,high' && WATCHED.every(l => l.floor > 0));
console.log(`anomaly_test: ${n} checks passed`);
