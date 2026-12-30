// SPDX-License-Identifier: GPL-3.0-only
/**
 * The session report: what the whole page is doing right now, in one file.
 * Every board (chip, firmware, settings, link, clock), the decoder and its
 * counters, what the boards covered and how they compare, the survey, the
 * last measurement, and the end of the log.
 *
 * It is meant to be kept with the project and sent with questions, so it
 * holds no device address: the tables it draws on hold none, and the log
 * (the one part that can name a device) has every address replaced by a
 * stand-in before it goes in.
 *
 *   scrubber()               text -> text with addresses replaced, the same stand-in for the same address
 *   LinkStats                per-board link figures gathered from captures: where the time goes, retries, errors
 *   History                  a figure sampled now and then, kept for a while (captures a second per board)
 *   buildSessionReport(parts)  the report object
 *   summaryText(report)        the same in a screenful of plain text, for pasting
 */
export const REPORT_FORMAT = 1;

const ADDRESS = /\bnrf-[0-9A-Fa-f]{6,10}\b|\bbt-[0-9A-Fa-f]{6}\b|\bant-\d{1,5}\b|\b(?:[0-9A-Fa-f]{2}:){7}[0-9A-Fa-f]{2}\b|\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g;      // nRF24 addresses, Bluetooth Classic address halves and ANT+ device numbers as the page writes them, then the longer MAC form before the shorter
/** Returns scrub(text): every MAC-style address (6 or 8 bytes) becomes device-1, device-2, … in order of first appearance. */
export function scrubber() {
  const seen = new Map();
  const scrub = text => String(text).replace(ADDRESS, a => { const k = a.toUpperCase(); if (!seen.has(k)) seen.set(k, `device-${seen.size + 1}`); return seen.get(k); });
  scrub.count = () => seen.size;
  return scrub;
}
/** Quoted names in log lines (an advertised name can identify a person's device) are replaced by their length. `keep`: this session's own board labels, which stay. */
export const hideNames = (text, keep = []) => String(text).replace(/“[^”]{1,60}”/g, m => (keep.includes(m.slice(1, -1)) ? m : `“(name, ${m.length - 2} characters)”`));

