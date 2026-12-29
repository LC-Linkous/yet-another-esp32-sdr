// SPDX-License-Identifier: GPL-3.0-only
// A board's clock on the computer's: offset from the quickest exchange, rate once the points span long enough.
//   node tests/clock_test.mjs
import assert from 'node:assert/strict';
import { BoardClock, captureTime, RATE_SPAN_MS, ARRIVAL_UNCERTAINTY_MS, UNFITTED_PPM } from '../web/js/device/clock.js';
import { rng } from './helpers/synth_track.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} against ${b} (±${tol})`);
// a board that started at host time START, with a crystal `ppm` fast; an exchange takes `rtt` and the answer may sit anywhere inside it
const START = 1_800_000_000_000;
const board = ppm => hostMs => (hostMs - START) * 1000 * (1 + ppm / 1e6);
function exchange(b, atMs, rtt, where = 0.5) { return { boardUs: Math.round(b(atMs - rtt / 2 + rtt * where)), hostMs: atMs, roundTripMs: rtt }; }

// one exchange: offset known to half the round trip
let c = new BoardClock(), b = board(12);
assert.equal(c.ready, false); assert.equal(c.toHostMs(5), null); assert.equal(c.uncertaintyMs(5), null);
c.add(exchange(b, START + 5000, 3)); assert.equal(c.ready, true);
near(c.toHostMs(b(START + 5000)), START + 5000, 0.01, 'at the exchange'); near(c.uncertaintyMs(b(START + 5000)), 1.5, 0.01, 'half the round trip');
near(c.uncertaintyMs(b(START + 15000)), 1.5 + 10 * UNFITTED_PPM / 1000, 0.01, 'ten seconds on, unfitted drift is allowed for');
// the quickest exchange wins, wherever in its round trip the answer really was
const u = rng(7).u; c = new BoardClock();
for (let i = 0; i < 6; i++) c.add(exchange(b, START + 1000 + i * 400, i === 3 ? 1.2 : 2.5 + 3 * u(), u()));
assert.equal(c.anchor.roundTripMs, 1.2); near(c.toHostMs(b(START + 4000)), START + 4000, 0.6 + 0.2, 'within half the best round trip');
assert.equal(c.fitted, false, 'a few seconds of points do not give a rate');

// the rate: a crystal 25 ppm fast, read every 30 s for 5 minutes
for (const ppm of [25, -18, 0]) {
  const bb = board(ppm), k = new BoardClock(), r = rng(ppm + 100).u;
  for (let i = 0; i <= 10; i++) k.add(exchange(bb, START + 2000 + i * 30000, 1 + 2 * r(), r()));
  assert.equal(k.fitted, true); near(k.summary().ratePpm, -ppm, 6, `rate of a ${ppm} ppm crystal`);   // the board runs fast: its count is worth less host time
  // between exchanges, and a little beyond the last one, the conversion holds to about a millisecond
  for (const at of [START + 47000, START + 151234, START + 302000 + 20000]) near(k.toHostMs(bb(at)), at, 1.6, `conversion at +${(at - START) / 1000} s, ${ppm} ppm`);
  assert.ok(k.uncertaintyMs(bb(START + 47000)) < 2.5);
}
assert.ok(RATE_SPAN_MS >= 60000);
// jittery exchanges over a short while must not be read as a rate (seen with fake boards: 235 ppm from 20 s of 2 ms exchanges)
for (let seed = 1; seed <= 40; seed++) { const bb = board(-27), k = new BoardClock(), r = rng(seed).u; for (let i = 0; i < 9; i++) k.add(exchange(bb, START + 1000 + (i < 6 ? i * 1000 : 6000 + (i - 5) * 10000), 1.5 + 3 * r(), r())); assert.equal(k.fitted, false, `35 s of points, seed ${seed}`); assert.equal(k.rate, 0); }
// and whenever a rate is given, it is near the truth: 100 runs of two minutes, quick and slow exchanges mixed
for (let seed = 1; seed <= 100; seed++) { const bb = board(-27), k = new BoardClock(), r = rng(seed + 500).u; for (let i = 0; i < 6; i++) k.add(exchange(bb, START + 1000 + i * 1000, 1.5 + 3 * r(), r())); for (let i = 1; i <= 12; i++) k.add(exchange(bb, START + 6000 + i * 10000, 1.5 + 3 * r(), r()));
  if (k.fitted) { assert.ok(Math.abs(k.summary().ratePpm - 27) <= Math.max(15, 2 * k.ratePpmUnc), `seed ${seed}: ${k.summary().ratePpm} ppm, said to be known to ${k.ratePpmUnc}`); assert.ok(k.ratePpmUnc < 20); }
  const at = START + 6000 + 125000; assert.ok(Math.abs(k.toHostMs(bb(at)) - at) <= k.uncertaintyMs(bb(at)) + 0.5, `seed ${seed}: 5 s past the last exchange, off by ${(k.toHostMs(bb(at)) - at).toFixed(2)} ms against ±${k.uncertaintyMs(bb(at)).toFixed(2)}`); }
