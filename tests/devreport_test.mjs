// SPDX-License-Identifier: GPL-3.0-only
// The device report: deviation and power ramp from a made-up packet, the sending interval from a few caught packets, and the report itself.
//   node tests/devreport_test.mjs
import assert from 'node:assert/strict';
import { shape, intervalOf, driftPerMinute, buildDeviceReport, reportRows, reportHtml, nominalFor } from '../web/js/ui/devreport.js';
import { rng } from './helpers/synth_track.mjs';

// ---- a GFSK packet at 4 MS/s: deviation, carrier offset, ramps of a set length, noise ----
function gfsk({ bits = 240, devKHz = 250, cfoKHz = 30, rampUs = 2, snrDb = 30, lead = 200, tail = 200, seed = 1 } = {}) {
  const r = rng(seed), rate = 4e6, sps = 4, n = lead + bits * sps + tail, nrz = new Float32Array(n), I = new Float32Array(n), Q = new Float32Array(n);
  for (let b = 0; b < bits; b++) { const v = r.u() < 0.5 ? -1 : 1; for (let k = 0; k < sps; k++) nrz[lead + b * sps + k] = v; }
  // Gaussian shaping, BT 0.5: a kernel about a symbol wide
  const ker = [], sig = 0.375 * sps; for (let k = -2 * sps; k <= 2 * sps; k++) ker.push(Math.exp(-k * k / (2 * sig * sig))); const ks = ker.reduce((a, b) => a + b, 0);
  let ph = 0; const noise = 10 ** (-snrDb / 20) / Math.SQRT2, ramp = Math.max(1, rampUs * 4), start = lead, end = lead + bits * sps;
  for (let k = 0; k < n; k++) {
    let f = 0; for (let j = 0; j < ker.length; j++) { const x = k + j - 2 * sps; if (x >= 0 && x < n) f += nrz[x] * ker[j]; } f = f / ks * devKHz * 1000 + cfoKHz * 1000;
    ph += 2 * Math.PI * f / rate;
    const a = k < start ? 0 : k < start + ramp ? Math.sin(Math.PI / 2 * (k - start) / ramp) ** 2 : k < end - ramp ? 1 : k < end ? Math.sin(Math.PI / 2 * (end - k) / ramp) ** 2 : 0;     // power rises as sin^4... amplitude as sin^2
    I[k] = a * Math.cos(ph) + noise * r.g(); Q[k] = a * Math.sin(ph) + noise * r.g();
  }
  const keptIndex = []; for (let k = start + 2; k < end - 2; k++) keptIndex.push(k);
  return { channelI: I, channelQ: Q, keptIndex, rate, gated: true };
}
for (const [dev, snr] of [[250, 30], [250, 20], [200, 30], [300, 25]]) { const s = shape(gfsk({ devKHz: dev, snrDb: snr, seed: dev + snr })); assert.ok(Math.abs(s.devKHz - dev) < dev * 0.12, `deviation ${dev} kHz at ${snr} dB: read ${s.devKHz}`); }
assert.ok(shape(gfsk({ devKHz: 200, seed: 3 })).devKHz < shape(gfsk({ devKHz: 300, seed: 3 })).devKHz - 60, 'a wider deviation reads wider');
// a carrier offset does not change the deviation
assert.ok(Math.abs(shape(gfsk({ cfoKHz: 0, seed: 5 })).devKHz - shape(gfsk({ cfoKHz: 120, seed: 5 })).devKHz) < 8);
// ramps: a slow one reads slower than a fast one, in the right region
const fast = shape(gfsk({ rampUs: 1, seed: 8 })), slow = shape(gfsk({ rampUs: 8, seed: 8 }));
assert.ok(fast.riseUs != null && fast.riseUs <= 1.6, `1 µs ramp: ${fast.riseUs}`); assert.ok(slow.riseUs > 2.5 && slow.riseUs < 8, `8 µs ramp (10 to 90 % of power is about half of it): ${slow.riseUs}`); assert.ok(Math.abs(slow.fallUs - slow.riseUs) < 1.5, `${slow.fallUs} against ${slow.riseUs}`);
// a packet already on when the capture began has no rise; one cut by its end has no fall
{ const s = gfsk({ lead: 4, seed: 9 }); assert.equal(shape(s).riseUs, null); assert.ok(shape(s).fallUs != null); const e = gfsk({ tail: 4, seed: 9 }); assert.equal(shape(e).fallUs, null); assert.ok(shape(e).riseUs != null); }
// nothing to measure: not gated to the packet, too short, or not a frequency-shift signal
assert.deepEqual(shape(null), { devKHz: null, riseUs: null, fallUs: null }); assert.deepEqual(shape({ ...gfsk(), gated: false }), { devKHz: null, riseUs: null, fallUs: null });
assert.equal(shape(gfsk(), { fsk: false }).devKHz, null); assert.ok(shape(gfsk(), { fsk: false }).riseUs != null);

