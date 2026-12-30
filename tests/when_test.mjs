// SPDX-License-Identifier: GPL-3.0-only
// Choosing when a capture is taken (XW_WHEN): the commands and replies, boards capturing together, clocks tied by a wire,
// aiming at a device, and the receiver class against a board that has the commands.
//   node tests/when_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atCommand, trigCommand, edgeCommand, pulseCommand, parseWhenLine, Together, WireLink, Aim } from '../web/js/device/when.js';
import { BoardClock } from '../web/js/device/clock.js';
import { EspSdr, crc32 } from '../web/js/device/espsdr.js';
import { rng } from './helpers/synth_track.mjs';

// ---- the wire protocol ----
assert.equal(atCommand(123456789.4, 16380, 2, 8), 'XW_AT 123456789 16380 2 16'); assert.equal(atCommand(5, 4096, 0, 10), 'XW_AT 5 4096 0 20');
assert.equal(trigCommand(6, 'rise', 2000, 16380, 0, 8), 'XW_TRIG 6 R 2000 16380 0 16'); assert.equal(trigCommand(6, 'fall', 9e9, 16380, 0, 8), 'XW_TRIG 6 F 60000 16380 0 16');
assert.equal(edgeCommand(5, 'rise', 500.4), 'XW_EDGE 5 R 500'); assert.equal(edgeCommand(5, 'fall', 0), 'XW_EDGE 5 F 1'); assert.equal(pulseCommand(4), 'XW_PULSE 4 200'); assert.equal(pulseCommand(4, 5), 'XW_PULSE 4 10'); assert.equal(pulseCommand(4, 1e9), 'XW_PULSE 4 100000');
assert.deepEqual(parseWhenLine('XW_AT STOPPED'), { cmd: 'at', result: 'stopped' }); assert.deepEqual(parseWhenLine('XW_TRIG EDGE 123518883012'), { cmd: 'trig', result: 'edge', us: 123518883012 });
assert.deepEqual(parseWhenLine('XW_TRIG TIMEOUT'), { cmd: 'trig', result: 'timeout' }); assert.deepEqual(parseWhenLine('XW_EDGE NOPIN'), { cmd: 'edge', result: 'nopin' }); assert.deepEqual(parseWhenLine('XW_EDGE 42'), { cmd: 'edge', result: 'edge', us: 42 }); assert.deepEqual(parseWhenLine('XW_PULSE 77'), { cmd: 'pulse', result: 'sent', us: 77 });
for (const no of ['DATA 16380 abcd 205', 'XW_EDGE', 'XW_EDGE x', 'ERR xw_at_args', 'XW_PULSE TIMEOUT', '']) assert.equal(parseWhenLine(no), null, no);

// ---- a time on the computer's clock, as board time, and back ----
{ const START = 1_800_000_000_000, b = ms => (ms - START) * 1000 * (1 + 18 / 1e6), c = new BoardClock(); c.add({ boardUs: b(START + 1000), hostMs: START + 1000, roundTripMs: 2 });
  assert.equal(new BoardClock().toBoardUs(5), null); assert.ok(Math.abs(c.toBoardUs(START + 1500) - b(START + 1500)) < 20); assert.ok(Math.abs(c.toHostMs(c.toBoardUs(START + 2222)) - (START + 2222)) < 1e-6, 'there and back, before a rate is known');
  for (let i = 1; i <= 9; i++) c.add({ boardUs: b(START + 1000 + i * 10000), hostMs: START + 1000 + i * 10000, roundTripMs: 1 }); assert.equal(c.fitted, true);
  assert.ok(Math.abs(c.toBoardUs(START + 95000) - b(START + 95000)) < 5, 'with the rate known, to a few µs'); assert.ok(Math.abs(c.toHostMs(c.toBoardUs(START + 95000)) - (START + 95000)) < 1e-6); }

