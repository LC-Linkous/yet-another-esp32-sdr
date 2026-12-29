// SPDX-License-Identifier: GPL-3.0-only
/**
 * Flags for interest: a watcher over one device's packets that says when
 * something departs from what was normal for that device. Not an alarm. It
 * will flag things that turn out to be nothing, and every flag carries its
 * evidence so that you can judge it.
 *
 * It reads the points the Track view already makes (./track.js): level,
 * offset, I/Q error and the gap between packets, plus the sequence number of
 * this project's own Signal source boards where there is one.
 *
 * Two kinds of "normal":
 *   recent    the last RECENT packets, leaving out the newest few. Always on.
 *             Catches a sudden change that stays. It forgets, so it never
 *             notices a slow drift.
 *   frozen    a baseline you take on purpose and give a name. Several can be
 *             kept; one is in use. Catches drift, because it does not move.
 *
 * A change has to hold for PERSIST packets in a row, measured by their
 * median, before it is flagged: one odd packet is not a change. Spread is the
 * median absolute deviation, which a few wild values do not inflate, and it
 * is never taken to be smaller than a floor per lane (what the measurement
 * itself wobbles by).
 *
 * No statistics library, no learning: medians and counts, so that every flag
 * can be explained in a sentence.
 */
export const ANOMALY_FORMAT = 1;
export const RECENT = 40, PERSIST = 5, MIN_PACKETS = 15;
/** Gaps are erratic by nature (a burst receiver misses most packets), so a change in them has to hold for longer. */
export const PERSIST_GAP = 15;
/** How many spreads away counts, how many usual gaps of silence counts, and how much longer a gap must get. */
export const SENSITIVITY = { low: { z: 6, quiet: 12, gap: 5 }, medium: { z: 4.5, quiet: 8, gap: 3.5 }, high: { z: 3, quiet: 5, gap: 2.5 } };
/** Lanes watched, the least spread each is credited with, and the unit for the wording. */
export const WATCHED = [
  { key: 'level', label: 'level', unit: 'dB', floor: 1.0 },
  { key: 'offsetKHz', label: 'offset', unit: 'kHz', floor: 3.0 },
  { key: 'errDb', label: 'I/Q error', unit: 'dB', floor: 1.0 },
];
export const QUIET_MIN_S = 10;

