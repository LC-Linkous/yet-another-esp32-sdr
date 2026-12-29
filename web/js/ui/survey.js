// SPDX-License-Identifier: GPL-3.0-only
/**
 * Survey: one spectrum over a range far wider than a capture, built by
 * stepping the boards across it and stitching what they see.
 *
 *   planSurvey(range, boards)      which board steps where
 *   new Stitch(lo, hi)             the stitched spectrum: mean and max hold per quarter MHz,
 *                                  and for each channel how often it was busy
 *   channelTable / quietest        the channels of the range, ranked
 *   emitters                       what stands out of the max hold, and what it looks like
 *   OccupancyLog                   busy share per channel, a row a minute, for long runs
 *
 * What a survey is and is not. Each capture is a millisecond or so, and a
 * board looks at one step at a time, so a signal that comes and goes is
 * seen only if it is on while the board is there. The mean says how much
 * power was there on average over the looks taken; the max hold says what
 * was ever seen. "Looks like" is a guess from width and position, never
 * an identification. Levels are dBFS of the board that looked, at its gain.
 */
import { receives, RX_RANGES } from '../device/ranges.js';
import { BANDS } from '../plot/bands.js';

export const USABLE = 0.8;          // the middle four fifths of a capture is used; the edges are where the receiver's filter rolls off
export const MAX_SURVEY_RATE = 16e6; // surveys run at 16 MS/s or less: the receivers' own spur 7 to 8 MHz off centre then falls outside what is used
export const BIN_MHZ = 0.25;
export const BUSY_DB = 10;          // a channel is busy in a capture when its power is this far above that capture's floor

const FPV = [['R1', 5658], ['R2', 5695], ['R3', 5732], ['R4', 5769], ['R5', 5806], ['R6', 5843], ['R7', 5880], ['R8', 5917], ['F1', 5740], ['F2', 5760], ['F3', 5780], ['F4', 5800], ['F5', 5820], ['F6', 5840], ['F7', 5860], ['F8', 5880],
  ['A8', 5725], ['A7', 5745], ['A6', 5765], ['A5', 5785], ['A4', 5805], ['B1', 5733], ['B2', 5752], ['B3', 5771], ['B4', 5790], ['B5', 5809], ['E1', 5705], ['E2', 5685], ['E3', 5665], ['E4', 5645]];
export const RANGES = [
  { id: 'ism24', label: '2.4 GHz band, 2400 to 2484 MHz', lo: 2400, hi: 2484 },
  { id: 'wide24', label: 'Around 2.4 GHz, 2300 to 2600 MHz', lo: 2300, hi: 2600 },
  { id: 'wifi5', label: '5 GHz Wi-Fi, 5170 to 5330 MHz (ESP32-C5)', lo: 5170, hi: 5330 },
  { id: 'fpv58', label: '5.8 GHz video channels, 5645 to 5805 MHz (ESP32-C5)', lo: 5645, hi: 5805 },
  { id: 'chip', label: 'Everything the selected board receives', lo: null, hi: null },
  { id: 'custom', label: 'Custom range…', lo: null, hi: null },
];
/** The widest stretch a chip family has been seen to receive, for the "everything" range. Unknown chips get the 2.4 GHz band. */
export function chipRange(family) { const r = RX_RANGES[family]; return r ? { lo: r[0][0], hi: r[0][1] } : { lo: 2400, hi: 2484 }; }

/** The rate a board surveys at: its highest rate that is no more than 16 MS/s (its lowest, if it has none). */
export function surveyRate(rates) { const ok = rates.filter(r => r <= MAX_SURVEY_RATE); return ok.length ? Math.max(...ok) : Math.min(...rates); }

/**
 * @param range   { lo, hi } MHz
 * @param boards  [{ id, family, rates: [Hz] }]
 * @returns { ok, why, steps: { id: { rate, centres: [MHz] } }, notes }
 *   The range is cut into equal shares, one per board that can receive there; each board steps across its share.
 */