// ---- capturing together ----
{ const t = new Together(80, 12); let a = t.next('A', 1000);                    // the row of moments starts when first asked
  assert.deepEqual(a, { slot: 1, hostMs: 1080 }, 'the first moment a board can still reach'); assert.deepEqual(t.next('B', 1030), { slot: 1, hostMs: 1080 }, 'a second board ready in time gets the same moment');
  assert.deepEqual(t.next('C', 1070), { slot: 2, hostMs: 1160 }, 'one that is ready too late for it gets the next'); assert.deepEqual(t.next('A', 1085), { slot: 2, hostMs: 1160 }); assert.deepEqual(t.next('A', 1086), { slot: 3, hostMs: 1240 }, 'never the same moment twice for one board');
  assert.deepEqual(t.next('B', 5000), { slot: 51, hostMs: 5080 }, 'a board that was away rejoins at the present');
  // the receiver's own start delay is learned and comes out in the middle of what was seen; a late start is not it
  assert.equal(t.startLagUs('A'), 0); for (const lag of [310, 290, 305, 9000, 300]) t.learn('A', 1_000_000, 1_000_000 + lag + 1024, 1024); assert.equal(t.startLagUs('A'), 305);
  assert.equal(t.learn('A', 1_000_000, 1_000_000 + 80000, 1024), null, 'the board was busy: not counted'); assert.equal(t.startLagUs('A'), 305);
  // once learned, requests go out early by that much, and what comes back is still read against the uncorrected time
  const asked = 2_000_000 - t.startLagUs('A'); assert.equal(Math.round(t.learn('A', asked, 2_000_000 + 1024 + 4, 1024)), 309); assert.deepEqual(t.summary().startLagUs, { A: 307 }, "the new reading is in"); }

// ---- two clocks tied by a wire: B started 3.2 s after A and runs 22 ppm fast ----
{ const r = rng(5), link = new WireLink(), own = ref => (ref - 3_200_000) * (1 + 22e-6); assert.equal(link.ready, false); assert.equal(link.toRef(5), null); assert.equal(link.summary(), null);
  link.add(10_000_000, own(10_000_000) + 4); assert.equal(link.ready, true); assert.ok(Math.abs(link.toRef(own(10_000_500)) - 10_000_500) < 6, 'one pulse: an offset');
  for (let i = 1; i <= 12; i++) { const t = 10_000_000 + i * 1_000_000; link.add(t, own(t) + 4 + r.g() * 1.5); }                 // each edge is seen about 4 µs late, give or take
  const s = link.summary(); assert.equal(s.pulses, 13); assert.ok(Math.abs(s.ppm - 22) < 1.5, `crystal difference ${s.ppm}`); assert.ok(s.residualUs < 3, `fits to ${s.residualUs} µs`); assert.ok(Math.abs(s.offsetUs - (own(22_000_000) - 22_000_000)) < 12);
  for (const t of [15_500_000, 22_000_000, 23_500_000]) assert.ok(Math.abs(link.toRef(own(t)) - t) < 8, `board time carried to the reference to a few µs at ${t}`);
  // without the wire, 1.5 s after the last pulse the two crystals alone would be 33 µs apart; with one pulse a second they stay within a few
  // a board that restarted: its clock went back, and the link starts again
  link.add(40_000_000, 1000); assert.equal(link.summary().pulses, 1); link.add(NaN, 5); assert.equal(link.summary().pulses, 1);
  const many = new WireLink(10); for (let i = 0; i < 50; i++) many.add(i * 1e6, own(i * 1e6)); assert.equal(many.summary().pulses, 10); }

// ---- aiming at a device that sends every 105 ms ----
{ const aim = new Aim(105); assert.equal(aim.next(1_000_000, 4100), null, 'not heard yet');
  aim.note(1_000_000); let n = aim.next(1_010_000, 4100);                           // window 4.1 ms, a 0.4 ms packet: start 1.85 ms before it is due
  assert.deepEqual(n, { atUs: 1_105_000 - 1850, intervals: 1 }); assert.equal(aim.next(1_100_000, 4100).intervals, 2, 'too late for the next one: the one after');
  assert.equal(aim.next(1_000_000 + 13 * 105_000, 4100), null, 'not heard for too long to aim'); aim.note(900_000); assert.equal(aim.last, 1_000_000, 'an older packet does not move the mark');
  aim.note(2_050_000); assert.equal(aim.next(2_051_000, 1024).atUs, 2_155_000 - 312);
  assert.equal(new Aim(0).next(5, 5), null); }

