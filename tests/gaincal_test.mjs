// SPDX-License-Identifier: GPL-3.0-only
// Gain index into relative dB (device/gaincal.js): walks of a tone at several levels, stitched into one table.
//   node tests/gaincal_test.mjs
import assert from 'node:assert/strict';
import { stitchGain, relDb, gainOf, referLevel, calKey, loadCal, saveCal, forgetCal, GAINCAL_ATTENS } from '../web/js/device/gaincal.js';

// A made-up receiver: unequal steps (1.5 dB an index up to 20, 0.5 dB from 20 to 30, 1 dB above), a floor at -85 dBFS,
// and an output that flattens toward -3 dBFS. The tone reads -70 dBFS at index 0 with no attenuation.
const truth = g => (g <= 20 ? 1.5 * g : g <= 30 ? 30 + 0.5 * (g - 20) : 35 + (g - 30));
const receiver = (atten, { jitter = 0, seed = 1 } = {}) => { let s = seed * 9973; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2 * jitter;
  return Array.from({ length: 61 }, (_, g) => { const ideal = -70 - atten + truth(g), level = -3 - 10 * Math.log10(1 + 10 ** ((-3 - ideal) / 10)) + rnd(), floor = -85 + 0.2 * truth(g) / 6, snr = level - floor;       // soft limit at -3 dBFS
    return { x: g, found: snr >= 10, levelDb: +level.toFixed(2), snrDb: +snr.toFixed(1), floorDb: floor }; }); };
const walks = (o = {}) => GAINCAL_ATTENS.map((a, i) => ({ attenDb: a, points: receiver(a, { ...o, seed: i + 1 }) }));

{ const cal = stitchGain(walks()); assert.ok(cal, 'a table');
  assert.equal(cal.indices.length, 61); assert.equal(cal.relDb[cal.indices.indexOf(cal.refIndex)], 0);
  // every index whose steps were measured is within 0.6 dB of the truth, against the reference index
  let worst = 0, n = 0; cal.indices.forEach((g, i) => { if (cal.state[i] === 'measured') { n++; worst = Math.max(worst, Math.abs(cal.relDb[i] - (truth(g) - truth(cal.refIndex)))); } });
  assert.ok(n >= 40, `${n} indices measured`); assert.ok(worst < 0.6, `worst error ${worst.toFixed(2)} dB`);
  // the unequal steps are found, not smoothed over
  assert.ok(Math.abs((relDb(cal, 18) - relDb(cal, 12)) - 9) < 0.4); assert.ok(Math.abs((relDb(cal, 29) - relDb(cal, 23)) - 3) < 0.4); assert.ok(Math.abs((relDb(cal, 40) - relDb(cal, 34)) - 6) < 0.4);
  assert.match(cal.note, /are not equal/); assert.match(cal.note, new RegExp(`as at index ${cal.refIndex}`));
  assert.ok(cal.from < 12 && cal.to >= 50, `${cal.from} to ${cal.to}`);
  // between two indices: a straight line; outside the table: nothing
  assert.equal(relDb(cal, 12.5), +((relDb(cal, 12) + relDb(cal, 13)) / 2).toFixed(2)); assert.equal(relDb(cal, 61), null); assert.equal(relDb(cal, -1), null); assert.equal(relDb(null, 5), null);
  // a capture's gain, and a level referred to the reference index
  const g = relDb(cal, 44); assert.equal(gainOf(cal, { first: 44, min: 44, max: 44, changes: 0 }), g); assert.equal(referLevel(cal, -40, { min: 44, max: 44 }), +(-40 - g).toFixed(2));
  assert.equal(gainOf(cal, { min: 10, max: 44 }), null, 'gain moved a long way during the capture'); assert.equal(gainOf(cal, { min: 44, max: 44, approximate: true }), null); assert.equal(gainOf(cal, null), null);
  assert.equal(gainOf(cal, { min: 25, max: 26 }), +((relDb(cal, 25) + relDb(cal, 26)) / 2).toFixed(2), 'a small move: the middle'); assert.equal(referLevel(cal, null, { min: 44, max: 44 }), null);
}
// with noise on the readings the table still holds to within a dB
{ const cal = stitchGain(walks({ jitter: 0.3 })); let worst = 0; cal.indices.forEach((g, i) => { if (cal.state[i] !== 'estimated' && g >= cal.from && g <= cal.to) worst = Math.max(worst, Math.abs(cal.relDb[i] - (truth(g) - truth(cal.refIndex)))); });
  assert.ok(worst < 1.6, `worst error with noise ${worst.toFixed(2)} dB`); }