// unfitted, the same crystal has drifted by then: this is what the rate is for
{ const bb = board(25), k = new BoardClock(); k.add(exchange(bb, START + 2000, 1)); assert.ok(Math.abs(k.toHostMs(bb(START + 302000)) - (START + 302000)) > 5, 'five minutes at 25 ppm is 7.5 ms'); assert.ok(k.uncertaintyMs(bb(START + 302000)) > 7.5, 'and the uncertainty says so'); }
// nonsense points do not make a rate
{ const k = new BoardClock(); k.add({ boardUs: 1e6, hostMs: START, roundTripMs: 1 }); k.add({ boardUs: 2e6, hostMs: START + 30000, roundTripMs: 1 }); k.add({ boardUs: 3e6, hostMs: START + 60000, roundTripMs: 1 }); assert.equal(k.fitted, false, 'a slope of 30 is not a crystal'); assert.equal(k.rate, 0); }
// many points: the store stays small and keeps the quick ones
{ const bb = board(5), k = new BoardClock(); for (let i = 0; i < 200; i++) k.add(exchange(bb, START + i * 5000, i === 77 ? 0.4 : 2 + (i % 5))); assert.ok(k.points.length <= 24); assert.equal(k.anchor.roundTripMs, 0.4); assert.equal(k.points[0].hostMs, START); assert.equal(k.points.at(-1).hostMs, START + 199 * 5000); }
// a restart: the count runs backwards, the clock empties and says so
{ const k = new BoardClock(); assert.equal(k.add(exchange(board(0), START + 60000, 2)), true); assert.equal(k.add({ boardUs: 1500, hostMs: START + 90000, roundTripMs: 2 }), false); assert.equal(k.points.length, 1); near(k.toHostMs(1500), START + 90000, 0.01, 'the new count'); }
assert.equal(new BoardClock().add({ boardUs: NaN, hostMs: 1 }), true); assert.equal(new BoardClock().add(null), true);

// ---- a capture's time ----
{ const bb = board(0), k = new BoardClock(); k.add(exchange(bb, START + 1000, 2));
  const cap = { boardUs: bb(START + 5000), samples: 16380, rate: 16e6 };          // 1.02 ms long, ended at START + 5 s
  let t = captureTime(k, cap, START + 5045); assert.equal(t.by, 'board'); near(t.endMs, START + 5000, 0.01, 'end'); near(t.startMs, START + 5000 - 1.02375, 0.01, 'start'); assert.ok(t.uncMs < 1.3);
  // stock firmware or the simulator: no board time, so arrival time and a wide uncertainty
  t = captureTime(k, { boardUs: null, samples: 16380, rate: 16e6 }, START + 5045); assert.deepEqual([t.by, t.endMs, t.uncMs], ['arrival', START + 5045, ARRIVAL_UNCERTAINTY_MS]);
  t = captureTime(null, cap, START + 5045); assert.equal(t.by, 'arrival'); t = captureTime(new BoardClock(), cap, START + 5045); assert.equal(t.by, 'arrival');
  // the board restarted and the clock has not been read since: a board time that lands far from the arrival is not believed
  t = captureTime(k, { boardUs: 2_000_000, samples: 16380, rate: 16e6 }, START + 500_000); assert.equal(t.by, 'arrival'); }
console.log('clock: ok');
