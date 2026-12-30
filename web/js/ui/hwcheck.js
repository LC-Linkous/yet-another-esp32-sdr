// SPDX-License-Identifier: GPL-3.0-only
/**
 * Hardware check: the arithmetic, with no page and no board in it.
 *
 * A receiver board is stepped across a band, a few captures at each tuning,
 * and the power is collected into cells of 1 MHz. That gives a level per
 * megahertz on the receiver's own scale (dB, not dBm), from which come
 *   - a noise floor and a strongest signal for each band (is the front end alive?),
 *   - an antenna check: readings taken in two states are compared, and a band
 *     only counts when a signal follows the state every time, more often than
 *     luck would arrange,
 *   - a tuning survey: floor and strongest signal at steps across any range.
 *
 * Everything here works with the stock ESP-SDR commands (FREQ, GAIN, CAP,
 * GPIO): no board needs new firmware for it.
 */
import { receives } from '../device/ranges.js';

export const HW_FORMAT = 2;   // 2: span 6 MHz either side of a tuning (was 8), gain settled per band, survey points confirmed by retuning
export const CELL_MHZ = 1;
export const FFT = 1024;
export const CAPTURES_PER_TUNING = 16;     // many short looks: traffic that comes and goes is averaged, not caught or missed
export const SAMPLES = 2048;                // per look
export const SURVEY_CAPTURES = 6;
export const DC_GUARD_MHZ = 0.3;        // the receiver's own DC spur sits in the middle of every capture
// Either side of the tuning that is used. It was 8 until the readings of December 28, 2026 (S3 at 40 MS/s, C5 at
// 20 MS/s) showed a spur of the receiver's own 7 to 8 MHz either side of every tuning: it stood several dB out
// of the floor wherever two tunings met, and the survey took it for a signal. 6 keeps a clear megahertz from it.
export const MAX_HALF_MHZ = 6;
export const GAIN_STEP = 6, GAIN_TRIES = 4;   // how far and how often the gain is lowered when samples hit full scale
export const SURVEY_SHIFT_MHZ = 3;            // a survey point that stands out is taken again this far to one side
export const FOLLOWS_DB = 3;            // a rise this large, every time, is an antenna that receives
export const SLIGHT_DB = 1;
export const SIGNAL_DB = 6;             // a cell this far over the band's floor holds a signal
export const SIGNAL_WIDTH_MHZ = 20;     // a run of signal cells wider than this counts as more than one signal
export const MAX_CHANCE = 0.05;         // how often luck alone may pass a band
export const STANDS_OUT_DB = 10;        // survey: a signal this far over the floor is not noise
export const FREQ_MIN = 100, FREQ_MAX = 6000, MAX_BAND_MHZ = 400;

/** Public band edges, MHz. `gain` is where in the board's gain range to sit: weak signals want more. */
export const BAND_PRESETS = [
  { name: 'Wi-Fi and Bluetooth, 2.4 GHz', first: 2400, last: 2484, gain: 'mid' },
  { name: 'Cellular downlink, 1.9 GHz (PCS)', first: 1930, last: 1995, gain: 'high' },
  { name: 'Cellular downlink, 2.1 GHz (AWS)', first: 2110, last: 2200, gain: 'high' },
  { name: 'Cellular, 2.5 GHz (band 41)', first: 2496, last: 2690, gain: 'high', optional: true },
  { name: 'Wi-Fi, 5 GHz channels 36 to 64', first: 5180, last: 5320, gain: 'mid' },
  { name: 'Wi-Fi, 5 GHz channels 149 to 161', first: 5745, last: 5805, gain: 'mid' },
];

/** Is the whole band inside where this chip family has been seen to receive? true, false, or null when unknown. */
export function bandInRange(family, band) {
  const a = receives(family, band.first), b = receives(family, band.last);
  return a == null || b == null ? null : a && b;
}

/** The presets for a family: bands the chip is not known to receive, and the wide optional one, are listed but not checked. */
export function defaultBands(family) {
  return BAND_PRESETS.map(({ optional, ...b }) => ({ ...b, use: !optional && (bandInRange(family, b) ?? b.first < 4900) }));
}

