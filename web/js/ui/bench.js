// SPDX-License-Identifier: GPL-3.0-only
/**
 * Measurements that use a board which transmits: the test tone (a steady
 * carrier at a set frequency and attenuation) and the signal source
 * (numbered test packets). This module is the arithmetic; the page runs
 * the boards.
 *
 *   tonePeak / settle        find the tone in one capture's spectrum; the middle of several
 *   gainTable                receiver gain index -> real dB, from the tone's level at each index
 *   passband                 the receiver's response across its span, from the tone at set offsets
 *   sweepAgainst             a sweep across the band, against a kept reference sweep
 *   catchTable               signal source packets: what share each board caught, and how strong
 *   identify                 which transmitting image answered INFO
 *
 * None of it is absolute. The tone board's output is not calibrated, so
 * levels are differences: between gain settings, between frequencies,
 * between boards, between before and after. Frequency offsets are the
 * receiver's crystal against the tone board's, not against a standard.
 */
import { sourceOf, sequenceStats } from '../decode/xwsource.js';

export const TONE_MIN_MHZ = 2402, TONE_MAX_MHZ = 2480, TONE_STEP_MHZ = 2, TONE_MAX_ATTEN_DB = 40;
export const TUNE_OFF_MHZ = 1;       // receivers are tuned this far above the tone, so it stays clear of their own center spike
export const MIN_SNR_DB = 10;        // a peak less than this over the floor is not taken for the tone

/** Which transmitting image answered INFO: { kind: 'tone' | 'source', version, chip, id } or null. */
export function identify(info) {
  let m = /^XWTONE (\d+) (\S+)/.exec(info || ''); if (m) return { kind: 'tone', version: Number(m[1]), chip: m[2], id: null };
  m = /^XWSRC (\d+) (\S+)(?: (\d+))?/.exec(info || ''); if (m) return { kind: 'source', version: Number(m[1]), chip: m[2], id: m[3] == null ? null : Number(m[3]) };
  return null;
}
/** The tone board's command for a carrier (the same line the Firmware page's Test tone tab sends). */
export const toneCommand = (mhz, attenDb) => `TONE MHZ ${mhz} ${Math.round(attenDb * 4)}`;
/** The nearest frequency the tone board can make: even MHz, 2402 to 2480. */
export const toneGrid = mhz => Math.min(TONE_MAX_MHZ, Math.max(TONE_MIN_MHZ, Math.round(mhz / 2) * 2));

const lin = db => 10 ** (db / 10), dB = p => 10 * Math.log10(Math.max(p, 1e-20));
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

/**
 * The tone in one capture. bins: dBFS, lowest frequency first. Looks within `searchMHz` of where it should be.
 * Returns { found, levelDb (power in the peak and its two neighbors each side), mhz, offsetKHz (found minus expected),
 * floorDb, snrDb }. `found` is false when nothing there stands MIN_SNR_DB over the floor.
 */