export function planSurvey(range, boards) {
  const lo = Math.round(range.lo), hi = Math.round(range.hi), notes = [];
  if (!(hi > lo) || lo < 100 || hi > 6000) return { ok: false, why: 'The range needs a lower and an upper frequency between 100 and 6000 MHz.', steps: {}, notes };
  if (hi - lo > 1200) return { ok: false, why: 'A survey covers at most 1200 MHz: choose a narrower range.', steps: {}, notes };
  // a board takes part if its chip has been seen to receive at least the middle of the range (unknown chips are not refused)
  const can = boards.filter(b => b.rates?.length && (receives(b.family, (lo + hi) / 2) !== false || receives(b.family, lo) !== false || receives(b.family, hi) !== false));
  for (const b of boards) if (!can.includes(b)) notes.push(`${b.id} sits this out: its chip has not been seen to receive this range`);
  if (!can.length) return { ok: false, why: 'None of these boards has been seen to receive this range.', steps: {}, notes };
  const steps = {}, share = (hi - lo) / can.length;
  can.forEach((b, i) => {
    const rate = surveyRate(b.rates), step = rate / 1e6 * USABLE, a = lo + i * share, z = a + share, n = Math.max(1, Math.ceil((z - a) / step)), centres = [];
    for (let k = 0; k < n; k++) { const c = Math.round(a + (z - a) * (k + 0.5) / n); if (receives(b.family, c) !== false) centres.push(c); }
    if (centres.length < n) notes.push(`${b.id} skips ${n - centres.length} step${n - centres.length === 1 ? '' : 's'} outside what its chip receives`);
    if (centres.length) steps[b.id] = { rate, centres };
  });
  if (!Object.keys(steps).length) return { ok: false, why: 'No step of this range is inside what these boards receive.', steps: {}, notes };
  return { ok: true, why: null, steps, notes };
}

/** The channels worth a row in a range: Wi-Fi, 802.15.4 and the BLE advertising channels on 2.4 GHz, Wi-Fi on 5 GHz, video channels on 5.8 GHz. */
export function channelsIn(lo, hi) {
  const out = [], inside = c => c.mhz - c.width / 2 >= lo && c.mhz + c.width / 2 <= hi;
  for (const c of BANDS.wifi.channels) if (inside(c)) out.push({ set: 'Wi-Fi', name: `Wi-Fi ${c.ch}`, ch: c.ch, mhz: c.mhz, width: c.width, key: !!c.key });
  for (const c of BANDS.z154.channels) if (inside(c)) out.push({ set: '802.15.4', name: `15.4 ch ${c.ch}`, ch: c.ch, mhz: c.mhz, width: c.width, key: true });
  for (const c of BANDS.ble.channels) if (c.key && inside(c)) out.push({ set: 'BLE', name: `BLE ${c.ch}`, ch: c.ch, mhz: c.mhz, width: c.width, key: true });
  for (const c of BANDS.wifi5.channels) if (inside(c)) out.push({ set: 'Wi-Fi 5 GHz', name: `Wi-Fi ${c.ch}`, ch: c.ch, mhz: c.mhz, width: c.width, key: true });
  for (const [name, mhz] of FPV) if (mhz - 9 >= lo && mhz + 9 <= hi) out.push({ set: 'video', name: `video ${name}`, ch: name, mhz, width: 18, key: true });
  return out;
}

const lin = db => 10 ** (db / 10), dB = p => 10 * Math.log10(Math.max(p, 1e-20));

