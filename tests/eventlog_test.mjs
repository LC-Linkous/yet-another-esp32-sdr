// SPDX-License-Identifier: GPL-3.0-only
// The event log: one JSON object per line, addresses as stand-ins unless asked otherwise, and appending to a chosen file.
import assert from 'node:assert/strict';
import { EventLog, StandIns, standIn, LOG_FORMAT } from '../web/js/ui/eventlog.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const A = 'C0:2D:7F:E1:98:5E', B = 'd0:11:15:9c:a6:eb';

// ---- stand-ins ----
{ const s = new StandIns();
  eq([s.of(A), s.of(B), s.of(A.toLowerCase()), s.of(A)], ['device-1', 'device-2', 'device-1', 'device-1'], 'the same address, the same stand-in, whatever its case');
  eq(s.scrub(`carried over from ${A} to ${B}: ${A} silent for 3.5 s`), 'carried over from device-1 to device-2: device-1 silent for 3.5 s');
  eq(s.scrub('0x82e6 → 0xe1a3 on channel 22, level 0x1f'), 'device-3 → device-4 on channel 22, level 0x1f', '802.15.4 short addresses too; other hex is left');
  eq(s.scrub('nothing to hide: 12:34 on 2402 MHz'), 'nothing to hide: 12:34 on 2402 MHz'); eq(s.size, 4);
  eq(new StandIns().of(B), 'device-1', 'a new log starts its numbering again: stand-ins mean nothing between logs'); }
{ const ids = new StandIns(), ev = standIn({ device: A, name: 'Heart Rate Strap', keys: [A, B], text: `${B} appeared`, level: -41.5, flag: { name: 'x', to: A }, none: null }, ids);
  eq(ev, { device: 'device-1', keys: ['device-1', 'device-2'], text: 'device-2 appeared', level: -41.5, flag: { to: 'device-1' }, none: null }, 'addresses replaced wherever they sit, advertised names dropped'); }

// ---- a log with stand-ins ----
{
  let clock = Date.UTC(2026, 11, 27, 20, 0, 0); const log = new EventLog({ meta: { page: '1.30.0', board: 'ESP32-C5' }, now: () => clock });
  clock += 1500; log.add('follow', { device: A, name: 'strap', type: 'ADV_IND', carry: false });
  clock += 4000; log.add('flag', { device: A, lane: 'level', flag: 'step', delta: -9.1, text: 'level fell by 9.1 dB' });
  clock += 2000; log.add('carry', { from: A, to: B, why: `same advertising data (25 bytes), ${A} silent for 3.5 s, ${B} never heard before that` });
  const lines = log.text().trimEnd().split('\n').map(l => JSON.parse(l));
  eq(lines.length, 4); ok(log.text().endsWith('\n') && !log.text().includes('\n\n'));
  eq([lines[0].tool, lines[0].kind, lines[0].format, lines[0].addresses, lines[0].started, lines[0].page, lines[0].board], ['yet-another-esp32-sdr', 'ya-esp32-sdr-event-log', LOG_FORMAT, 'stand-ins', '2026-12-27T20:00:00.000Z', '1.30.0', 'ESP32-C5']);
  ok(/stand-ins/.test(lines[0].note));
  eq(lines[1], { t: clock / 1000 - 6, at: '2026-12-27T20:00:01.500Z', kind: 'follow', device: 'device-1', type: 'ADV_IND', carry: false });
  eq(lines[2].device, 'device-1'); eq(lines[2].delta, -9.1);
  eq([lines[3].from, lines[3].to, lines[3].why], ['device-1', 'device-2', 'same advertising data (25 bytes), device-1 silent for 3.5 s, device-2 never heard before that']);
  ok(!/c0:2d|d0:11|strap/i.test(log.text()), 'no address and no name anywhere in the file'); eq(log.count, 3);
}
// ---- a log with real addresses, for your own devices ----
{ const log = new EventLog({ real: true }); log.add('follow', { device: A, name: 'strap' }); const [head, ev] = log.text().trimEnd().split('\n').map(l => JSON.parse(l));
  eq(head.addresses, 'real'); ok(/keep it private/.test(head.note)); eq([ev.device, ev.name], [A, 'strap']); }

// ---- writing to a file: lines are added to its end, and are on disk after every flush ----
{
  const disk = { bytes: new Uint8Array(0), opens: 0, closes: 0 };
  const handle = { async createWritable({ keepExistingData }) { disk.opens++; let buf = keepExistingData ? Array.from(disk.bytes) : [], pos = 0;
    return { async seek(p) { pos = p; }, async write(text) { const b = new TextEncoder().encode(text); buf.splice(pos, b.length, ...b); pos += b.length; }, async close() { disk.bytes = Uint8Array.from(buf); disk.closes++; } }; } };
  const text = () => new TextDecoder().decode(disk.bytes), log = new EventLog();
  log.add('follow', { device: A });
  await log.toFile(handle); eq(text(), log.text(), 'what was logged before the file was chosen goes in first');
  log.add('flag', { device: A, text: 'é and → are two and three bytes' }); log.add('stop', {}); ok(text() !== log.text(), 'not on disk until flushed');
  await log.flush(); eq(text(), log.text()); eq([disk.opens, disk.closes], [2, 2], 'opened and closed each time, which is what puts it on disk');
  await log.flush(); eq(disk.opens, 2, 'nothing new: the file is not touched');
  for (let i = 0; i < 50; i++) log.add('flag', { i, device: i % 2 ? A : B }); await log.flush(); eq(text(), log.text()); eq(text().trimEnd().split('\n').length, 54);
  // a file that can no longer be written: said once, nothing lost from memory
  const broken = new EventLog(); await broken.toFile({ async createWritable() { throw new Error('The file was moved.'); } }); eq(broken.failed, 'The file was moved.'); broken.add('flag', {}); await broken.flush(); ok(broken.text().includes('"flag"') && broken.pending.length >= 1);
}
// ---- memory is bounded; the first line stays ----
{ const log = new EventLog(); for (let i = 0; i < 20500; i++) log.add('flag', { i }); ok(log.lines.length <= 20001 && JSON.parse(log.lines[0]).kind === 'ya-esp32-sdr-event-log' && JSON.parse(log.lines.at(-1)).i === 20499); }
console.log(`eventlog_test: ${n} checks passed`);
