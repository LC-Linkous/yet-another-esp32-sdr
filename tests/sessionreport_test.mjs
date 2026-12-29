// SPDX-License-Identifier: GPL-3.0-only
// The session report: no address gets out, link figures add up, and the text summary reads.
//   node tests/sessionreport_test.mjs
import assert from 'node:assert/strict';
import { scrubber, hideNames, LinkStats, History, buildSessionReport, summaryText, REPORT_FORMAT } from '../web/js/ui/sessionreport.js';

// ---- addresses ----
const scrub = scrubber();
assert.equal(scrub('[follow] carried over from C6:BA:4D:F7:89:50 to d2:8e:3a:de:63:9a: same data'), '[follow] carried over from device-1 to device-2: same data');
assert.equal(scrub('again c6:ba:4d:f7:89:50 and 00:12:4B:00:01:02:03:04'), 'again device-1 and device-3', 'the same stand-in for the same address, and 8-byte addresses too'); assert.equal(scrub.count(), 3);
for (const safe of ['[00:06:19] tune → 2437 MHz', 'XW_TIME 123456', 'revision 3ab3b65bb62f2d9427ee33c2c3b627427e729294', 'at 12:30:45 today', 'GPIO 0:Z 1:Z 2:Z']) assert.equal(scrub(safe), safe);
assert.equal(hideNames('[follow] “Jo’s Pixel 9” on ch 37'), '[follow] “(name, 12 characters)” on ch 37'); assert.equal(hideNames('B · ESP32-C5 “window”', ['window']), 'B · ESP32-C5 “window”', 'a board\'s own label stays'); assert.equal(hideNames('B · ESP32-C5 “window”'), 'B · ESP32-C5 “(name, 6 characters)”');

// ---- link figures ----
const link = new LinkStats(); let t = 100;
for (let i = 0; i < 200; i++) { link.note({ timing: { waitMs: i === 150 ? 480 : 20, readMs: 5, dspMs: 2 }, retries: i % 50 === 49 ? 2 : 0, iq: { length: 32760 }, bits: 8 }, t); t += 0.05; }
link.fail('Capture CRC mismatch', t - 3);
let s = link.summary(t); assert.equal(s.captures, 200); assert.equal(s.retriedCaptures, 4); assert.equal(s.retries, 8); assert.equal(s.errors, 1); assert.equal(s.lastError, 'Capture CRC mismatch'); assert.equal(s.lastErrorSecondsAgo, 3);
assert.equal(s.worstWaitMs, 480); assert.ok(s.waitMs > 19 && s.waitMs < 30, 'one stall does not move the running figure far: ' + s.waitMs); assert.equal(s.readMs, 5); assert.ok(Math.abs(s.kilobytesPerSecond - 655) < 10, String(s.kilobytesPerSecond));
assert.deepEqual(new LinkStats().summary(5), { captures: 0, seconds: 0, retriedCaptures: 0, retries: 0, errors: 0, lastError: null, lastErrorSecondsAgo: null, waitMs: null, readMs: null, dspMs: null, worstWaitMs: 0, kilobytesPerSecond: null });
// ---- history ----
const h = new History(5, 10); for (let i = 0; i < 200; i++) h.note(i, i === 150 ? 3 : 40 + (i % 3)); assert.equal(h.rows.length, 10); assert.equal(h.note(199.5, 1), false, 'not yet due');
s = h.summary(); assert.equal(s.samples, 10); assert.equal(s.dips, 1); assert.equal(s.min, 3); assert.ok(s.middle >= 40); assert.deepEqual(new History().summary(), { samples: 0, min: null, max: null, middle: null, last: null, dips: 0 });