// ---- the receiver class against a board with XW_WHEN ----
const fx = JSON.parse(readFileSync(new URL('../fixtures/protocol_baseline.json', import.meta.url), 'utf8')), enc = new TextEncoder(), dec = new TextDecoder();
function board(r, { when = true } = {}) {
  const b = { sent: [], script: [], meta: false, writes: [], gpio: null };
  const push = bytes => setTimeout(() => { r.queue.push(bytes); r.queued += bytes.length; if (r.wake) r.wake(); }, 1);
  const data = (n, done = 777) => { const d = Uint8Array.from({ length: n * 2 }, (_, i) => (i * 37 + 11) & 255); push(enc.encode(`DATA ${n} ${crc32(d).toString(16)} 1024${b.meta ? ` XW2 ${done} 43 41 44 3 120` : ''}\n`)); push(d); };
  r.port = {}; r.reader = null;
  r.writer = { releaseLock() {}, write: async bytes => {
    b.writes.push(dec.decode(bytes));
    for (const cmd of dec.decode(bytes).split('\n').map(c => c.trim()).filter(Boolean)) {
      if (cmd.startsWith('SYNC ')) { push(enc.encode(cmd + '\n')); continue; }
      b.sent.push(cmd);
      if (/^GPIO \d+ [Z01]$/.test(cmd) && b.gpio) { push(enc.encode(b.gpio === 'refuse' ? 'ERR gpio\n' : 'OK ' + cmd + '\n')); continue; }
      if (cmd === 'XW_META ON') { b.meta = true; push(enc.encode('OK\n')); continue; }
      if (cmd === 'XW_TIME?') { push(enc.encode('XW_TIME 5000000\n')); continue; }
      if (cmd === 'XW_LABEL?') { push(enc.encode('XW_LABEL -\n')); continue; }
      const what = when && /^XW_(AT|TRIG|EDGE|PULSE) /.test(cmd) ? b.script.shift() : null;
      if (when && cmd.startsWith('XW_AT ')) { const [, at, n] = cmd.split(' ').map(Number); if (what) push(enc.encode(what + '\n')); else data(n, at + 300 + 1024); continue; }
      if (when && cmd.startsWith('XW_TRIG ')) { const n = Number(cmd.split(' ')[4]); if (what && what !== 'damaged') push(enc.encode(what + '\n')); else { data(n, 9_001_500); if (what === 'damaged') push(enc.encode('garbage\n')); else push(enc.encode('XW_TRIG EDGE 9000000\n')); } continue; }
      if (when && cmd.startsWith('XW_EDGE ')) { push(enc.encode((what || 'XW_EDGE 4242') + '\n')); continue; }
      if (when && cmd.startsWith('XW_PULSE ')) { push(enc.encode((what || 'XW_PULSE 1234') + '\n')); continue; }
      if (/^CAP16 \d+ \d+$/.test(cmd)) { data(Number(cmd.split(' ')[1])); continue; }
      const step = fx.steps.find(x => x.send === cmd);
      if (!step || step.binary) { push(enc.encode('ERR command\n')); continue; }
      push(enc.encode(step.example + (step.id === 'caps' ? ' XW_META XW_HEALTH XW_LABEL XW_GATE' + (when ? ' XW_WHEN' : '') : '') + '\n'));
    }
  } };
  return b;
}
const ask = { frequency: 2442, rate: 80000000, bits: 8, fft: 2048, gainMode: 'HARDWARE', gain: 40, bandwidth: 'auto' };
{ const r = new EspSdr(), b = board(r); await r._sync(); await r._negotiate(); assert.equal(r.hasWhen, true);
  // at a set time: the capture comes back as any other, with what was asked and when it finished
  let cap = await r.capture({ ...ask, at: 6_000_000 }); assert.equal(b.sent.at(-1), 'XW_AT 6000000 16380 0 16'); assert.equal(cap.iq.length, 32760); assert.equal(cap.askedUs, 6_000_000); assert.equal(cap.boardUs, 6_001_324); assert.equal(cap.captureUs, 1024); assert.equal(cap.edgeUs, null);
  const plain = await r.capture(ask); assert.deepEqual([...cap.iq.slice(0, 64)], [...plain.iq.slice(0, 64)]); assert.equal(plain.askedUs, null);
  // the wait was stopped, or the board refused: no samples, and it is not asked again (its moment has passed)
  b.script.push('XW_AT STOPPED'); cap = await r.capture({ ...ask, at: 7_000_000 }); assert.equal(cap.iq, null); assert.deepEqual(cap.when, { cmd: 'at', result: 'stopped' });
  b.script.push('ERR xw_at_args'); let before = b.sent.length; await assert.rejects(r.capture({ ...ask, at: 1 }), /ERR xw_at_args/); assert.equal(b.sent.length - before, 1);
  b.script.push('DATA 16380 zz 1'); before = b.sent.filter(c => c.startsWith('XW_AT')).length; await assert.rejects(r.capture({ ...ask, at: 8_000_000 }), /Bad capture header/); assert.equal(b.sent.filter(c => c.startsWith('XW_AT')).length - before, 1, 'a damaged timed capture is reported, not repeated at another time');
  cap = await r.capture(ask); assert.equal(cap.iq.length, 32760, 'and the link is in step again afterwards');
  // on an edge: the capture, then the edge's time
  cap = await r.capture({ ...ask, trigger: { pin: 6, edge: 'rise', timeoutMs: 2000 } }); assert.equal(b.sent.at(-1), 'XW_TRIG 6 R 2000 16380 0 16'); assert.equal(cap.edgeUs, 9_000_000); assert.equal(cap.boardUs, 9_001_500); assert.equal(cap.iq.length, 32760);
  b.script.push('XW_TRIG TIMEOUT'); cap = await r.capture({ ...ask, trigger: { pin: 6, edge: 'fall', timeoutMs: 100 } }); assert.equal(b.sent.at(-1), 'XW_TRIG 6 F 100 16380 0 16'); assert.equal(cap.iq, null); assert.equal(cap.when.result, 'timeout');
  b.script.push('ERR xw_trig_args'); await assert.rejects(r.capture({ ...ask, trigger: { pin: 99, edge: 'rise', timeoutMs: 100 } }), /ERR xw_trig_args/);
  cap = await r.capture(ask); assert.equal(cap.iq.length, 32760);
  // edge times and pulses
  let armed = 0; assert.equal(await r.edgeTime(5, 'rise', 500, () => armed++), 4242); assert.equal(armed, 1); assert.equal(b.sent.at(-1), 'XW_EDGE 5 R 500');
  b.script.push('XW_EDGE TIMEOUT'); assert.equal(await r.edgeTime(5, 'fall', 50), null); b.script.push('ERR xw_edge_args'); await assert.rejects(r.edgeTime(40), /pin 40 is not free/);
  assert.equal(await r.pulse(4), 1234); assert.equal(b.sent.at(-1), 'XW_PULSE 4 200'); b.script.push('ERR xw_pulse_args'); await assert.rejects(r.pulse(9), /pin 9 is not free/);
  // captures, edges and pulses asked for at once are done one after another
  const [c1, e1, p1] = await Promise.all([r.capture(ask), r.edgeTime(5), r.pulse(4)]); assert.equal(c1.iq.length, 32760); assert.equal(e1, 4242); assert.equal(p1, 1234); }
