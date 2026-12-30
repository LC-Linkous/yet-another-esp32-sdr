// SPDX-License-Identifier: GPL-3.0-only
// The hardware check's arithmetic, and one whole run against the simulated receiver.
import assert from 'node:assert/strict';
import { settleGain, surveyRetune, surveyConfirm, GAIN_STEP, SURVEY_SHIFT_MHZ, MAX_HALF_MHZ, STANDS_OUT_DB, BAND_PRESETS, defaultBands, bandProblem, bandInRange, resolveGain, pickRate, halfSpan, plan, BandReading, summarize, compare, bandVerdict, antennaVerdict, choose, readingsNeeded, SAMPLES,
  surveyPoints, surveyRow, healthFindings, BAD_RESETS, hasXiaoC6Switch, SWITCH_STATES, FFT, toDb } from '../web/js/ui/hwcheck.js';
import { SimSdr } from '../web/js/device/sim.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// presets and the table's rules
for (const b of BAND_PRESETS) eq(bandProblem(b), null, b.name);
eq(defaultBands('S3').filter(b => b.use).map(b => b.first), [2400, 1930, 2110], 'S3: the 2.4 GHz band and both cellular downlinks');
eq(defaultBands('C6').filter(b => b.use).map(b => b.first), [2400, 2110], 'C6 has not been seen to receive below 1950 MHz');
eq(defaultBands('C5').filter(b => b.use).map(b => b.first), [2400, 5180, 5745], 'C5: 2.4 GHz and both parts of 5 GHz; no cellular, which is below its measured range');
eq(defaultBands(null).filter(b => b.use).map(b => b.first), [2400, 1930, 2110], 'unknown chip: nothing in 5 GHz by default');
ok(!('optional' in defaultBands('S3')[3]), 'the preset marker does not leak into the table');
eq(bandInRange('S3', { first: 5180, last: 5320 }), false); eq(bandInRange('XX', { first: 2400, last: 2484 }), null);
ok(/whole MHz/.test(bandProblem({ first: 2400.5, last: 2484, gain: 'mid' })));
ok(/100 to 6000/.test(bandProblem({ first: 50, last: 200, gain: 'mid' })));
ok(/above first/.test(bandProblem({ first: 2484, last: 2400, gain: 'mid' })));
ok(/split it/.test(bandProblem({ first: 2000, last: 2500, gain: 'mid' })));
ok(/gain/.test(bandProblem({ first: 2400, last: 2484, gain: 'loud' })));
eq(resolveGain('mid', 0, 60), 39); eq(resolveGain('high', 0, 60), 54); eq(resolveGain(99, 0, 60), 60); eq(resolveGain(3, 10, 60), 10);
eq(pickRate([80e6, 40e6, 16e6]), 40e6); eq(pickRate([80e6]), 80e6); eq(pickRate([8e6, 4e6]), 8e6);
eq(halfSpan(40e6), 6); eq(halfSpan(20e6), 6); eq(halfSpan(8e6), 3); eq(halfSpan(4e6), 1);

// the sweep covers the band without gaps, at any rate
for (const rate of [80e6, 40e6, 16e6, 8e6, 4e6]) for (const b of BAND_PRESETS) {
  const half = halfSpan(rate), t = plan(b, rate);
  ok(t[0] - half <= b.first && t.at(-1) + half >= b.last, `${b.name} at ${rate}: covered at both ends`);
  ok(t.every((c, i) => !i || c - t[i - 1] <= 2 * half), 'no gap between tunings');
  ok(t.every(Number.isInteger), 'whole MHz');
}
eq(plan({ first: 2400, last: 2484 }, 40e6), [2406, 2418, 2430, 2442, 2454, 2466, 2478]);

