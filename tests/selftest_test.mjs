// The hardware self-test's sequence and report, against fake radios:
// a healthy board, a simulator-like device with no commands, a board whose
// port disappears on reset, and a canceled run.
//   node tests/selftest_test.mjs
import assert from 'node:assert/strict';
import { runSelfTest, spectrumStats, SELFTEST_FORMAT } from '../web/js/ui/selftest.js';
import { WIFI5_CHANNELS } from '../web/js/decode/ieee80211g.js';
import { parseRecording, untar } from '../web/js/record/sigmf.js';
import { readFileSync } from 'node:fs';
import { lteStops } from '../web/js/ui/selftest.js';
import { VARIANTS, packetBits } from '../web/js/decode/ant.js';
import { syncWord } from '../web/js/decode/btclassic.js';
import { codedSymbols } from '../web/js/decode/blecoded.js';
import { whitenBits, crc24 } from '../web/js/decode/ble.js';
import { lteSignal } from './helpers/synth_lte.mjs';
import { noise, addGfsk, noiseFor } from './helpers/synth_rf.mjs';

// The decoder fixtures, by center frequency: the fake radio plays them back when tuned there, so the
// decoder check runs the real decoders on signals with known contents.
const onAir = new Map();
for (const f of ['ble_adv_15db', 'ieee802154_15db']) {
  const { bursts } = parseRecording([{ name: 'f.sigmf', bytes: new Uint8Array(readFileSync(new URL(`../fixtures/${f}.sigmf`, import.meta.url))) }]);
  for (const b of bursts) { const k = `${b.centerHz / 1e6}@${b.rate}`; if (!onAir.has(k)) onAir.set(k, []); onAir.get(k).push(b.iq); }
}

const settings = () => ({ frequency: 2442, rate: 16e6, bits: 8, fft: 512, gainMode: 'HARDWARE', gain: 40, bandwidth: 'auto', window: 'hann', iqCorrect: false });
function fakeRadio({ family = 'S3', commands = true, resetLosesPort = false, rates = [16e6, 20e6, 80e6] } = {}) {
  const r = {
    family, deviceName: family + 'SDR', protocol: 6, rxRates: rates, health: { timeouts: 0 }, failed: null, frequency: 2442, log: [], played: 0,
    async capture(o) {
      if (r.failed) throw r.failed;
      if (r._interrupted) { r._interrupted = false; throw Object.assign(new Error('interrupted'), { code: 'INTERRUPTED' }); }
      await new Promise(res => setTimeout(res, 5));
      if (r._interrupted) { r._interrupted = false; throw Object.assign(new Error('interrupted'), { code: 'INTERRUPTED' }); }
      if (o.frequency != null) r.frequency = o.frequency;
      r.log.push({ f: r.frequency, rate: o.rate, bits: o.bits });
      const n = 16380, pool = onAir.get(`${r.frequency}@${o.rate}`);
      const iq = pool ? pool[r.played++ % pool.length] : new Float32Array(n * 2); if (!pool) for (let i = 0; i < iq.length; i++) iq[i] = (Math.random() - 0.5) * 0.02;
      const spectrum = new Float32Array(o.fft).fill(-80); spectrum[100] = r.frequency === 5220 ? -40 : -70;
      return { iq, spectrum, fft: o.fft, rate: o.rate, bits: o.bits, frequency: r.frequency, gain: 40, bandwidth: null, peakHz: 0, peakDb: -40, captureUs: 1000, samples: n, retries: 0,
        timing: { setupMs: 0.1, waitMs: 2, readMs: 30, dspMs: 1 } };
    },
  };
  if (commands) {
    r.send = async cmd => ({ lines: [cmd === 'INFO' ? `${family}SDR 6 burst 16380` : 'OK ' + cmd] });
    r.interrupt = async () => { r._interrupted = true; await new Promise(res => setTimeout(res, 8)); r._interrupted = false; };
    r.reset = async () => { if (resetLosesPort) { r.failed = new Error('The device has been lost.'); throw r.failed; } return { identity: `${family}SDR 6 burst 16380` }; };
  }
  return r;
}
const quick = { secondsPerRate: 0.05, sweepCaptures: 2, decodeSeconds: 0.4, keepCaptures: 3, decoderScale: 0.03 };