export class Stitch {
  constructor(lo, hi, channels = channelsIn(lo, hi)) {
    this.lo = lo; this.hi = hi; this.n = Math.max(1, Math.round((hi - lo) / BIN_MHZ));
    this.sum = new Float64Array(this.n); this.count = new Uint32Array(this.n); this.max = new Float32Array(this.n).fill(-Infinity);
    this.channels = channels.map(c => ({ ...c, seen: 0, busy: 0, sum: 0, max: -Infinity }));
    this.captures = 0; this.by = new Map();
  }
  /** One capture: bins in dBFS, lowest frequency first. Only the middle of it is used, and never the centre bin (the receiver's own DC). */
  add(bins, centreMHz, rateHz, board = null) {
    const n = bins.length, span = rateHz / 1e6, f0 = centreMHz - span / 2, half = span / 2 * USABLE, dc = n >> 1;
    const cell = new Float64Array(this.n), cells = new Uint16Array(this.n); let a = this.n, z = -1;
    for (let k = 0; k < n; k++) {
      const f = f0 + k * span / n; if (Math.abs(f - centreMHz) > half || Math.abs(k - dc) <= 1) continue;
      const g = Math.floor((f - this.lo) / BIN_MHZ); if (g < 0 || g >= this.n) continue;
      cell[g] += lin(bins[k]); cells[g]++; if (g < a) a = g; if (g > z) z = g;
    }
    if (z < a) return false;
    for (let g = a; g <= z; g++) if (cells[g]) { const p = cell[g] / cells[g]; this.sum[g] += p; this.count[g]++; const d = dB(p); if (d > this.max[g]) this.max[g] = d; }
    // power in each channel this capture looked at, against this capture's floor
    // The floor is the lower of this capture's own and the whole survey's so far: a Wi-Fi signal can fill a whole
    // capture, and then the capture by itself has no floor to measure against.
    if (this.captures % 40 === 0) { const f = this.floor(); this._floor = f == null ? Infinity : lin(f); }
    const sorted = Float32Array.from(bins).sort(), floor = Math.min(lin(sorted[Math.floor(n * 0.2)]), this._floor ?? Infinity);
    for (const c of this.channels) {
      // a channel that fits in a capture must be wholly inside it; one wider than a capture (Wi-Fi) counts when the
      // capture holds a good part of it, and is judged on that part
      const from = Math.max(c.mhz - c.width / 2, centreMHz - half), to = Math.min(c.mhz + c.width / 2, centreMHz + half);
      if (to - from < (c.width <= 2 * half ? c.width - 1e-9 : half)) continue;
      const g0 = Math.max(0, Math.floor((from - this.lo) / BIN_MHZ)), g1 = Math.min(this.n, Math.ceil((to - this.lo) / BIN_MHZ)); let p = 0, m = 0;
      for (let g = g0; g < g1; g++) if (cells[g]) { p += cell[g] / cells[g]; m++; }
      if (!m) continue; p /= m;
      c.seen++; c.sum += p; if (p > floor * lin(BUSY_DB)) c.busy++; const d = dB(p); if (d > c.max) c.max = d;
    }
    this.captures++; if (board != null) this.by.set(board, (this.by.get(board) || 0) + 1);
    return true;
  }
  /** The mean, in dBFS, per quarter MHz; NaN where nothing has looked yet. */
  mean() { const out = new Float32Array(this.n); for (let g = 0; g < this.n; g++) out[g] = this.count[g] ? dB(this.sum[g] / this.count[g]) : NaN; return out; }
  /** Share of the range looked at at least once. */
  covered() { let c = 0; for (let g = 0; g < this.n; g++) if (this.count[g]) c++; return c / this.n; }
  mhz(g) { return this.lo + (g + 0.5) * BIN_MHZ; }
  /** One row per channel that has been looked at: { name, set, mhz, looks, busy (0..1), meanDb, maxDb }. */
  channelTable() { return this.channels.filter(c => c.seen).map(c => ({ name: c.name, set: c.set, ch: c.ch, mhz: c.mhz, width: c.width, key: c.key, looks: c.seen, busy: c.busy / c.seen, meanDb: +dB(c.sum / c.seen).toFixed(1), maxDb: +c.max.toFixed(1) })); }
  /** The floor of the stitched mean: its 20th percentile. */
  floor() { const m = Array.from(this.mean()).filter(Number.isFinite).sort((a, b) => a - b); return m.length ? m[Math.floor(m.length * 0.2)] : null; }
  csv() { const m = this.mean(), rows = ['mhz,mean_dbfs,max_dbfs,looks']; for (let g = 0; g < this.n; g++) if (this.count[g]) rows.push(`${this.mhz(g).toFixed(3)},${m[g].toFixed(1)},${this.max[g].toFixed(1)},${this.count[g]}`); return rows.join('\n') + '\n'; }
}

export const MIN_LOOKS = 5;          // a channel looked at fewer times than this is not ranked
/**
 * The quietest channels of each kind, for choosing one: least often busy first, then lowest mean.
 * Wi-Fi is ranked among 1, 6 and 11 only (the others overlap them); 802.15.4 among all sixteen.
 * Returns [{ set, best: [rows], worst: row }] for the sets with enough looks.
 */
export function quietest(table, top = 3) {
  const out = [];
  for (const set of ['Wi-Fi', '802.15.4', 'Wi-Fi 5 GHz', 'video']) {
    const rows = table.filter(r => r.set === set && r.looks >= MIN_LOOKS && (set !== 'Wi-Fi' || [1, 6, 11].includes(r.ch)));
    if (rows.length < 2) continue;
    const ranked = [...rows].sort((a, b) => a.busy - b.busy || a.meanDb - b.meanDb);
    out.push({ set, best: ranked.slice(0, Math.min(top, ranked.length - 1)), worst: ranked[ranked.length - 1] });
  }
  return out;
}
export function quietestText(table) {
  const pc = r => `${Math.round(r.busy * 100)} %`;
  return quietest(table).map(q => `${q.set}: quietest ${q.best.map(r => `${r.ch} (busy ${pc(r)})`).join(', ')}; busiest ${q.worst.ch} (${pc(q.worst)})`).join(' · ');
}

/**
 * What stands out of the max hold: stretches at least `aboveDb` over the floor, with a guess at what each is.
 * Returns [{ lo, hi, width, peakDb, peakMHz, steady, looksLike }] strongest first.
 */