/** null when the band can be measured, otherwise what is wrong with it. */
export function bandProblem(b) {
  if (!Number.isInteger(b.first) || !Number.isInteger(b.last)) return 'first and last must be whole MHz';
  if (b.first < FREQ_MIN || b.last > FREQ_MAX) return `the firmware tunes ${FREQ_MIN} to ${FREQ_MAX} MHz`;
  if (b.last <= b.first) return 'last must be above first';
  if (b.last - b.first > MAX_BAND_MHZ) return `at most ${MAX_BAND_MHZ} MHz wide: split it into two rows`;
  if (!(b.gain === 'mid' || b.gain === 'high' || (Number.isInteger(b.gain) && b.gain >= 0))) return 'gain must be mid, high or a whole number';
  return null;
}

/** 'mid' | 'high' | index -> a gain index inside the board's range. */
export function resolveGain(gain, min, max) {
  const g = gain === 'mid' ? min + 0.65 * (max - min) : gain === 'high' ? min + 0.9 * (max - min) : gain;
  return Math.max(min, Math.min(max, Math.round(g)));
}

/** The slowest rate of at least 20 MS/s (less to send for the same view); the fastest when there is none. */
export function pickRate(rates) {
  const ok = rates.filter(r => r >= 20e6);
  return ok.length ? Math.min(...ok) : Math.max(...rates);
}

/** How far either side of a tuning is used at a sample rate, MHz. */
export const halfSpan = rate => Math.min(MAX_HALF_MHZ, Math.floor(rate * 0.4 / 1e6));

/** The tunings (whole MHz) that cover a band without gaps. */
export function plan(band, rate) {
  const half = halfSpan(rate), out = [];
  if (half < 1) throw new Error('This sample rate is too slow to sweep a band.');
  for (let c = band.first + half; c - half < band.last; c += 2 * half) out.push(Math.min(c, FREQ_MAX));
  return out;
}

/** Collects spectra taken at several tunings into 1 MHz cells of one band. */
export class BandReading {
  constructor(band) {
    this.band = band; this.cells = Math.ceil((band.last - band.first) / CELL_MHZ);
    this.sum = new Float64Array(this.cells); this.n = new Uint32Array(this.cells);
  }
  /** spectrumDb: FFT-shifted (the tuning in the middle), dB, as espsdr.js spectrum() returns it. */
  fold(centerMHz, spectrumDb, rate) {
    const n = spectrumDb.length, half = halfSpan(rate);
    for (let j = 0; j < n; j++) {
      const off = (j - n / 2) * rate / n / 1e6;
      if (Math.abs(off) < DC_GUARD_MHZ || Math.abs(off) > half) continue;
      const k = Math.floor((centerMHz + off - this.band.first) / CELL_MHZ);
      if (k >= 0 && k < this.cells) { this.sum[k] += 10 ** (spectrumDb[j] / 10); this.n[k]++; }
    }
  }
  /** mean power per cell, linear; NaN for a cell nothing landed in */
  linear() { return Array.from(this.sum, (s, k) => this.n[k] ? s / this.n[k] : NaN); }
}

export const toDb = p => 10 * Math.log10(Math.max(p, 1e-14));
const median = a => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
/** The floor of a band: the level a fifth of its cells are at or below, so a band that is mostly signal still has one. */
const floorOf = a => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) * 0.2)] : NaN; };
const r1 = x => Number.isFinite(x) ? Math.round(x * 10) / 10 : null;

/** Floor and strongest cell of one band reading. */
export function summarize(band, linear) {
  const db = linear.map(p => Number.isFinite(p) ? toDb(p) : NaN); let k = -1;
  db.forEach((x, i) => { if (Number.isFinite(x) && (k < 0 || x > db[k])) k = i; });
  const floor = floorOf(db);
  return { floorDb: r1(floor), peakDb: k < 0 ? null : r1(db[k]), peakMHz: k < 0 ? null : band.first + k * CELL_MHZ, peakOverFloorDb: k < 0 ? null : r1(db[k] - floor), cellsDb: db.map(r1) };
}

/** n choose k */
export const choose = (n, k) => { let c = 1; for (let i = 1; i <= k; i++) c = c * (n - k + i) / i; return Math.round(c); };

/**
 * Readings of one band in two states (each an array of linear cell arrays).
 *
 * Only cells that hold a signal in one state or the other are looked at, and
 * one is looked for where every A reading is above every B reading (the one
 * with the largest rise, if there are several). Traffic that comes and goes by itself (Wi-Fi above
 * all) passes that test by luck now and then, so the luck is worked out too:
 * with nothing changed, one signal sorts itself that way once in
 * choose(a + b, a) tries, and a band holds several signals (`signals`, counted
 * as runs of signal cells, a run wider than 20 MHz as several).
 */
