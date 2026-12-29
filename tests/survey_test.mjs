// SPDX-License-Identifier: GPL-3.0-only
// Survey: the step plan, the stitched spectrum, channel ranking, what stands out, and the hourly log.
//   node tests/survey_test.mjs
import assert from 'node:assert/strict';
import { RANGES, planSurvey, surveyRate, chipRange, channelsIn, Stitch, quietest, quietestText, emitters, OccupancyLog, USABLE, BIN_MHZ, MAX_SURVEY_RATE, MIN_LOOKS } from '../web/js/ui/survey.js';

const R3 = [80e6, 40e6, 16e6], R5 = [40e6, 20e6, 10e6, 5e6];
assert.deepEqual(RANGES.map(r => r.id), ['ism24', 'wide24', 'wifi5', 'fpv58', 'chip', 'custom']);
assert.equal(surveyRate(R3), 16e6); assert.equal(surveyRate(R5), 10e6); assert.equal(surveyRate([80e6, 40e6]), 40e6, 'nothing at 16 or below: the lowest there is'); assert.ok(MAX_SURVEY_RATE / 2e6 * USABLE < 7, 'the receivers\' spur 7 to 8 MHz off centre is outside what is used');
assert.deepEqual(chipRange('S3'), { lo: 1850, hi: 2750 }); assert.deepEqual(chipRange('??'), { lo: 2400, hi: 2484 });

// ---- the plan ----
let p = planSurvey({ lo: 2400, hi: 2484 }, [{ id: 'A', family: 'S3', rates: R3 }]);
assert.equal(p.ok, true); assert.equal(p.steps.A.rate, 16e6); assert.equal(p.steps.A.centres.length, 7, '84 MHz in steps of 12.8');
{ const c = p.steps.A.centres, half = 16 / 2 * USABLE; assert.ok(c[0] - half <= 2400 && c.at(-1) + half >= 2484, 'reaches both ends'); for (let i = 1; i < c.length; i++) assert.ok(c[i] - c[i - 1] <= 2 * half, 'no gap between steps'); }
// three boards share the range; each steps at its own rate
p = planSurvey({ lo: 2400, hi: 2484 }, [{ id: 'A', family: 'S3', rates: R3 }, { id: 'B', family: 'C5', rates: R5 }, { id: 'C', family: 'C6', rates: R3 }]);
assert.deepEqual(Object.keys(p.steps), ['A', 'B', 'C']); assert.deepEqual([p.steps.A.centres.length, p.steps.B.centres.length, p.steps.C.centres.length], [3, 4, 3]); assert.equal(p.steps.B.rate, 10e6);
assert.ok(p.steps.A.centres.at(-1) < p.steps.B.centres[0] && p.steps.B.centres.at(-1) < p.steps.C.centres[0], 'shares in frequency order');
{ const all = Object.values(p.steps).flatMap(s => s.centres.map(c => [c - s.rate / 2e6 * USABLE, c + s.rate / 2e6 * USABLE])).sort((a, b) => a[0] - b[0]); assert.ok(all[0][0] <= 2400 && all.at(-1)[1] >= 2484); for (let i = 1; i < all.length; i++) assert.ok(all[i][0] <= all[i - 1][1] + 0.5, `no gap at ${all[i][0]}`); }
// 5 GHz: only the C5 goes, and the others are named
p = planSurvey({ lo: 5645, hi: 5805 }, [{ id: 'A', family: 'S3', rates: R3 }, { id: 'B', family: 'C5', rates: R5 }]);
assert.deepEqual(Object.keys(p.steps), ['B']); assert.match(p.notes[0], /^A sits this out/); assert.equal(p.steps.B.centres.length, 20);
p = planSurvey({ lo: 5645, hi: 5805 }, [{ id: 'A', family: 'S3', rates: R3 }]); assert.equal(p.ok, false); assert.match(p.why, /None of these boards/);
// a range that runs past a chip's reach: the steps outside are dropped, and said
p = planSurvey({ lo: 2600, hi: 2700 }, [{ id: 'B', family: 'C5', rates: R5 }]); assert.equal(p.ok, true); assert.ok(p.steps.B.centres.every(c => c <= 2650)); assert.match(p.notes[0], /^B skips \d+ steps? outside/);
// an unknown chip is not refused; nonsense ranges are
assert.equal(planSurvey({ lo: 5645, hi: 5805 }, [{ id: 'A', family: null, rates: R3 }]).ok, true);
for (const r of [{ lo: 2500, hi: 2400 }, { lo: 50, hi: 300 }, { lo: 2000, hi: 5000 }, { lo: NaN, hi: 2 }]) assert.equal(planSurvey(r, [{ id: 'A', family: 'S3', rates: R3 }]).ok, false, JSON.stringify(r));

