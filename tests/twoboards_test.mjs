// SPDX-License-Identifier: GPL-3.0-only
// Two boards at once: two serial clients capturing at the same time keep their links, their clocks and
// their samples apart, and each is driven by its own Board in the rack.
//   node tests/twoboards_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EspSdr, crc32 } from '../web/js/device/espsdr.js';
import { Rack } from '../web/js/device/rack.js';

const fx = JSON.parse(readFileSync(new URL('../fixtures/protocol_baseline.json', import.meta.url), 'utf8'));
const enc = new TextEncoder(), dec = new TextDecoder();
// A board that answers as the protocol baseline does, with capture details. `fill` makes its samples its own;
// `delay` is how long it takes to answer, so the two links interleave differently on every exchange.
function fake(r, { fill, clockUs, delay }) {
  const b = { sent: [], meta: false, clockUs };
  const push = bytes => setTimeout(() => { r.queue.push(bytes); r.queued += bytes.length; if (r.wake) r.wake(); }, delay);
  r.port = {}; r.reader = null;
  r.writer = { releaseLock() {}, write: async bytes => {
    for (const cmd of dec.decode(bytes).split('\n').map(c => c.trim()).filter(Boolean)) {
      if (cmd.startsWith('SYNC ')) { push(enc.encode(cmd + '\n')); continue; }
      b.sent.push(cmd); b.clockUs += 40_000;
      if (cmd === 'XW_META ON') { b.meta = true; push(enc.encode('OK\n')); continue; }
      if (cmd === 'XW_TIME?') { push(enc.encode(`XW_TIME ${b.clockUs}\n`)); continue; }
      if (cmd === 'INFO') b.meta = false;
      if (/^FREQ \d+$/.test(cmd)) { b.tuned = Number(cmd.slice(5)); push(enc.encode('OK\n')); continue; }
      const step = fx.steps.find(s => s.send === cmd);
      if (!step) { push(enc.encode('ERR command\n')); continue; }
      if (step.binary) {
        const data = new Uint8Array(step.binary.bytes).fill(fill);
        push(enc.encode(`DATA 16380 ${crc32(data).toString(16)} 205` + (b.meta ? ` XW2 ${b.clockUs} 43 41 44 3 0` : '') + '\n')); push(data);
      } else push(enc.encode(step.example + (step.id === 'caps' ? ' XW_META' : '') + '\n'));
    }
  } };
  return b;
}
const ask = { frequency: 2442, rate: 80000000, bits: 8, fft: 2048, gainMode: 'HARDWARE', gain: 40, bandwidth: 'auto' };

const rack = new Rack();
const ra = new EspSdr(), rb = new EspSdr();
const fa = fake(ra, { fill: 0x10, clockUs: 1_000_000, delay: 1 }), fb = fake(rb, { fill: 0xf0, clockUs: 900_000_000, delay: 3 });
const A = rack.add(ra, 'board'), B = rack.add(rb, 'board');
await Promise.all([ra._sync(), rb._sync()]);
[A.info, B.info] = await Promise.all([ra._negotiate(), rb._negotiate()]);
assert.equal(A.info.capture_details, true); assert.equal(B.info.capture_details, true);
assert.ok(ra.clock.boardUs < 10_000_000 && rb.clock.boardUs > 900_000_000, 'each client read its own board\'s clock');

// twenty captures each, at the same time
const run = async (board, n) => { const out = []; for (let i = 0; i < n; i++) { const c = await board.radio.capture({ ...ask, frequency: board === A ? 2402 : 2480 }); board.note({ t: i * 0.05, frequency: c.frequency, rate: c.rate, peakDb: c.peakDb }); out.push(c); } return out; };
const [ca, cb] = await Promise.all([run(A, 20), run(B, 20)]);
assert.equal(ca.length, 20); assert.equal(cb.length, 20);
// the samples are the board's own: 0x10 is a small positive value on both I and Q, 0xf0 a small negative one
assert.ok(ca.every(c => c.iq.length === 16380 * 2 && c.iq[0] > 0 && c.iq[1000] === c.iq[0]), 'board A got only its own samples');
assert.ok(cb.every(c => c.iq.length === 16380 * 2 && c.iq[0] < 0 && c.iq[1000] === c.iq[0]), 'board B got only its own samples');
// each capture carries its own board's time, and the two clocks never mix
assert.ok(ca.every(c => c.boardUs < 100_000_000) && cb.every(c => c.boardUs > 900_000_000));
assert.ok(ca.every((c, i) => !i || c.boardUs > ca[i - 1].boardUs) && cb.every((c, i) => !i || c.boardUs > cb[i - 1].boardUs), 'each board\'s time runs forward');
// each board was tuned where it was asked, and only there
const tunes = b => b.sent.filter(c => c.startsWith('FREQ '));
assert.ok(tunes(fa).some(c => c.includes('2402')) && !tunes(fa).some(c => c.includes('2480')), 'A was sent A\'s frequency');
assert.ok(tunes(fb).some(c => c.includes('2480')) && !tunes(fb).some(c => c.includes('2402')), 'B was sent B\'s frequency');
assert.equal(A.stats.captures, 20); assert.equal(B.stats.captures, 20); assert.equal(A.stats.frequency, 2402); assert.equal(B.stats.frequency, 2480);
// link counters are per client
assert.equal(ra.health.crcErrors ?? 0, 0); assert.equal(rb.health.crcErrors ?? 0, 0); assert.notEqual(ra.health, rb.health);
console.log('twoboards: ok');