export function compare(a, b) {
  const mean = L => L[0].map((_, k) => L.reduce((s, r) => s + r[k], 0) / L.length);
  const ma = mean(a).map(toDb), mb = mean(b).map(toDb), d = ma.map((x, k) => x - mb[k]);
  const floor = floorOf(ma.map((x, k) => Math.min(x, mb[k])));
  const signal = ma.map((x, k) => Number.isFinite(x) && Number.isFinite(mb[k]) && Math.max(x, mb[k]) >= floor + SIGNAL_DB);
  // among the signal cells, the largest rise that held in every reading; when none held, simply the largest
  const held = i => Math.min(...a.map(r => r[i])) > Math.max(...b.map(r => r[i]));
  let signals = 0, run = 0, k = -1, kHeld = -1;
  signal.forEach((on, i) => {
    if (!on) { run = 0; return; }
    if (run++ % SIGNAL_WIDTH_MHZ === 0) signals++;
    if (k < 0 || d[i] > d[k]) k = i;
    if (held(i) && (kHeld < 0 || d[i] > d[kHeld])) kHeld = i;
  });
  if (kHeld >= 0) k = kHeld;
  const chance = signals ? Math.min(1, signals / choose(a.length + b.length, a.length)) : 1;
  if (k < 0) return { cell: null, riseDb: null, separated: false, bandRiseDb: r1(median(d)), signals: 0, chance };
  return { cell: k, riseDb: r1(d[k]), separated: kHeld >= 0, bandRiseDb: r1(median(d)), signals, chance: Math.round(chance * 1000) / 1000 };
}

/** How many readings of each state bring the luck of `signals` signals down to MAX_CHANCE. */
export function readingsNeeded(signals) { let n = 2; while (signals / choose(2 * n, n) > MAX_CHANCE) n++; return n; }

/**
 * One band's verdict.
 *   follows   the signal is there in every A reading and gone in every B reading, too often to be luck
 *   likely    the same, but with so few readings that luck would do it more than one time in twenty
 *   slight    it follows, beyond luck, but by little
 *   unsteady  a large difference that did not hold in every reading
 *   none      there is a signal, and it does not follow the change
 *   quiet     no signal in the band to test with
 */
export function bandVerdict(a, b) {
  const c = compare(a, b), sure = c.chance <= MAX_CHANCE;
  const kind = c.riseDb == null ? 'quiet'
    : c.separated && c.riseDb >= FOLLOWS_DB ? (sure ? 'follows' : 'likely')
    : c.separated && c.riseDb >= SLIGHT_DB && sure ? 'slight'
    : c.riseDb >= FOLLOWS_DB ? 'unsteady' : 'none';
  return { ...c, kind, readings: [a.length, b.length], need: c.signals ? readingsNeeded(c.signals) : null };
}

/** All bands together: 'pass' | 'more' (too few readings, or promising but not yet beyond luck) | 'unclear' | 'fail' | 'quiet' (nothing to receive). */
export function antennaVerdict(bandVerdicts) {
  const has = k => bandVerdicts.some(v => v.kind === k);
  if (!bandVerdicts.length) return 'more';
  if (!has('follows') && bandVerdicts.some(v => v.readings && Math.min(...v.readings) < 2)) return 'more';      // one reading of a state settles nothing
  return has('follows') ? 'pass' : has('likely') ? 'more' : has('slight') || has('unsteady') ? 'unclear' : has('none') ? 'fail' : 'quiet';
}

/**
 * Where the antenna check stands, for the progress bar.
 *   states    the state of every reading taken so far, in order ('a', 'b', and 'board' which is not counted)
 *   verdicts  bandVerdict() of every band that has readings of both states
 *   overall   antennaVerdict() of those, or null
 * The target is the number of readings of each state that the earliest possible verdict takes: the smallest
 * `need` among the bands that are following so far. Once one band has passed, that is good enough, and the
 * target becomes what the bands still short of readings ('likely') would take.
 */