export function tonePeak(bins, centreMHz, rateHz, expectMHz, { searchMHz = 0.6 } = {}) {
  const n = bins.length, span = rateHz / 1e6, perBin = span / n, at = f => (f - (centreMHz - span / 2)) / perBin, dc = n >> 1;      // bin k is centered on (lowest frequency + k bins): bin n/2 is the center
  const a = Math.max(1, Math.floor(at(expectMHz - searchMHz))), z = Math.min(n - 2, Math.ceil(at(expectMHz + searchMHz)));
  const sorted = Float32Array.from(bins).sort(), floorDb = sorted[Math.floor(n * 0.2)];
  let k = -1; for (let i = a; i <= z; i++) if (Math.abs(i - dc) > 1 && (k < 0 || bins[i] > bins[k])) k = i;
  if (k < 0) return { found: false, levelDb: null, mhz: null, offsetKHz: null, floorDb: +floorDb.toFixed(1), snrDb: null };
  let p = 0; for (let i = Math.max(0, k - 2); i <= Math.min(n - 1, k + 2); i++) p += lin(bins[i]);
  // where between bins the peak sits: a parabola through the top three, in dB
  const l = bins[k - 1], c = bins[k], r = bins[k + 1], den = l - 2 * c + r, frac = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0;
  const mhz = centreMHz - span / 2 + (k + frac) * perBin, levelDb = dB(p), snrDb = levelDb - floorDb;
  return { found: snrDb >= MIN_SNR_DB, levelDb: +levelDb.toFixed(2), mhz: +mhz.toFixed(4), offsetKHz: +((mhz - expectMHz) * 1000).toFixed(1), floorDb: +floorDb.toFixed(1), snrDb: +snrDb.toFixed(1) };
}
/** The middle of several captures' readings of the same tone. found: in more than half of them. */
export function settle(peaks) {
  const ok = peaks.filter(p => p.found);
  if (ok.length * 2 <= peaks.length || !ok.length) return { found: false, levelDb: null, offsetKHz: null, floorDb: median(peaks.map(p => p.floorDb)), snrDb: null, looks: peaks.length };
  const lv = ok.map(p => p.levelDb);
  return { found: true, levelDb: +median(lv).toFixed(2), offsetKHz: +median(ok.map(p => p.offsetKHz)).toFixed(1), floorDb: +median(ok.map(p => p.floorDb)).toFixed(1), snrDb: +median(ok.map(p => p.snrDb)).toFixed(1), spreadDb: +(Math.max(...lv) - Math.min(...lv)).toFixed(2), looks: peaks.length };
}

/**
 * Gain index against real dB. points: [{ x (gain index), found, levelDb, floorDb }] in rising order.
 * Returns { rows: [{ gain, levelDb, stepDb (per index, from the row before), floorDb, snrDb, state }], dbPerStep, from, to, rangeDb, note }
 *   state: 'ok' | 'weak' (tone not clear of the floor) | 'steep' (a step far larger than the rest: the tone was still coming out of the floor) | 'flat' (the level stopped following the gain: compressed, or the gain did not change)
 * dbPerStep is the middle of the steps that behaved; from/to bound the stretch of indices that did.
 */
export function gainTable(points) {
  const rows = points.map((p, i) => { const prev = points[i - 1], ok = p.found && prev?.found; return { gain: p.x, levelDb: p.found ? p.levelDb : null, stepDb: ok ? +((p.levelDb - prev.levelDb) / (p.x - prev.x)).toFixed(2) : null, floorDb: p.floorDb ?? null, snrDb: p.found ? p.snrDb : null, state: p.found ? 'ok' : 'weak' }; });
  const steps = rows.map(r => r.stepDb).filter(s => s != null && s > 0.05), typical = median(steps);
  if (typical == null) return { rows, dbPerStep: null, from: null, to: null, rangeDb: null, note: rows.some(r => r.state === 'ok') ? 'The tone was found, but its level did not rise with the gain index anywhere.' : 'The tone was not found at any gain. Check that the tone board is transmitting and near.' };
  for (const r of rows) if (r.stepDb != null) { if (r.stepDb < typical * 0.7) r.state = 'flat'; else if (r.stepDb > typical * 1.5) r.state = 'steep'; }   // steep: a step far larger than the rest, as when the tone is climbing out of the floor
  // the longest run of indices whose steps behaved
  let best = null, run = null;
  rows.forEach((r, i) => { const good = r.state === 'ok'; if (good) { if (!run) run = { a: i, z: i }; run.z = i; if (!best || run.z - run.a > best.z - best.a) best = { ...run }; } else run = null; });
  const from = rows[best.a], to = rows[best.z], used = rows.slice(best.a + 1, best.z + 1).map(r => r.stepDb).filter(s => s != null);
  const dbPerStep = used.length ? +median(used).toFixed(2) : +typical.toFixed(2), top = rows.findIndex((r, i) => i > best.z && r.state === 'flat');
  return { rows, dbPerStep, from: from.gain, to: to.gain, rangeDb: +(to.levelDb - from.levelDb).toFixed(1),
    note: `One gain index is ${dbPerStep} dB, from index ${from.gain} to ${to.gain} (${(to.levelDb - from.levelDb).toFixed(1)} dB in all).` + (top >= 0 ? ` From index ${rows[top].gain} the level stops following: the receiver is compressing at this tone level, or the index has no further effect.` : '') + (best.a > 0 ? ` Below index ${from.gain} the readings are not usable: the tone is too close to the floor there.` : '') };
}

