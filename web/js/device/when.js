// SPDX-License-Identifier: GPL-3.0-only
/**
 * Choosing when a capture is taken (XW_WHEN of the ya-esp32-sdr receiver
 * build): at a set time on the board's clock, on an edge on a pin, and the
 * arithmetic for making several boards capture at the same moment, for
 * tying their clocks together with a wire, and for aiming captures at a
 * device that sends at a steady interval.
 *
 *   atCommand / trigCommand / edgeCommand / pulseCommand, parseWhenLine   the wire protocol
 *   Together          the next common moment for every board, and what each board's start costs
 *   WireLink          one board's clock against another's, from pulses on a wire
 *   Aim               when a followed device is next due
 */
export const AT_MAX_AHEAD_MS = 10000, WAIT_MAX_MS = 60000;
const fmt = bits => bits * 2;
export const atCommand = (boardUs, n, divider, bits) => `XW_AT ${Math.round(boardUs)} ${n} ${divider} ${fmt(bits)}`;
export const trigCommand = (pin, edge, timeoutMs, n, divider, bits) => `XW_TRIG ${pin} ${edge === 'fall' ? 'F' : 'R'} ${Math.min(WAIT_MAX_MS, Math.max(1, Math.round(timeoutMs)))} ${n} ${divider} ${fmt(bits)}`;
export const edgeCommand = (pin, edge, timeoutMs) => `XW_EDGE ${pin} ${edge === 'fall' ? 'F' : 'R'} ${Math.min(WAIT_MAX_MS, Math.max(1, Math.round(timeoutMs)))}`;
export const pulseCommand = (pin, widthUs = 200) => `XW_PULSE ${pin} ${Math.min(100000, Math.max(10, Math.round(widthUs)))}`;
/**
 * A reply line of one of these commands that is not a capture:
 *   'XW_AT STOPPED' -> { cmd: 'at', result: 'stopped' }
 *   'XW_TRIG EDGE 123' -> { cmd: 'trig', result: 'edge', us: 123 }; TIMEOUT, STOPPED, NOPIN likewise without us
 *   'XW_EDGE 123' -> { cmd: 'edge', result: 'edge', us: 123 }; 'XW_PULSE 123' -> { cmd: 'pulse', result: 'sent', us: 123 }
 * null for anything else.
 */
export function parseWhenLine(line) {
  let m = /^XW_AT STOPPED$/.exec(line); if (m) return { cmd: 'at', result: 'stopped' };
  m = /^XW_TRIG EDGE (\d+)$/.exec(line); if (m) return { cmd: 'trig', result: 'edge', us: Number(m[1]) };
  m = /^XW_(TRIG|EDGE) (TIMEOUT|STOPPED|NOPIN)$/.exec(line); if (m) return { cmd: m[1].toLowerCase(), result: m[2].toLowerCase() };
  m = /^XW_EDGE (\d+)$/.exec(line); if (m) return { cmd: 'edge', result: 'edge', us: Number(m[1]) };
  m = /^XW_PULSE (\d+)$/.exec(line); if (m) return { cmd: 'pulse', result: 'sent', us: Number(m[1]) };
  return null;
}

const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

/**
 * Several boards capturing at the same moment. The page keeps a row of moments `everyMs` apart on its own clock;
 * each board, when it is ready for its next capture, is given the next moment it can still reach, as a time on its
 * own clock. A board's capture begins a little after the time it was asked for (the receiver has to start); that
 * delay is learned per board from the captures that come back and taken off the next request.
 */
export class Together {
  constructor(everyMs = 80, aheadMs = 12) { this.everyMs = everyMs; this.aheadMs = aheadMs; this.origin = null; this.lag = new Map(); this.taken = new Map(); this.hits = 0; this.asked = 0; }
  /** The next moment (host ms) at least aheadMs away that this board has not used. */
  next(boardId, nowMs) {
    if (this.origin == null) this.origin = nowMs;
    let k = Math.ceil((nowMs + this.aheadMs - this.origin) / this.everyMs); const last = this.taken.get(boardId); if (last != null && k <= last) k = last + 1;
    this.taken.set(boardId, k); this.asked++;
    return { slot: k, hostMs: this.origin + k * this.everyMs };
  }
  /** How long this board's captures have been starting after the time asked for, µs (0 until known). */
  startLagUs(boardId) { const l = this.lag.get(boardId); return l && l.length >= 3 ? median(l) : 0; }
  /** A timed capture came back: asked for `atUs`, finished at `doneUs` after taking `captureUs` (all on the board's clock). */
  learn(boardId, atUs, doneUs, captureUs) {
    const lag = doneUs - captureUs - atUs;          // atUs: the time that was sent to the board (the correction already taken off)
    if (!Number.isFinite(lag) || lag < -2000 || lag > 50000) return null;        // a late start (the board was busy) is not the receiver's usual delay
    let l = this.lag.get(boardId); if (!l) this.lag.set(boardId, l = []); l.push(lag); if (l.length > 40) l.shift();
    return lag;
  }
  summary() { return { everyMs: this.everyMs, asked: this.asked, startLagUs: Object.fromEntries([...this.lag].map(([id]) => [id, Math.round(this.startLagUs(id))])) }; }
}