const avg = (a, v, k = 0.1) => (a == null ? v : a + k * (v - a));
/** What a board's captures say about its link. Fed one capture at a time. */
export class LinkStats {
  constructor() { this.win = null; this.captures = 0; this.retries = 0; this.retried = 0; this.errors = 0; this.lastError = null; this.lastErrorAt = null; this.waitMs = null; this.readMs = null; this.dspMs = null; this.worstWaitMs = 0; this.bytes = 0; this.since = null; }
  /** cap: { timing: { waitMs, readMs, dspMs }, retries, iq } as the receiver returns it; t in seconds. */
  note(cap, t) {
    if (this.since == null) this.since = t;
    this.captures++; if (cap.retries) { this.retries += cap.retries; this.retried++; }
    const g = cap.timing || {};
    if (Number.isFinite(g.waitMs)) { this.waitMs = avg(this.waitMs, g.waitMs); if (g.waitMs > this.worstWaitMs) this.worstWaitMs = g.waitMs; if (this.win && g.waitMs > this.win.worst) this.win.worst = g.waitMs; }
    if (Number.isFinite(g.readMs)) this.readMs = avg(this.readMs, g.readMs); if (Number.isFinite(g.dspMs)) this.dspMs = avg(this.dspMs, g.dspMs);
    if (cap.iq) this.bytes += cap.iq.length * (cap.bits === 10 ? 1.25 : 1);
  }
  /** Start counting afresh for a timed collection, beside the running totals. */
  startWindow(t) { this.win = { t, captures: this.captures, retried: this.retried, errors: this.errors, bytes: this.bytes, worst: 0 }; }
  /** What happened since startWindow: { seconds, captures, perSecond, retriedCaptures, errors, worstWaitMs, kilobytesPerSecond }. */
  windowSummary(t) { const w = this.win; if (!w) return null; const secs = Math.max(0.001, t - w.t), n = this.captures - w.captures; return { seconds: +secs.toFixed(1), captures: n, perSecond: +(n / secs).toFixed(1), retriedCaptures: this.retried - w.retried, errors: this.errors - w.errors, worstWaitMs: +w.worst.toFixed(2), kilobytesPerSecond: +((this.bytes - w.bytes) / 1000 / secs).toFixed(0) }; }
  fail(message, t) { this.errors++; this.lastError = String(message).slice(0, 160); this.lastErrorAt = t; }
  summary(now) {
    const r = v => (v == null ? null : +v.toFixed(2)), secs = this.since == null ? 0 : Math.max(0, now - this.since);
    return { captures: this.captures, seconds: +secs.toFixed(1), retriedCaptures: this.retried, retries: this.retries, errors: this.errors, lastError: this.lastError, lastErrorSecondsAgo: this.lastErrorAt == null ? null : +(now - this.lastErrorAt).toFixed(1),
      waitMs: r(this.waitMs), readMs: r(this.readMs), dspMs: r(this.dspMs), worstWaitMs: r(this.worstWaitMs), kilobytesPerSecond: secs > 1 ? +(this.bytes / 1000 / secs).toFixed(0) : null };
  }
}
/** A value sampled every so often and kept for a while: [{ t, v }]. */
export class History {
  constructor(everyS = 5, keep = 180) { this.everyS = everyS; this.keep = keep; this.rows = []; }
  note(t, v) { const last = this.rows[this.rows.length - 1]; if (last && t - last.t < this.everyS) return false; this.rows.push({ t: Math.round(t), v: v == null ? null : +v.toFixed(1) }); if (this.rows.length > this.keep) this.rows.shift(); return true; }
  /** { samples, min, max, last, low: how many samples fell under half the middle value } */
  summary() { const v = this.rows.map(r => r.v).filter(x => x != null); if (!v.length) return { samples: 0, min: null, max: null, middle: null, last: null, dips: 0 }; const s = [...v].sort((a, b) => a - b), mid = s[s.length >> 1]; return { samples: v.length, min: s[0], max: s[s.length - 1], middle: mid, last: v[v.length - 1], dips: v.filter(x => x < mid / 2).length }; }
}

/** What kind of packet this is, for counting what a session has decoded: the decoder and the packet's type, never who sent it. */
export function packetKind(p) {
  const d = p._decoder || p.decoder || '?', f = p.fields || {};
  if (d === 'wifi-ofdm') return 'Wi-Fi OFDM: ' + (f.contents === 'read' ? 'frame read whole' : f.ht ? '802.11n signal field' : f.vht ? '802.11ac signal field' : /^OFDM (HE|EHT)/.test(p.type || '') ? '802.11ax/be identified' : 'header only');
  if (d === 'ble-adv') return (p.phy && p.phy !== '1M' ? `BLE ${p.phy}: ` : 'BLE: ') + (p.crcOk === false ? 'did not check' : p.type || '?');
  if (d === 'ieee802154') return '802.15.4: ' + (p.crcOk === false ? 'did not check' : String(p.type || '?').split(' ')[0]);
  if (d === 'ant') return 'ANT+: ' + (f.variant ? `sensor (${f.variant})` : 'sensor');
  if (d === 'bt-classic') return 'Bluetooth Classic: ' + (f.kind === 'device' ? 'access code of a link' : 'inquiry');
  if (d === 'lte') return 'LTE: ' + (p.crcOk ? `cell found (${f.duplex}, ${f.prefix} prefix)` : 'sync signal only');
  if (d === 'wifi-dsss') return 'Wi-Fi 802.11b: ' + (p.crcOk === false ? 'did not check' : String(p.type || '?').split(' ')[0]);
  return `${d}: ${p.crcOk === false ? 'did not check' : String(p.type || '?').split(' ').slice(0, 2).join(' ')}`;
}

/**
 * What this session has put to use, as a list of { id, label, done, detail }: the hardware checks still open are the
 * ones not done. Worked out from the same parts the report is made of.
 */