// folding: a tone lands in the right megahertz, the DC spur is left out
const flat = (db, extra = {}) => { const s = new Array(FFT).fill(db); for (const [j, v] of Object.entries(extra)) s[j] = v; return s; };
const bin = (offMHz, rate) => Math.round(FFT / 2 + offMHz * 1e6 * FFT / rate);
{
  const band = { first: 2400, last: 2484 }, r = new BandReading(band), rate = 40e6;
  for (const c of plan(band, rate)) r.fold(c, flat(-80, { [FFT / 2]: -10, ...(c === 2442 ? { [bin(0.5, rate)]: -40 } : {}) }), rate);
  const lin = r.linear(), s = summarize(band, lin);
  ok(lin.every(Number.isFinite), 'every cell of the band got something');
  eq(s.peakMHz, 2442, 'the tone at 2442.5 MHz is in the 2442 cell'); eq(s.floorDb, -80, 'the floor is the flat level, untouched by the DC spur');
  ok(s.peakOverFloorDb > 20 && s.peakOverFloorDb < 40, 'one bin of a cell at -40 dB, the rest at -80');
  eq(s.cellsDb.length, 84);
}
{ const r = new BandReading({ first: 2400, last: 2410 }); eq(summarize(r.band, r.linear()), { floorDb: null, peakDb: null, peakMHz: null, peakOverFloorDb: null, cellsDb: new Array(10).fill(null) }, 'nothing measured is said, not guessed'); }

// the antenna check
const cells = (base, bumps = {}) => Array.from({ length: 40 }, (_, k) => 10 ** ((base + (bumps[k] || 0)) / 10));
eq([choose(4, 2), choose(6, 3), choose(8, 4), choose(5, 0)], [6, 20, 70, 1]); eq([1, 2, 3, 4, 5].map(readingsNeeded), [3, 4, 4, 5, 5]);
{
  const on = k => cells(-80, { 7: k, 8: k - 1 }), off = () => cells(-80);
  const v = bandVerdict([on(12), on(10), on(11)], [off(), off(), off()]);
  eq([v.kind, v.cell, v.signals, v.chance, v.need], ['follows', 7, 1, 0.05, 3], 'one signal, three readings of each: luck does this once in twenty'); ok(Math.abs(v.riseDb - 11.1) < 0.3, 'about 11 dB: ' + v.riseDb); ok(Math.abs(v.bandRiseDb) < 0.5, 'the rest of the band did not move');
  eq(bandVerdict([on(12), on(10)], [off(), off()]).kind, 'likely', 'two of each: one time in six is luck, so not a pass yet');
  eq(bandVerdict([on(12)], [off()]).kind, 'likely', 'one of each is a coin toss, and is called that'); eq(bandVerdict([on(12)], [off()]).chance, 0.5);
  eq(bandVerdict([on(12), off(), on(11)], [off(), on(12), off()]).kind, 'none', 'a signal that comes and goes by itself averages out');
  eq(bandVerdict([on(16), off(), on(15)], [off(), off(), on(3)]).kind, 'unsteady', 'large on average, but one reading does not agree');
  eq(bandVerdict([cells(-80, { 3: 9 }), cells(-80, { 3: 9 }), cells(-80, { 3: 9 })], [cells(-80, { 3: 7 }), cells(-80, { 3: 7 }), cells(-80, { 3: 7 })]).kind, 'slight');
  eq(bandVerdict([off(), off()], [off(), off()]).kind, 'quiet', 'a flat band has nothing to test with');
  eq(bandVerdict([cells(-80, { 3: 9 }), cells(-80, { 3: 9 })], [cells(-80, { 3: 9 }), cells(-80, { 3: 9 })]).kind, 'none', 'a steady signal that ignores the change');
  eq(compare([[NaN, NaN]], [[NaN, NaN]]).riseDb, null);
  const wide = Object.fromEntries(Array.from({ length: 25 }, (_, k) => [k + 5, 10])); eq(compare([cells(-80, wide)], [cells(-80)]).signals, 2, 'a run of 25 MHz counts as two signals');
  eq(compare([cells(-80, { 3: 10, 4: 10, 20: 10 })], [cells(-80)]).signals, 2, 'two separate runs');
  const V = k => ({ kind: k });
  eq(antennaVerdict([V('none'), V('follows')]), 'pass'); eq(antennaVerdict([V('none'), V('likely')]), 'more'); eq(antennaVerdict([V('none'), V('slight')]), 'unclear'); eq(antennaVerdict([V('unsteady'), V('quiet')]), 'unclear');
  eq(antennaVerdict([V('none'), V('quiet')]), 'fail'); eq(antennaVerdict([V('quiet'), V('quiet')]), 'quiet'); eq(antennaVerdict([]), 'more');
  eq(antennaVerdict([{ kind: 'none', readings: [1, 1] }]), 'more', 'one reading of each never fails a board'); eq(antennaVerdict([{ kind: 'none', readings: [2, 2] }]), 'fail'); eq(antennaVerdict([{ kind: 'follows', readings: [3, 3] }, { kind: 'none', readings: [1, 3] }]), 'pass');
}
// luck: traffic that is on or off at random in each reading, with nothing changed between the states, must not pass more than it is allowed to
{
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const reading = () => { const bumps = {}; for (const ch of [2, 12, 22, 32]) if (rnd() < 0.4) for (let k = 0; k < 6; k++) bumps[ch + k] = 8 + 10 * rnd(); return cells(-80, bumps); };
  for (const [nEach, most] of [[2, 0], [3, 0], [4, 0.05], [5, 0.05]]) {
    let pass = 0; const trials = 3000;
    for (let t = 0; t < trials; t++) pass += bandVerdict(Array.from({ length: nEach }, reading), Array.from({ length: nEach }, reading)).kind === 'follows';
    ok(pass / trials <= most, `${nEach} readings of each, nothing changed: passed ${pass} of ${trials} by luck (allowed ${most})`);
  }
  // and a real change still passes through the same traffic
  let pass = 0; for (let t = 0; t < 300; t++) { const on = () => { const r = reading(); for (let k = 36; k < 39; k++) r[k] *= 10; return r; }; pass += bandVerdict([on(), on(), on(), on(), on()], Array.from({ length: 5 }, reading)).kind === 'follows'; }
  ok(pass >= 240, `a steady signal that follows the change is found through random traffic: ${pass} of 300`);
}

