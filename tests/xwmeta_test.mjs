// Capture details from the ya-esp32-sdr build of the receiver (XW_META): the page
// asks for them, reads them off the DATA line, turns them back on after
// something turned them off, and a stock board is unaffected.
//   node tests/xwmeta_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EspSdr, crc32, gainFromHeader } from '../web/js/device/espsdr.js';
import { SigmfRecorder, parseRecording } from '../web/js/record/sigmf.js';

const fx = JSON.parse(readFileSync(new URL('../fixtures/protocol_baseline.json', import.meta.url), 'utf8'));
const enc = new TextEncoder(), dec = new TextDecoder();
// A board that answers as the baseline does, plus the XW_META addition the way firmware/sdr-xw implements it.
function board(r, { xw }) {
  const b = { sent: [], meta: false, clockUs: 5_000_000 };
  const push = bytes => setTimeout(() => { r.queue.push(bytes); r.queued += bytes.length; if (r.wake) r.wake(); }, 1);
  r.port = {}; r.reader = null;
  r.writer = { releaseLock() {}, write: async bytes => {
    for (const cmd of dec.decode(bytes).split('\n').map(c => c.trim()).filter(Boolean)) {
      if (cmd.startsWith('SYNC ')) { push(enc.encode(cmd + '\n')); continue; }
      b.sent.push(cmd); b.clockUs += 50_000;
      if (xw && cmd === 'XW_META ON') { b.meta = true; push(enc.encode('OK\n')); continue; }
      if (xw && cmd === 'XW_TIME?') { push(enc.encode(`XW_TIME ${b.clockUs}\n`)); continue; }
      if (xw === 3 && cmd === 'XW_LABEL?') { push(enc.encode(`XW_LABEL ${b.label || '-'}\n`)); continue; }
      if (xw === 3 && cmd.startsWith('XW_LABEL ')) { const t = cmd.slice(9); if (b.flashFails) push(enc.encode('ERR xw_label_store\n')); else { b.label = t === '-' ? '' : t; push(enc.encode('OK\n')); } continue; }
      if (xw === 3 && cmd === 'XW_HEALTH?') { push(enc.encode(`XW_HEALTH {"v":1,"reset":"brownout","reset_code":9,"uptime_ms":${Math.round(b.clockUs / 1000)},"temp_c":48.2,"heap_free":250000,"heap_min":241000,"captures_sent":12,"send_failures":0,"label":"${b.label || ''}"}\n`)); continue; }
      if (cmd === 'INFO') b.meta = false;                       // as the firmware does: INFO returns to the stock protocol
      const step = fx.steps.find(s => s.send === cmd);
      if (!step) { push(enc.encode('ERR command\n')); continue; }
      if (step.binary) {
        const data = Uint8Array.from({ length: step.binary.bytes }, (_, i) => (i * 37 + 11) & 255);
        push(enc.encode(`DATA 16380 ${crc32(data).toString(16)} 205` + (b.meta ? (xw === 1 ? ` XW1 ${b.clockUs} 43 41 207 9` : ` XW2 ${b.clockUs} 43 41 44 3 120`) : '') + '\n')); push(data);
      } else push(enc.encode(step.example + (xw && step.id === 'caps' ? (xw === 3 ? ' XW_META XW_HEALTH XW_LABEL' : ' XW_META') : '') + '\n'));
    }
  } };
  return b;
}
const ask = { frequency: 2442, rate: 80000000, bits: 8, fft: 2048, gainMode: 'HARDWARE', gain: 40, bandwidth: 'auto' };

// ---- the ya-esp32-sdr build ----
const r = new EspSdr(), b = board(r, { xw: true });
await r._sync();
const info = await r._negotiate();
assert.equal(r.xwMeta, true); assert.equal(info.capture_details, true);
assert.ok(r.clock && r.clock.boardUs > 5_000_000 && r.clock.roundTripMs >= 0, 'the board clock is read once, with the round trip it took');
let cap = await r.capture(ask);
assert.deepEqual(cap.gainUsed, { first: 43, min: 41, max: 44, changes: 3, flagged: 120 }); assert.equal(cap.boardUs, b.clockUs);
assert.equal(cap.iq.length, 16380 * 2, 'the samples are read as before');