export function exercised(parts) {
  const boards = parts.boards || [], real = boards.filter(b => b.kind === 'board'), d = parts.decoded || {}, n = re => Object.entries(d).filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0);
  const pairs = parts.comparison?.pairs || [], shared = pairs.reduce((s, p) => Math.max(s, p.shared), 0), m = parts.measurements || [];
  const item = (id, label, done, detail = '') => ({ id, label, done: !!done, detail: detail ? String(detail) : '' });
  return [
    item('board', 'A real board connected', real.length, real.map(b => `${b.id} ${b.device ?? ''}`).join(', ')),
    item('xw', 'The ya-esp32-sdr receiver build', real.some(b => b.timing === 'board' || b.timing === 'wire' || b.when), real.filter(b => b.timing === 'board' || b.timing === 'wire').map(b => b.id).join(', ')),
    item('bridge', 'A board through a USB-to-serial chip (Heltec V3 or V2)', real.some(b => b.port?.kind === 'bridge'), real.filter(b => b.port?.kind === 'bridge').map(b => `${b.id} ${b.device ?? ''} at ${b.port.baud} baud`).join(', ')),
    item('esp32', 'An original ESP32 (Heltec V2)', real.some(b => b.family === 'ESP32'), real.filter(b => b.family === 'ESP32').map(b => b.id).join(', ')),
    item('two', 'Two real boards at once', real.length >= 2, real.length >= 2 ? `${real.length} boards` : ''),
    item('health', 'A board\'s own health report', real.some(b => b.health), real.filter(b => b.health).map(b => `${b.id} ${b.health.temp_c ?? '?'} °C`).join(', ')),
    item('crystal', 'A crystal rate worked out', real.some(b => b.clock?.ratePpm != null), real.filter(b => b.clock?.ratePpm != null).map(b => `${b.id} ${-b.clock.ratePpm} ppm`).join(', ')),
    item('shared', 'Packets shared between boards (8 or more)', shared >= 8, shared ? `${shared} on the best pair` : ''),
    item('together', 'Captures at a set moment', boards.some(b => b.timedCaptures?.n), boards.filter(b => b.timedCaptures?.n).map(b => `${b.id} ${b.timedCaptures.n}`).join(', ')),
    item('wire', 'Clocks tied with a wire', boards.some(b => b.wire), boards.filter(b => b.wire).map(b => `${b.id} fits to ${b.wire.residualUs ?? '?'} µs`).join(', ')),
    item('aim', 'Captures aimed at a device', parts.timing?.aim?.tried, parts.timing?.aim ? `${parts.timing.aim.caught} of ${parts.timing.aim.tried} caught it` : ''),
    item('ble', 'BLE advertising decoded', n(/^BLE: (ADV_|SCAN_)/), n(/^BLE: (ADV_|SCAN_)/)),
    item('bleext', 'BLE extended advertising: a pointer seen', n(/^BLE: ADV_EXT_IND/), n(/^BLE: ADV_EXT_IND/)),
    item('bleaux', 'BLE extended advertising: read on another channel', n(/^BLE: AUX_/), n(/^BLE: AUX_/)),
    item('ble2m', 'BLE on the 2M PHY', n(/^BLE 2M/), n(/^BLE 2M/)),
    item('blecodedseen', 'BLE long range: a packet found', n(/^BLE coded/), n(/^BLE coded/)),
    item('z154', '802.15.4 decoded', n(/^802\.15\.4: (?!did not)/), n(/^802\.15\.4: (?!did not)/)),
    item('dsss', 'Wi-Fi 802.11b decoded', n(/^Wi-Fi 802\.11b: (?!did not)/), n(/^Wi-Fi 802\.11b: (?!did not)/)),
    item('ofdm', 'Wi-Fi OFDM headers', n(/^Wi-Fi OFDM/), n(/^Wi-Fi OFDM/)),
    item('ofdmread', 'A Wi-Fi OFDM frame read whole', n(/frame read whole/), n(/frame read whole/)),
    item('ht', 'An 802.11n or 802.11ac signal field read', n(/signal field/), n(/signal field/)),
    item('nrf', 'An nRF24-style packet', n(/^nrf24/i), n(/^nrf24/i)),
    item('blecoded', 'BLE long range: a packet read whole', n(/^BLE coded[^:]*: (?!did not|coded)/), n(/^BLE coded[^:]*: (?!did not|coded)/)),
    item('ant', 'An ANT+ sensor decoded', n(/^ANT\+/), Object.keys(d).filter(k => /^ANT\+/.test(k)).join('; ')),
    item('btclassic', 'A Bluetooth Classic access code', n(/^Bluetooth Classic/), n(/^Bluetooth Classic/)),
    item('lte', 'An LTE cell identified', n(/^LTE: cell/), n(/^LTE: cell/)),
    item('survey', 'A survey', parts.survey?.captures, parts.survey ? `${parts.survey.lo} to ${parts.survey.hi} MHz, ${parts.survey.captures} captures` : ''),
    item('tone', 'A measurement with the tone board', m.length, m.join(', ')),
    item('source', 'Signal source packets caught', parts.sourcePackets, parts.sourcePackets || ''),
    item('devreport', 'A device report made', parts.deviceReports, parts.deviceReports || ''),
    // added December 30, 2026
    item('gaincal', 'A board\'s gain indices calibrated in dB', boards.some(b => b.gainTable), boards.filter(b => b.gainTable).map(b => `${b.id} index ${b.gainTable.from} to ${b.gainTable.to}, ${b.gainTable.rangeDb} dB`).join(', ')),
    item('rows', 'Windows joined in a row', parts.also?.rows, parts.also?.rows ? `${parts.also.rows} rows` : ''),
    item('aimall', 'Another board aimed at the followed device', boards.some(b => b.aimed?.tried), boards.filter(b => b.aimed?.tried).map(b => `${b.id} ${b.aimed.caught} of ${b.aimed.tried}`).join(', ')),
    item('marks', 'A stock-firmware board timed by marking the wire', boards.some(b => b.marks?.timed), boards.filter(b => b.marks?.timed).map(b => `${b.id} ${b.marks.timed} timed, ${b.marks.missed} not`).join(', ')),
    item('boardsrec', 'Several boards recorded into one file', parts.also?.boardsRecorded, parts.also?.boardsRecorded || ''),
    item('boardsreplay', 'A recording of several boards replayed', boards.filter(b => b.kind === 'replay').length >= 2, boards.filter(b => b.kind === 'replay').length >= 2 ? `${boards.filter(b => b.kind === 'replay').length} boards` : ''),
  ];
}