// ---- the recorded fixture: 250 kHz deviation, 15 dB in the channel, through the page's own decoder and channel filter ----
{ const { readFileSync } = await import('node:fs'), { decodeFrame } = await import('../web/js/decode/pipeline.js'), { packetSamples } = await import('../web/js/ui/constellation.js');
  const tar = readFileSync(new URL('../fixtures/ble_adv_15db.sigmf', import.meta.url)), size = parseInt(tar.subarray(124, 135).toString(), 8), meta = JSON.parse(tar.subarray(512, 512 + size).toString()), data = 512 + Math.ceil(size / 512) * 512 + 512, N = 16380, devs = [], rises = [];
  for (let b = 0; b < 30; b++) { const c = meta.captures[b], iq = Float32Array.from(new Int8Array(tar.buffer, tar.byteOffset + data + c['core:sample_start'] * 2, N * 2), v => v / 128);
    for (const p of decodeFrame({ iq: iq.slice(), rateHz: 16e6, centerHz: c['core:frequency'], t: 0 }, 'ble-adv').packets) { p.decoder = 'ble-adv'; const sh = shape(packetSamples({ iq, rate: 16e6, center: c['core:frequency'] / 1e6 }, p)); if (sh.devKHz != null) devs.push(sh.devKHz); if (sh.riseUs != null) rises.push(sh.riseUs); } }
  assert.ok(devs.length >= 25, `measured on ${devs.length} of 30`); devs.sort((a, b) => a - b); const mid = devs[devs.length >> 1];
  assert.ok(mid > 250 && mid < 285, `250 kHz at 15 dB reads a little high, from the noise: ${mid}`); assert.ok(devs.at(-1) - devs[0] < 30, 'and steadily so');
  rises.sort((a, b) => a - b); assert.ok(rises[rises.length >> 1] <= 2, `an abrupt start reads as the filter's own rise: ${rises[rises.length >> 1]} µs`); }

// ---- the sending interval from the few packets a burst receiver catches ----
function caught(intervalMs, { n = 4000, share = 0.05, delayMs = 10, seed = 1, lateMs = 0 } = {}) { const r = rng(seed), out = []; let t = 100; for (let i = 0; i < n; i++) { t += (intervalMs + r.u() * delayMs + (lateMs ? r.g() * lateMs : 0)) / 1000; if (r.u() < share) out.push(t); } return out; }
for (const [T, share] of [[100, 0.05], [100, 0.3], [30, 0.5], [1000, 0.2], [152.5, 0.08]]) { const iv = intervalOf(caught(T, { share, seed: T }));
  assert.ok(Math.abs(iv.intervalMs - (T + 5)) < Math.max(1.5, T * 0.012), `interval ${T} ms caught ${share * 100} %: read ${iv.intervalMs}`); assert.ok(iv.jitterMs > 1.5 && iv.jitterMs < 5, `jitter of a device on time: ${iv.jitterMs}`); }