export function checkProgress(states, verdicts = [], overall = null) {
  const a = states.filter(s => s === 'a').length, b = states.filter(s => s === 'b').length;
  const passed = overall === 'pass', open = verdicts.filter(v => v.kind === 'likely'), heard = verdicts.filter(v => v.need);
  const pool = passed || open.length ? open : heard;
  const target = pool.length ? (passed ? Math.max : Math.min)(...pool.map(v => v.need)) : passed ? 0 : readingsNeeded(1);   // passed with nothing short of readings: no more are asked for
  const left = Math.max(0, target - a) + Math.max(0, target - b);
  return { a, b, target, left, next: a <= b ? 'a' : 'b', passed,
    hopeful: !verdicts.length || open.length > 0,                                               // nothing judged yet, or a band follows so far
    short: open.length,                                                                         // bands that follow so far and lack readings
    unsettled: verdicts.filter(v => v.kind !== 'follows' && v.kind !== 'quiet').length,         // every band with a signal that has not passed
    spent: !passed && left === 0 };                                                             // the readings are there, and nothing has passed
}

/** The tunings of a survey. */
export function surveyPoints(from, to, step) {
  if (![from, to, step].every(Number.isInteger)) throw new Error('Whole MHz, please.');
  if (from < FREQ_MIN || to > FREQ_MAX || to <= from) throw new Error(`From and to must lie in ${FREQ_MIN} to ${FREQ_MAX} MHz, to above from.`);
  if (step < 1 || (to - from) / step > 400) throw new Error('At most 400 steps: use a larger step or a shorter range.');
  const out = []; for (let f = from; f <= to; f += step) out.push(f); return out;
}

/**
 * Take a sweep at a gain, and lower the gain while samples hit full scale.
 * `sweep(gain)` resolves to { clipped, ... } or to null when it was stopped.
 * Resolves to the last sweep with the gain it was taken at and how often the gain was lowered.
 */
export async function settleGain(sweep, gain, min, { step = GAIN_STEP, tries = GAIN_TRIES } = {}) {
  let lowered = 0, r = await sweep(gain);
  while (r && r.clipped && lowered < tries && gain - step >= min) { gain -= step; lowered++; r = await sweep(gain); }
  return r && { ...r, gain, lowered };
}

/** Where a survey point that stood out is taken again: to the side its peak is on, so the peak stays in view. */
export const surveyRetune = row => row.mhz + (row.peakMHz < row.mhz ? -SURVEY_SHIFT_MHZ : SURVEY_SHIFT_MHZ);

/**
 * A survey point that stood out, judged against the same spot taken again from another tuning.
 * A signal on the air stays at its frequency when the receiver is retuned; something the receiver
 * makes itself stays at the same distance from the tuning, so it turns up at another frequency.
 *   still there at the same frequency            -> confirmed
 *   gone from there, and there at the same offset -> artifact: made by the receiver, not counted as a signal
 *   in neither place                              -> once: traffic that came and went; still a signal, seen one time of two
 * A wide signal covers both places and is confirmed, which is right.
 */
export function surveyConfirm(row, again) {
  const over = (f, reach) => { const k = Math.round((f - again.first) / CELL_MHZ); let top = -Infinity; for (let j = k - reach; j <= k + reach; j++) if (Number.isFinite(again.cellsDb[j])) top = Math.max(top, again.cellsDb[j]); return top - again.floorDb; };
  if (over(row.peakMHz, 1) >= SIGNAL_DB) return { ...row, confirmed: true };
  // The same offset from the new tuning, to the megahertz. Next to the middle of a capture the receiver's DC spur
  // would answer for anything, so a peak that close to its tuning cannot be judged this way and is left as seen once.
  const moved = row.peakMHz + (again.mhz - row.mhz);
  if (Math.abs(moved - again.mhz) >= 2 && over(moved, 0) >= SIGNAL_DB) return { ...row, standsOut: false, artefact: true };
  return { ...row, once: true };
}

/** One survey point from the spectra taken there (dB, shifted). */
export function surveyRow(mhz, spectra, rate, family) {
  const r = new BandReading({ first: mhz - MAX_HALF_MHZ, last: mhz + MAX_HALF_MHZ });
  for (const s of spectra) r.fold(mhz, s, rate);
  const s = summarize(r.band, r.linear());
  return { mhz, floorDb: s.floorDb, peakOverFloorDb: s.peakOverFloorDb, peakMHz: s.peakMHz, standsOut: s.peakOverFloorDb != null && s.peakOverFloorDb >= STANDS_OUT_DB, known: receives(family, mhz),
    first: r.band.first, cellsDb: s.cellsDb };   // the cells are for surveyConfirm; the page drops them from what it keeps
}

