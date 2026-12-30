// SPDX-License-Identifier: GPL-3.0-only
// The tools that collect from a real board and decode what was collected: tools/decode_recording.mjs on a made-up
// recording, and tools/hw_collect.py against the made-up board it carries (when python3 is there).
//   node tests/collect_test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeRecording, summaryLines, keepCaptures, PURPOSES, SUMMARY_FORMAT } from '../tools/decode_recording.mjs';
import { SigmfRecorder, parseRecording } from '../web/js/record/sigmf.js';
import { DECODERS } from '../web/js/decode/pipeline.js';
import { VARIANTS, packetBits } from '../web/js/decode/ant.js';
import { syncWord } from '../web/js/decode/btclassic.js';
import { codedSymbols } from '../web/js/decode/blecoded.js';
import { whitenBits, crc24 } from '../web/js/decode/ble.js';
import { lteSignal } from './helpers/synth_lte.mjs';
import { noise, addGfsk, noiseFor } from './helpers/synth_rf.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), tmp = mkdtempSync(join(tmpdir(), 'ya-collect-'));
for (const p of Object.values(PURPOSES)) assert.ok(DECODERS[p.decoder], p.decoder);

// ---- a recording as the collection script writes one: four purposes in one file (here all at 16 MS/s) ----
const accessCode = lap => { const [lo, hi] = syncWord(lap), b0 = lo & 1, s = []; for (let k = 0; k < 32; k++) s.push((lo >>> k) & 1); for (let k = 0; k < 32; k++) s.push((hi >>> k) & 1); return [...(b0 ? [1, 0, 1, 0] : [0, 1, 0, 1]), ...s]; };
const rate = 16e6, quiet = seed => noise(16380, noiseFor(30, rate), seed), caps = [];
const add = (mhz, purpose, iq) => caps.push({ mhz, purpose, iq });
for (let k = 0; k < 3; k++) add(2459, 'ant', addGfsk(quiet(k + 1), rate, packetBits(VARIANTS[2], { device: 4660 + (k === 2 ? 1 : 0), type: 120, payload: [0, 0, 0, 0, 0, 0, k, 60 + k] }), { at: 3000, offsetHz: -2e6, dev: 160e3 }));
add(2459, 'ant', quiet(9));
for (let k = 0; k < 2; k++) add(2437, 'bt-classic', addGfsk(quiet(20 + k), rate, accessCode(0x5a11c3), { at: 2000, offsetHz: (k ? 3 : -2) * 1e6, dev: 160e3 }));
add(2437, 'bt-classic', addGfsk(quiet(23), rate, accessCode(0x9e8b33), { at: 2000, offsetHz: 1e6, dev: 160e3 }));
{ const pdu = Uint8Array.from([0x07, 13, 12, 0x19, 0x50, 0x89, 0xf7, 0x4d, 0xba, 0xc6, 0x34, 0x52, 21, 40, 0x40]), c = crc24(pdu), bits = []; for (const b of pdu) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1); for (let k = 23; k >= 0; k--) bits.push((c >> k) & 1);
  const body = whitenBits(bits, 37);
  add(2404, 'ble-coded', addGfsk(quiet(30), rate, codedSymbols(0x8e89bed6, body, 2), { at: 300, offsetHz: -2e6, dev: 250e3 })); add(2404, 'ble-coded', addGfsk(quiet(31), rate, codedSymbols(0x8e89bed6, body, 8), { at: 300, offsetHz: -2e6, dev: 250e3 })); }