// ---- the report ----
const parts = {
  build: 'f575d28', url: 'https://lc-linkous.github.io/yet-another-esp32-sdr/', browser: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141', webSerial: true }, windows: 2,
  boards: [{ id: 'A', selected: true, kind: 'board', device: 'ESP32-S3', label: 'window', firmware: 'protocol 6, 3ab3b65', settings: { frequency: 2404, rate: 4e6, bits: 8, gainMode: 'MANUAL', gain: 30 }, capturesPerSecond: 41.2, rateHistory: { min: 12, max: 44, dips: 2 }, link: link.summary(t), timing: 'board', clock: { points: 9, bestRoundTripMs: 2.4, ratePpm: -18 }, health: { temp_c: 44.5, heap_free: 33000, uptime_ms: 600000, reset: 'power-on' } },
    { id: 'B', selected: false, kind: 'board', device: 'ESP32-C5', label: null, settings: { frequency: 2404, rate: 4e6, bits: 8, gainMode: 'HARDWARE' }, capturesPerSecond: 38, rateHistory: {}, link: new LinkStats().summary(0), timing: 'arrival', clock: null, paused: true }],
  transmitters: [{ id: 'T1', title: 'test tone on esp32c6', sending: false }],
  decoder: { name: 'BLE advertising', auto: false, optimizeRate: false, counters: 'all boards: 900 bursts · 120 detections' },
  coverage: { boards: [{ id: 'A', heard: 100, only: 60 }, { id: 'B', heard: 70, only: 30 }], shared: 40, unique: 130, estimate: 175 },
  comparison: { pairs: [{ a: 'A', b: 'B', shared: 40, levelDb: { mid: -6.02, spread: 0.4 }, timeMs: { mid: 0.81, spread: 0.05 }, frequencyKHz: { mid: 12, spread: 0.2 }, frequencyPpm: 4.99 }] },
  survey: { lo: 2400, hi: 2484, captures: 840, boards: ['A', 'B'], covered: 1, floorDb: -89.6, running: false, quietest: 'Wi-Fi: quietest 11 (busy 2 %)', standsOut: [{ lo: 2428, hi: 2446, peakDb: -55, steady: true, looksLike: 'Wi-Fi on channel 6' }] },
  measurement: { kind: 'gain', toneMHz: 2440, attenDb: 30, made: '2026-12-29T05:00:00Z', boards: { A: { note: 'One gain index is 1 dB, from index 28 to 60 (31.6 dB in all).' } } },
  census: { addresses: 31, devices: 22, here: 9 },
  log: ['[00:01:02] [boards] A · ESP32-S3 “window” connected', '[00:01:09] [follow] carried over from C6:BA:4D:F7:89:50 to D2:8E:3A:DE:63:9A', '[00:02:00] ⚠ Capture CRC mismatch', '[00:02:05] [census] arrived: C6:BA:4D:F7:89:50 “Jo’s Pixel 9”'],
};
const r = buildSessionReport(parts);
assert.equal(r.kind, 'ya-esp32-sdr-session-report'); assert.equal(r.format, REPORT_FORMAT); assert.equal(r.addresses, 'none'); assert.equal(r.logAddressesReplaced, 2);
const whole = JSON.stringify(r); assert.ok(!/([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}/.test(whole), 'no address anywhere in the file'); assert.ok(!whole.includes('Pixel'), 'nor an advertised name');
assert.equal(r.log[3], '[00:02:05] [census] arrived: device-1 “(name, 12 characters)”'); assert.equal(r.log[0], '[00:01:02] [boards] A · ESP32-S3 “window” connected'); assert.equal(r.boards.length, 2); assert.equal(r.build, 'f575d28');
assert.equal(buildSessionReport({ log: Array.from({ length: 500 }, (_, i) => 'line ' + i) }).log.length, 200, 'the end of the log, not all of it');
// nothing connected: still a report
const empty = buildSessionReport({}); assert.deepEqual(empty.boards, []); assert.equal(empty.survey, null); assert.match(summaryText(empty), /BOARDS \(0\)/);
// the text
const text = summaryText(r); assert.ok(text.split('\n').length < 45, 'a screenful');
for (const want of [/build f575d28/, /A\* ESP32-S3 "window" · board · protocol 6, 3ab3b65/, /2404 MHz · 4 MS\/s · 8 bit · gain index 30 · 41\.2 captures\/s \(last 15 min: 12\.0 to 44\.0, 2 dips\)/, /worst wait 480\.0 ms · 655 kB\/s · 4 captures retried · 1 errors \(last: Capture CRC mismatch\)/,
  /board clock, ±1\.2 ms, crystal \+18\.0 ppm against this computer · 44\.5 °C, heap 33000, up 600 s, last reset: power-on/, /B  ESP32-C5 · board · PAUSED/, /gain automatic/, /arrival time/, /T1 test tone on esp32c6/, /DECODER BLE advertising/, /coverage: A 100 \(60 only\) · B 70 \(30 only\) · 40 shared of 130 · about 175 sent/,
  /B against A: 40 shared · level -6\.0 dB ±0\.4 · time \+0\.8 ms ±0\.1 · frequency \+12\.0 kHz \(\+5\.0 ppm\)/, /SURVEY 2400 to 2484 MHz · 840 captures from A, B · 100 % covered · floor -89\.6 dBFS/, /2428\.0–2446\.0 MHz, -55 dBFS, steady: looks like Wi-Fi on channel 6/, /MEASUREMENT gain · tone 2440 MHz, 30 dB attenuation/, /A: One gain index is 1 dB/, /CENSUS 22 devices from 31 addresses, 9 here now/, /LAST WARNINGS IN THE LOG\n  \[00:02:00\] ⚠ Capture CRC mismatch/])
  assert.match(text, want);
assert.ok(!/([0-9A-Fa-f]{2}:){5}/.test(text));
console.log('sessionreport: ok');