/**
 * @param parts { build, url, browser, boards: [...], decoder, coverage, comparison, survey, measurement, transmitters, census, log: [lines], windows }
 *   Each part is plain data gathered by the page; anything absent is left out. The log is scrubbed here.
 */
export function buildSessionReport(parts) {
  const scrub = scrubber(), labels = (parts.boards || []).map(b => b.label).filter(Boolean), log = (parts.log || []).slice(-200).map(l => hideNames(scrub(l), labels));
  return {
    kind: 'ya-esp32-sdr-session-report', format: REPORT_FORMAT, addresses: 'none',
    note: 'What the page was doing when this was made. It holds no device address: the tables carry none, and addresses in the log are replaced by stand-ins.',
    made: new Date().toISOString(), build: parts.build ?? null, url: parts.url ?? null, browser: parts.browser ?? null, windows: parts.windows ?? null,
    boards: parts.boards || [], transmitters: parts.transmitters || [],
    decoder: parts.decoder ?? null, coverage: parts.coverage ?? null, comparison: parts.comparison ?? null,
    survey: parts.survey ?? null, measurement: parts.measurement ?? null, census: parts.census ?? null, timing: parts.timing ?? null,
    testing: parts.note ? hideNames(scrub(String(parts.note).slice(0, 500)), labels) : null, decoded: parts.decoded ?? null, exercised: exercised(parts), collection: parts.collection ?? null,
    log, logAddressesReplaced: scrub.count(),
  };
}