/**
 * The receiver's response across its span. points: [{ x (tone's offset from the receiver's center, MHz), found, levelDb }].
 * Returns { rows: [{ offsetMHz, relDb }], width3Db (MHz, null if the edges were not reached), rippleDb (over the middle half), tiltDb, note }
 */
export function passband(points, rateHz) {
  const ok = points.filter(p => p.found).sort((a, b) => a.x - b.x); if (ok.length < 4) return { rows: [], width3Db: null, rippleDb: null, tiltDb: null, note: 'The tone was found at too few offsets to draw a response.' };
  const span = rateHz / 1e6, mid = ok.filter(p => Math.abs(p.x) <= span / 4), ref = median((mid.length ? mid : ok).map(p => p.levelDb));
  const rows = ok.map(p => ({ offsetMHz: p.x, relDb: +(p.levelDb - ref).toFixed(2) }));
  const edge = side => { const half = rows.filter(r => Math.sign(r.offsetMHz) === side).sort((a, b) => Math.abs(a.offsetMHz) - Math.abs(b.offsetMHz)); for (let i = 1; i < half.length; i++) if (half[i].relDb <= -3 && half[i - 1].relDb > -3) { const a = half[i - 1], b = half[i]; return a.offsetMHz + (b.offsetMHz - a.offsetMHz) * (-3 - a.relDb) / (b.relDb - a.relDb); } return null; };
  const lo = edge(-1), hi = edge(1), inner = rows.filter(r => Math.abs(r.offsetMHz) <= span / 4).map(r => r.relDb);
  const rippleDb = inner.length ? +(Math.max(...inner) - Math.min(...inner)).toFixed(2) : null, nearest = x => rows.reduce((a, b) => (Math.abs(b.offsetMHz - x) < Math.abs(a.offsetMHz - x) ? b : a)), first = nearest(-span / 4), last = nearest(span / 4);
  const tiltDb = first !== last ? +(last.relDb - first.relDb).toFixed(2) : null,          // across the middle half, a quarter of the span either side
  width3Db = lo != null && hi != null ? +(hi - lo).toFixed(2) : null;
  return { rows, width3Db, rippleDb, tiltDb, lowEdge: lo == null ? null : +lo.toFixed(2), highEdge: hi == null ? null : +hi.toFixed(2),
    note: (width3Db != null ? `The response is 3 dB down at ${lo.toFixed(1)} and +${hi.toFixed(1)} MHz: ${width3Db} MHz wide, of a ${span} MHz span.` : 'The response did not fall 3 dB within the offsets tried.') + (rippleDb != null ? ` Over the middle half it varies by ${rippleDb} dB.` : '') };
}