// a fast advertiser caught rarely: dozens of intervals pass between catches and their random parts add up, so no interval can be told, and none is made up
assert.equal(intervalOf(caught(20, { share: 0.04, seed: 20 })).intervalMs, null);
// a device whose own timing wanders shows more jitter
assert.ok(intervalOf(caught(100, { share: 0.5, lateMs: 8, seed: 4 })).jitterMs > 6);
// no random delay (802.15.4 beacons, a signal source): the set interval itself, almost no jitter
{ const iv = intervalOf(caught(50, { share: 0.1, delayMs: 0, seed: 6 })); assert.ok(Math.abs(iv.intervalMs - 50) < 0.3 && iv.jitterMs < 0.5, JSON.stringify(iv)); }
// too little, or no pattern at all
assert.equal(intervalOf([1, 1.1, 1.2]).intervalMs, null); { const r = rng(2), rand = []; let t = 0; for (let i = 0; i < 80; i++) { t += 0.02 + r.u() * 3; rand.push(t); } assert.equal(intervalOf(rand).intervalMs, null, 'random gaps have no interval'); }
// packets of one advertising event on three channels (under 15 ms apart) are not gaps
{ const t = caught(100, { share: 0.3, seed: 11 }), tripled = t.flatMap(x => [x, x + 0.0004, x + 0.0008]); assert.ok(Math.abs(intervalOf(tripled).intervalMs - 105) < 1.5); }

// ---- drift ----
{ const r = rng(3), pts = []; for (let i = 0; i < 200; i++) pts.push({ t: i * 1.5, v: 20 + 0.02 * i * 1.5 + r.g() * 1.5 + (i === 50 ? 80 : 0) }); const d = driftPerMinute(pts); assert.ok(Math.abs(d - 1.2) < 0.4, `1.2 kHz a minute: ${d}`); assert.equal(driftPerMinute(pts.slice(0, 5)), null); assert.ok(Math.abs(driftPerMinute(pts.map(p => ({ t: p.t, v: 7 })))) < 1e-9); }

// ---- the report ----
const r = rng(21), times = caught(100, { share: 0.12, seed: 21, n: 2500 }), points = times.map((t, i) => ({ t, level: -52 + r.g(), offsetKHz: i % 5 ? 31 + r.g() * 2 + t / 60 * 0.5 : null, errDb: i % 5 ? -19 + r.g() : null, devKHz: i % 5 ? 252 + r.g() * 6 : null, riseUs: 1.5 + r.u(), fallUs: 1.4 + r.u(),
  packet: { t, tc: t, channel: 37, mhz: 2402, type: 'ADV_IND', raw: i % 40 ? 'aa01' : 'aa02', board: 'A', rssiDbfs: -52, heard: i % 3 ? [{ board: 'A', rssiDbfs: -52 }] : [{ board: 'A', rssiDbfs: -52 }, { board: 'B', rssiDbfs: -60 }], fields: { name: 'Kitchen sensor', company: 'Ruuvi', payload: { kind: 'ruuvi', text: 'x' } } } }));