// ---- channels of a range ----
let ch = channelsIn(2400, 2484); assert.equal(ch.filter(c => c.set === 'Wi-Fi').length, 13); assert.equal(ch.filter(c => c.set === '802.15.4').length, 16); assert.deepEqual(ch.filter(c => c.set === 'BLE').map(c => c.mhz), [2402, 2426, 2480]);
ch = channelsIn(5645, 5805); assert.ok(ch.some(c => c.name === 'video R1' && c.mhz === 5658)); assert.ok(!ch.some(c => c.name === 'video R5'), 'R5 at 5806 does not fit under 5805'); assert.ok(ch.some(c => c.name === 'Wi-Fi 149'));

// ---- stitching: a made-up band, looked at through the plan's steps ----
// floor -90; Wi-Fi on channel 6 (2437, 20 MHz wide, on 60 % of the time, -55); a Zigbee network on channel 25 (2475, on 20 %); a steady carrier at 2451.1; every capture has the receiver's own DC spike and spurs at ±7.5 MHz
let seed = 4242; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
function capture(centre, rate, n = 1024) {
  const bins = new Float32Array(n), span = rate / 1e6, wifi = rnd() < 0.6, zig = rnd() < 0.2;
  for (let k = 0; k < n; k++) {
    const f = centre - span / 2 + (k + 0.5) * span / n; let p = 10 ** (-9) * (0.7 + 0.6 * rnd());
    if (wifi && Math.abs(f - 2437) < 9) p += 10 ** (-5.5); if (zig && Math.abs(f - 2475) < 1) p += 10 ** (-6);
    if (Math.abs(f - 2451.1) < span / n) p += 10 ** (-6.5);
    if (Math.abs(Math.abs(f - centre) - 7.5) < 0.15) p += 10 ** (-5);            // the receiver's spurs
    if (k === n >> 1) p += 10 ** (-3);                                           // and its DC spike
    bins[k] = 10 * Math.log10(p);
  }
  return bins;
}
p = planSurvey({ lo: 2400, hi: 2484 }, [{ id: 'A', family: 'S3', rates: R3 }, { id: 'B', family: 'C6', rates: R3 }]);
const st = new Stitch(2400, 2484);
for (let pass = 0; pass < 40; pass++) for (const [id, s] of Object.entries(p.steps)) for (const c of s.centres) for (let d = 0; d < 3; d++) st.add(capture(c, s.rate), c, s.rate, id);
assert.equal(st.n, 84 / BIN_MHZ); assert.equal(st.covered(), 1, 'every quarter MHz was looked at'); assert.equal(st.captures, 40 * 3 * (p.steps.A.centres.length + p.steps.B.centres.length)); assert.equal(p.steps.A.centres.length + p.steps.B.centres.length, 8); assert.deepEqual([...st.by.keys()], ['A', 'B']);
const mean = st.mean(), at = f => Math.floor((f - 2400) / BIN_MHZ);
assert.ok(Math.abs(mean[at(2410)] + 90) < 1.5, `floor: ${mean[at(2410)]}`); assert.ok(Math.abs(st.floor() + 90) < 1.5);
assert.ok(Math.abs(mean[at(2437)] - (-55 + 10 * Math.log10(0.6))) < 2, `Wi-Fi mean over time: ${mean[at(2437)]}`); assert.ok(Math.abs(st.max[at(2437)] + 55) < 1, 'max hold keeps its full level');
assert.ok(st.max[at(2475)] > -62 && mean[at(2475)] < -64, 'the Zigbee network: seen, but mostly off');
// neither the DC spike nor the spurs of any step reach the result: nothing near -30 or -50 away from the real signals
for (let g = 0; g < st.n; g++) { const f = st.mhz(g); if (Math.abs(f - 2437) > 10 && Math.abs(f - 2475) > 1.5 && Math.abs(f - 2451.1) > 0.5) assert.ok(st.max[g] < -84, `a receiver artefact got through at ${f}: ${st.max[g]}`); }
// channel table and ranking
const table = st.channelTable(), row = name => table.find(r => r.name === name);
assert.ok(Math.abs(row('Wi-Fi 6').busy - 0.6) < 0.12, `Wi-Fi 6 busy ${row('Wi-Fi 6').busy}`); assert.ok(row('Wi-Fi 1').busy < 0.02); assert.ok(Math.abs(row('15.4 ch 25').busy - 0.2) < 0.1); assert.ok(row('15.4 ch 11').busy < 0.02);
assert.ok(row('Wi-Fi 6').looks >= 60 && row('Wi-Fi 6').maxDb > -57);
const q = quietest(table), wifi = q.find(x => x.set === 'Wi-Fi'), zig = q.find(x => x.set === '802.15.4');
assert.equal(wifi.worst.ch, 6); assert.ok([1, 11].includes(wifi.best[0].ch)); assert.equal(wifi.best.length, 2, 'ranked among 1, 6 and 11 only');
assert.ok(!zig.best.some(r => [16, 17, 18, 19, 25].includes(r.ch)), 'the quiet 802.15.4 channels are not under the Wi-Fi network or the Zigbee one: ' + zig.best.map(r => r.ch)); assert.ok([16, 17, 18, 19].includes(zig.worst.ch), 'the busiest sits under Wi-Fi 6: ' + zig.worst.ch);
assert.match(quietestText(table), /^Wi-Fi: quietest \d+ \(busy \d+ %\), \d+ \(busy \d+ %\); busiest 6 \(\d+ %\) · 802\.15\.4: quietest /);
assert.deepEqual(quietest(table.filter(r => r.looks < MIN_LOOKS)), []);
// what stands out
const em = emitters(st); assert.equal(em.length, 3, JSON.stringify(em.map(e => [e.lo, e.hi, e.looksLike])));
assert.equal(em[0].looksLike, 'Wi-Fi on channel 6'); assert.ok(Math.abs(em[0].width - 18) <= 1.5);
const z = em.find(e => /802\.15\.4/.test(e.looksLike)); assert.equal(z.looksLike, '802.15.4 (Zigbee or Thread) on channel 25'); assert.equal(z.steady, false);
const cw = em.find(e => e.width < 0.75); assert.equal(cw.looksLike, 'a steady carrier: a tone, or a spur made by a receiver'); assert.ok(Math.abs(cw.peakMHz - 2451.1) < 0.3);
// guesses elsewhere on the axis
{ const s2 = new Stitch(2400, 2484), flat = c => { const b = new Float32Array(1024).fill(-90); return b; };
  const withSig = (c, f, w, lvl) => { const b = flat(c); for (let k = 0; k < 1024; k++) { const x = c - 8 + (k + 0.5) * 16 / 1024; if (Math.abs(x - f) < w / 2) b[k] = lvl; } return b; };
  for (let i = 0; i < 12; i++) for (const c of [2406, 2419, 2432, 2445, 2458, 2471, 2480]) s2.add(i % 3 ? flat(c) : withSig(withSig === null ? 0 : c, 2402, 1.5, -60), c, 16e6);
  const e2 = emitters(s2); assert.equal(e2.length, 1); assert.equal(e2[0].looksLike, 'BLE advertising on channel 37'); }
