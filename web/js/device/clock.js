// SPDX-License-Identifier: GPL-3.0-only
/**
 * A board's clock against this computer's: the first step of a common time
 * base for several boards (the build plan's "command round trip").
 *
 * The board counts microseconds since it started (XW_TIME?, and the time
 * each capture ended when capture details are on). The page asks for that
 * count now and then and notes when it asked and when the answer came: the
 * count belongs near the middle of that interval, give or take half of it.
 * From such points the board's count is placed on the computer's clock.
 *
 *   clock.add({ boardUs, hostMs, roundTripMs })   one exchange (hostMs: the middle of it, epoch ms)
 *   clock.toHostMs(boardUs)                        where a board time falls on the computer's clock
 *   clock.uncertaintyMs(atHostMs)                  how well that is known, there
 *
 * The offset comes from the exchange with the shortest round trip: a slow
 * exchange can only have been delayed, never hurried, so the fastest is the
 * most honest. Once the points span long enough, the rate of the board's
 * crystal against the computer's is fitted too (crystals differ by tens of
 * parts per million, which is tens of microseconds every second).
 *
 * A board that restarts counts from zero again: a time that runs backwards
 * empties the clock, and the page falls back on arrival times until the
 * next exchange.
 */
/** The computer's clock, epoch ms, finer than Date.now() (which counts whole milliseconds). */
export const hostNow = () => performance.timeOrigin + performance.now();

export const RATE_SPAN_MS = 20_000;        // points must span this before a rate is fitted
export const UNFITTED_PPM = 40, FITTED_PPM = 5;   // drift allowed for per second away from the nearest point: before and after a rate is known
const KEEP = 24;

export class BoardClock {
  constructor() { this.points = []; this.offsetMs = null; this.rate = 0; this.anchor = null; this.fitted = false; }
  get ready() { return this.anchor != null; }
  /** One exchange. Returns false when it showed the board's count running backwards (a restart): the clock is then empty but for this point. */
  add(point) {
    if (!Number.isFinite(point?.boardUs) || !Number.isFinite(point?.hostMs)) return true;
    const last = this.points[this.points.length - 1], restarted = !!last && point.boardUs < last.boardUs;
    if (restarted) this.points = [];
    this.points.push({ boardUs: point.boardUs, hostMs: point.hostMs, roundTripMs: Math.max(0, point.roundTripMs ?? 0) });
    if (this.points.length > KEEP) {                       // keep the first, the newest, and of the rest the quickest
      const mid = this.points.slice(1, -1).sort((a, b) => a.roundTripMs - b.roundTripMs).slice(0, KEEP - 2).sort((a, b) => a.boardUs - b.boardUs);
      this.points = [this.points[0], ...mid, this.points[this.points.length - 1]];
    }
    this._fit();
    return !restarted;
  }
  _fit() {
    const pts = this.points, best = pts.reduce((a, b) => (b.roundTripMs < a.roundTripMs ? b : a));
    this.anchor = best; this.rate = 0; this.fitted = false;
    const span = pts[pts.length - 1].hostMs - pts[0].hostMs;
    if (pts.length >= 3 && span >= RATE_SPAN_MS) {
      // the quicker half of the exchanges, a straight line through them: host = a + (1 + rate) * board
      const good = [...pts].sort((a, b) => a.roundTripMs - b.roundTripMs).slice(0, Math.max(3, Math.ceil(pts.length / 2)));
      const mx = good.reduce((s, p) => s + p.boardUs / 1000, 0) / good.length, my = good.reduce((s, p) => s + p.hostMs, 0) / good.length;
      let sxx = 0, sxy = 0; for (const p of good) { const dx = p.boardUs / 1000 - mx; sxx += dx * dx; sxy += dx * (p.hostMs - my); }
      const slope = sxx > 0 ? sxy / sxx : 1;
      if (Math.abs(slope - 1) < 500e-6) { this.rate = slope - 1; this.fitted = true; }      // more than 500 ppm is not a crystal: the points are wrong
    }
  }
  toHostMs(boardUs) { const a = this.anchor; return a ? a.hostMs + (boardUs - a.boardUs) / 1000 * (1 + this.rate) : null; }
  /** Half the best round trip, plus the drift that may have built up since the nearest exchange. */
  uncertaintyMs(atBoardUs) {
    if (!this.anchor) return null;
    const away = Math.min(...this.points.map(p => Math.abs(atBoardUs - p.boardUs))) / 1e6;       // seconds from the nearest point
    return this.anchor.roundTripMs / 2 + away * (this.fitted ? FITTED_PPM : UNFITTED_PPM) / 1000;
  }
  /** For reports and the rack: what the clock rests on. */
  summary() { return this.anchor ? { points: this.points.length, bestRoundTripMs: this.anchor.roundTripMs, ratePpm: this.fitted ? +(this.rate * 1e6).toFixed(2) : null } : null; }
}

export const ARRIVAL_UNCERTAINTY_MS = 25;   // a capture timed only by when it reached the page (stock firmware, the simulator)

/**
 * When a capture was taken, on the computer's clock, and how well that is known.
 *   cap      { boardUs (when it ended, board time) | null, samples, rate }
 *   arrival  when it reached the page, epoch ms
 * Returns { startMs, endMs, uncMs, by: 'board' | 'arrival' }.
 */
export function captureTime(clock, cap, arrivalMs) {
  const durMs = cap.samples && cap.rate ? cap.samples / cap.rate * 1000 : 0;
  if (clock?.ready && Number.isFinite(cap.boardUs)) {
    const endMs = clock.toHostMs(cap.boardUs);
    // a reading far from the arrival means the clock is not to be trusted (the board restarted between exchanges)
    if (Math.abs(endMs - arrivalMs) < 2000) return { startMs: endMs - durMs, endMs, uncMs: clock.uncertaintyMs(cap.boardUs), by: 'board' };
  }
  return { startMs: arrivalMs - durMs, endMs: arrivalMs, uncMs: ARRIVAL_UNCERTAINTY_MS, by: 'arrival' };
}
