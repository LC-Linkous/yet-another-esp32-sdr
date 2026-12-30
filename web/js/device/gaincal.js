// SPDX-License-Identifier: GPL-3.0-only
/**
 * Gain index into relative dB, for one board.
 *
 * A receiver's gain setting is an index into the chip's gain table, not dB, and nothing says the steps are equal.
 * With a steady tone on the air the page can measure them: capture the tone at every index and note its level.
 * One tone level cannot cover the whole table (at low gain the tone is in the floor, at high gain it overloads
 * the receiver), so the walk is repeated with the tone turned down by known amounts, and each step between two
 * neighboring indices is taken from every walk in which both ends were usable. A real gain step is the same
 * whatever the tone's level; compression is not. So where the walks agree on a step it is trusted, and where
 * they do not it is flagged.
 *
 * The result is relative: dB against one reference index of the same board. It is not dBm, since nothing here
 * knows the power at the antenna, and it is not comparable between boards.
 *
 *   stitchGain(walks)                 the table, from the walks
 *   relDb(cal, index)                 dB of an index against the reference index (null outside the table)
 *   referLevel(cal, levelDb, used)    a level as it would have read at the reference index
 *   calKey / loadCals / saveCal / forgetCal   kept in the browser per board
 */
export const GAINCAL_FORMAT = 1;
export const GAINCAL_ATTENS = [40, 30, 20, 10, 0];       // tone attenuations walked, dB: weakest tone first, so an overload shows last
export const MIN_SNR_DB = 12;                             // a tone less than this over the floor reads high (the floor adds to it)
export const CEILING_DBFS = -8;                           // a tone above this is too near full scale to trust
export const AGREE_DB = 1.5;                              // walks that differ by more than this on one step do not agree
const STORE = 'ya-esp32-sdr.gaincal';
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const r2 = v => +v.toFixed(2);

/**
 * walks: [{ attenDb, points: [{ x (gain index), found, levelDb, snrDb }] }], every walk over the same indices.
 * Returns null when no step could be measured, else
 *   { format, indices: [...], relDb: [...] (same order, against refIndex), state: [...] per index, refIndex,
 *     steps: [{ from, to, db, walks, spreadDb, state }], measured (count of steps), estimated, disagree,
 *     typicalStepDb, rangeDb, from, to (the stretch of indices reached by measured steps), note }
 * A step's state: 'measured' (two or more walks agree), 'single' (one walk only), 'disagree' (walks differ: the
 * middle one is used), 'estimated' (no walk had both ends usable: the typical step is assumed).
 * An index's state is the worst state of the steps between it and the reference index.
 */
