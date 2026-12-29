// SPDX-License-Identifier: GPL-3.0-only
/**
 * One frequency axis for several boards (the Boards view's "one spectrum").
 *
 * Boards tuned near each other share a stretch of axis; boards far apart
 * (2.4 GHz and 5 GHz, say) each get a stretch of their own with a break
 * between, so the empty gigahertz in the middle take no room.
 *
 *   stretches(spans, joinMHz)   spans [{ id, lo, hi }] (MHz) -> [{ lo, hi, ids }] in frequency order
 *   layout(stretches, x0, x1, gapPx) -> { parts: [{ lo, hi, x0, x1 }], x(mhz), mhz(x) }
 *     x(mhz) is null in a break; mhz(x) is null in a break or off the axis
 */
export const JOIN_MHZ = 12;      // spans closer than this are drawn as one stretch (the gap is kept, to scale)

export function stretches(spans, joinMHz = JOIN_MHZ) {
  const out = [];
  for (const s of [...spans].filter(s => Number.isFinite(s.lo) && Number.isFinite(s.hi) && s.hi > s.lo).sort((a, b) => a.lo - b.lo)) {
    const last = out[out.length - 1];
    if (last && s.lo - last.hi <= joinMHz) { last.hi = Math.max(last.hi, s.hi); last.ids.push(s.id); }
    else out.push({ lo: s.lo, hi: s.hi, ids: [s.id] });
  }
  return out;
}

export function layout(parts, x0, x1, gapPx = 18) {
  const total = parts.reduce((s, p) => s + (p.hi - p.lo), 0), room = Math.max(1, x1 - x0 - gapPx * Math.max(0, parts.length - 1));
  let x = x0; const placed = parts.map(p => { const w = total > 0 ? (p.hi - p.lo) / total * room : 0, at = { lo: p.lo, hi: p.hi, x0: x, x1: x + w, ids: p.ids }; x += w + gapPx; return at; });
  return {
    parts: placed,
    x(mhz) { for (const p of placed) if (mhz >= p.lo && mhz <= p.hi) return p.x0 + (mhz - p.lo) / (p.hi - p.lo) * (p.x1 - p.x0); return null; },
    mhz(px) { for (const p of placed) if (px >= p.x0 && px <= p.x1 && p.x1 > p.x0) return p.lo + (px - p.x0) / (p.x1 - p.x0) * (p.hi - p.lo); return null; },
  };
}

/** A spectrum's bins reduced to `n` columns, keeping the largest bin in each (a peak must not vanish when drawn small). */
export function columns(bins, n) {
  const out = new Float32Array(n), per = bins.length / n;
  for (let c = 0; c < n; c++) { let m = -Infinity; const a = Math.floor(c * per), z = Math.max(a + 1, Math.floor((c + 1) * per)); for (let k = a; k < z && k < bins.length; k++) if (bins[k] > m) m = bins[k]; out[c] = m; }
  return out;
}

/** A level range that holds every trace: from a little under the lowest typical level to a little over the highest peak, in 10 dB steps. */
export function levelRange(traces) {
  let lo = Infinity, hi = -Infinity;
  for (const t of traces) { if (!t?.length) continue; const s = Float32Array.from(t).sort(); lo = Math.min(lo, s[Math.floor(s.length * 0.2)]); hi = Math.max(hi, s[s.length - 1]); }
  if (!Number.isFinite(lo)) return { min: -100, max: 0 };
  const min = Math.floor((lo - 6) / 10) * 10, max = Math.ceil((hi + 3) / 10) * 10;
  return { min, max: Math.max(max, min + 30) };
}
