// SPDX-License-Identifier: GPL-3.0-only
// Gated capture (XW_GATE): choosing the test, the command, the replies, and the device class against a
// board that answers the way firmware/sdr-xw/patches/0003-xw-gate.patch does.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EspSdr, crc32 } from '../web/js/device/espsdr.js';
import { gateFor, gateCommand, parseGateLine, noiseCeiling, levelFrom, calibrationKey, listeningShare, GateTally, GATE_CALIBRATION, GATE_TIMEOUT_MS, MAG_COUNT, FLAG_COUNT, FLAG_PROBES, FLAG_PROBE, LOOKS_MAX, flagCountFrom } from '../web/js/device/gate.js';

// ---- choosing ----
const s = { frequency: 2442, rate: 16e6, bandwidth: 'auto', gainMode: 'HARDWARE', gain: 40 };
assert.deepEqual(gateFor('all', s, {}), {}); assert.deepEqual(gateFor(undefined, s, {}), {});
{ // automatic gain: the chip's signal flag, after probes that say what quiet captures hold
  const cal = {}; for (let i = 0; i < FLAG_PROBES; i++) { assert.deepEqual(gateFor('signal', s, cal), { probe: FLAG_PROBE }); cal.bests.push([5, 5, 40, 5, 6, 5][i]); }
  assert.deepEqual(FLAG_PROBE, { test: 'FLAG', level: 0, count: LOOKS_MAX, timeoutMs: 80 }); assert.equal(gateCommand(16380, 0, 8, FLAG_PROBE), 'XW_GATE 16380 0 16 80 FLAG 0 4095', 'a gate nothing can pass');
  assert.deepEqual(gateFor('signal', s, cal), { gate: { test: 'FLAG', level: 0, count: 14, rise: false, timeoutMs: GATE_TIMEOUT_MS } }, 'clear of the quietest probe (5): one busy probe does not raise it');
  assert.equal(gateFor('rise', s, cal).gate.rise, true);
  assert.deepEqual(gateFor('signal', { ...s, frequency: 2460 }, cal), { probe: FLAG_PROBE }, 'another frequency: measured again'); assert.equal(cal.bests.length, 0);
  assert.equal(flagCountFrom([0, 0, 0]), FLAG_COUNT, 'a flag that is silent on quiet air keeps the small count'); assert.equal(flagCountFrom([17, 20, 17]), 38); assert.equal(flagCountFrom([4095, 4095]), LOOKS_MAX, 'a flag that is set everywhere: the count stays one the firmware accepts'); }
{
  const m = { ...s, gainMode: 'MANUAL' }, cal = { key: null, ceilings: [], bests: [] };
  for (let i = 0; i < GATE_CALIBRATION; i++) { assert.deepEqual(gateFor('signal', m, cal), { calibrate: true }, 'fixed gain: plain captures first'); cal.ceilings.push(20 + i); }
  assert.deepEqual(gateFor('signal', m, cal), { gate: { test: 'MAG', level: 34, count: MAG_COUNT, rise: false, timeoutMs: GATE_TIMEOUT_MS } }, 'the level is clear of the quietest capture: ceil(20 * 1.6) + 2');
  for (const change of [{ gain: 41 }, { frequency: 2443 }, { rate: 8e6 }, { bandwidth: 20 }]) { const c = { key: cal.key, ceilings: [...cal.ceilings], bests: [] }; assert.deepEqual(gateFor('signal', { ...m, ...change }, c), { calibrate: true }, 'anything that moves the noise starts the calibration again'); assert.equal(c.ceilings.length, 0); }
  assert.notEqual(calibrationKey(m), calibrationKey(s));
}
assert.equal(levelFrom([0.5]), 4); assert.equal(levelFrom([400, 500]), 511); assert.equal(levelFrom([30, 12, 80]), 22);
{ // noise of a known size: the ceiling is its 99.5 % point, in 10-bit units, and a burst in a small part of the capture does not move it much
  const iq = new Float32Array(16380 * 2); let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32, g = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
  for (let i = 0; i < iq.length; i++) iq[i] = g() * 10 / 512;
  const c = noiseCeiling(iq); assert.ok(c > 26 && c < 36, 'about 3 sigma of noise with sigma 10: ' + c);
  for (let i = 0; i < 100; i++) iq[2000 + i] = 0.8; assert.ok(noiseCeiling(iq) < 40, 'a short burst is above the ceiling, not in it');
  assert.equal(noiseCeiling(new Float32Array(0)), 0);
}