// ---- spectrum statistics ----
{ const b = new Float32Array(100).fill(-90); b[7] = -50; b[8] = -75; const s = spectrumStats(b);
  assert.deepEqual(s, { floorDb: -90, peakDb: -50, overFloorDb: 40, busyPct: 2 }); }

// ---- a board whose firmware can wait for a signal (XW_GATE): both gate measurements are taken at every rate ----
{
  const radio = fakeRadio(), plain = radio.capture, asked = [];
  radio.hasGate = true;
  radio.capture = async o => {
    if (!o.gate) return plain(o);
    asked.push({ ...o.gate, rate: o.rate, gainMode: o.gainMode, bits: o.bits });
    await new Promise(res => setTimeout(res, 2));
    // a gate nothing can pass: 250 looks in half a second. the real one: a hit after 12 looks and 30 ms
    if (o.gate.level === 511) return { gate: { result: 'timeout', attempts: 250, waitedUs: 500000, hits: 0, peak: 37 }, iq: null, retries: 0 };
    if (o.gate.count === 4095) return { gate: { result: 'timeout', attempts: 40, waitedUs: 80000, hits: 5, peak: 37 }, iq: null, retries: 0 };      // a probe: quiet captures hold five flagged looks here
    return { ...(await plain(o)), gate: { result: 'hit', attempts: 12, waitedUs: 30000, hits: 90, peak: 210, listening: 0.4 } };
  };
  const said = [], { report } = await runSelfTest({ radio, settings, options: quick, progress: t => said.push(t), pageRate: async s => ({ captures: 90, seconds: s }) });
  assert.equal(report.format, 10); assert.deepEqual(report.steps.gate.map(r => r.rate), [16e6, 20e6, 80e6]);
  for (const r of report.steps.gate) {
    assert.equal(r.errors, 0); assert.deepEqual([r.idle.gates, r.idle.timeouts, r.idle.attempts, r.idle.msPerAttempt], [4, 4, 1000, 2]);
    assert.equal(r.idle.listening, 0.5, 'one capture is 1 ms long and a look takes 2 ms: the radio listens half the time');
    assert.ok(r.live.hits > 0 && r.live.attemptsPerHit === 12 && r.live.listening === 0.4 && r.live.hitsPerSecond > 0); assert.ok(r.plainListening > 0 && r.plainListening < 0.5);
  }
  assert.ok(asked.every(g => g.gainMode === 'HARDWARE' && g.bits === 8)); assert.ok(asked.some(g => g.test === 'FLAG' && g.count === 14 && g.timeoutMs === 500), 'the live gate asks for more than the quiet captures hold');
  assert.deepEqual(report.steps.gate[0].flag, { probes: [5, 5, 5, 5, 5, 5], quietest: 5, busiest: 5, count_used: 14 }); assert.ok(said.some(t => /signal flag on quiet captures: 5 to 5 flagged looks at 16 MS\/s/.test(t)));
  assert.ok(said.some(t => /the radio listens 50 % of the time at 16 MS\/s \(\d+ % when every capture is sent\)/.test(t)), said.join('\n')); assert.ok(said.some(t => /12 looks each/.test(t)));
  // a board that refuses the gate: said, and the rest of the test goes on
  radio.capture = async o => { if (o.gate) throw new Error('ERR xw_gate_args'); return plain(o); };
  const again = await runSelfTest({ radio, settings, options: quick, pageRate: async s => ({ captures: 90, seconds: s }) });
  assert.ok(again.report.steps.gate.every(r => r.errors === 3 && r.lastError === 'ERR xw_gate_args')); assert.ok(again.report.summary.some(t => /no measurement succeeded \(ERR xw_gate_args\)/.test(t))); assert.equal(again.report.steps.interrupt.ok, true, 'the rest of the test went on');
}

