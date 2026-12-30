// SPDX-License-Identifier: GPL-3.0-only
// The antenna check's progress bar: how many readings, which one next, and when it is good enough.
//   node tests/hwprogress_test.mjs
import assert from 'node:assert/strict';
import { checkProgress, bandVerdict, antennaVerdict, readingsNeeded } from '../web/js/ui/hwcheck.js';
import { nextStep } from '../web/js/ui/hwcheckpanel.js';

// before anything: the least a verdict can take is a band with one signal
let p = checkProgress([]);
assert.equal(readingsNeeded(1), 3);
assert.deepEqual([p.a, p.b, p.target, p.left, p.next, p.passed], [0, 0, 3, 6, 'a', false]);
assert.match(nextStep(p), /^Start: with the antenna near a signal, press "antenna in place"\. The earliest verdict takes 3 readings of each\.$/);
assert.match(nextStep(p, { hands: false }), /^Start: press "antenna in place"/, 'with the C6 switch nothing is moved by hand');

// the state with fewer readings is next; a tie goes back to "in place"
p = checkProgress(['a']); assert.equal(p.next, 'b'); assert.equal(p.left, 5);
assert.match(nextStep(p, { seconds: 8.2 }), /^Next: move the antenna well away or cover it, then press "after the change"\. Earliest verdict in 5 more readings, about 8 s each\.$/);
p = checkProgress(['a', 'b']); assert.equal(p.next, 'a'); assert.match(nextStep(p), /put the antenna back near the signal, then press "antenna in place"\. Earliest verdict in 4 more readings\.$/);
p = checkProgress(['a', 'a', 'b', 'board']); assert.deepEqual([p.a, p.b, p.next], [2, 1, 'b'], 'a reading of the board antenna is not counted');

const v = (kind, need, extra = {}) => ({ kind, need, readings: [0, 0], ...extra });
// not passed yet: the target is the band that can settle soonest among those following so far
p = checkProgress(['a', 'b', 'a', 'b'], [v('likely', 5), v('likely', 3), v('unsteady', 4), v('quiet', null)], 'more');
assert.deepEqual([p.target, p.left, p.short, p.unsettled, p.spent], [3, 2, 2, 3, false]);
assert.match(nextStep(p), /Earliest verdict in 2 more readings\.$/);
p = checkProgress(['a', 'b', 'a', 'b', 'a'], [v('likely', 3)], 'more'); assert.equal(p.left, 1); assert.match(nextStep(p), /in 1 more reading\.$/);
// nothing follows so far: the count still shows, from the bands that have a signal at all
p = checkProgress(['a', 'b'], [v('unsteady', 4), v('none', 6)], 'unclear'); assert.equal(p.target, 4); assert.equal(p.hopeful, false);
assert.match(nextStep(p), /No band follows the change so far, so make the change a bigger one; 6 more readings fill the count\.$/, 'no promise of a verdict when nothing follows');
// the readings are there and nothing passed
p = checkProgress(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'], [v('unsteady', 4), v('none', 4)], 'unclear'); assert.equal(p.spent, true);
assert.match(nextStep(p), /no band has passed/);

// the S3 run of December 28: 4 + 3 readings, "My band" passed, four bands follow so far and want 4 to 6 of each
p = checkProgress(['a', 'b', 'a', 'a', 'b', 'b', 'a'], [v('likely', 5), v('likely', 4), v('likely', 5), v('likely', 6), v('quiet', null), v('quiet', null), v('follows', 3)], 'pass');
assert.deepEqual([p.passed, p.target, p.left, p.short, p.unsettled], [true, 6, 5, 4, 4], 'good enough, and the bar now shows what the yellow bands would take');
assert.equal(nextStep(p), 'Good enough: one band has passed. 5 more readings would settle the bands in yellow that follow so far.');
// passed, and what is left is only unsteady: more readings alone will not do it (the C5 run)
p = checkProgress(['a', 'b', 'a', 'b', 'a', 'a', 'a', 'b', 'b', 'a'], [v('unsteady', 4), v('quiet', null), v('unsteady', 5), v('follows', 5), v('unsteady', 3)], 'pass');
assert.deepEqual([p.target, p.left, p.short, p.unsettled], [0, 0, 0, 3], 'no more readings are asked for'); assert.match(nextStep(p), /show no steady change/);
p = checkProgress(['a', 'b', 'a', 'b', 'a', 'b'], [v('follows', 3), v('quiet', null)], 'pass'); assert.equal(nextStep(p), 'Done: every band with a signal has passed.');

// and with the real verdict code: one steady signal passes at exactly 3 + 3, as the bar promised
const quiet = () => Float64Array.from({ length: 20 }, () => 1), loud = () => { const x = quiet(); x[7] = 40; return x; };
for (const n of [2, 3]) {
  const bv = bandVerdict(Array.from({ length: n }, loud), Array.from({ length: n }, quiet)), overall = antennaVerdict([bv]);
  p = checkProgress([...Array(n).fill('a'), ...Array(n).fill('b')], [bv], overall);
  assert.equal(p.passed, n === 3, `${n} + ${n} readings of one signal`); assert.equal(p.left, n === 3 ? 0 : 2);
}
console.log('hwprogress: ok');
