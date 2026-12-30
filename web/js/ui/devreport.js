// SPDX-License-Identifier: GPL-3.0-only
/**
 * The device report: one page on the transmitter of a followed device.
 *
 *   shape(samples)            two more figures from a packet's samples: frequency deviation, and how fast the power rises and falls
 *   intervalOf(times)         the sending interval behind the packets that were caught, and its jitter
 *   buildDeviceReport(...)    everything known about the followed device, as plain data
 *   reportHtml(report)        the same as a page of its own, to print or keep
 *
 * What it is. An indication, from a receiver that is not a calibrated
 * instrument: every frequency figure contains the receiver's own crystal
 * error, every quality figure the receiver's own noise, and levels are the
 * board's dBFS at its gain. It is good for comparing devices on one
 * receiver, one device over time, or before and after a change. It is not
 * a compliance test.
 *
 * Addresses. A report names its device by a stand-in unless real addresses
 * are asked for; the first field says which, as the event log does.
 */
export const REPORT_FORMAT = 1;
const median = v => { const s = v.filter(Number.isFinite).sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const pct = (v, p) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const spread = v => { const m = median(v); return m == null ? null : 1.4826 * median(v.map(x => Math.abs(x - m))); };
const stat = (v, digits = 1) => { const f = v.filter(Number.isFinite); if (!f.length) return { n: 0, mid: null, spread: null, min: null, max: null }; const r = x => +x.toFixed(digits); return { n: f.length, mid: r(median(f)), spread: r(spread(f)), min: r(Math.min(...f)), max: r(Math.max(...f)) }; };

/**
 * From a packet's samples (what constellation.js packetSamples returns: the channel's I and Q, which samples are the
 * packet, the rate): { devKHz, riseUs, fallUs }, each null when it cannot be measured.
 *   devKHz   frequency deviation: how far the frequency swings either side of its mean, taken over one symbol at a time
 *            (the 90th percentile, which is where runs of equal bits sit). For frequency-shift signals only.
 *   riseUs   time for the power to go from 10 % to 90 % of the packet's level at its start; null when the packet was
 *            already on when the capture began. fallUs the same at its end.
 */
export function shape(s, { fsk = true, symbolRate = 1e6 } = {}) {
  const none = { devKHz: null, riseUs: null, fallUs: null };
  if (!s || !s.gated || !s.keptIndex || s.keptIndex.length < 64) return none;
  const { channelI: I, channelQ: Q, keptIndex: all, rate } = s, n = I.length, sps = Math.max(1, Math.round(rate / symbolRate));
  // The kept samples are every stretch that stood out of the noise, which can be more than the packet (a second
  // packet, a burst of noise). The packet is the longest unbroken stretch; breaks of under two symbols are bridged.
  let a0 = 0, best = [0, 0]; for (let j = 1; j <= all.length; j++) if (j === all.length || all[j] - all[j - 1] > 2 * sps) { if (j - a0 > best[1] - best[0]) best = [a0, j]; a0 = j; }
  const idx = all.slice(best[0], best[1]); if (idx.length < 64) return none;
  const first = idx[0], last = idx[idx.length - 1];
  let devKHz = null;
  if (fsk) {
    // frequency averaged over one symbol: the phase turned across `sps` samples, which costs far less noise than sample to sample
    const f = []; for (let k = first + sps; k <= last; k++) { const a = k - sps; f.push(Math.atan2(Q[k] * I[a] - I[k] * Q[a], I[k] * I[a] + Q[k] * Q[a]) / sps * rate / (2 * Math.PI)); }
    if (f.length >= 48) { const mean = f.reduce((x, y) => x + y, 0) / f.length; devKHz = +(pct(f.map(x => Math.abs(x - mean)), 0.9) / 1000).toFixed(1); }
  }
  // the power, smoothed over a quarter symbol, against the packet's own level
  const w = Math.max(1, sps >> 2), env = k => { let p = 0, m = 0; for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) { p += I[j] * I[j] + Q[j] * Q[j]; m++; } return p / m; };
  const body = []; for (let j = Math.floor(idx.length * 0.2); j < idx.length * 0.8; j += 3) body.push(I[idx[j]] ** 2 + Q[idx[j]] ** 2); const level = median(body);
  // From a point inside the packet, walk outwards (dir -1 towards its start, +1 towards its end) to where the power is
  // under a tenth of the packet's level, then back in to where it is over nine tenths: the time between the two.
  const edge = (from, dir) => {
    let k = from, steps = 0; const max = 12 * sps;
    while (env(k) > 0.1 * level) { k += dir; if (++steps > max || k < 0 || k >= n) return null; }     // never got down: cut off by the capture's edge, or something else was on
    const t10 = k; steps = 0;
    while (env(k) < 0.9 * level) { k -= dir; if (++steps > max) return null; }
    return +(Math.abs(k - t10) / rate * 1e6).toFixed(2);
  };
  const inside = 4 * sps;
  return { devKHz, riseUs: first < 2 * sps ? null : edge(Math.min(last, first + inside), -1), fallUs: last > n - 1 - 2 * sps ? null : edge(Math.max(first, last - inside), 1) };
}