const sorted = xs => xs.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b);
export const median = xs => { const s = sorted(xs); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
/** Median absolute deviation, scaled to read like a standard deviation for ordinary noise. */
export const spread = (xs, m = median(xs)) => { const s = sorted(xs); return s.length && m != null ? 1.4826 * median(s.map(x => Math.abs(x - m))) : null; };
const r1 = x => x == null ? null : Math.round(x * 10) / 10;

/** A summary of some points, one entry per lane: what a baseline is made of. */
export function summarize(points) {
  const lanes = {};
  for (const l of WATCHED) { const v = points.map(p => p[l.key]), m = median(v); lanes[l.key] = m == null ? null : { median: m, spread: Math.max(spread(v, m), l.floor), n: sorted(v).length }; }
  const g = median(points.map(p => p.gapS)); lanes.gapS = g == null ? null : { median: g, n: sorted(points.map(p => p.gapS)).length };
  return lanes;
}

export class Watcher {
  /** @param sensitivity 'low' | 'medium' | 'high' */
  constructor({ sensitivity = 'medium' } = {}) { this.sensitivity = sensitivity; this.baselines = []; this.inUse = null; this.reset(); }
  /** Forget the device being watched; frozen baselines are kept. */
  reset() { this.points = []; this.since = Object.fromEntries([...WATCHED.map(l => l.key), 'gapS'].map(k => [k, 0])); this.away = {}; this.quiet = null; this.lastSeq = null; this.lastT = null; this.flags = []; }
  get k() { return SENSITIVITY[this.sensitivity] || SENSITIVITY.medium; }

  // ---- frozen baselines ----
  /** Take a baseline from the last RECENT packets. Returns it, or null when there are too few. */
  freeze(name, meta = {}) {
    if (this.points.length < MIN_PACKETS) return null;
    const b = { format: ANOMALY_FORMAT, kind: 'ya-esp32-sdr-baseline', name: String(name || `baseline ${this.baselines.length + 1}`).slice(0, 40), taken: new Date().toISOString(), packets: Math.min(this.points.length, RECENT), ...meta, lanes: summarize(this.points.slice(-RECENT)) };
    this.baselines = [...this.baselines.filter(x => x.name !== b.name), b]; this.use(b.name);
    return b;
  }
  /** Compare against the baseline with this name from now on; null for none. */
  use(name) { this.inUse = this.baselines.find(b => b.name === name) || null; this.away = {}; return this.inUse; }
  remove(name) { this.baselines = this.baselines.filter(b => b.name !== name); if (this.inUse?.name === name) this.use(null); }
  /** Add a baseline that was exported earlier. Throws with a reason when it is not one. */
  load(obj) {
    if (!obj || !['ya-esp32-sdr-baseline', 'espsdr-baseline'].includes(obj.kind) || obj.format !== ANOMALY_FORMAT || typeof obj.lanes !== 'object' || !obj.lanes) throw new Error('This file is not a baseline exported by this page.');
    const lanes = {};
    for (const l of WATCHED) { const x = obj.lanes[l.key]; lanes[l.key] = x && Number.isFinite(x.median) && Number.isFinite(x.spread) ? { median: x.median, spread: Math.max(x.spread, l.floor), n: Number(x.n) || 0 } : null; }
    lanes.gapS = obj.lanes.gapS && Number.isFinite(obj.lanes.gapS.median) ? { median: obj.lanes.gapS.median, n: Number(obj.lanes.gapS.n) || 0 } : null;
    const b = { format: ANOMALY_FORMAT, kind: 'ya-esp32-sdr-baseline', name: String(obj.name || 'imported').slice(0, 40), taken: String(obj.taken || ''), packets: Number(obj.packets) || 0, device: obj.device ? String(obj.device).slice(0, 60) : undefined, lanes };
    this.baselines = [...this.baselines.filter(x => x.name !== b.name), b];
    return b;
  }

  // ---- watching ----
  /**
   * A packet from the watched device, in order.
   * @param pt { t, level, offsetKHz, errDb, gapS, seq? }
   * @param learn true while filling in history: the point is taken in, nothing is flagged
   * @returns the flags this packet raised (also kept in this.flags)
   */
  add(pt, learn = false) {
    const out = [], flag = f => { const full = { t: pt.t, packet: this.points.length, ...f }; out.push(full); if (!learn) this.flags.push(full); };
    if (this.quiet) { flag({ lane: 'gapS', kind: 'heard-again', delta: r1(pt.t - this.quiet.since), text: `Heard again after ${Math.round(pt.t - this.quiet.since)} s of silence.` }); this.quiet = null; }
    // this project's own source boards number their packets: a number that goes back means the board started again
    if (pt.seq != null && this.lastSeq != null && pt.seq < this.lastSeq && this.lastSeq - pt.seq > 2) { flag({ lane: 'seq', kind: 'restart', from: this.lastSeq, to: pt.seq, text: `Its packet number went back from ${this.lastSeq} to ${pt.seq}: the board restarted.` }); for (const k in this.since) this.since[k] = 0; }
    if (pt.seq != null) this.lastSeq = pt.seq;
    this.points.push(pt); if (this.points.length > 400) this.points.shift(); this.lastT = pt.t;
    for (const k in this.since) this.since[k]++;
    const z = this.k.z, recent = this.points.slice(-PERSIST);
    for (const l of WATCHED) {
      const now = median(recent.map(p => p[l.key])); if (now == null || sorted(recent.map(p => p[l.key])).length < PERSIST) continue;
      // against the recent past: only the packets since this lane last changed, and not the newest few
      const past = this.points.slice(-Math.min(this.since[l.key], RECENT + PERSIST), -PERSIST).map(p => p[l.key]), m = median(past);
      if (m != null && sorted(past).length >= MIN_PACKETS - PERSIST) {
        const s = Math.max(spread(past, m), l.floor);
        if (Math.abs(now - m) > z * s) { flag({ lane: l.key, kind: 'step', from: r1(m), to: r1(now), delta: r1(now - m), spreads: r1(Math.abs(now - m) / s), baseline: 'recent', n: PERSIST,
          text: `${l.label} ${now > m ? 'rose' : 'fell'} by ${Math.abs(now - m).toFixed(1)} ${l.unit}, from about ${m.toFixed(1)} to ${now.toFixed(1)}, and stayed there for ${PERSIST} packets (usual spread ${s.toFixed(1)} ${l.unit}).` }); this.since[l.key] = PERSIST; }
      }
      // against the frozen baseline in use: away once, back once
      const b = this.inUse?.lanes[l.key];
      if (b) {
        const d = Math.abs(now - b.median) / b.spread, was = !!this.away[l.key];
        if (!was && d > z) { this.away[l.key] = true; flag({ lane: l.key, kind: 'away', from: r1(b.median), to: r1(now), delta: r1(now - b.median), spreads: r1(d), baseline: this.inUse.name, n: PERSIST,
          text: `${l.label} is ${Math.abs(now - b.median).toFixed(1)} ${l.unit} ${now > b.median ? 'above' : 'below'} the baseline "${this.inUse.name}" (${b.median.toFixed(1)} then, ${now.toFixed(1)} now).` }); }
        else if (was && d < z / 2) { this.away[l.key] = false; flag({ lane: l.key, kind: 'back', to: r1(now), baseline: this.inUse.name, text: `${l.label} is back within the baseline "${this.inUse.name}" (${now.toFixed(1)} ${l.unit}).` }); }
      }
    }
    // gaps: compared as a ratio, over more packets than the other lanes
    {
      const late = this.points.slice(-PERSIST_GAP).map(p => p.gapS), g = median(late), past = this.points.slice(-Math.min(this.since.gapS, RECENT + PERSIST_GAP), -PERSIST_GAP).map(p => p.gapS), m = median(past);
      if (g != null && m != null && m > 0 && g > 0 && sorted(past).length >= MIN_PACKETS && sorted(late).length >= PERSIST_GAP && (g / m > this.k.gap || m / g > this.k.gap)) {
        flag({ lane: 'gapS', kind: 'step', from: +m.toFixed(2), to: +g.toFixed(2), delta: +(g - m).toFixed(2), baseline: 'recent', n: PERSIST_GAP,
          text: `It is now heard every ${g.toFixed(g < 10 ? 1 : 0)} s or so, ${g > m ? 'less' : 'more'} often than before (${m.toFixed(m < 10 ? 1 : 0)} s).` }); this.since.gapS = PERSIST_GAP;
      }
    }
    return out;
  }

  /**
   * Call now and then: a device that has gone quiet sends nothing to notice it by.
   * @returns a 'quiet' flag the first time the silence is long enough, else null
   */
  tick(now) {
    if (this.quiet || this.lastT == null || this.points.length < MIN_PACKETS) return null;
    const usual = median(this.points.slice(-RECENT).map(p => p.gapS)) ?? 0, need = Math.max(QUIET_MIN_S, this.k.quiet * usual), silent = now - this.lastT;
    if (silent < need) return null;
    this.quiet = { since: this.lastT };
    const f = { t: now, packet: this.points.length, lane: 'gapS', kind: 'quiet', delta: r1(silent), text: `Not heard for ${Math.round(silent)} s; it was usually heard every ${usual.toFixed(usual < 10 ? 1 : 0)} s.` };
    this.flags.push(f); return f;
  }
}