// one walk only: every step rests on one tone level, and the table says so; the stretch is shorter
{ const cal = stitchGain([{ attenDb: 20, points: receiver(20) }]); assert.ok(cal); assert.ok(cal.steps.every(s => s.state === 'single' || s.state === 'estimated')); assert.ok(cal.estimated > 5); assert.match(cal.note, /rest on one tone level only/); assert.match(cal.note, /could not be measured/);
  // steps nobody measured are assumed typical and flagged
  const i = cal.steps.findIndex(s => s.state === 'estimated'); assert.equal(cal.steps[i].db, cal.typicalStepDb); assert.equal(cal.state[cal.indices.indexOf(cal.steps[0].from)], 'estimated'); }
// two walks that disagree on a stretch (a receiver that compresses early at the stronger tone): flagged, not hidden
{ const a = receiver(30), b = receiver(10).map(p => (p.x >= 30 && p.x <= 36 ? { ...p, levelDb: p.levelDb - (p.x - 30) * 2 } : p.x > 36 ? { ...p, levelDb: p.levelDb - 12 } : p));
  const cal = stitchGain([{ attenDb: 30, points: a }, { attenDb: 10, points: b }]); assert.ok(cal.disagree >= 4, JSON.stringify(cal.steps.filter(s => s.state === 'disagree'))); assert.match(cal.note, /came out differently at different tone levels/); }
// nothing usable: no table
assert.equal(stitchGain([{ attenDb: 0, points: Array.from({ length: 10 }, (_, x) => ({ x, found: false })) }]), null); assert.equal(stitchGain([{ attenDb: 0, points: [{ x: 3, found: true, levelDb: -40, snrDb: 30 }] }]), null);
// coarse walks (every third index) work the same, and the indices between are a straight line
{ const cal = stitchGain(GAINCAL_ATTENS.map(a => ({ attenDb: a, points: receiver(a).filter(p => p.x % 3 === 0) }))); assert.equal(cal.indices.length, 21); assert.ok(Math.abs((relDb(cal, 40) - relDb(cal, 34)) - 6) < 0.5); }
// kept per board
{ const mem = new Map(), store = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }, cal = stitchGain(walks());
  assert.equal(calKey({ label: 'window', device: 'ESP32-C5' }), 'label:window'); assert.equal(calKey({ device: 'ESP32-C5' }), 'device:ESP32-C5'); assert.equal(calKey({}), null);
  assert.equal(loadCal('label:window', store), null); assert.ok(saveCal('label:window', { ...cal, made: '2026-12-30T00:00:00Z' }, store)); assert.equal(loadCal('label:window', store).refIndex, cal.refIndex); assert.equal(loadCal('label:other', store), null);
  mem.set('ya-esp32-sdr.gaincal', 'not json'); assert.equal(loadCal('label:window', store), null); assert.ok(saveCal('label:window', cal, store)); assert.ok(forgetCal('label:window', store)); assert.equal(loadCal('label:window', store), null); assert.equal(forgetCal('label:window', store), false);
  assert.equal(saveCal(null, cal, store), false); assert.equal(loadCal('x', null), null); }
console.log('gaincal ok: unequal steps recovered from five walks, flagged where walks disagree or nothing was measured, levels referred to one index');
