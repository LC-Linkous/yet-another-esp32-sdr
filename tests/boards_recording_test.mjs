// SPDX-License-Identifier: GPL-3.0-only
// Recording several boards into one file and replaying it (record/session.js, device/player.js).
//   node tests/boards_recording_test.mjs
import assert from 'node:assert/strict';
import { SessionRecorder, parseSession, isSessionBundle, SESSION_MANIFEST } from '../web/js/record/session.js';
import { SessionPlayer, LOOP_GAP_S } from '../web/js/device/player.js';
import { parseRecording, untar, tar, SigmfRecorder } from '../web/js/record/sigmf.js';
import { isRecording, holds } from '../web/js/record/folder.js';

const cap = (mhz, rate, tc, { fill = 0.1, unc = 1.2, by = 'board', gainUsed = null } = {}) => ({ iq: new Float32Array(16380 * 2).fill(fill), rate, bits: 8, frequency: mhz, gain: { mode: 'MANUAL', index: 30 }, captureUs: 1100, tc, tcUnc: unc, timedBy: by, gainUsed, boardUs: Math.round(tc * 1e6) % 1e9 });
const A = { id: 'A', device: 'ESP32-C5', label: 'window', family: 'C5' }, B = { id: 'B', device: 'ESP32-S3', label: null, family: 'S3' };

// ---- recording: every board's captures, each with its time ----
const rec = new SessionRecorder(); let changes = 0; rec.onChange = () => changes++;
assert.equal(rec.push(A, cap(2404, 8e6, 100)), false, 'not recording yet'); assert.throws(() => rec.toBundle(), /nothing recorded/);
rec.start(); const T = 1767100000;
for (let k = 0; k < 6; k++) { assert.ok(rec.push(A, cap(2404, 8e6, T + k * 0.08, { fill: 0.1 + k / 100, gainUsed: { first: 30, min: 30, max: 30, changes: 0 } }))); assert.ok(rec.push(B, cap(2404, 16e6, T + 0.0004 + k * 0.08, { fill: -0.2, by: 'arrival', unc: 25 }))); }
assert.ok(rec.push(A, { ...cap(2404, 8e6, NaN) }), 'a capture with no time is passed over, not an error'); assert.ok(rec.push(A, { rate: 8e6, tc: T }), 'so is a wait that ended without samples');
// board B changes its sample rate on the way: a second archive for it
for (let k = 6; k < 9; k++) assert.ok(rec.push(B, cap(2426, 40e6, T + 0.0004 + k * 0.08, { fill: 0.3, by: 'arrival', unc: 25 })));
assert.deepEqual(rec.tally, [{ id: 'A', captures: 6 }, { id: 'B', captures: 9 }]); assert.equal(rec.count, 15); assert.equal(rec.bytes, 15 * 32760); assert.ok(changes > 10);
rec.stop(); assert.equal(rec.push(A, cap(2404, 8e6, T + 9)), false);
const bundle = rec.toBundle({ 'espsdr:note': 'two boards on the bench' });
assert.match(bundle.name, /^ya-esp32-sdr-boards-recording-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d\.tar$/); assert.ok(isSessionBundle(bundle.name)); assert.ok(isRecording(bundle.name), 'the Recordings tab offers Replay for it'); assert.equal(holds(bundle.name), 'addresses', 'and marks it private');
assert.ok(!isSessionBundle('ya-esp32-sdr-selftest-recordings-xiao-2026.tar')); assert.ok(!isRecording('ya-esp32-sdr-selftest-recordings-xiao-2026.tar'));
const inside = untar(bundle.bytes); assert.deepEqual(inside.map(f => f.name.replace(/\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d/, 'T')), [SESSION_MANIFEST, 'ya-esp32-sdr-boards-recording-T-board-A.sigmf', 'ya-esp32-sdr-boards-recording-T-board-B-part1.sigmf', 'ya-esp32-sdr-boards-recording-T-board-B-part2.sigmf']);
const manifest = JSON.parse(new TextDecoder().decode(inside[0].bytes));
assert.equal(manifest.kind, 'ya-esp32-sdr-boards-recording'); assert.equal(manifest.addresses, 'real'); assert.deepEqual(manifest.boards.map(b => [b.id, b.device, b.label, b.files.length, b.timedBy.join()]), [['A', 'ESP32-C5', 'window', 1, 'board'], ['B', 'ESP32-S3', null, 2, 'arrival']]);
// each archive is an ordinary recording of one board, with the time of every capture
{ const one = parseRecording([inside[1]]); assert.equal(one.bursts.length, 6); assert.equal(one.bursts[2].hostTime, T + 0.16); assert.equal(one.bursts[2].timeUncMs, 1.2); assert.equal(one.bursts[2].timedBy, 'board'); assert.equal(one.bursts[0].gainIndex, 30); assert.deepEqual(one.bursts[0].gainUsed, { first: 30, min: 30, max: 30, changes: 0 });
  assert.equal(one.meta.global['espsdr:note'], 'two boards on the bench'); assert.equal(one.meta.global['espsdr:session_board'], 'A'); assert.equal(one.meta.global['espsdr:label'], 'window'); }