/**
 * The interval a device sends at, from the times of the packets that were caught on one channel (seconds, rising).
 * A burst receiver catches a few percent, so most gaps are several intervals long: the interval is the step the gaps
 * are multiples of. Returns { intervalMs, jitterMs, gaps, usedGaps } or nulls when there is too little to tell.
 * BLE adds a random 0 to 10 ms to every advertising interval, so intervalMs comes out about 5 ms over the set value
 * and jitterMs near 3 ms for a device that is exactly on time.
 */
export function intervalOf(times, { minGapMs = 15, maxSteps = 40 } = {}) {
  const gaps = []; for (let i = 1; i < times.length; i++) { const g = (times[i] - times[i - 1]) * 1000; if (g >= minGapMs) gaps.push(g); }
  const none = { intervalMs: null, jitterMs: null, gaps: gaps.length, usedGaps: 0 };
  if (gaps.length < 6) return none;
  // candidates: the shortest gaps, and those divided by small whole numbers (the true interval may never have been caught as a single gap)
  const short = pct(gaps, 0.05), cands = []; for (let d = 1; d <= 8; d++) cands.push(short / d);
  let best = null;
  for (let T0 of cands) {
    if (T0 < minGapMs) continue;
    let T = T0; for (let pass = 0; pass < 4; pass++) { const est = []; for (const g of gaps) { const k = Math.round(g / T); if (k >= 1 && k <= maxSteps) est.push(g / k); } if (est.length < 4) break; T = median(est); }
    const res = [], used = []; for (const g of gaps) { const k = Math.round(g / T); if (k >= 1 && k <= maxSteps) { res.push((g - k * T) / Math.sqrt(k)); used.push(k); } }
    if (res.length < gaps.length * 0.6) continue;
    // the gaps must really sit near multiples of T: by chance half of them would be within a quarter of T; ask for four in five.
    // (When many intervals pass between catches, their random parts add up past half an interval and no T can be told. Then none is given.)
    let near = 0; for (const g of gaps) { const k = Math.round(g / T); if (k >= 1 && k <= maxSteps && Math.abs(g - k * T) < 0.25 * T) near++; } if (near < gaps.length * 0.8) continue;
    const jitter = spread(res), score = jitter / T;                      // how well the gaps sit on multiples of T
    // a shorter T always fits at least as well; prefer the longest T that fits nearly as well as the best
    if (!best || score < best.score * 0.6 || (score < best.score * 1.6 && T > best.T)) best = { T, jitter, score, used: res.length };
  }
  if (!best || best.score > 0.2) return none;
  return { intervalMs: +best.T.toFixed(2), jitterMs: +best.jitter.toFixed(2), gaps: gaps.length, usedGaps: best.used };
}

/** Change per minute of a figure over time, by the middle of the pairwise slopes (one wild point does not move it). points: [{ t (s), v }]. */
export function driftPerMinute(points) {
  const p = points.filter(x => Number.isFinite(x.v) && Number.isFinite(x.t)); if (p.length < 8 || p[p.length - 1].t - p[0].t < 20) return null;
  const step = Math.max(1, Math.floor(p.length / 60)), s = []; for (let i = 0; i < p.length; i += step) for (let j = i + step * 3; j < p.length; j += step * 3) if (p[j].t - p[i].t > 5) s.push((p[j].v - p[i].v) / (p[j].t - p[i].t));
  const m = median(s); return m == null ? null : +(m * 60).toFixed(2);
}