/** A sweep against a kept reference: [{ x, levelDb }] each. Returns [{ x, deltaDb }] where both found the tone. */
export function sweepAgainst(sweep, reference) {
  const ref = new Map(reference.filter(p => p.found).map(p => [p.x, p.levelDb]));
  return sweep.filter(p => p.found && ref.has(p.x)).map(p => ({ x: p.x, deltaDb: +(p.levelDb - ref.get(p.x)).toFixed(2) }));
}
/** A sweep in words: the range of levels, and against a reference the middle and range of the difference. */
export function sweepNote(sweep, delta = null) {
  const ok = sweep.filter(p => p.found); if (!ok.length) return 'The tone was not found at any frequency.';
  const lv = ok.map(p => p.levelDb), lost = sweep.length - ok.length, lo = ok.reduce((a, b) => (b.levelDb < a.levelDb ? b : a)), hi = ok.reduce((a, b) => (b.levelDb > a.levelDb ? b : a));
  let s = `Level from ${Math.min(...lv).toFixed(1)} dBFS (at ${lo.x} MHz) to ${Math.max(...lv).toFixed(1)} dBFS (at ${hi.x} MHz), ${(Math.max(...lv) - Math.min(...lv)).toFixed(1)} dB across the band.`;
  if (lost) s += ` Not found at ${lost} of ${sweep.length} frequencies.`;
  if (delta?.length) { const d = delta.map(p => p.deltaDb); s += ` Against the reference: ${median(d) >= 0 ? '+' : ''}${median(d).toFixed(1)} dB in the middle, from ${Math.min(...d).toFixed(1)} to ${Math.max(...d).toFixed(1)} dB.`; }
  return s;
}

/** Tone frequencies for a sweep, and offsets for a passband at a rate (the middle 90 % of the span, leaving out the center). */
export const sweepFrequencies = (lo = TONE_MIN_MHZ, hi = TONE_MAX_MHZ, step = TONE_STEP_MHZ) => { const out = []; for (let f = toneGrid(lo); f <= toneGrid(hi); f += step) out.push(f); return out; };
export function passbandOffsets(rateHz, count = 18) { const half = rateHz / 2e6 * 0.9, out = []; for (let i = 0; i < count; i++) { const x = +(-half + 2 * half * i / (count - 1)).toFixed(2); if (Math.abs(x) >= 0.4) out.push(x); } return out; }
export function gainSteps(min, max, step = 1, count = 16) { const by = Math.max(step, Math.ceil((max - min) / (count - 1) / step) * step), out = []; for (let g = min; g <= max; g += by) out.push(g); if (out[out.length - 1] !== max) out.push(max); return out; }

/**
 * Signal source packets, per source and board. A burst receiver is listening a few percent of the time, so the
 * share caught is mostly that; what is worth reading is one board against another on the same source.
 * packets: decoded packets (each may carry `heard`: every board that decoded it).
 * Returns [{ source (id), kind, board, seen, sent (the span of sequence numbers), share, levelDb (median), againstBest (dB) }]
 */
export function catchTable(packets) {
  const groups = new Map();
  for (const p of packets) {
    const r = sourceOf({ raw: p.raw, decoder: p._decoder || p.decoder }); if (!r) continue;
    for (const h of p.heard?.length ? p.heard : [{ board: p.board ?? null, rssiDbfs: p.rssiDbfs }]) {
      const key = `${r.id}|${r.kind}|${h.board ?? ''}`; let g = groups.get(key);
      if (!g) groups.set(key, g = { source: r.id, kind: r.kind, board: h.board ?? null, seqs: [], levels: [], bits: r.seqBits ?? 32, powerDbm: r.powerDbm });
      g.seqs.push(r.seq); if (h.rssiDbfs != null) g.levels.push(h.rssiDbfs);
    }
  }
  const rows = [...groups.values()].map(g => { const s = sequenceStats(g.seqs, g.bits); return { source: g.source, kind: g.kind, board: g.board, seen: s.seen, sent: s.span, share: s.share, levelDb: g.levels.length ? +median(g.levels).toFixed(1) : null, powerDbm: g.powerDbm }; });
  for (const r of rows) { const same = rows.filter(o => o.source === r.source && o.kind === r.kind && o.levelDb != null), best = same.length ? Math.max(...same.map(o => o.levelDb)) : null; r.againstBest = best == null || r.levelDb == null ? null : +(r.levelDb - best).toFixed(1); }
  return rows.sort((a, b) => a.source - b.source || a.kind.localeCompare(b.kind) || String(a.board).localeCompare(String(b.board)));
}