// ---- a healthy 2.4 GHz board: everything runs, the sweep completes without errors ----
{
  const radio = fakeRadio(), said = [];
  const { report, recording } = await runSelfTest({ radio, settings, options: { ...quick, label: 'XIAO ESP32-S3' }, progress: t => said.push(t),
    pageRate: async s => ({ captures: 90, seconds: s }) });
  assert.ok('link' in report.board, 'the report says how the board is reached (null for a source that has no port)');
  assert.equal(report.format, SELFTEST_FORMAT); assert.equal(report.scope, 'full'); assert.equal(report.kind, 'self-test'); assert.equal(report.board.supports5GHz, false);
  assert.equal(report.steps.gate, undefined, 'a board without XW_GATE is not asked to wait for a signal');
  assert.deepEqual(report.steps.identity.map(c => c.cmd), ['INFO', 'CAPS', 'VERSION?', 'LIMITS?', 'GAIN?']);
  assert.equal(report.steps.rates.length, 6, 'three rates at two depths');
  assert.ok(report.steps.rates.every(r => r.captures > 0 && r.perSecond > 0 && r.medianMs.read === 30 && r.medianMs.wait === 2));
  assert.deepEqual(report.steps.rates.map(r => r.bytesPerCapture).slice(0, 4), [32760, 32760, 32760, 40950]);
  assert.equal(report.steps.pageLoop.perSecond, 18);
  const sweep = report.steps.sweep.channels;
  assert.equal(sweep.length, 3 + WIFI5_CHANNELS.length); assert.ok(sweep.every(c => c.ok === 2 && c.errors === 0 && c.frames === 0));
  assert.equal(sweep.find(c => c.mhz === 5220).inMeasuredRange, false); assert.equal(sweep[0].inMeasuredRange, true);
  assert.equal(report.steps.sweep.busiest5, 44, 'the channel with the strongest signal'); assert.equal(report.steps.sweep.rate, 20e6); assert.equal(report.steps.sweep.decodable, true);
  assert.equal(report.steps.decode5.ch, 44); assert.equal(report.steps.decode5.frames, 0); assert.ok(report.steps.decode5.captures > 0);
  // recordings: one bundle, each entry a .sigmf archive that parses
  const inside = untar(recording.bytes);
  assert.deepEqual(inside.map(f => f.name), ['ya-esp32-sdr-selftest-5ghz-ch44-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-ble-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-wifi-b-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-802154-xiao-esp32-s3.sigmf',
    'ya-esp32-sdr-selftest-ble-coded-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-ant-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-bt-classic-xiao-esp32-s3.sigmf', 'ya-esp32-sdr-selftest-lte-xiao-esp32-s3.sigmf']);
  assert.deepEqual(report.recordings, inside.map(f => f.name)); assert.match(recording.name, /^ya-esp32-sdr-selftest-recordings-xiao-esp32-s3-.*\.tar$/);
  for (const f of inside) assert.ok(parseRecording([f]).bursts.length >= 1);
  // decoder check: the fixtures played back by the fake radio are decoded for real
  const dc = report.steps.decoders;
  assert.deepEqual(Object.keys(dc), ['ble-adv', 'wifi-dsss', 'ieee802154', 'ble-coded', 'ant', 'bt-classic', 'lte']);
  assert.equal(dc['ble-adv'].rate, 16e6); assert.equal(dc['ble-adv'].tunedOffsetMHz, 2); assert.deepEqual(dc['ble-adv'].channels.map(c => c.ch), [37, 38, 39]);
  assert.ok(dc['ble-adv'].good >= 3 && dc['ble-adv'].devices >= 1, `BLE packets decoded from the fixture: ${dc['ble-adv'].good}`);
  assert.ok(dc['ble-adv'].recording.withSignal >= 1);
  assert.equal(dc['ieee802154'].channels.length, 16); assert.ok(dc['ieee802154'].good >= 3, `802.15.4 frames decoded from the fixture: ${dc['ieee802154'].good}`);
  assert.equal(dc['wifi-dsss'].good, 0, 'noise only on the Wi-Fi channels'); assert.ok(dc['wifi-dsss'].captures > 0);
  assert.ok(!JSON.stringify(report).match(/([0-9A-F]{2}:){5}[0-9A-F]{2}/i), 'no device addresses in the report');
  assert.ok(report.summary.some(l => /^BLE advertising: \d+ packets? with a good checksum from \d+ address/.test(l)));
  assert.ok(report.summary.some(l => /^Wi‑Fi 802.11b: 0 packets .* still sends 1 or 2 Mbit\/s beacons/.test(l)));
  assert.equal(dc['ble-adv'].captureMs, 1.02); assert.ok(dc['ble-adv'].channels.every(c => c.cutOff === 0));
  assert.equal(report.steps.interrupt.ok, true); assert.equal(report.steps.interrupt.captureInFlight, 'INTERRUPTED'); assert.equal(report.steps.interrupt.captureAfter, true);
  assert.equal(report.steps.reset.ok, true); assert.equal(report.steps.reset.captureAfter, true);
  assert.ok(report.summary.some(l => /not known to receive at 5 GHz/.test(l))); assert.ok(report.summary.some(l => /^Reset: the board was back/.test(l)));
  assert.ok(said.length > 30); JSON.stringify(report);
}
// ---- a 5 GHz board listens on the channel the user named ----
{
  const { report } = await runSelfTest({ radio: fakeRadio({ family: 'C5' }), settings, options: { ...quick, apChannel: 149, apWidth: 80, reset: false } });
  assert.equal(report.board.supports5GHz, true); assert.equal(report.steps.decode5.ch, 149); assert.equal(report.steps.decode5.chosenBy, 'the channel you entered');
  assert.deepEqual(report.expected, { apChannel: 149, apWidthMHz: 80, decoderScale: 0.03 }); assert.deepEqual(report.steps.reset, { skipped: 'not selected' });
  assert.equal(report.steps.sweep.channels.find(c => c.ch === 165).inMeasuredRange, false, 'channel 165 is above the measured range and is flagged');
}
// ---- the simulator: no commands, nothing to interrupt or reset, still a report ----
{
  const { report } = await runSelfTest({ radio: fakeRadio({ commands: false }), session: { simulated: true }, settings, options: quick });
  assert.ok(report.steps.identity.every(c => c.skipped)); assert.ok(report.steps.interrupt.skipped && report.steps.reset.skipped); assert.equal(report.steps.rates.length, 6);
}
// ---- the port goes away on reset: recorded, not thrown ----
{
  const { report } = await runSelfTest({ radio: fakeRadio({ resetLosesPort: true }), settings, options: quick });
  assert.equal(report.steps.reset.ok, false); assert.equal(report.steps.reset.portStayed, false);
  assert.ok(report.summary.some(l => /the port went away/.test(l))); assert.ok(report.summary.some(l => /^The link was lost/.test(l)));
}
// ---- decoder check only: no timing, no sweep, no reset ----
{
  const radio = fakeRadio(); let resets = 0; const r0 = radio.reset; radio.reset = async () => { resets++; return r0(); };
  const { report, recording } = await runSelfTest({ radio, settings, options: { ...quick, only: 'decoders' } });
  assert.equal(report.scope, 'decoder check only'); assert.deepEqual(Object.keys(report.steps), ['identity', 'decoders']);
  assert.equal(resets, 0); assert.ok(report.steps.decoders['ble-adv'].good >= 1); assert.equal(untar(recording.bytes).length, 7);
  // nothing made up for the four newer decoders on this radio: each ran, found nothing and says what it needs
  const dc = report.steps.decoders;
  for (const id of ['ble-coded', 'ant', 'bt-classic', 'lte']) { assert.equal(dc[id].good, 0, id); assert.ok(dc[id].captures > 0, id); }
  assert.equal(dc['ble-coded'].rate, 16e6); assert.equal(dc['ble-coded'].tunedOffsetMHz, 2); assert.equal(dc['lte'].rate, 16e6);
  assert.ok(report.summary.some(l => /^BLE long range: 0 packets with a good checksum.*coded PHY/.test(l))); assert.ok(report.summary.some(l => /^Bluetooth Classic: 0 packets whose access code checks out/.test(l)));
  // LTE: the S3 is not known to receive below 1850 MHz, so the tunings under it are left out and counted
  assert.ok(dc['lte'].notReceived >= 3 && dc['lte'].channels.every(c => c.mhz >= 1850 && c.mhz <= 2750), JSON.stringify(dc['lte'].channels.map(c => c.mhz)));
}
// ---- the four newer decoders, each on a made-up signal, on a board with the C5's rates ----
{
  const C5 = [80e6, 40e6, 20e6, 10e6, 8e6, 4e6], put = (mhz, rate, iq) => { const k = `${mhz}@${rate}`; if (!onAir.has(k)) onAir.set(k, []); onAir.get(k).push(iq); };
  const quiet = (rate, seed) => noise(16380, noiseFor(30, rate), seed);
  const accessCode = lap => { const [lo, hi] = syncWord(lap), s = []; for (let k = 0; k < 32; k++) s.push((lo >>> k) & 1); for (let k = 0; k < 32; k++) s.push((hi >>> k) & 1); return [...(lo & 1 ? [1, 0, 1, 0] : [0, 1, 0, 1]), ...s]; };
  // ANT+ at 8 MS/s, tuned 2 MHz above 2457
  put(2459, 8e6, addGfsk(quiet(8e6, 1), 8e6, packetBits(VARIANTS[2], { device: 4660, type: 120, payload: [0, 0, 0, 0, 0, 0, 1, 61] }), { at: 3000, offsetHz: -2e6, dev: 160e3 }));
  // Bluetooth Classic at 20 MS/s, on center
  put(2437, 20e6, addGfsk(quiet(20e6, 2), 20e6, accessCode(0x5a11c3), { at: 2000, offsetHz: -2e6, dev: 160e3 }));
  // BLE long range at 4 MS/s, tuned 1 MHz above channel 37
  { const pdu = Uint8Array.from([0x07, 13, 12, 0x19, 0x50, 0x89, 0xf7, 0x4d, 0xba, 0xc6, 0x34, 0x52, 21, 40, 0x40]), c = crc24(pdu), bits = []; for (const b of pdu) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1); for (let k = 23; k >= 0; k--) bits.push((c >> k) & 1);
    put(2403, 4e6, addGfsk(quiet(4e6, 3), 4e6, codedSymbols(0x8e89bed6, whitenBits(bits, 37), 8), { at: 300, offsetHz: -1e6, dev: 250e3 })); }
  // an LTE cell 3.2 MHz above one of the check's tunings
  const stops = lteStops(20e6); assert.ok(stops.stops.some(s => s.mhz === 2345), JSON.stringify(stops)); assert.equal(stops.searchKHz, 9400);
  for (let k = 0; k < 3; k++) { const iq = lteSignal({ rate: 20e6, nid1: 100, nid2: 1, startUs: 100, offsetHz: 3.2e6 + 6e3, seed: 40 + k }), nz = noise(16380, 0.01, 50 + k); for (let j = 0; j < iq.length; j++) iq[j] += nz[j]; put(2345, 20e6, iq); }
  const radio = fakeRadio({ family: 'C5', rates: C5 });
  const { report } = await runSelfTest({ radio, settings, options: { ...quick, only: 'decoders' } }), dc = report.steps.decoders;
  assert.equal(dc['ble-coded'].rate, 4e6, 'long range at 4 MS/s where the board has it'); assert.equal(dc['ble-coded'].tunedOffsetMHz, 1); assert.equal(dc['ble-coded'].captureMs, 4.09);
  assert.ok(dc['ble-coded'].good >= 1, JSON.stringify(dc['ble-coded'])); assert.deepEqual(Object.keys(dc['ble-coded'].types), ['ADV_EXT_IND']);
  assert.equal(dc['ble-adv'].rate, 8e6, 'ordinary advertising stays at 8 MS/s'); assert.equal(dc['ble-adv'].tunedOffsetMHz, 2);
  assert.equal(dc['ant'].rate, 8e6); assert.ok(dc['ant'].good >= 1, JSON.stringify(dc['ant'])); assert.equal(dc['ant'].devices, 1);
  assert.equal(dc['bt-classic'].rate, 20e6); assert.ok(dc['bt-classic'].good >= 1, JSON.stringify(dc['bt-classic']));
  assert.equal(dc['lte'].rate, 20e6); assert.ok(dc['lte'].good >= 1, JSON.stringify(dc['lte'])); assert.ok(dc['lte'].channels.every(c => c.mhz >= 2200 && c.mhz <= 2650)); assert.ok(dc['lte'].notReceived > 0);
  assert.ok(report.summary.some(l => /^LTE cell search: \d+ sightings? with both sync signals found/.test(l)), report.summary.join('\n'));
  assert.ok(!/ant-4660|bt-5A11C3|cell-\d|C6:BA/i.test(JSON.stringify(report)), 'no addresses or identities in the report');
}
// ---- cancel: stops between steps and says so ----
{
  let n = 0;
  const { report } = await runSelfTest({ radio: fakeRadio(), settings, options: quick, cancelled: () => ++n > 4 });
  assert.equal(report.cancelled, true); assert.ok(!report.steps.reset); assert.ok(report.steps.rates.length < 6);
}
console.log('self-test ok: full sequence with decoder check on real fixtures, decoder check only, named AP channel, simulator, port lost on reset, cancel');
