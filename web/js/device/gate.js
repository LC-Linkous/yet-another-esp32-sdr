// SPDX-License-Identifier: GPL-3.0-only
/**
 * Gated capture (XW_GATE of the ya-esp32-sdr receiver build): the board captures
 * again and again without sending and sends the first capture that holds a
 * signal, so the slow part, the USB transfer, is spent only on captures worth
 * having. This file is the page's side of choosing the test; the firmware's
 * side is firmware/sdr-xw (change 3 in its CHANGES.md).
 *
 *  - Automatic gain: the test is the chip's own "a signal is arriving" flag
 *    (bit 27 of a sample), because the gain follows the signal and the level
 *    of the samples says little. The flag is not silent on quiet air on every
 *    chip and rate: an ESP32-S3 at 80 MS/s showed 17 flagged samples in almost
 *    every capture (December 28, 2026). So a few short gates that nothing can
 *    pass are run first, the board says how many flagged looks its captures
 *    held, and the count asked for is set clear of the quietest of them.
 *  - Fixed gain: the test is the size of the samples against a level, and the
 *    level comes from a few plain captures taken first: the quietest of them
 *    is taken to be noise, and the level is set well clear of it.
 */
export const GATE_TIMEOUT_MS = 500;      // how long the board waits before saying "nothing": keeps the controls responsive
export const GATE_CALIBRATION = 6;       // plain captures taken first at a fixed gain
export const GATE_STRIDE = 4;            // the firmware looks at every fourth sample
export const MAG_COUNT = 8, FLAG_COUNT = 4;
export const FLAG_PROBES = 6, FLAG_PROBE_MS = 80, LOOKS_MAX = 4095;   // probes before a flag gate; LOOKS_MAX is every look of a full capture, which nothing reaches
/** The count to ask of a flag gate, from what the probes saw: clear of the quietest. */
export const flagCountFrom = bests => Math.min(LOOKS_MAX, Math.max(FLAG_COUNT, 2 * Math.min(...bests) + 4));
/** The gate that only measures: it cannot pass, and its reply says the most flagged looks any capture held. */
export const FLAG_PROBE = { test: 'FLAG', level: 0, count: LOOKS_MAX, timeoutMs: FLAG_PROBE_MS };
export const MODES = { all: 'every capture', signal: 'only captures with a signal', rise: 'only captures where a signal starts' };

/** The level 99.5 % of a capture's samples stay under: max(|I|, |Q|) in 10-bit units, looking where the firmware looks. */
export function noiseCeiling(iq) {
  const m = [];
  for (let j = 0; j + 1 < iq.length; j += 2 * GATE_STRIDE) m.push(Math.max(Math.abs(iq[j]), Math.abs(iq[j + 1])) * 512);
  m.sort((a, b) => a - b);
  return m.length ? m[Math.floor((m.length - 1) * 0.995)] : 0;
}

/** A level from the ceilings of several captures: clear of the quietest one. 1.6 times a 99.5 % ceiling is about 4.7 sigma of noise. */
export const levelFrom = ceilings => Math.max(4, Math.min(511, Math.ceil(Math.min(...ceilings) * 1.6) + 2));

/** What the calibration belongs to: anything that changes the noise level starts it again. */
export const calibrationKey = s => [s.frequency, s.rate, s.bandwidth, s.gainMode, s.gain].join('|');

/**
 * What to ask for next.
 * @param mode 'all' | 'signal' | 'rise'
 * @param s the capture settings
 * @param cal { key, ceilings: number[], bests: number[] }, kept by the caller between captures
 * @returns { gate } to ask for a gated capture; { calibrate: true } to take a plain capture and add
 *   noiseCeiling(cap.iq) to cal.ceilings; { probe } to run that gate and add its reply's `hits` to cal.bests;
 *   or {} for a plain capture
 */
export function gateFor(mode, s, cal) {
  if (mode !== 'signal' && mode !== 'rise') return {};
  const rise = mode === 'rise';
  if (cal.key !== calibrationKey(s)) { cal.key = calibrationKey(s); cal.ceilings = []; cal.bests = []; }
  if (s.gainMode === 'HARDWARE') {
    if (cal.bests.length < FLAG_PROBES) return { probe: FLAG_PROBE };
    return { gate: { test: 'FLAG', level: 0, count: flagCountFrom(cal.bests), rise, timeoutMs: GATE_TIMEOUT_MS } };
  }
  if (cal.ceilings.length < GATE_CALIBRATION) return { calibrate: true };
  return { gate: { test: 'MAG', level: levelFrom(cal.ceilings), count: MAG_COUNT, rise, timeoutMs: GATE_TIMEOUT_MS } };
}

/** The command line for a gate (see firmware/sdr-xw/docs/protocol.md). */
export function gateCommand(n, divider, bits, g) {
  if (!['MAG', 'FLAG'].includes(g.test)) throw new Error('Unknown gate test.');
  const level = g.test === 'FLAG' ? 0 : Math.round(g.level), count = Math.round(g.count), ms = Math.round(g.timeoutMs);
  if (g.test === 'MAG' && !(level >= 1 && level <= 511)) throw new Error('Gate level must be 1 to 511.');
  if (!(count >= 1 && count <= Math.floor(n / GATE_STRIDE))) throw new Error('Gate count is out of range for this capture length.');
  if (!(ms >= 1 && ms <= 60000)) throw new Error('Gate time limit must be 1 to 60000 ms.');
  return `XW_GATE ${n} ${divider} ${bits * 2} ${ms} ${g.test} ${level} ${count}${g.rise ? ' RISE' : ''}`;
}

/** The board's first reply line to a gate, or null when it is not one. */
export function parseGateLine(line) {
  const m = /^XW_GATE (HIT|TIMEOUT|STOPPED) (\d+) (\d+) (\d+) (\d+)$/.exec(line);
  return m && { result: m[1].toLowerCase(), attempts: Number(m[2]), waitedUs: Number(m[3]), hits: Number(m[4]), peak: Number(m[5]) };
}

/** The share of the wait the radio spent capturing: attempts times one capture's own length, over the time waited. */
export const listeningShare = (g, captureUs) => g && g.waitedUs > 0 && captureUs > 0 ? Math.min(1, g.attempts * captureUs / g.waitedUs) : null;

/** Running totals for the status line and the self-test. */
export class GateTally {
  constructor() { this.hits = 0; this.timeouts = 0; this.attempts = 0; this.waitedUs = 0; this.capturedUs = 0; }
  add(g, captureUs = null) {
    if (!g) return;
    if (g.result === 'hit') { this.hits++; if (captureUs) this.lastCaptureUs = captureUs; } else this.timeouts++;
    this.attempts += g.attempts; this.waitedUs += g.waitedUs; this.capturedUs += g.attempts * (captureUs ?? this.lastCaptureUs ?? 0);
  }
  summary() {
    const n = this.hits + this.timeouts;
    return { gates: n, hits: this.hits, timeouts: this.timeouts, attempts: this.attempts, attemptsPerHit: this.hits ? +(this.attempts / this.hits).toFixed(1) : null,
      waitedMs: +(this.waitedUs / 1000).toFixed(1), msPerAttempt: this.attempts ? +(this.waitedUs / 1000 / this.attempts).toFixed(2) : null,
      listening: this.waitedUs && this.capturedUs ? +Math.min(1, this.capturedUs / this.waitedUs).toFixed(3) : null };
  }
}