const NOMINAL = { 'ant': { name: 'ANT+', devKHz: 160, devRange: [110, 210], symbolRate: 1e6, fsk: true }, 'bt-classic': { name: 'Bluetooth Classic (access code only)', devKHz: 160, devRange: [140, 175], symbolRate: 1e6, fsk: true }, 'lte': { name: 'LTE downlink (sync signals)', symbolRate: 0.93e6, fsk: false }, 'nrf24': { name: 'nRF24 Enhanced ShockBurst', devKHz: 160, devRange: [110, 210], symbolRate: 1e6, fsk: true }, 'ble-adv': { name: 'Bluetooth LE advertising (1M)', devKHz: 250, devRange: [185, 315], symbolRate: 1e6, fsk: true }, 'ieee802154': { name: 'IEEE 802.15.4 (Zigbee, Thread)', symbolRate: 2e6, fsk: false }, 'wifi-dsss': { name: 'Wi-Fi 802.11b', symbolRate: 11e6, fsk: false }, 'wifi-ofdm': { name: 'Wi-Fi OFDM', symbolRate: 20e6, fsk: false } };
export const nominalFor = decoder => NOMINAL[decoder] || { name: decoder || 'unknown', symbolRate: 1e6, fsk: false };

/**
 * @param o.points    the Track's points for the device: [{ t, level, offsetKHz, errDb, devKHz, riseUs, fallUs, packet }]
 * @param o.device    { keys: [addresses], name, type } as the follow knows it
 * @param o.decoder   which decoder read the packets
 * @param o.real      true to name the device by its address; otherwise a stand-in
 * @param o.receiver  { id, device, label, gainMode, gain, rateHz, tunedMHz, firmware } of the board whose captures were measured
 */