export function emitters(stitch, { aboveDb = 12, limit = 12 } = {}) {
  const floor = stitch.floor(); if (floor == null) return [];
  const mean = stitch.mean(), out = []; let run = null;
  const close = g => { if (run) { run.hi = stitch.lo + g * BIN_MHZ; out.push(run); run = null; } };
  for (let g = 0; g < stitch.n; g++) {
    const up = stitch.count[g] && stitch.max[g] > floor + aboveDb;
    if (up) { if (!run) run = { lo: stitch.lo + g * BIN_MHZ, peakDb: -Infinity, peakMHz: 0, over: 0, cells: 0 }; if (stitch.max[g] > run.peakDb) { run.peakDb = stitch.max[g]; run.peakMHz = stitch.mhz(g); } run.cells++; if (stitch.max[g] - mean[g] < 4) run.over++; }          // steady: the mean is close under the max, so it was there on most looks
    else if (run && !(g + 1 < stitch.n && stitch.count[g + 1] && stitch.max[g + 1] > floor + aboveDb)) close(g);       // a one-cell dip does not split a signal
  }
  close(stitch.n);
  return out.map(r => { const width = +(r.hi - r.lo).toFixed(2), steady = r.over / r.cells > 0.6; return { lo: r.lo, hi: r.hi, width, peakDb: +r.peakDb.toFixed(1), peakMHz: +r.peakMHz.toFixed(2), steady, looksLike: looksLike(r.lo, r.hi, width, steady) }; })
    .sort((a, b) => b.peakDb - a.peakDb).slice(0, limit);
}
function looksLike(lo, hi, width, steady) {
  const mid = (lo + hi) / 2, nearest = (list, tol) => list.map(c => ({ c, d: Math.abs(c.mhz - mid) })).filter(x => x.d <= tol).sort((a, b) => a.d - b.d)[0]?.c;
  if (width >= 14 && width <= 26) { const w = nearest(mid > 4900 ? BANDS.wifi5.channels : BANDS.wifi.channels, 4); if (w) return `Wi-Fi on channel ${w.ch}`; if (mid > 5600) return 'analogue video, or Wi-Fi off the usual channels'; return 'something about as wide as Wi-Fi, off the usual channels'; }
  if (width > 26) return mid > 2400 && mid < 2500 && !steady ? 'several overlapping signals, or a wide one such as a microwave oven' : 'a wide signal, or several side by side';
  if (width >= 0.75 && width <= 3.5) {
    const b = nearest(BANDS.ble.channels.filter(c => c.key), 1), z = nearest(BANDS.z154.channels, 1);
    if (b && !steady) return `BLE advertising on channel ${b.ch}`; if (z) return `802.15.4 (Zigbee or Thread) on channel ${z.ch}`;
    if (mid >= 2400 && mid <= 2484) return steady ? 'a narrowband signal that stays on' : 'Bluetooth or another hopping signal caught on one frequency';
    return 'a narrowband signal';
  }
  if (width < 0.75) return steady ? 'a steady carrier: a tone, or a spur made by a receiver' : 'a narrow signal that comes and goes';
  // between a narrowband signal and a full Wi-Fi channel: often the middle of a Wi-Fi signal too weak for its skirts to show
  const w = nearest(mid > 4900 ? BANDS.wifi5.channels : BANDS.wifi.channels, 3);
  return w && width >= 8 ? `Wi-Fi on channel ${w.ch}, if only its middle is above the floor` : 'nothing the page has a name for';
}

/** Busy share per channel over time: one row a minute, for runs of hours. Kept to a day. */
export class OccupancyLog {
  constructor(everyS = 60, keep = 1440) { this.everyS = everyS; this.keep = keep; this.rows = []; this.last = null; this.base = new Map(); }
  /** Call often with the stitch's channel rows and the time (s). A row is written when a minute has passed, holding that minute's share. */
  note(stitch, t) {
    const now = new Map(stitch.channels.map(c => [c.name, { seen: c.seen, busy: c.busy }]));
    if (this.last == null) { this.last = t; this.base = now; return null; }
    if (t - this.last < this.everyS) return null;
    const row = { t, channels: {} };
    for (const [name, v] of now) { const b = this.base.get(name) || { seen: 0, busy: 0 }, looks = v.seen - b.seen; if (looks > 0) row.channels[name] = { looks, busy: +((v.busy - b.busy) / looks).toFixed(3) }; }
    this.rows.push(row); if (this.rows.length > this.keep) this.rows.shift();
    this.last = t; this.base = now; return row;
  }
  csv() {
    const names = [...new Set(this.rows.flatMap(r => Object.keys(r.channels)))];
    return ['time,' + names.map(n => `"${n} busy %"`).join(','), ...this.rows.map(r => new Date(r.t * 1000).toISOString() + ',' + names.map(n => (r.channels[n] ? Math.round(r.channels[n].busy * 100) : '')).join(','))].join('\n') + '\n';
  }
}