export function stitchGain(walks, { minSnrDb = MIN_SNR_DB, ceilingDbfs = CEILING_DBFS, agreeDb = AGREE_DB } = {}) {
  const indices = [...new Set(walks.flatMap(w => w.points.map(p => p.x)))].sort((a, b) => a - b);
  if (indices.length < 2) return null;
  const usable = p => p && p.found && Number.isFinite(p.levelDb) && (p.snrDb == null || p.snrDb >= minSnrDb) && p.levelDb <= ceilingDbfs;
  const at = walks.map(w => new Map(w.points.map(p => [p.x, p])));
  const steps = [];
  for (let i = 1; i < indices.length; i++) {
    const a = indices[i - 1], b = indices[i], seen = [];
    for (const m of at) { const p = m.get(a), q = m.get(b); if (usable(p) && usable(q)) seen.push(q.levelDb - p.levelDb); }
    if (!seen.length) { steps.push({ from: a, to: b, db: null, walks: 0, spreadDb: null, state: 'estimated' }); continue; }
    const spread = Math.max(...seen) - Math.min(...seen);
    steps.push({ from: a, to: b, db: r2(median(seen)), walks: seen.length, spreadDb: r2(spread), state: seen.length === 1 ? 'single' : spread > agreeDb ? 'disagree' : 'measured' });
  }
  const known = steps.filter(s => s.db != null);
  if (!known.length) return null;
  // the typical step, per index of distance, fills the steps no walk reached
  const typical = median(known.map(s => s.db / (s.to - s.from)));
  for (const s of steps) if (s.db == null) s.db = r2(typical * (s.to - s.from));
  // the reference index: the middle of the longest stretch of steps that were measured, so most indices are a short way from it
  let best = null, run = null;
  steps.forEach((s, i) => { if (s.state !== 'estimated') { run = run ? { a: run.a, z: i } : { a: i, z: i }; if (!best || run.z - run.a > best.z - best.a) best = run; } else run = null; });
  const from = steps[best.a].from, to = steps[best.z].to, refAt = indices.indexOf(from) + ((indices.indexOf(to) - indices.indexOf(from)) >> 1), refIndex = indices[refAt];
  const rank = { measured: 0, single: 1, disagree: 2, estimated: 3 }, names = Object.keys(rank);
  const rel = new Array(indices.length).fill(0), state = new Array(indices.length).fill('measured');
  for (let i = refAt + 1, worst = 0; i < indices.length; i++) { rel[i] = rel[i - 1] + steps[i - 1].db; worst = Math.max(worst, rank[steps[i - 1].state]); state[i] = names[worst]; }
  for (let i = refAt - 1, worst = 0; i >= 0; i--) { rel[i] = rel[i + 1] - steps[i].db; worst = Math.max(worst, rank[steps[i].state]); state[i] = names[worst]; }
  const count = st => steps.filter(s => s.state === st).length, measured = steps.length - count('estimated'), a = indices.indexOf(from), z = indices.indexOf(to);
  // equal or not: the spread of the measured steps per index, leaving out the extreme tenth at either end
  const per = known.filter(s => s.state !== 'disagree').map(s => s.db / (s.to - s.from)).sort((x, y) => x - y), unequal = per.length >= 5 && per[Math.floor(per.length * 0.9)] - per[Math.floor(per.length * 0.1)] > 0.4;
  const note = `Gain indices ${from} to ${to} measured: ${r2(rel[z] - rel[a])} dB in all, ${r2(typical)} dB an index in the middle (the steps ${unequal ? 'are not equal' : 'are about equal'}). Levels can now be given as at index ${refIndex}.`
    + (count('estimated') ? ` ${count('estimated')} step${count('estimated') === 1 ? '' : 's'} could not be measured (the tone was in the floor or overloading at every attenuation) and ${count('estimated') === 1 ? 'is' : 'are'} assumed typical.` : '')
    + (count('disagree') ? ` ${count('disagree')} step${count('disagree') === 1 ? '' : 's'} came out differently at different tone levels: the receiver was compressing, or the tone moved.` : '')
    + (count('single') ? ` ${count('single')} rest on one tone level only.` : '');
  return { format: GAINCAL_FORMAT, indices, relDb: rel.map(r2), state, refIndex, steps, measured, estimated: count('estimated'), disagree: count('disagree'), typicalStepDb: r2(typical), rangeDb: r2(rel[z] - rel[a]), from, to, note };
}

/** dB of gain index `index` against the table's reference index; between two measured indices, a straight line. null outside the table. */
export function relDb(cal, index) {
  if (!cal || !Number.isFinite(index)) return null;
  const ix = cal.indices, n = ix.length; if (index < ix[0] || index > ix[n - 1]) return null;
  let i = 0; while (i < n - 1 && ix[i + 1] <= index) i++;
  if (ix[i] === index || i === n - 1) return cal.relDb[i];
  return r2(cal.relDb[i] + (cal.relDb[i + 1] - cal.relDb[i]) * (index - ix[i]) / (ix[i + 1] - ix[i]));
}

/**
 * How much gain a capture had against the reference index, from what the board reported for it
 * ({ first, min, max } gain indices). null when the gain moved during the capture by more than 1 dB, or the
 * index is outside the table: then no single figure is right for the whole capture.
 */
export function gainOf(cal, used) {
  if (!cal || !used || used.approximate || !Number.isFinite(used.min) || !Number.isFinite(used.max)) return null;
  const lo = relDb(cal, used.min), hi = relDb(cal, used.max); if (lo == null || hi == null || Math.abs(hi - lo) > 1) return null;
  return r2((lo + hi) / 2);
}
/** A level (dBFS) as it would have read with the gain at the reference index. */
export const referLevel = (cal, levelDb, used) => { const g = gainOf(cal, used); return g == null || !Number.isFinite(levelDb) ? null : r2(levelDb - g); };

/** One board's key: its label where it has one (two boards of one model differ), else its model. */
export const calKey = ({ label = null, device = null } = {}) => (label ? `label:${label}` : device ? `device:${device}` : null);
const read = store => { try { const v = JSON.parse(store.getItem(STORE) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
export function loadCal(key, store = globalThis.localStorage) { if (!key || !store) return null; const c = read(store)[key]; return c && c.format === GAINCAL_FORMAT && Array.isArray(c.indices) && c.indices.length === c.relDb?.length ? c : null; }
export function saveCal(key, cal, store = globalThis.localStorage) { if (!key || !store) return false; try { const all = read(store); all[key] = cal; store.setItem(STORE, JSON.stringify(all)); return true; } catch { return false; } }
export function forgetCal(key, store = globalThis.localStorage) { if (!key || !store) return false; try { const all = read(store); if (!(key in all)) return false; delete all[key]; store.setItem(STORE, JSON.stringify(all)); return true; } catch { return false; } }