for (let k = 0; k < 2; k++) { const iq = lteSignal({ rate, nid1: 100, nid2: 1, startUs: 100 + 5000 * k, offsetHz: 200e3 + 6e3, seed: 40 + k }), nz = noise(16380, 0.01, 50 + k); for (let j = 0; j < iq.length; j++) iq[j] += nz[j]; add(2145, 'lte', iq); }
add(2145, 'lte', noise(16380, 0.02, 60));
const rec = new SigmfRecorder(); rec.onChange = () => {}; rec.start();
for (const c of caps) assert.ok(rec.push({ iq: c.iq, rate, bits: 8, frequency: c.mhz, gain: { mode: 'HARDWARE' }, captureUs: 205 }));
rec.stop(); rec.captures.forEach((c, i) => { c['espsdr:purpose'] = caps[i].purpose; });
const archive = rec.toArchive('made-up', { 'espsdr:label': 'bench', 'espsdr:board': 'S3SDR 6 burst 16380' }), file = join(tmp, 'made-up.sigmf'); writeFileSync(file, archive.bytes);

const parsed = parseRecording([{ name: 'made-up.sigmf', bytes: archive.bytes }]);
const { summary, packets, interesting } = decodeRecording(parsed, i => parsed.meta.captures[i]['espsdr:purpose']);
assert.equal(summary.format, SUMMARY_FORMAT); assert.equal(summary.addresses, 'none'); assert.equal(summary.groups.length, 4);
const g = Object.fromEntries(summary.groups.map(x => [x.purpose, x]));
assert.equal(g.ant.captures, 4); assert.equal(g.ant.packets, 3); assert.equal(g.ant.capturesWithSomething, 3); assert.equal(g.ant.differentSenders, 2); assert.equal(g.ant.sendersSeenMoreThanOnce, 1); assert.deepEqual(g.ant.bitOrders, { [VARIANTS[2].name]: 3 }); assert.deepEqual(g.ant.deviceTypes, { 'heart rate': 3 }); assert.equal(g.ant.tunedMHz, 2459); assert.equal(g.ant.windowMs, 1.02);
assert.equal(g['bt-classic'].packets, 3); assert.equal(g['bt-classic'].differentSenders, 2); assert.deepEqual(g['bt-classic'].byKind, { device: 2, 'general inquiry': 1 }); assert.deepEqual(g['bt-classic'].channels, { 2435: 1, 2440: 1, 2438: 1 });
assert.deepEqual(g['ble-coded'].phy, { 'coded S=2, read whole': 1, 'coded S=8, cut off': 1 }); assert.equal(g['ble-coded'].differentSenders, 1, 'a packet cut off before its address names no sender');
assert.equal(g.lte.cells.length, 1); const cell = g.lte.cells[0]; assert.equal(cell.pci, 301); assert.equal(cell.seen, 2); assert.equal(cell.carrierMHz, 2145.2); assert.deepEqual(cell.halfFrames, { 0: 1, 1: 1 }); assert.ok(Math.abs(cell.boardErrorKHz - 6) < 1.5, cell.boardErrorKHz); assert.ok(Math.abs(cell.boardPpm + 2.8) < 0.7, cell.boardPpm); assert.equal(g.lte.differentSenders, undefined);
assert.equal(packets.length, 10); assert.deepEqual(interesting, [0, 1, 2, 4, 5, 6, 7, 8, 9, 10]);
// the summary names no sender, in any of the forms the decoders write one; the packets (kept apart) do
{ const text = JSON.stringify(summary) + summaryLines(summary).join('\n'); assert.doesNotMatch(text, /ant-\d|bt-[0-9A-F]{6}|5a11c3|4660|[0-9A-F]{2}(:[0-9A-F]{2}){5}/i); assert.match(JSON.stringify(packets.map(p => p.addr)), /ant-4660.*bt-5A11C3.*C6:BA:4D:F7:89:50/); assert.match(summaryLines(summary).join('\n'), /cell 301: FDD, normal prefix, carrier 2145\.2 MHz, seen 2 times/); }
// a recording whose captures are not marked, with the decoder given; an unknown decoder is refused
assert.equal(decodeRecording(parsed, () => 'bt-classic').summary.groups.reduce((s, x) => s + x.packets, 0), 3); assert.throws(() => decodeRecording(parsed, () => 'morse'), /no decoder/);
// the smaller recording: the captures kept are the same samples, and decode to the same packets
{ const small = keepCaptures(archive.bytes, [...interesting, 3]), again = parseRecording([{ name: 'kept.sigmf', bytes: small }]); assert.equal(again.bursts.length, 11); assert.deepEqual([...again.bursts[3].iq.subarray(0, 64)], [...parsed.bursts[3].iq.subarray(0, 64)]); assert.deepEqual([...again.bursts[10].iq.subarray(100, 164)], [...parsed.bursts[10].iq.subarray(100, 164)]);
  assert.equal(again.meta.captures[4]['espsdr:purpose'], 'bt-classic'); assert.equal(decodeRecording(again, i => again.meta.captures[i]['espsdr:purpose']).packets.length, 10); assert.ok(small.length < archive.bytes.length); }