const pc = v => (v == null ? '—' : `${Math.round(v * 100)} %`), n1 = v => (v == null ? '—' : (+v).toFixed(1)), sg = v => (v == null ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(1));
/** A screenful of plain text: enough to paste into a message and be understood without the file. */
export function summaryText(r) {
  const L = [`yet-another-esp32-sdr session report · build ${r.build ?? '?'} · ${r.made}`, r.browser?.userAgent ? `browser: ${r.browser.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 110)}` : null, ''];
  L.push(`BOARDS (${r.boards.length})`);
  for (const b of r.boards) {
    const s = b.settings || {}, k = b.link || {}, h = b.rateHistory || {};
    L.push(`  ${b.id}${b.selected ? '*' : ' '} ${b.device ?? '?'}${b.label ? ` "${b.label}"` : ''} · ${b.kind}${b.firmware ? ` · ${b.firmware}` : ''}${b.paused ? ' · PAUSED' : ''}${b.surveying ? ' · surveying' : ''}`);
    L.push(`      ${s.frequency ?? '?'} MHz · ${s.rate ? s.rate / 1e6 : '?'} MS/s · ${s.bits ?? '?'} bit · gain ${s.gainMode === 'MANUAL' ? 'index ' + s.gain : 'automatic'} · ${n1(b.capturesPerSecond)} captures/s (last 15 min: ${n1(h.min)} to ${n1(h.max)}${h.dips ? `, ${h.dips} dips` : ''})`);
    if (b.port?.kind === 'bridge') L.push(`      port: a USB-to-serial chip (USB vendor ${Number(b.port.usbVendor).toString(16)}) at ${b.port.baud} baud`);
    L.push(`      link: wait ${n1(k.waitMs)} ms, read ${n1(k.readMs)} ms, worst wait ${n1(k.worstWaitMs)} ms · ${k.kilobytesPerSecond ?? '—'} kB/s · ${k.retriedCaptures ?? 0} captures retried · ${k.errors ?? 0} errors${k.lastError ? ` (last: ${k.lastError})` : ''}`);
    L.push(`      timing: ${b.timing === 'board' ? `board clock, ±${n1(b.clock?.bestRoundTripMs / 2)} ms${b.clock?.ratePpm != null ? `, crystal ${sg(-b.clock.ratePpm)} ppm against this computer` : ''}` : b.timing === 'wire' ? 'the pulsing board\'s clock, over a wire' : b.timing === 'arrival' ? 'arrival time (firmware gives no board time)' : 'no captures yet'}${b.health ? ` · ${b.health.temp_c ?? '?'} °C, heap ${b.health.heap_free ?? '?'}, up ${Math.round((b.health.uptime_ms ?? 0) / 1000)} s, last reset: ${b.health.reset ?? '?'}` : ''}`);
  }
  if (r.timing && (r.timing.together || r.timing.wire || r.timing.aim)) {
    L.push('', 'TIMED CAPTURES');
    if (r.timing.together) L.push(`  together every ${r.timing.together.everyMs} ms: ${r.boards.map(b => `${b.id} ${b.timedCaptures ? `${b.timedCaptures.n} (${b.timedCaptures.late} late), starts ${r.timing.together.startLagUs?.[b.id] ?? '?'} µs after` : 'none'}`).join(' · ')}`);
    if (r.timing.wire) L.push(`  wire from ${r.timing.wire.ref}: ${r.boards.filter(b => b.wire).map(b => `${b.id} ${(b.wire.offsetUs / 1000).toFixed(3)} ms, fits to ${b.wire.residualUs ?? '?'} µs${b.wire.ppm != null ? `, ${b.wire.ppm} ppm` : ''}, ${b.wire.pulses} pulses`).join(' · ') || 'no pulse seen yet'}`);
    if (r.timing.aim) L.push(`  aimed at the followed device every ${r.timing.aim.intervalMs} ms: ${r.timing.aim.caught} of ${r.timing.aim.tried} captures caught it`);
  }
  if (r.transmitters.length) { L.push('', 'TRANSMITTERS'); for (const t of r.transmitters) L.push(`  ${t.id} ${t.title}${t.sending ? ' · sending' : ''}`); }
  if (r.decoder) L.push('', `DECODER ${r.decoder.name}${r.decoder.auto ? ' · auto tune' : ''}${r.decoder.optimizeRate ? ' · optimize rate' : ''}`, `  ${r.decoder.counters || 'no counters'}`);
  if (r.coverage?.boards?.length > 1) L.push(`  coverage: ${r.coverage.boards.map(b => `${b.id} ${b.heard} (${b.only} only)`).join(' · ')} · ${r.coverage.shared} shared of ${r.coverage.unique}${r.coverage.estimate ? ` · about ${r.coverage.estimate} sent` : ''}`);
  if (r.comparison?.pairs?.length) { L.push('', 'PAIRS (second against first, on shared packets)'); for (const p of r.comparison.pairs) L.push(`  ${p.b} against ${p.a}: ${p.shared} shared · level ${sg(p.levelDb.mid)} dB ±${n1(p.levelDb.spread)} · time ${sg(p.timeMs.mid)} ms ±${n1(p.timeMs.spread)} · frequency ${sg(p.frequencyKHz.mid)} kHz${p.frequencyPpm != null ? ` (${sg(p.frequencyPpm)} ppm)` : ''}`); }
  if (r.survey) { L.push('', `SURVEY ${r.survey.lo} to ${r.survey.hi} MHz · ${r.survey.captures} captures from ${(r.survey.boards || []).join(', ')} · ${pc(r.survey.covered)} covered · floor ${n1(r.survey.floorDb)} dBFS${r.survey.running ? ' · running' : ''}`); if (r.survey.quietest) L.push(`  ${r.survey.quietest}`); for (const e of (r.survey.standsOut || []).slice(0, 8)) L.push(`  ${e.lo.toFixed(1)}–${e.hi.toFixed(1)} MHz, ${e.peakDb} dBFS, ${e.steady ? 'steady' : 'comes and goes'}: looks like ${e.looksLike}`); }
  if (r.measurement) { L.push('', `MEASUREMENT ${r.measurement.kind} · tone ${r.measurement.toneMHz} MHz, ${r.measurement.attenDb} dB attenuation · ${r.measurement.made}`); for (const [id, b] of Object.entries(r.measurement.boards || {})) L.push(`  ${id}: ${b.note}`); }
  if (r.census) L.push('', `CENSUS ${r.census.devices} devices from ${r.census.addresses} addresses, ${r.census.here} here now`);
  if (r.testing) L.splice(2, 0, `testing: ${r.testing}`);
  if (r.collection) { L.push('', `COLLECTION over ${r.collection.seconds} s`); for (const [id, c] of Object.entries(r.collection.boards || {})) L.push(`  ${id}: ${c.captures} captures (${c.perSecond}/s) · ${c.kilobytesPerSecond} kB/s · worst wait ${c.worstWaitMs} ms · ${c.retriedCaptures} retried · ${c.errors} errors`); const dk = Object.entries(r.collection.decoded || {}); if (dk.length) L.push('  decoded: ' + dk.map(([k, v]) => `${k} ×${v}`).join(' · ')); }
  if (r.decoded && Object.keys(r.decoded).length) L.push('', 'DECODED THIS SESSION', '  ' + Object.entries(r.decoded).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ×${v}`).join(' · '));
  if (r.exercised) { const done = r.exercised.filter(e => e.done), open = r.exercised.filter(e => !e.done); L.push('', `PUT TO USE (${done.length} of ${r.exercised.length})`, '  done: ' + (done.map(e => e.label + (e.detail ? ` [${e.detail}]` : '')).join(' · ') || 'nothing yet'), '  not yet: ' + (open.map(e => e.label).join(' · ') || 'nothing')); }
  const warn = r.log.filter(l => /⚠|✖/.test(l)).slice(-8); if (warn.length) { L.push('', 'LAST WARNINGS IN THE LOG'); for (const w of warn) L.push('  ' + w.slice(0, 200)); }
  return L.filter(l => l != null).join('\n') + '\n';
}