/**
 * One board's clock against a reference board's, from pulses on a wire: each pulse gives the reference board's time
 * when it sent it and this board's time when it saw it. A straight line through the last pulses carries any board
 * time over to the reference board's clock, crystal difference included.
 */
export class WireLink {
  constructor(keep = 30) { this.keep = keep; this.points = []; }
  /** refUs: XW_PULSE's reply on the reference board; ownUs: XW_EDGE's reply on this board. */
  add(refUs, ownUs) { if (!Number.isFinite(refUs) || !Number.isFinite(ownUs)) return; const last = this.points[this.points.length - 1]; if (last && (ownUs < last.own || refUs < last.ref)) this.points = []; this.points.push({ ref: refUs, own: ownUs }); if (this.points.length > this.keep) this.points.shift(); this._fit(); }
  _fit() {
    const p = this.points, n = p.length; this.slope = 1; this.resid = null;
    if (!n) return; const mx = p.reduce((s, q) => s + q.own, 0) / n, my = p.reduce((s, q) => s + q.ref, 0) / n; this.mx = mx; this.my = my;
    if (n >= 3 && p[n - 1].own - p[0].own > 2e6) { let sxx = 0, sxy = 0; for (const q of p) { sxx += (q.own - mx) ** 2; sxy += (q.own - mx) * (q.ref - my); } const s = sxx > 0 ? sxy / sxx : 1; if (Math.abs(s - 1) < 200e-6) this.slope = s; }
    this.resid = n >= 3 ? median(p.map(q => Math.abs(this.my + (q.own - this.mx) * this.slope - q.ref))) : null;
  }
  get ready() { return this.points.length > 0; }
  /** The other way: a time on the reference board's clock, as this board's time. */
  fromRef(refUs) { return this.ready ? this.mx + (refUs - this.my) / this.slope : null; }
  /** This board's time on the reference board's clock, µs. */
  toRef(ownUs) { return this.ready ? this.my + (ownUs - this.mx) * this.slope : null; }
  /** { pulses, offsetUs (this board's clock minus the reference's, now), ppm (crystal difference, once known), residualUs } */
  summary() { if (!this.ready) return null; const last = this.points[this.points.length - 1]; return { pulses: this.points.length, offsetUs: Math.round(last.own - this.toRef(last.own)), ppm: this.slope === 1 ? null : +((1 / this.slope - 1) * 1e6).toFixed(2), residualUs: this.resid == null ? null : +this.resid.toFixed(1) }; }
}

/**
 * When a device that sends at a steady interval is next due, for aiming a capture at it.
 *   aim.note(boardUs)                 a packet of the device began at this board time
 *   aim.next(nowUs, windowUs, leadUs) the board time to start a capture so the device's next packet falls in its middle
 * intervalMs is the mean interval as the device report measures it (for Bluetooth that already holds the 5 ms mean of
 * the random delay). Returns null when the device has not been heard for too many intervals to aim at.
 */
export class Aim {
  constructor(intervalMs, { maxIntervals = 12, packetUs = 400 } = {}) { this.intervalUs = intervalMs * 1000; this.maxIntervals = maxIntervals; this.packetUs = packetUs; this.last = null; this.tried = 0; this.caught = 0; }
  note(boardUs) { if (Number.isFinite(boardUs) && (this.last == null || boardUs > this.last)) this.last = boardUs; }
  next(nowUs, windowUs, leadUs = 6000) {
    if (this.last == null || !(this.intervalUs > 0)) return null;
    const k = Math.max(1, Math.ceil((nowUs + leadUs + windowUs / 2 - this.last) / this.intervalUs)); if (k > this.maxIntervals) return null;
    return { atUs: Math.round(this.last + k * this.intervalUs - (windowUs - this.packetUs) / 2), intervals: k };
  }
}