// from the command line: counts on the terminal and in the JSON file, no sender in either without --show
{ const out = join(tmp, 'sum.json'), kept = join(tmp, 'kept.sigmf'), r = spawnSync(process.execPath, [join(root, 'tools/decode_recording.mjs'), file, '--json', out, '--keep', kept], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ANT\+ @ 2459 MHz, 16 MS\/s \(1\.02 ms a capture\): 4 captures, 3 with something, 3 packets/); assert.match(r.stdout, /kept 11 of 12 captures/); assert.doesNotMatch(r.stdout + readFileSync(out, 'utf8'), /ant-\d|bt-[0-9A-F]{6}|C6:BA/i);
  const j = JSON.parse(readFileSync(out, 'utf8')); assert.equal(j.recordings[0].label, 'bench'); assert.equal(j.recordings[0].groups.length, 4); assert.equal(parseRecording([{ name: 'kept.sigmf', bytes: new Uint8Array(readFileSync(kept)) }]).bursts.length, 11);
  const shown = spawnSync(process.execPath, [join(root, 'tools/decode_recording.mjs'), file, '--show'], { encoding: 'utf8' }); assert.match(shown.stdout, /ant-4660/);
  const bare = spawnSync(process.execPath, [join(root, 'tools/decode_recording.mjs'), join(root, 'fixtures/ble_adv_15db.sigmf')], { encoding: 'utf8' }); assert.equal(bare.status, 2); assert.match(bare.stderr, /give --decoder/);
  const ble = spawnSync(process.execPath, [join(root, 'tools/decode_recording.mjs'), join(root, 'fixtures/ble_adv_15db.sigmf'), '--decoder', 'ble-adv'], { encoding: 'utf8' }); assert.equal(ble.status, 0, ble.stderr); assert.match(ble.stdout, /BLE advertising @ .* packets/); }