// ---- reading it back ----
const made = parseSession(bundle.bytes); assert.deepEqual(made.boards.map(b => [b.id, b.bursts.length]), [['A', 6], ['B', 9]]); assert.equal(made.t0, T); assert.ok(Math.abs(made.span - (0.0004 + 8 * 0.08 + 16380 / 40e6)) < 2e-6, made.span);
assert.deepEqual(made.boards[1].bursts.map(b => b.rate), [16e6, 16e6, 16e6, 16e6, 16e6, 16e6, 40e6, 40e6, 40e6], 'both parts of board B, in time order');
// not a bundle: an ordinary recording, a tar of something else, bytes that are no tar
{ const r = new SigmfRecorder(); r.start(); r.push(cap(2404, 8e6, T)); assert.equal(parseSession(r.toArchive('x').bytes), null); assert.equal(parseSession(tar([{ name: 'a.txt', bytes: new Uint8Array(3) }])), null); assert.equal(parseSession(new Uint8Array(700).fill(65)), null);
  assert.equal(parseSession(tar([{ name: SESSION_MANIFEST, bytes: new TextEncoder().encode('{"kind":"something else"}') }])), null); }
// damaged: says what is wrong
assert.throws(() => parseSession(tar(inside.slice(0, 2))), /board-B-part1\.sigmf is listed in boards\.json but is not in the recording/);
assert.throws(() => parseSession(tar([{ name: SESSION_MANIFEST, bytes: new TextEncoder().encode('{nope') }])), /cannot be read/);
assert.throws(() => parseSession(tar([{ name: SESSION_MANIFEST, bytes: new TextEncoder().encode(JSON.stringify({ ...manifest, format: 9 })) }, ...inside.slice(1)])), /format 9/);

// ---- the limit: the recording stops itself and says why ----
{ const small = new SessionRecorder({ limit: 3 * 32760 + 10 }); small.start(); for (let k = 0; k < 3; k++) assert.equal(small.push(A, cap(2404, 8e6, T + k)), true); assert.equal(small.push(B, cap(2404, 8e6, T + 3)), false); assert.equal(small.recording, false); assert.equal(small.stoppedBy, 'limit'); assert.equal(small.count, 3);
  assert.equal(JSON.parse(new TextDecoder().decode(untar(small.toBundle().bytes)[0].bytes)).stoppedBy, 'limit'); }

// ---- replay: the boards' captures come back in order, paced, each with the time it had against the others ----
{ let clock = 5_000_000; const sleeps = []; const realSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn, ms) => { sleeps.push(ms); clock += ms; return realSetTimeout(fn, 0); };
  try {
    const shared = { t0: made.t0, span: made.span, now: () => clock, startedAt: null, hold: false }, pa = new SessionPlayer(made.boards[0], shared), pb = new SessionPlayer(made.boards[1], shared);
    const ia = await pa.connect(), ib = await pb.connect(); assert.equal(ia.replay, true); assert.equal(ia.label, 'window'); assert.equal(ia.device, 'Replaying ESP32-C5'); assert.deepEqual(ib.rates, [16e6, 40e6]); assert.equal(ia.recordedAs, 'A');
    const a0 = await pa.capture({ fft: 256 }), b0 = await pb.capture({ fft: 256 });
    assert.equal(a0.replayTc, shared.startedAt / 1000, 'the first capture is the start'); assert.ok(Math.abs((b0.replayTc - a0.replayTc) - 0.0004) < 2e-6, 'B began 0.4 ms after A, as recorded'); assert.equal(a0.replayUnc, 1.2); assert.equal(b0.replayUnc, 25); assert.equal(a0.recordedBy, 'board');
    assert.equal(a0.frequency, 2404); assert.equal(a0.rate, 8e6); assert.equal(a0.spectrum.length, 256); assert.deepEqual(a0.gainUsed, { first: 30, min: 30, max: 30, changes: 0 }); assert.ok(Math.abs(a0.iq[0] - 0.1) < 0.01); assert.equal(a0.replay, true);
    const a1 = await pa.capture({ fft: 256 }); assert.ok(Math.abs((a1.replayTc - a0.replayTc) - 0.08) < 2e-6); assert.ok(Math.abs(a1.iq[0] - 0.11) < 0.01);
    // paced: the second capture was handed over about 80 ms after the first
    assert.ok(sleeps.some(ms => ms > 60 && ms < 90), JSON.stringify(sleeps));
    // to the end and round again: the next pass starts one span and a gap later, on both boards alike
    for (let k = 2; k < 6; k++) await pa.capture({ fft: 256 }); const again = await pa.capture({ fft: 256 });
    assert.ok(Math.abs((again.replayTc - a0.replayTc) - (made.span + LOOP_GAP_S)) < 2e-6); assert.equal(pa.pass, 1);
    for (let k = 1; k < 9; k++) await pb.capture({ fft: 256 }); const bAgain = await pb.capture({ fft: 256 }); assert.ok(Math.abs((bAgain.replayTc - again.replayTc) - 0.0004) < 2e-6, 'still 0.4 ms apart on the second pass');
    // held until every board is in place
    const sh2 = { ...shared, startedAt: null, hold: true }, pc = new SessionPlayer(made.boards[0], sh2); let got = false; const pending = pc.capture({ fft: 256 }).then(c => { got = true; return c; });
    await new Promise(r => realSetTimeout(r, 30)); assert.equal(got, false); sh2.hold = false; assert.ok((await pending).iq.length);
    await assert.rejects(() => new SessionPlayer({ id: 'Z', bursts: [] }, shared).connect(), /no captures/);
  } finally { globalThis.setTimeout = realSetTimeout; }
}
console.log('boards recording ok: one archive per board with capture times, parts on a rate change, a limit, and a paced replay that keeps the boards lined up');
