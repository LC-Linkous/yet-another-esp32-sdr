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

export const RATE_SPAN_MS = 60_000;        // quick exchanges must span this before a rate is fitted: over less, their jitter looks like a rate
export const UNFITTED_PPM = 40;   // drift allowed for, per second away from the nearest exchange, until a rate is known (then: how well the rate is known)
const KEEP = 24, LOCAL_MAX_AGE_MS = 30_000;

export class BoardClock {
  constructor() { this.local = null; this.good = []; this.line = null; this.points = []; this.offsetMs = null; this.rate = 0; this.ratePpmUnc = UNFITTED_PPM; this.anchor = null; this.fitted = false; }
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
    this.anchor = best; this.rate = 0; this.fitted = false; this.ratePpmUnc = UNFITTED_PPM;
    // only exchanges nearly as quick as the best: a slow one was held up somewhere, and where is not known
    const good = pts.filter(p => p.roundTripMs <= best.roundTripMs * 1.5 + 0.3), span = good.length ? good[good.length - 1].hostMs - good[0].hostMs : 0;
    this.good = good; this.line = null;
    // Until a rate is known, board time is carried over from one recent quick exchange. It is kept for as long as
    // nothing as quick has come and it is under half a minute old: changing it moves every time a little, so it is
    // changed rarely, and an old one lets the crystals' difference build up.
    const newest = pts[pts.length - 1];
    if (!this.local || !pts.includes(this.local) || newest.roundTripMs <= this.local.roundTripMs || newest.hostMs - this.local.hostMs > LOCAL_MAX_AGE_MS)
      this.local = pts.filter(p => newest.hostMs - p.hostMs <= LOCAL_MAX_AGE_MS).reduce((a, b) => (b.roundTripMs < a.roundTripMs ? b : a));
    if (good.length >= 4 && span >= RATE_SPAN_MS) {
      // a straight line through them: host = a + (1 + rate) * board
      const mx = good.reduce((s, p) => s + p.boardUs / 1000, 0) / good.length, my = good.reduce((s, p) => s + p.hostMs, 0) / good.length;
      let sxx = 0, sxy = 0; for (const p of good) { const dx = p.boardUs / 1000 - mx; sxx += dx * dx; sxy += dx * (p.hostMs - my); }
      const slope = sxx > 0 ? sxy / sxx : 1;
      // how well the line can be known: the exchanges' own slack over the time they span (1 ms over 1 s is 1000 ppm)
      const unc = Math.max(2, best.roundTripMs / (span / 1000) * 1000);
      // more than 100 ppm is not a crystal, and a line known no better than the allowance it replaces is no gain
      if (Math.abs(slope - 1) < 100e-6 && unc < UNFITTED_PPM / 2) { this.rate = slope - 1; this.fitted = true; this.ratePpmUnc = unc; this.line = { mx, my, slope }; }
    }
  }
  toHostMs(boardUs) {
    if (!this.anchor) return null;
    if (this.line) return this.line.my + (boardUs / 1000 - this.line.mx) * this.line.slope;       // the line through all the quick exchanges
    const a = this.local; return a.hostMs + (boardUs - a.boardUs) / 1000;
  }
  /** The other way: where a time on the computer's clock falls on the board's, µs. For asking a board to capture at a set moment. */
  toBoardUs(hostMs) {
    if (!this.anchor) return null;
    if (this.line) return (this.line.mx + (hostMs - this.line.my) / this.line.slope) * 1000;
    return this.local.boardUs + (hostMs - this.local.hostMs) * 1000;
  }
  /** Half the round trip of the exchange it rests on, plus the drift that may have built up between there and the time asked about. */
  uncertaintyMs(atBoardUs) {
    if (!this.anchor) return null;
    if (this.line) { let away = Infinity; for (const p of this.good) away = Math.min(away, Math.abs(atBoardUs - p.boardUs)); return this.anchor.roundTripMs / 2 + away / 1e6 * this.ratePpmUnc / 1000; }
    return this.local.roundTripMs / 2 + Math.abs(atBoardUs - this.local.boardUs) / 1e6 * UNFITTED_PPM / 1000;
  }
  /** For reports and the rack: what the clock rests on. */
  summary() { return this.anchor ? { points: this.points.length, bestRoundTripMs: this.anchor.roundTripMs, ratePpm: this.fitted ? +(this.rate * 1e6).toFixed(2) : null, ratePpmKnownTo: this.fitted ? +this.ratePpmUnc.toFixed(1) : null } : null; }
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