// a board without the commands: refused here, and nothing is sent
{ const r = new EspSdr(), b = board(r, { when: false }); await r._sync(); await r._negotiate(); assert.equal(r.hasWhen, false); const n = b.sent.length;
  await assert.rejects(r.capture({ ...ask, at: 5 }), /cannot choose when/); await assert.rejects(r.capture({ ...ask, trigger: { pin: 5, edge: 'rise', timeoutMs: 5 } }), /cannot choose when/); await assert.rejects(r.edgeTime(5), /cannot time an edge/); await assert.rejects(r.pulse(5), /cannot send a pulse/); assert.equal(b.sent.length, n); }
console.log('when: ok');

// ---- boards capturing one after another: windows joined end to end ----
{ const { rowPlan, joinRow, envelope } = await import('../web/js/device/when.js');
  // four boards at 16 MS/s: 1.02 ms each, one after another; the common moments stay 80 ms apart
  const four = rowPlan(['A', 'B', 'C', 'D'].map(id => ({ id, rate: 16e6 }))); for (const [id, want] of [['A', 0], ['B', 1.02375], ['C', 2.0475], ['D', 3.07125]]) assert.ok(Math.abs(four.offsets[id] - want) < 1e-4, `${id} ${four.offsets[id]}`); assert.equal(four.totalMs, 4.095); assert.equal(four.everyMs, 80);
  // mixed rates: each begins where the one before ends
  const mixed = rowPlan([{ id: 'A', rate: 4e6 }, { id: 'B', rate: 8e6 }, { id: 'C', rate: 4e6 }]); assert.ok(Math.abs(mixed.offsets.B - 4.095) < 1e-4 && Math.abs(mixed.offsets.C - 6.1425) < 1e-4); assert.equal(mixed.totalMs, 10.2375);
  // a long row pushes the moments apart: ten boards at 4 MS/s need more than 80 ms
  assert.equal(rowPlan(Array.from({ length: 10 }, (_, i) => ({ id: String(i), rate: 4e6 }))).everyMs, 90); assert.deepEqual(rowPlan([]), { offsets: {}, totalMs: 0, everyMs: 80 });
  // what a row came to: windows as they were really taken
  const d = 16380 / 16e6 * 1000, ok = joinRow([{ id: 'B', startMs: 1000 + d + 0.004, durMs: d, uncMs: 0.01 }, { id: 'A', startMs: 1000, durMs: d, uncMs: 0.01 }, { id: 'C', startMs: 1000 + 2 * d - 0.006, durMs: d, uncMs: 0.01 }]);
  assert.deepEqual(ok.windows.map(w => w.id), ['A', 'B', 'C']); assert.deepEqual(ok.joins.map(j => [j.from, j.to, j.gapMs]), [['A', 'B', 0.004], ['B', 'C', -0.01]]); assert.equal(ok.joins[0].uncMs, 0.0141);
  assert.ok(Math.abs(ok.coveredMs - (3 * d - 0.01)) < 1e-3, ok.coveredMs); assert.ok(Math.abs(ok.spanMs - (3 * d - 0.006)) < 1e-3); assert.match(ok.text, /^3 windows in a row: 3\.06 ms captured over 3\.07 ms\. A→B: joined \(within ±14 µs\) · B→C: joined/);
  // clocks a millisecond apart: a hole and a doubling, each said with its size and how well it is known
  const loose = joinRow([{ id: 'A', startMs: 0, durMs: d, uncMs: 0.2 }, { id: 'B', startMs: d + 0.9, durMs: d, uncMs: 0.2 }, { id: 'C', startMs: 2 * d + 0.1, durMs: d, uncMs: 0.2 }]);
  assert.match(loose.text, /A→B: 900 µs missing \(±283 µs\) · B→C: 800 µs twice \(±283 µs\)/); assert.equal(loose.worstGapMs, 0.9); assert.ok(loose.coveredMs < loose.spanMs);
  assert.equal(joinRow([]), null); assert.match(joinRow([{ id: 'A', startMs: 5, durMs: 1.02, uncMs: 1 }]).text, /a row needs two boards or more/); assert.equal(joinRow([{ id: 'A', startMs: NaN, durMs: 1 }]), null);
  // the level against time: a burst in the middle third shows there and nowhere else
  const iq = new Float32Array(16380 * 2); for (let k = 5460; k < 10920; k++) { iq[2 * k] = 0.5; } const env = envelope(iq, 90);
  assert.equal(env.length, 90); assert.ok(env[10] < -90 && env[80] < -90); assert.ok(Math.abs(env[45] - -6.02) < 0.01, env[45]); assert.ok(env[30] > -7 && env[59] > -7 && env[29] < -90 && env[60] < -90);
  const t = new Together(); assert.equal(t.summary().mode, 'same'); t.mode = 'row'; assert.equal(t.summary().mode, 'row'); }