// something sends INFO (the serial log, the self-test): details go off, one capture comes without, and they are back
await r.send('INFO');
cap = await r.capture(ask);
assert.equal(cap.gainUsed, null, 'the capture taken while off has none');
assert.equal(b.sent.filter(c => c === 'XW_META ON').length, 2, 'the page asked again');
cap = await r.capture(ask);
assert.equal(cap.gainUsed.first, 43, 'and the next capture has them');

// they are kept in a recording and read back
const rec = new SigmfRecorder(); rec.start(); rec.push(cap); rec.stop();
const back = parseRecording([rec.toArchive('x')]).bursts[0];
assert.deepEqual(back.gainUsed, cap.gainUsed); assert.equal(back.boardUs, cap.boardUs);
await r.disconnect();

// ---- a board still on the first version of the build: values over 127 carry the flag, which is taken off ----
{
  const old = new EspSdr(); board(old, { xw: 1 });
  await old._sync(); await old._negotiate();
  const c = await old.capture(ask);
  assert.deepEqual(c.gainUsed, { first: 43, min: 41, max: 79, changes: 9, flagged: null, flagSeen: true, approximate: true });   // 207 - 128
  await old.disconnect();
  assert.deepEqual(gainFromHeader(1, [76, 76, 76, 0, null]), { first: 76, min: 76, max: 76, changes: 0, flagged: null, flagSeen: false, approximate: false });
  // the values the C3, S3 and C5 reported on December 22: every one over 127 is a valid index once the flag is off
  for (const [limit, values] of [[79, [192, 199, 206, 207]], [82, [195, 206, 210]], [80, [187, 201, 203, 208]]]) for (const v of values) assert.ok(gainFromHeader(1, [76, 70, v, 5, null]).max <= limit);
}

// ---- stock ESP-SDR: not asked, captures unchanged ----
const s = new EspSdr(), sb = board(s, { xw: false });
await s._sync(); await s._negotiate();
assert.equal(s.xwMeta, false); assert.equal(s.clock, null);
cap = await s.capture(ask); cap = await s.capture(ask);
assert.equal(cap.gainUsed, null); assert.equal(cap.boardUs, null);
assert.equal(sb.sent.filter(c => c.startsWith('XW')).length, 0, 'a board that does not list XW_META in CAPS is never asked');
await s.disconnect();
assert.equal(await s.boardHealth(), null, 'a stock board has no health to give, and is not asked'); await assert.rejects(s.setLabel('a'), /cannot store a label/);
assert.equal(r.hasHealth, false, 'the first ya-esp32-sdr build (capture details only) is not asked for health either'); assert.equal(await r.boardHealth(), null);

// ---- the build with XW_HEALTH and XW_LABEL ----
{
  const h = new EspSdr(), hb = board(h, { xw: 3 }); hb.label = 'c5-a';
  await h._sync(); const hi = await h._negotiate();
  assert.equal(hi.label, 'c5-a'); assert.equal(h.label, 'c5-a'); assert.equal(h.xwMeta, true);
  assert.ok(!hb.sent.includes('XW_HEALTH?'), 'connecting reads the label but not the health line: that one reads the temperature sensor, so it waits until asked');
  const health = await h.boardHealth();
  assert.deepEqual([health.reset, health.temp_c, health.captures_sent, health.label], ['brownout', 48.2, 12, 'c5-a']);
  await h.setLabel('bench_2'); assert.equal(h.label, 'bench_2'); assert.equal(hb.label, 'bench_2'); assert.equal((await h.boardHealth()).label, 'bench_2');
  for (const bad of ['-a', 'a b', 'x'.repeat(25), 'é', 'a"b']) await assert.rejects(h.setLabel(bad), /1 to 24/, bad);
  assert.equal(hb.sent.filter(c => c.startsWith('XW_LABEL ')).length, 1, 'a label the firmware would refuse is never sent');
  hb.flashFails = true; await assert.rejects(h.setLabel('other'), /could not write its flash/); assert.equal(h.label, 'bench_2'); hb.flashFails = false;
  await h.setLabel(''); assert.equal(h.label, null); assert.equal(hb.sent.at(-1), 'XW_LABEL -');
  const c = await h.capture(ask); assert.equal(c.iq.length, 16380 * 2, 'captures go on as before');
  await h.disconnect();
}
console.log('xwmeta_test: details asked for, parsed, restored after INFO, recorded; health and label asked only of a board that lists them; a stock board is never asked');