assert.deepEqual(emitters(new Stitch(2400, 2484)), [], 'nothing looked at, nothing claimed');
// a capture wholly outside the range adds nothing; the spectrum file has a row per cell looked at
assert.equal(st.add(capture(2600, 16e6), 2600, 16e6), false); assert.equal(st.csv().trim().split('\n').length, st.n + 1); assert.match(st.csv().split('\n')[1], /^2400\.125,-\d+\.\d,-\d+\.\d,\d+$/);

// ---- the log over hours ----
const log = new OccupancyLog(60), s3 = new Stitch(2400, 2484); let t = 1_800_000_000;
assert.equal(log.note(s3, t), null);
for (let minute = 0; minute < 3; minute++) { for (let i = 0; i < 30; i++) { for (const c of p.steps.A.centres.concat(p.steps.B.centres)) s3.add(capture(c, 16e6), c, 16e6); t += 2; assert.equal(log.note(s3, t - 0.5) && i !== 29 ? 'early' : null, null); } const r = log.note(s3, t); assert.ok(r, `a row at minute ${minute + 1}`); assert.ok(Math.abs(r.channels['Wi-Fi 6'].busy - 0.6) < 0.25 && r.channels['Wi-Fi 6'].looks >= 30, JSON.stringify(r.channels['Wi-Fi 6'])); }
assert.equal(log.rows.length, 3); const csv = log.csv().trim().split('\n'); assert.equal(csv.length, 4); assert.match(csv[0], /^time,"Wi-Fi 1 busy %"/); assert.match(csv[1], /^2027-\d\d-\d\dT[\d:.]+Z,\d+,/);
{ const small = new OccupancyLog(1, 5), s4 = new Stitch(2400, 2484); for (let i = 0; i < 20; i++) { s4.add(capture(2437, 16e6), 2437, 16e6); small.note(s4, i * 2); } assert.equal(small.rows.length, 5, 'kept to its limit'); }
console.log('survey: ok');