// the receiver's own spur, 7 to 8 MHz either side of every tuning (seen on an S3 and a C5 on December 28, 2026), is outside what is used
for (const rate of [40e6, 20e6]) {
  const band = { first: 2496, last: 2690 }, r = new BandReading(band);
  for (const c of plan(band, rate)) r.fold(c, flat(-64, { [bin(7.5, rate)]: -40, [bin(-7.5, rate)]: -40, [bin(7.9, rate)]: -40, [bin(-7.1, rate)]: -40 }), rate);
  const s = summarize(band, r.linear()); ok(r.linear().every(Number.isFinite), 'still no gap'); eq(s.peakOverFloorDb, 0, `no false peak where tunings meet, at ${rate / 1e6} MS/s`);
}
ok(MAX_HALF_MHZ <= 6);
// gain: lowered while samples hit full scale, on a band's first reading only
{
  const clipsAbove = limit => async g => ({ clipped: g > limit, at: g }), seen = [];
  eq(await settleGain(clipsAbove(100), 74, 0), { clipped: false, at: 74, gain: 74, lowered: 0 }, 'nothing clipped: one sweep at the gain asked for');
  eq(await settleGain(clipsAbove(60), 74, 0), { clipped: false, at: 56, gain: 56, lowered: 3 }, '74 -> 68 -> 62 -> 56');
  eq((await settleGain(clipsAbove(-1), 74, 0)).gain, 74 - 4 * GAIN_STEP, 'it gives up after four steps and says it still clipped'); ok((await settleGain(clipsAbove(-1), 74, 0)).clipped);
  eq((await settleGain(clipsAbove(-1), 8, 5)).gain, 8, 'never below the board\'s lowest gain');
  eq(await settleGain(async g => { seen.push(g); return { clipped: true }; }, 74, 0, { tries: 0 }), { clipped: true, gain: 74, lowered: 0 }, 'a gain typed as a number, or one already settled, is not changed'); eq(seen, [74]);
  eq(await settleGain(async () => null, 74, 0), null, 'a stopped sweep stays stopped');
}
// the survey
eq(surveyPoints(1800, 1860, 20), [1800, 1820, 1840, 1860]);
for (const bad of [[1800.5, 1900, 10], [50, 1900, 10], [1900, 1800, 10], [100, 6000, 1], [1800, 1900, 0]]) assert.throws(() => surveyPoints(...bad)), n++;
{
  const quiet = surveyRow(2000, [flat(-80), flat(-80)], 40e6, 'S3'), loud = surveyRow(5200, [flat(-80, { [bin(-3, 40e6)]: -30 })], 40e6, 'S3');
  eq([quiet.standsOut, quiet.known, quiet.floorDb], [false, true, -80]); eq([loud.standsOut, loud.known, loud.peakMHz], [true, false, 5196]);
  eq(surveyRow(2000, [flat(-80)], 40e6, 'XX').known, null);
  // a point that stands out is taken again from a tuning 3 MHz to the side its peak is on
  eq(surveyRetune(loud), 5200 - SURVEY_SHIFT_MHZ); eq(surveyRetune({ mhz: 2000, peakMHz: 2004 }), 2003); eq(surveyRetune({ mhz: 2000, peakMHz: 2000 }), 2003);
  // a signal on the air is at the same frequency from the new tuning (now 0 MHz from it instead of -3)
  const look = extra => surveyRow(surveyRetune(loud), [flat(-80, extra)], 40e6, 'S3');
  const real = surveyConfirm(loud, look({ [bin(0.4, 40e6)]: -30 }));
  eq([real.standsOut, real.confirmed, real.artefact, real.once], [true, true, undefined, undefined]);
  // something the receiver makes sits at the same offset from the new tuning, so at another frequency
  const made = surveyConfirm(loud, look({ [bin(-3, 40e6)]: -30 }));
  eq([made.standsOut, made.artefact], [false, true], 'it moved with the tuning'); eq(made.peakMHz, loud.peakMHz, 'the row still says where it was seen');
  // traffic that came and went is in neither place the second time: still a signal, and said to have been seen once
  const once = surveyConfirm(loud, look({}));
  eq([once.standsOut, once.once, once.artefact], [true, true, undefined], 'not blamed on the receiver');
  // a signal several megahertz wide covers the first spot whichever megahertz of it was strongest: confirmed
  const slab = (from, to, db) => { const o = {}; for (let j = bin(from, 40e6); j <= bin(to, 40e6); j++) o[j] = db; return o; };
  const wideFirst = surveyRow(5200, [flat(-80, { ...slab(-5.5, -1.5, -45), [bin(-5, 40e6)]: -40 })], 40e6, 'S3'); ok(wideFirst.standsOut);
  eq(surveyConfirm(wideFirst, surveyRow(surveyRetune(wideFirst), [flat(-80, { ...slab(-2.5, 1.5, -45), [bin(1, 40e6)]: -40 })], 40e6, 'S3')).confirmed, true);
  // a peak right beside its tuning: the same offset the second time is the middle of the capture, where the DC spur lives. Not judged.
  const near = surveyRow(2400, [flat(-80, { [bin(1.4, 40e6)]: -30 })], 40e6, 'S3');
  eq(surveyConfirm(near, surveyRow(surveyRetune(near), [flat(-80, { [bin(1.4, 40e6)]: -30 })], 40e6, 'S3')).once, true, 'left as seen once, not blamed on the receiver');
  ok(STANDS_OUT_DB > 6);
}