/**
 * The XIAO ESP32-C6's antenna switch, as Seeed documents it: GPIO3 low powers
 * the switch, GPIO14 then chooses the U.FL connector (high) or the antenna on
 * the board (low). Driven with the stock GPIO command, and only offered when
 * the board lists both pins as free. Other C6 boards wire these pins to other
 * things, so the page asks before touching them.
 */
export const XIAO_C6_SWITCH = { enable: 3, select: 14 };
export const SWITCH_STATES = {
  connector: [[3, '0'], [14, '1']],
  off: [[14, 'Z'], [3, '1']],
  board: [[3, '0'], [14, '0']],
  released: [[14, 'Z'], [3, 'Z']],          // as after power-up
};
export const hasXiaoC6Switch = (family, gpioPins) => family === 'C6' && [XIAO_C6_SWITCH.enable, XIAO_C6_SWITCH.select].every(p => gpioPins.some(g => g.pin === p));

// ---- board health (XW_HEALTH? of the ya-esp32-sdr receiver build) ----
/** Restarts that mean something went wrong, and what to do about each. */
export const BAD_RESETS = {
  crash: 'the firmware crashed',
  'interrupt-watchdog': 'the firmware hung and the interrupt watchdog restarted it',
  'task-watchdog': 'the firmware hung and the task watchdog restarted it',
  watchdog: 'a watchdog restarted it',
  brownout: 'the supply voltage dipped: try another cable or USB port, or a powered hub',
  'power-glitch': 'a glitch on the supply was detected: try another cable or USB port',
  'cpu-lockup': 'the processor locked up',
};
export const WARM_C = 70, HOT_C = 85, LOW_HEAP = 16384;
const span = ms => ms < 90e3 ? `${Math.round(ms / 1000)} s` : ms < 5400e3 ? `${Math.round(ms / 60e3)} min` : `${(ms / 3600e3).toFixed(1)} h`;

/** A health reply -> [{ level: 'ok' | 'warn' | 'fail' | 'info', text }]. Anything missing or odd is said, not guessed. */
export function healthFindings(h) {
  if (!h || typeof h !== 'object') return [{ level: 'fail', text: 'The board\'s health reply could not be read.' }];
  const out = [], add = (level, text) => out.push({ level, text }), num = k => typeof h[k] === 'number' && Number.isFinite(h[k]) ? h[k] : null;
  const up = num('uptime_ms'), reset = typeof h.reset === 'string' ? h.reset : null;
  if (reset && BAD_RESETS[reset]) add('warn', `Last restart: ${BAD_RESETS[reset]}${up != null ? `, ${span(up)} ago` : ''}.`);
  else add(reset ? 'ok' : 'warn', reset ? `Last restart: ${{ 'power-on': 'power was applied', usb: 'by USB (opening the port or flashing does this)', software: 'asked for by software', 'reset-pin': 'the reset button or pin', jtag: 'by the debugger' }[reset] || reset}${up != null ? `; up for ${span(up)}` : ''}.` : 'The board did not say why it last restarted.');
  const t = num('temp_c');
  if (h.temp_c === null) add('info', 'Chip temperature: not available on this board.');
  else if (h.temp_c === undefined) add('warn', 'The board did not report a temperature.');
  else if (t == null || t < -40 || t > 125) add('warn', `Chip temperature: ${JSON.stringify(h.temp_c)} is not believable; the sensor may not have started.`);
  else add(t >= HOT_C ? 'fail' : t >= WARM_C ? 'warn' : 'ok', `Chip temperature: ${t.toFixed(1)} °C${t >= HOT_C ? `, at the top of what the chip is rated for (${HOT_C} °C): give it air or unplug it` : t >= WARM_C ? ', warm: fine for a while, better with some air' : ''}. This is the inside of the chip, a good deal above the room.`);
  const free = num('heap_free'), low = num('heap_min');
  if (free != null) add(low != null && low < LOW_HEAP ? 'warn' : 'ok', `Memory: ${Math.round(free / 1024)} kB free${low != null ? `, never below ${Math.round(low / 1024)} kB since power-up${low < LOW_HEAP ? ', which is close to running out' : ''}` : ''}.`);
  const sent = num('captures_sent'), failed = num('send_failures');
  if (sent != null) add(failed ? 'warn' : 'ok', `Captures since power-up: ${sent} sent${failed ? `, ${failed} not delivered whole (cable, hub or a busy computer)` : ', none lost on the way out'}.`);
  return out;
}