// ---- the command and the replies ----
assert.equal(gateCommand(16380, 6, 8, { test: 'FLAG', level: 99, count: 4, timeoutMs: 500 }), 'XW_GATE 16380 6 16 500 FLAG 0 4');
assert.equal(gateCommand(2048, 1, 10, { test: 'MAG', level: 33.4, count: 8, timeoutMs: 250, rise: true }), 'XW_GATE 2048 1 20 250 MAG 33 8 RISE');
for (const bad of [{ test: 'MAG', level: 0, count: 8, timeoutMs: 500 }, { test: 'MAG', level: 512, count: 8, timeoutMs: 500 }, { test: 'MAG', level: 30, count: 0, timeoutMs: 500 }, { test: 'MAG', level: 30, count: 4096, timeoutMs: 500 },
  { test: 'MAG', level: 30, count: 8, timeoutMs: 0 }, { test: 'MAG', level: 30, count: 8, timeoutMs: 60001 }, { test: 'LOUD', level: 30, count: 8, timeoutMs: 500 }]) assert.throws(() => gateCommand(16380, 0, 8, bad), JSON.stringify(bad));
assert.deepEqual(parseGateLine('XW_GATE HIT 6 12000 3095 300'), { result: 'hit', attempts: 6, waitedUs: 12000, hits: 3095, peak: 300 });
assert.deepEqual(parseGateLine('XW_GATE TIMEOUT 500 1000000 0 3'), { result: 'timeout', attempts: 500, waitedUs: 1000000, hits: 0, peak: 3 });
assert.equal(parseGateLine('XW_GATE STOPPED 3 6000 0 3').result, 'stopped');
for (const no of ['DATA 16380 abcd 205', 'XW_GATE HIT 6 12000 3095', 'XW_GATE HIT 6 12000 3095 300 1', 'ERR xw_gate_args', '']) assert.equal(parseGateLine(no), null, no);
assert.equal(listeningShare({ attempts: 10, waitedUs: 20000 }, 1000), 0.5); assert.equal(listeningShare({ attempts: 10, waitedUs: 5000 }, 1000), 1); assert.equal(listeningShare(null, 1000), null); assert.equal(listeningShare({ attempts: 1, waitedUs: 0 }, 1000), null);
{
  const t = new GateTally(); t.add({ result: 'timeout', attempts: 250, waitedUs: 500000 }); t.add({ result: 'hit', attempts: 10, waitedUs: 20000 }, 1000); t.add({ result: 'timeout', attempts: 240, waitedUs: 480000 }); t.add(null);
  assert.deepEqual(t.summary(), { gates: 3, hits: 1, timeouts: 2, attempts: 500, attemptsPerHit: 500, waitedMs: 1000, msPerAttempt: 2, listening: 0.25 });   // the first timeout came before any capture length was known
  assert.deepEqual(new GateTally().summary(), { gates: 0, hits: 0, timeouts: 0, attempts: 0, attemptsPerHit: null, waitedMs: 0, msPerAttempt: null, listening: null });
}