// ---- the collection script against its own made-up board ----
const py = ['python3', 'python'].find(c => spawnSync(c, ['--version']).status === 0);
if (!py) console.log('collect: python3 not found, the collection script was not run');
else {
  const caps = join(tmp, 'captures'), log = join(tmp, 'log'), r = spawnSync(py, [join(root, 'tools/hw_collect.py'), '--selftest', '--out', caps, '--log', log], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const want of [/^board C5SDR 6 burst 16380 · build 000000000000 of 2026-12-29 · rates 4, 8, 10, 20, 40, 80 MS\/s$/m, /^ok {4}captures at a set time: began \[180, 180/m, /^ok {4}waiting for a signal: the time limit: XW_GATE TIMEOUT/m, /^ok {4}ant +\d+ captures at 8 MS\/s/m, /^ok {4}bt +\d+ captures at 20 MS\/s/m, /^ok {4}coded +\d+ captures at 4 MS\/s \(4\.09 ms each\)/m, /^ok {4}lte-scan +\d+ captures at 20 MS\/s/m, /safe to commit/, /send privately, do not commit/]) assert.match(r.stdout, want);
  const report = JSON.parse(readFileSync(join(log, readdirSync(log)[0]), 'utf8')); assert.equal(report.kind, 'ya-esp32-sdr-collect'); assert.equal(report.addresses, 'none'); assert.equal(report.board.info, 'C5SDR 6 burst 16380'); assert.ok(report.board.caps.includes('XW_WHEN'));
  assert.equal(report.firmware.filter(x => x.ok === false).length, 0); assert.ok(report.firmware.length >= 7); assert.equal(report.decoders.length, 3); assert.ok(report.lte_scan.groups.length > 20); assert.equal(report.captures.damaged_or_timed_out, 0);
  const files = readdirSync(caps); assert.equal(files.filter(f => f.endsWith('-kept.sigmf')).length, 4); assert.equal(files.filter(f => f.endsWith('.json')).length, 0, 'the per-file summaries are folded into the report');
  // its recordings are the page's own format, each capture marked with what it was taken for, at the frequency it was taken at
  const bt = parseRecording([{ name: 'bt.sigmf', bytes: new Uint8Array(readFileSync(join(caps, files.find(f => f.endsWith('-bt.sigmf'))))) }]); assert.equal(bt.meta.global['core:sample_rate'], 20e6); assert.equal(bt.meta.global['espsdr:label'], 'selftest'); assert.equal(bt.bursts.length, 24); assert.equal(bt.bursts[0].iq.length, 32760);
  assert.deepEqual([...new Set(bt.meta.captures.map(c => c['core:frequency'] / 1e6))], [2409, 2423, 2437, 2451, 2465, 2474]); assert.ok(bt.meta.captures.every(c => c['espsdr:purpose'] === 'bt-classic' && c['espsdr:gain_used'].first === 40 && c['espsdr:board_time_us'] > 0));
  const coded = parseRecording([{ name: 'c.sigmf', bytes: new Uint8Array(readFileSync(join(caps, files.find(f => f.endsWith('-coded.sigmf'))))) }]); assert.deepEqual([...new Set(coded.meta.captures.map(c => c['core:frequency'] / 1e6))], [2403, 2427, 2481], 'at 4 MS/s the board is tuned 1 MHz above each advertising channel');
  // samples as the page would have unpacked them: I as sent, Q with its sign turned, the one value that cannot be turned held at the top
  const one = join(tmp, 'one.sigmf'), snippet = `import sys; sys.path.insert(0, sys.argv[1]); from hw_collect import Recording, N; import pathlib\nr = Recording(16000000, 'x', 'y'); r.add(bytes([1, 2, 0x80, 0x80, 0xff, 0x7f, 0x7f, 0xff]) + bytes(2 * N - 8), 2440, 'ant', {'capture_us': 200}); r.save(pathlib.Path(sys.argv[2]))`;
  const made = spawnSync(py, ['-c', snippet, join(root, 'tools'), one], { encoding: 'utf8' }); assert.equal(made.status, 0, made.stderr);
  const iq = parseRecording([{ name: 'one.sigmf', bytes: new Uint8Array(readFileSync(one)) }]).bursts[0].iq; assert.deepEqual([...iq.subarray(0, 8)], [1 / 128, -2 / 128, -1, 127 / 128, -1 / 128, -127 / 128, 127 / 128, 1 / 128]);
  // a part left out, an unknown part, and no port
  const only = spawnSync(py, [join(root, 'tools/hw_collect.py'), '--selftest', '--only', 'firmware', '--out', join(tmp, 'c2'), '--log', join(tmp, 'l2')], { encoding: 'utf8' }); assert.equal(only.status, 0, only.stderr); assert.doesNotMatch(only.stdout, /captures at 8 MS/); assert.match(only.stdout, /^0 captures/m);
  assert.notEqual(spawnSync(py, [join(root, 'tools/hw_collect.py'), '--selftest', '--only', 'wifi'], { encoding: 'utf8' }).status, 0); assert.match(spawnSync(py, [join(root, 'tools/hw_collect.py')], { encoding: 'utf8' }).stderr, /which port\?/);
}
rmSync(tmp, { recursive: true, force: true });
console.log('collect: ok');