const base = { points, device: { keys: ['C6:BA:4D:F7:89:50', 'D2:8E:3A:DE:63:9A'], name: 'Kitchen sensor', type: 'ADV_IND' }, decoder: 'ble-adv', receiver: { id: 'A', device: 'ESP32-S3', label: 'window', gainMode: 'MANUAL', gain: 30, rateHz: 4e6, tunedMHz: 2404, firmware: 'protocol 6' }, build: 'f575d28' };
let rep = buildDeviceReport(base);
assert.equal(rep.kind, 'ya-esp32-sdr-device-report'); assert.equal(rep.addresses, 'stand-ins'); assert.equal(rep.device.address, 'device-1'); assert.equal(rep.device.name, '(name, 14 characters)'); assert.equal(rep.device.earlierAddresses.length, 1);
let whole = JSON.stringify(rep) + reportHtml(rep); assert.ok(!/([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}/.test(whole), 'no address with stand-ins'); assert.ok(!whole.includes('Kitchen'), 'nor the name');
assert.equal(rep.observed.packets, points.length); assert.equal(rep.observed.payloadChanges, true); assert.equal(rep.device.payloadKind, 'ruuvi'); assert.equal(rep.device.signal, 'Bluetooth LE advertising (1M)'); assert.deepEqual(rep.device.types, { ADV_IND: points.length });
assert.ok(Math.abs(rep.frequency.offsetKHz.mid - 32) < 2.5); assert.ok(Math.abs(rep.frequency.offsetPpm - 13.3) < 1.2, String(rep.frequency.offsetPpm)); assert.ok(Math.abs(rep.frequency.driftKHzPerMinute - 0.5) < 0.35, `drift ${rep.frequency.driftKHzPerMinute}`); assert.equal(rep.frequency.carrierMHz, 2402);
assert.ok(Math.abs(rep.modulation.deviationKHz.mid - 252) < 3); assert.equal(rep.modulation.nominalDeviationKHz, 250); assert.ok(Math.abs(rep.modulation.errorPercent - 11.2) < 1.5); assert.ok(rep.modulation.errorDb.n < points.length);
assert.ok(Math.abs(rep.timing.intervalMs - 105) < 1.5, String(rep.timing.intervalMs)); assert.equal(rep.timing.fromChannel, 37); assert.deepEqual(rep.power.byBoard.map(b => [b.board, b.mid]), [['A', -52], ['B', -60]]);
assert.ok(rep.notes.some(n => /random 0 to 10 ms/.test(n))); assert.ok(!rep.notes.some(n => /automatic gain/.test(n)));
// real addresses when asked for, and said so on the page
rep = buildDeviceReport({ ...base, real: true }); assert.equal(rep.addresses, 'real'); assert.equal(rep.device.address, 'D2:8E:3A:DE:63:9A'); assert.deepEqual(rep.device.earlierAddresses, ['C6:BA:4D:F7:89:50']); assert.equal(rep.device.name, 'Kitchen sensor');
const html = reportHtml(rep); assert.match(html, /^<!doctype html>/); assert.match(html, /addresses: real/); assert.match(html, /D2:8E:3A:DE:63:9A · Kitchen sensor · 1 earlier address/); assert.match(html, /Sending interval<\/th><td>10[45]\.\d+ ms · jitter \d\.\d+ ms/); assert.ok(!/<script/i.test(html), 'a page with no script in it');
// a name with markup in it is shown as text
assert.ok(!reportHtml(buildDeviceReport({ ...base, real: true, device: { ...base.device, name: '<img src=x onerror=1>' } })).includes('<img'));
const rows = Object.fromEntries(reportRows(rep)); for (const k of ['Device', 'Signal', 'Observed', 'Carrier offset', 'Drift', 'Deviation', 'Modulation error', 'Level', 'Power ramp', 'Sending interval', 'Channels', 'Receiver']) assert.ok(rows[k], k);
assert.match(rows.Level, /A -52, B -60/); assert.match(rows.Receiver, /A ESP32-S3 “window” · 2404 MHz · 4 MS\/s · gain index 30 · protocol 6/);
// few packets, automatic gain, an odd deviation: each says so
rep = buildDeviceReport({ ...base, points: points.slice(0, 12).map(p => ({ ...p, devKHz: 340 })), receiver: { ...base.receiver, gainMode: 'HARDWARE' } });
assert.ok(rep.notes.some(n => /^Only 12 packets/.test(n))); assert.ok(rep.notes.some(n => /automatic gain/.test(n))); assert.ok(rep.notes.some(n => /outside 185 to 315 kHz/.test(n))); assert.equal(buildDeviceReport({ ...base, points: points.slice(0, 5) }).timing.intervalMs, null);
// nothing at all still makes a report, and other signals have no deviation
rep = buildDeviceReport({ points: [], decoder: 'ieee802154' }); assert.equal(rep.observed.packets, 0); assert.match(Object.fromEntries(reportRows(rep)).Deviation, /not a frequency-shift signal/); assert.equal(nominalFor('nope').name, 'nope'); assert.ok(reportHtml(rep).length > 500);
console.log('devreport: ok');