export function buildDeviceReport({ points, device = {}, decoder, real = false, receiver = null, build = null }) {
  const nom = nominalFor(decoder), pk = points.map(p => p.packet).filter(Boolean), tOf = p => (Number.isFinite(p.packet?.tc) ? p.packet.tc : p.t);
  const span = points.length ? tOf(points[points.length - 1]) - tOf(points[0]) : 0;
  const byCh = new Map(); for (const p of points) { const ch = p.packet?.channel ?? '—'; if (!byCh.has(ch)) byCh.set(ch, []); byCh.get(ch).push(tOf(p)); }
  const channels = [...byCh].map(([ch, t]) => ({ channel: ch, mhz: points.find(p => (p.packet?.channel ?? '—') === ch)?.packet?.mhz ?? null, packets: t.length, ...intervalOf(t) })).sort((a, b) => b.packets - a.packets);
  const main = channels.find(c => c.intervalMs != null) || null, carrier = main?.mhz ?? channels[0]?.mhz ?? receiver?.tunedMHz ?? null;
  const offs = stat(points.map(p => p.offsetKHz)), drift = driftPerMinute(points.map(p => ({ t: tOf(p), v: p.offsetKHz })));
  const boards = new Map(); for (const p of pk) for (const h of p.heard?.length ? p.heard : [{ board: p.board ?? null, rssiDbfs: p.rssiDbfs }]) { const k = h.board ?? '—'; if (!boards.has(k)) boards.set(k, []); if (h.rssiDbfs != null) boards.get(k).push(h.rssiDbfs); }
  const payloads = new Set(pk.map(p => p.raw).filter(Boolean)).size, types = {}; for (const p of pk) types[p.type || '—'] = (types[p.type || '—'] || 0) + 1;
  const dev = stat(points.map(p => p.devKHz)), notes = [];
  if (points.length < 30) notes.push(`Only ${points.length} packets: the figures will move as more are caught.`);
  if (offs.n && offs.n < points.length * 0.5) notes.push(`Frequency and quality could be measured on ${offs.n} of ${points.length} packets; the rest were too weak or filled the whole capture.`);
  if (receiver?.gainMode && receiver.gainMode !== 'MANUAL') notes.push('The receiver was on automatic gain: levels are comparable only roughly. Set a fixed gain for level figures.');
  if (nom.devKHz && dev.mid != null && (dev.mid < nom.devRange[0] || dev.mid > nom.devRange[1])) notes.push(`The deviation is outside ${nom.devRange[0]} to ${nom.devRange[1]} kHz. Check on a second receiver before concluding anything: a weak signal reads high.`);
  if (main && decoder === 'ble-adv') notes.push('Bluetooth adds a random 0 to 10 ms to every advertising interval, so the interval reads about 5 ms over what the device is set to, with about 3 ms of jitter, when nothing is wrong.');
  return {
    kind: 'ya-esp32-sdr-device-report', format: REPORT_FORMAT, addresses: real ? 'real' : 'stand-ins', made: new Date().toISOString(), build,
    note: 'An indication from an uncalibrated receiver, not a compliance test. Frequency figures include the receiver\'s own crystal error; quality figures include its noise; levels are its dBFS at its gain.',
    device: { address: real ? device.keys?.at(-1) ?? null : 'device-1', earlierAddresses: real ? (device.keys || []).slice(0, -1) : (device.keys || []).slice(0, -1).map((_, i) => `device-1 (earlier address ${i + 1})`), name: real ? device.name ?? null : device.name ? `(name, ${device.name.length} characters)` : null, type: device.type || null, types,
      signal: nom.name, payloadKind: pk.find(p => p.fields?.payload)?.fields.payload.kind ?? null, company: pk.find(p => p.fields?.company)?.fields.company ?? null },
    receiver, observed: { packets: points.length, seconds: +span.toFixed(1), from: points.length ? new Date(points[0].t * 1000).toISOString() : null, distinctPayloads: payloads, payloadChanges: payloads > 1 },
    frequency: { offsetKHz: offs, offsetPpm: offs.mid != null && carrier ? +(offs.mid / carrier * 1000).toFixed(1) : null, driftKHzPerMinute: drift, carrierMHz: carrier },
    modulation: { deviationKHz: dev, nominalDeviationKHz: nom.devKHz ?? null, errorDb: stat(points.map(p => p.errDb)), errorPercent: (() => { const m = median(points.map(p => p.errDb)); return m == null ? null : +(100 * 10 ** (m / 20)).toFixed(1); })() },
    power: { levelDbfs: stat(points.map(p => p.level)), riseUs: stat(points.map(p => p.riseUs), 2), fallUs: stat(points.map(p => p.fallUs), 2), byBoard: [...boards].map(([id, v]) => ({ board: id, ...stat(v) })).sort((a, b) => String(a.board).localeCompare(String(b.board))) },
    timing: { intervalMs: main?.intervalMs ?? null, jitterMs: main?.jitterMs ?? null, fromChannel: main?.channel ?? null, gapsUsed: main?.usedGaps ?? 0 },
    channels, notes,
  };
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ms = (s, unit, d = 1) => (s?.mid == null ? '—' : `${s.mid.toFixed(d)} ${unit} <span class="pm">±${s.spread.toFixed(d)}, ${s.min.toFixed(d)} to ${s.max.toFixed(d)}, ${s.n} packets</span>`);
/** The lines of the report as [label, value] pairs: what the page shows, and what the printed page is made of. */
export function reportRows(r) {
  const f = r.frequency, m = r.modulation, p = r.power, t = r.timing;
  return [
    ['Device', `${esc(r.device.address ?? '—')}${r.device.name ? ` · ${esc(r.device.name)}` : ''}${r.device.earlierAddresses.length ? ` · ${r.device.earlierAddresses.length} earlier address${r.device.earlierAddresses.length === 1 ? '' : 'es'}` : ''}`],
    ['Signal', `${esc(r.device.signal)} · ${Object.entries(r.device.types).map(([k, v]) => `${esc(k)} ×${v}`).join(', ')}${r.device.payloadKind ? ` · carries ${esc(r.device.payloadKind)}` : ''}${r.device.company ? ` · ${esc(r.device.company)}` : ''}`],
    ['Observed', `${r.observed.packets} packets over ${r.observed.seconds} s · ${r.observed.payloadChanges ? `${r.observed.distinctPayloads} different payloads` : 'the same payload every time'}`],
    ['Carrier offset', f.offsetKHz.mid == null ? '—' : `${ms(f.offsetKHz, 'kHz')}${f.offsetPpm != null ? ` · ${f.offsetPpm} ppm at ${f.carrierMHz} MHz` : ''}`],
    ['Drift', f.driftKHzPerMinute == null ? 'not enough packets over time' : `${f.driftKHzPerMinute >= 0 ? '+' : ''}${f.driftKHzPerMinute} kHz per minute`],
    ['Deviation', m.deviationKHz.mid == null ? (m.nominalDeviationKHz ? '—' : 'not a frequency-shift signal') : `${ms(m.deviationKHz, 'kHz')} · nominal ${m.nominalDeviationKHz} kHz <span class="pm">reads up to a tenth high on a weak signal</span>`],
    ['Modulation error', m.errorDb.mid == null ? '—' : `${ms(m.errorDb, 'dB')} · ${m.errorPercent} % of the signal's amplitude`],
    ['Level', p.levelDbfs.mid == null ? '—' : ms(p.levelDbfs, 'dBFS') + (p.byBoard.length > 1 ? ' · ' + p.byBoard.map(b => `${esc(b.board)} ${b.mid ?? '—'}`).join(', ') : '')],
    ['Power ramp', p.riseUs.mid == null && p.fallUs.mid == null ? '—' : `up in ${p.riseUs.mid == null ? '—' : p.riseUs.mid.toFixed(2) + ' µs'}, down in ${p.fallUs.mid == null ? '—' : p.fallUs.mid.toFixed(2) + ' µs'} <span class="pm">10 % to 90 %; ${p.riseUs.n} and ${p.fallUs.n} packets; the receiver's own filter sets a floor of about a microsecond</span>`],
    ['Sending interval', t.intervalMs == null ? 'too few packets on one channel to tell' : `${t.intervalMs} ms · jitter ${t.jitterMs} ms <span class="pm">from ${t.gapsUsed} gaps on channel ${esc(t.fromChannel)}</span>`],
    ['Channels', r.channels.map(c => `${esc(c.channel)}${c.mhz ? ` (${c.mhz} MHz)` : ''}: ${c.packets}`).join(' · ')],
    ['Receiver', r.receiver ? `${esc(r.receiver.id ?? '')} ${esc(r.receiver.device ?? '')}${r.receiver.label ? ` “${esc(r.receiver.label)}”` : ''} · ${r.receiver.tunedMHz ?? '?'} MHz · ${r.receiver.rateHz ? r.receiver.rateHz / 1e6 : '?'} MS/s · gain ${r.receiver.gainMode === 'MANUAL' ? 'index ' + r.receiver.gain : 'automatic'}${r.receiver.firmware ? ` · ${esc(r.receiver.firmware)}` : ''}` : '—'],
  ];
}
/** The report as one self-contained page. */
export function reportHtml(r) {
  const rows = reportRows(r).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Device report · ${esc(r.device.address ?? '')} · ${esc(r.made.slice(0, 10))}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;color:#111;max-width:820px;margin:28px auto;padding:0 18px}h1{font-size:20px;margin:0 0 2px}p{margin:6px 0}.sub{color:#555}table{border-collapse:collapse;width:100%;margin:14px 0}th{text-align:left;vertical-align:top;width:11em;padding:6px 10px 6px 0;color:#333}td{padding:6px 0}tr{border-bottom:1px solid #ddd}.pm{color:#666;font-size:12.5px}li{margin:3px 0}.flag{display:inline-block;padding:1px 8px;border:1px solid #888;border-radius:10px;font-size:12px}@media print{body{margin:10mm}}</style></head><body>
<h1>Device report</h1><p class="sub">${esc(r.made.replace('T', ' ').slice(0, 19))} UTC · yet-another-esp32-sdr${r.build ? ` build ${esc(r.build)}` : ''} · <span class="flag">addresses: ${esc(r.addresses)}</span></p>
<table>${rows}</table>
${r.notes.length ? `<p><strong>To keep in mind</strong></p><ul>${r.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<p class="sub">${esc(r.note)}</p></body></html>`;
}