// ---- the device class against a board with XW_GATE ----
const fx = JSON.parse(readFileSync(new URL('../fixtures/protocol_baseline.json', import.meta.url), 'utf8')), enc = new TextEncoder(), dec = new TextDecoder();
function board(r, { gate = true } = {}) {
  const b = { sent: [], script: [], meta: false };
  const push = bytes => setTimeout(() => { r.queue.push(bytes); r.queued += bytes.length; if (r.wake) r.wake(); }, 1);
  const data = n => { const d = Uint8Array.from({ length: n * 2 }, (_, i) => (i * 37 + 11) & 255); push(enc.encode(`DATA ${n} ${crc32(d).toString(16)} 1024${b.meta ? ' XW2 777 43 41 44 3 120' : ''}\n`)); push(d); };
  r.port = {}; r.reader = null;
  r.writer = { releaseLock() {}, write: async bytes => {
    for (const cmd of dec.decode(bytes).split('\n').map(c => c.trim()).filter(Boolean)) {
      if (cmd.startsWith('SYNC ')) { push(enc.encode(cmd + '\n')); continue; }
      b.sent.push(cmd);
      if (cmd === 'XW_META ON') { b.meta = true; push(enc.encode('OK\n')); continue; }
      if (cmd === 'XW_TIME?') { push(enc.encode('XW_TIME 5000000\n')); continue; }
      if (cmd === 'XW_LABEL?') { push(enc.encode('XW_LABEL -\n')); continue; }
      if (gate && cmd.startsWith('XW_GATE ')) {
        const n = Number(cmd.split(' ')[1]), what = b.script.shift() || 'hit';
        if (what === 'hit') { push(enc.encode('XW_GATE HIT 6 12000 3095 300\n')); data(n); }
        else if (what === 'garbage') push(enc.encode('XW_GATE HIT x\n'));
        else if (what === 'silent') { /* says nothing */ }
        else push(enc.encode(what + '\n'));
        continue;
      }
      if (/^CAP16 \d+ \d+$/.test(cmd)) { data(Number(cmd.split(' ')[1])); continue; }
      const step = fx.steps.find(x => x.send === cmd);
      if (!step || step.binary) { push(enc.encode('ERR command\n')); continue; }
      push(enc.encode(step.example + (step.id === 'caps' ? ' XW_META XW_HEALTH XW_LABEL' + (gate ? ' XW_GATE' : '') : '') + '\n'));
    }
  } };
  return b;
}
const ask = { frequency: 2442, rate: 80000000, bits: 8, fft: 2048, gainMode: 'HARDWARE', gain: 40, bandwidth: 'auto' }, flag = { test: 'FLAG', level: 0, count: 4, timeoutMs: 500 };
{
  const r = new EspSdr(), b = board(r); await r._sync(); await r._negotiate();
  assert.equal(r.hasGate, true);
  // a hit: the samples arrive as from a plain capture, with the wait attached
  let cap = await r.capture({ ...ask, gate: flag });
  assert.equal(b.sent.at(-1), 'XW_GATE 16380 0 16 500 FLAG 0 4');
  assert.equal(cap.iq.length, 16380 * 2); assert.equal(cap.captureUs, 1024);
  assert.deepEqual(cap.gate, { result: 'hit', attempts: 6, waitedUs: 12000, hits: 3095, peak: 300, listening: 0.512 });
  assert.deepEqual(cap.gainUsed, { first: 43, min: 41, max: 44, changes: 3, flagged: 120 }, 'capture details ride along');
  const plain = await r.capture(ask); assert.deepEqual([...cap.iq.slice(0, 64)], [...plain.iq.slice(0, 64)], 'the same samples as a plain capture'); assert.equal(plain.gate, null);
  // a wait that runs out: no samples, and it is not an error
  b.script.push('XW_GATE TIMEOUT 250 500000 0 37'); cap = await r.capture({ ...ask, gate: { test: 'MAG', level: 60, count: 8, timeoutMs: 500, rise: true } });
  assert.equal(b.sent.at(-1), 'XW_GATE 16380 0 16 500 MAG 60 8 RISE'); assert.equal(cap.iq, null); assert.deepEqual(cap.gate, { result: 'timeout', attempts: 250, waitedUs: 500000, hits: 0, peak: 37 }); assert.equal(cap.frequency, 2442);
  b.script.push('XW_GATE STOPPED 3 6000 0 3'); assert.equal((await r.capture({ ...ask, gate: flag })).gate.result, 'stopped');
  // the board refuses: the error is the board's, and is not retried
  b.script.push('ERR xw_gate_args'); const before = b.sent.length; await assert.rejects(r.capture({ ...ask, gate: flag }), /ERR xw_gate_args/); assert.equal(b.sent.length - before, 1);
  b.script.push('ERR capture_timeout'); await assert.rejects(r.capture({ ...ask, gate: flag }), /ERR capture_timeout/);
  // a damaged reply: resynchronised and asked again, like a damaged capture
  b.script.push('garbage'); cap = await r.capture({ ...ask, gate: flag }); assert.equal(cap.gate.result, 'hit'); assert.equal(cap.retries, 1); assert.equal(r.health.damaged, 1);
  // a shorter capture, and the page's own checks on the arguments
  cap = await r.capture({ ...ask, samples: 2048, gate: flag }); assert.equal(b.sent.at(-1), 'XW_GATE 2048 0 16 500 FLAG 0 4'); assert.equal(cap.iq.length, 2048 * 2);
  const n = b.sent.length; await assert.rejects(r.capture({ ...ask, gate: { test: 'MAG', level: 0, count: 8, timeoutMs: 500 } }), /level/); assert.equal(b.sent.length, n, 'a gate the firmware would refuse is never sent');
  // captures go on as before afterwards
  assert.equal((await r.capture(ask)).iq.length, 16380 * 2);
  await r.disconnect();
}
{ // a board without XW_GATE is never asked
  const r = new EspSdr(), b = board(r, { gate: false }); await r._sync(); await r._negotiate();
  assert.equal(r.hasGate, false); await assert.rejects(r.capture({ ...ask, gate: flag }), /cannot wait for a signal/); assert.ok(!b.sent.some(c => c.startsWith('XW_GATE')));
  await r.disconnect();
}
console.log('gate_test: test chosen by gain mode, level from the quietest capture, command and replies, hit / timeout / stop / refusal / damage through the device class');