// the XIAO C6 switch is only offered on a C6 that lists both pins, and ends released
ok(hasXiaoC6Switch('C6', [{ pin: 3, state: 'Z' }, { pin: 14, state: 'Z' }, { pin: 5, state: 'Z' }])); ok(!hasXiaoC6Switch('C6', [{ pin: 3, state: 'Z' }])); ok(!hasXiaoC6Switch('S3', [{ pin: 3, state: 'Z' }, { pin: 14, state: 'Z' }]));
eq(SWITCH_STATES.released, [[14, 'Z'], [3, 'Z']]); ok(Object.values(SWITCH_STATES).flat().every(([p, s]) => [3, 14].includes(p) && ['0', '1', 'Z'].includes(s)), 'only the two switch pins are ever driven');

// a whole reading against the simulated receiver: Wi-Fi shows over the floor, an empty band does not
{
  const dev = new SimSdr({ paced: false }); await dev.connect(); const rate = pickRate(dev.rxRates);
  const read = async band => { const r = new BandReading(band); for (const c of plan(band, rate)) for (let i = 0; i < 3; i++) r.fold(c, (await dev.capture({ frequency: c, rate, bits: 8, fft: FFT, samples: SAMPLES, gainMode: 'MANUAL', gain: 40 })).spectrum, rate); return summarize(band, r.linear()); };
  const wifi = await read({ first: 2400, last: 2484 }), empty = await read({ first: 2110, last: 2200 });
  ok(wifi.cellsDb.every(x => x != null) && empty.cellsDb.every(x => x != null), 'every megahertz measured');
  ok(wifi.peakOverFloorDb > empty.peakOverFloorDb + 3, `the simulator's Wi-Fi stands out (${wifi.peakOverFloorDb} dB) where the empty band does not (${empty.peakOverFloorDb} dB)`);
  ok(toDb(1) === 0);
}
// board health
{
  const good = { v: 1, reset: 'power-on', reset_code: 1, uptime_ms: 125000, temp_c: 41.5, heap_free: 262144, heap_min: 250000, captures_sent: 320, send_failures: 0, label: '' };
  const f = h => healthFindings(h), txt = h => f(h).map(x => x.text).join('\n'), lv = h => f(h).map(x => x.level);
  eq(lv(good), ['ok', 'ok', 'ok', 'ok']); ok(/power was applied; up for 2 min/.test(txt(good))); ok(/41\.5 °C/.test(txt(good))); ok(/256 kB free, never below 244 kB/.test(txt(good))); ok(/320 sent, none lost/.test(txt(good)));
  for (const r of Object.keys(BAD_RESETS)) { const x = f({ ...good, reset: r }); eq(x[0].level, 'warn', r); ok(x[0].text.includes(BAD_RESETS[r])); }
  ok(/try another cable/.test(txt({ ...good, reset: 'brownout' }))); ok(/by USB/.test(txt({ ...good, reset: 'usb' }))); eq(f({ ...good, reset: 'something-new' })[0].level, 'ok', 'a reason this page does not know is shown as the board gave it');
  eq(f({ ...good, temp_c: 72 })[1].level, 'warn'); eq(f({ ...good, temp_c: 88 })[1].level, 'fail'); eq(f({ ...good, temp_c: null })[1].level, 'info'); eq(f({ ...good, temp_c: 250 })[1].level, 'warn'); eq(f({ ...good, temp_c: 'hot' })[1].level, 'warn');
  eq(f({ ...good, heap_min: 9000 })[2].level, 'warn'); eq(f({ ...good, send_failures: 3 })[3].level, 'warn'); ok(/3 not delivered whole/.test(txt({ ...good, send_failures: 3 })));
  eq(f(null)[0].level, 'fail'); eq(f('x')[0].level, 'fail'); eq(lv({}), ['warn', 'warn'], 'an empty reply says what is missing and invents nothing'); ok(/did not say why/.test(txt({})) && /did not report a temperature/.test(txt({})));
  ok(/1\.5 h/.test(txt({ ...good, uptime_ms: 5400e3 }))); ok(/45 s/.test(txt({ ...good, uptime_ms: 45000 })));
}
console.log(`hwcheck_test: ${n} checks passed`);