console.log('when ok: rows of windows planned and judged');

// ---- a stock board marking its captures on the wire ----
{ const { markCommand, markTime, MARK_LEAD_MS, MARK_UNC_MS } = await import('../web/js/device/when.js');
  assert.equal(markCommand(5), 'GPIO 5 1'); assert.deepEqual(markTime(1000), { startMs: 1000 + MARK_LEAD_MS, uncMs: MARK_UNC_MS }); assert.equal(markTime(1000, 1.2).uncMs, 1.3); }
console.log('when ok: marked captures');

// ---- a marked capture on a board without XW_WHEN: the pin is raised and the capture asked for in one write ----
{ const r = new EspSdr(), b = board(r, { when: false }); b.gpio = 'ok'; await r._sync(); await r._negotiate(); assert.equal(r.hasWhen, false); assert.equal(r.hasGpio, true);
  const cap = await r.capture({ ...ask, mark: { pin: 5 } }); assert.equal(cap.iq.length, 32760); assert.deepEqual(b.sent.slice(-2), ['GPIO 5 1', 'CAP16 16380 0']);
  assert.equal(b.writes.at(-1), 'GPIO 5 1\nCAP16 16380 0\n', 'one write: the board goes from the pin to the capture without waiting for the page');
  const plain = await r.capture(ask); assert.deepEqual([...cap.iq.slice(0, 64)], [...plain.iq.slice(0, 64)]); assert.equal(b.sent.at(-1), 'CAP16 16380 0');
  // the pin is refused: said, and not tried again with another capture
  b.gpio = 'refuse'; const before = b.sent.length; await assert.rejects(r.capture({ ...ask, mark: { pin: 9 } }), /ERR gpio: pin 9 cannot be used to mark a capture/); assert.equal(b.sent.filter((c, i) => i >= before && c.startsWith('CAP16')).length, 1);
  b.gpio = 'ok'; assert.equal((await r.capture(ask)).iq.length, 32760, 'the link is in step again afterwards');
  // a mark cannot be combined with a wait, and needs the GPIO commands
  await assert.rejects(r.capture({ ...ask, mark: { pin: 5 }, gate: { level: 1 } }), /cannot also wait/); r.hasGpio = false; await assert.rejects(r.capture({ ...ask, mark: { pin: 5 } }), /no spare GPIO/); }
console.log('when ok: a marked capture on stock firmware');
