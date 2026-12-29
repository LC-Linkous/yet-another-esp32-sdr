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

const ADDRESS = /\b(?:[0-9A-Fa-f]{2}:){7}[0-9A-Fa-f]{2}\b|\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g;      // the longer form first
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
  constructor() { this.captures = 0; this.retries = 0; this.retried = 0; this.errors = 0; this.lastError = null; this.lastErrorAt = null; this.waitMs = null; this.readMs = null; this.dspMs = null; this.worstWaitMs = 0; this.bytes = 0; this.since = null; }
  /** cap: { timing: { waitMs, readMs, dspMs }, retries, iq } as the receiver returns it; t in seconds. */
  note(cap, t) {
    if (this.since == null) this.since = t;
    this.captures++; if (cap.retries) { this.retries += cap.retries; this.retried++; }
    const g = cap.timing || {};
    if (Number.isFinite(g.waitMs)) { this.waitMs = avg(this.waitMs, g.waitMs); if (g.waitMs > this.worstWaitMs) this.worstWaitMs = g.waitMs; }
    if (Number.isFinite(g.readMs)) this.readMs = avg(this.readMs, g.readMs); if (Number.isFinite(g.dspMs)) this.dspMs = avg(this.dspMs, g.dspMs);
    if (cap.iq) this.bytes += cap.iq.length * (cap.bits === 10 ? 1.25 : 1);
  }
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
    survey: parts.survey ?? null, measurement: parts.measurement ?? null, census: parts.census ?? null,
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
    L.push(`      link: wait ${n1(k.waitMs)} ms, read ${n1(k.readMs)} ms, worst wait ${n1(k.worstWaitMs)} ms · ${k.kilobytesPerSecond ?? '—'} kB/s · ${k.retriedCaptures ?? 0} captures retried · ${k.errors ?? 0} errors${k.lastError ? ` (last: ${k.lastError})` : ''}`);
    L.push(`      timing: ${b.timing === 'board' ? `board clock, ±${n1(b.clock?.bestRoundTripMs / 2)} ms${b.clock?.ratePpm != null ? `, crystal ${sg(-b.clock.ratePpm)} ppm against this computer` : ''}` : b.timing === 'arrival' ? 'arrival time (firmware gives no board time)' : 'no captures yet'}${b.health ? ` · ${b.health.temp_c ?? '?'} °C, heap ${b.health.heap_free ?? '?'}, up ${Math.round((b.health.uptime_ms ?? 0) / 1000)} s, last reset: ${b.health.reset ?? '?'}` : ''}`);
  }
  if (r.transmitters.length) { L.push('', 'TRANSMITTERS'); for (const t of r.transmitters) L.push(`  ${t.id} ${t.title}${t.sending ? ' · sending' : ''}`); }
  if (r.decoder) L.push('', `DECODER ${r.decoder.name}${r.decoder.auto ? ' · auto tune' : ''}${r.decoder.optimizeRate ? ' · optimize rate' : ''}`, `  ${r.decoder.counters || 'no counters'}`);
  if (r.coverage?.boards?.length > 1) L.push(`  coverage: ${r.coverage.boards.map(b => `${b.id} ${b.heard} (${b.only} only)`).join(' · ')} · ${r.coverage.shared} shared of ${r.coverage.unique}${r.coverage.estimate ? ` · about ${r.coverage.estimate} sent` : ''}`);
  if (r.comparison?.pairs?.length) { L.push('', 'PAIRS (second against first, on shared packets)'); for (const p of r.comparison.pairs) L.push(`  ${p.b} against ${p.a}: ${p.shared} shared · level ${sg(p.levelDb.mid)} dB ±${n1(p.levelDb.spread)} · time ${sg(p.timeMs.mid)} ms ±${n1(p.timeMs.spread)} · frequency ${sg(p.frequencyKHz.mid)} kHz${p.frequencyPpm != null ? ` (${sg(p.frequencyPpm)} ppm)` : ''}`); }
  if (r.survey) { L.push('', `SURVEY ${r.survey.lo} to ${r.survey.hi} MHz · ${r.survey.captures} captures from ${(r.survey.boards || []).join(', ')} · ${pc(r.survey.covered)} covered · floor ${n1(r.survey.floorDb)} dBFS${r.survey.running ? ' · running' : ''}`); if (r.survey.quietest) L.push(`  ${r.survey.quietest}`); for (const e of (r.survey.standsOut || []).slice(0, 8)) L.push(`  ${e.lo.toFixed(1)}–${e.hi.toFixed(1)} MHz, ${e.peakDb} dBFS, ${e.steady ? 'steady' : 'comes and goes'}: looks like ${e.looksLike}`); }
  if (r.measurement) { L.push('', `MEASUREMENT ${r.measurement.kind} · tone ${r.measurement.toneMHz} MHz, ${r.measurement.attenDb} dB attenuation · ${r.measurement.made}`); for (const [id, b] of Object.entries(r.measurement.boards || {})) L.push(`  ${id}: ${b.note}`); }
  if (r.census) L.push('', `CENSUS ${r.census.devices} devices from ${r.census.addresses} addresses, ${r.census.here} here now`);
  const warn = r.log.filter(l => /⚠|✖/.test(l)).slice(-8); if (warn.length) { L.push('', 'LAST WARNINGS IN THE LOG'); for (const w of warn) L.push('  ' + w.slice(0, 200)); }
  return L.filter(l => l != null).join('\n') + '\n';
}
