// SPDX-License-Identifier: GPL-3.0-only
/**
 * Several boards, one packet list: which decodes are the same transmission,
 * and what the boards covered between them.
 *
 * Two decodes are one packet when
 *   - they came from different boards,
 *   - the decoder, the channel and the bytes are the same,
 *   - the check sum was good on both (a damaged packet is never merged),
 *   - and their times agree within what the two clocks can tell.
 * The first decode stays the packet; the later one is added to its `heard`
 * list with that board's level, so the packet is shown, counted, followed
 * and logged once. The same bytes again from the same board is a new
 * transmission. A BLE advertisement repeated on channels 37, 38 and 39 is
 * three transmissions (three channels), as it is on the air.
 *
 * Every packet has
 *   p.board   the board that decoded it first
 *   p.tc      its time on the computer's clock, seconds (see device/clock.js)
 *   p.tcUnc   how well that is known, ms
 *   p.heard   [{ board, rssiDbfs, snrDb, tc }] — every board that decoded it, the first one first
 */
export const MATCH_MARGIN_MS = 1, MATCH_WINDOW_S = 3;

const keyOf = p => (p.crcOk && typeof p.raw === 'string' && p.raw ? `${p._decoder || p.decoder || ''}|${p.channel ?? ''}|${p.raw}` : null);
const hearing = p => ({ board: p.board, rssiDbfs: p.rssiDbfs ?? null, snrDb: p.snrDb ?? null, tc: p.tc, tcUnc: p.tcUnc ?? null, meanKHz: p.meanKHz ?? null });

/**
 * Put a decoded packet on the common clock. meta is what the capture carried: { board, tc (capture start, seconds
 * on the computer's clock), tcUnc (ms), durMs }. A BLE packet knows where in its capture it began (s0, at 4 MS/s);
 * the other decoders do not say, so their packets get the capture's start and its length as extra uncertainty.
 */
export function placeInTime(p, meta, decoder) {
  p.board = meta?.board ?? null;
  if (!meta || !Number.isFinite(meta.tc)) { p.tc = p.t ?? null; p.tcUnc = null; return p; }
  const at = decoder === 'ble-adv' && Number.isFinite(p.s0) ? p.s0 / 4e6 : null;
  if (Number.isFinite(meta.boardStartUs)) p.boardUs = Math.round(meta.boardStartUs + (at ?? 0) * 1e6);       // on the board's own clock, where the firmware reports it
  p.tc = +(meta.tc + (at ?? 0)).toFixed(6);
  p.tcUnc = +((meta.tcUnc ?? 0) + (at == null ? meta.durMs ?? 0 : 0.01)).toFixed(3);
  return p;
}

export class Matcher {
  constructor() { this.recent = new Map(); this.newest = -Infinity; }
  /** Give a packet its first hearing; if another board already has this transmission, return that packet (and add this hearing to it), else null. */
  take(p) {
    p.heard = [hearing(p)];
    const key = keyOf(p); if (!key || p.board == null || !Number.isFinite(p.tc)) return null;
    this.newest = Math.max(this.newest, p.tc);
    const list = this.recent.get(key);
    if (list) {
      for (const q of list) {
        if (q.heard.some(h => h.board === p.board)) continue;                                  // this board heard that one already: these are two transmissions
        if (Math.abs(p.tc - q.tc) * 1000 > (p.tcUnc ?? 0) + (q.tcUnc ?? 0) + MATCH_MARGIN_MS) continue;
        q.heard.push(hearing(p));
        return q;
      }
      list.push(p);
    } else this.recent.set(key, [p]);
    if (this.recent.size > 4000) this.prune();
    return null;
  }
  prune() { for (const [k, list] of this.recent) { const keep = list.filter(q => this.newest - q.tc <= MATCH_WINDOW_S); if (keep.length) this.recent.set(k, keep); else this.recent.delete(k); } }
  clear() { this.recent.clear(); this.newest = -Infinity; }
}

/** What each board heard, what only it heard, and what more than one heard. */
export class Coverage {
  constructor() { this.clear(); }
  clear() { this.boards = new Map(); this.unique = 0; this.shared = 0; }
  _b(id) { let b = this.boards.get(id); if (!b) this.boards.set(id, b = { heard: 0, only: 0 }); return b; }
  /** A packet no board had before. */
  fresh(p) { if (p.board == null) return; const b = this._b(p.board); b.heard++; b.only++; this.unique++; }
  /** A hearing added to a packet another board had first (call after Matcher.take returned that packet). */
  again(first, board) { this._b(board).heard++; if (first.heard.length === 2) { this._b(first.heard[0].board).only--; this.shared++; } }
  /**
   * Two boards whose captures fall independently on one channel sample the same stream of packets: if they heard
   * n1 and n2 and share n12, about n1 * n2 / n12 were sent. Null unless exactly two boards heard anything and they
   * share enough for the figure to mean something.
   */
  estimate() {
    const ids = [...this.boards.keys()]; if (ids.length !== 2 || this.shared < 8) return null;
    return Math.round(this.boards.get(ids[0]).heard * this.boards.get(ids[1]).heard / this.shared);
  }
  summary() { return { boards: [...this.boards].sort((a, b) => a[0].localeCompare(b[0])).map(([id, b]) => ({ id, ...b })), unique: this.unique, shared: this.shared, estimate: this.estimate() }; }
  /** "A 120 (38 only here) · B 95 (13 only here) · 82 heard by both" */
  text() {
    const s = this.summary(); if (s.boards.length < 2) return '';
    return s.boards.map(b => `${b.id} ${b.heard} (${b.only} only here)`).join(' · ') + ` · ${s.shared} heard by more than one` + (s.estimate ? ` · about ${s.estimate} sent, if the boards capture independently` : '');
  }
}

// ---- board against board ----
// Every packet two boards both decoded is one measurement of how the two differ: in level (antenna, placement,
// gain), in time (what is left of their clocks' disagreement) and in frequency (their crystals). One packet says
// little; the middle of a few hundred says a lot, and the spread says how far to trust it.
const KEEP = 400;
const median = v => { if (!v.length) return null; const s = Float64Array.from(v).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** Middle and spread (the median distance from the middle, scaled to read like a standard deviation). */
export function middle(v) { const m = median(v); if (m == null) return { n: 0, mid: null, spread: null }; return { n: v.length, mid: m, spread: 1.4826 * median(v.map(x => Math.abs(x - m))) }; }
export const MIN_SHARED = 8;        // fewer shared packets than this and a pair says nothing yet

export class PairStats {
  constructor() { this.clear(); }
  clear() { this.pairs = new Map(); }
  /** Call when `first` (a packet) has just gained a hearing: every other board that has it is compared with the new one. */
  note(first) {
    const b = first.heard[first.heard.length - 1];
    for (const a of first.heard.slice(0, -1)) {
      const [x, y] = a.board < b.board ? [a, b] : [b, a], key = `${x.board}|${y.board}`;
      let p = this.pairs.get(key); if (!p) this.pairs.set(key, p = { a: x.board, b: y.board, n: 0, level: [], time: [], freq: [], timeUnc: [] });
      p.n++;
      const push = (list, v) => { if (Number.isFinite(v)) { list.push(v); if (list.length > KEEP) list.shift(); } };
      push(p.level, x.rssiDbfs != null && y.rssiDbfs != null ? y.rssiDbfs - x.rssiDbfs : NaN);
      push(p.time, (y.tc - x.tc) * 1000); push(p.timeUnc, (x.tcUnc ?? NaN) + (y.tcUnc ?? NaN));
      push(p.freq, x.meanKHz != null && y.meanKHz != null ? y.meanKHz - x.meanKHz : NaN);
    }
  }
  /** One row per pair, b against a (b − a): { a, b, n, level, time, freq: { n, mid, spread }, clocksAllowMs }. */
  summary() {
    return [...this.pairs.values()].sort((p, q) => (p.a + p.b).localeCompare(q.a + q.b)).map(p => ({ a: p.a, b: p.b, n: p.n, level: middle(p.level), time: middle(p.time), freq: middle(p.freq), clocksAllowMs: median(p.timeUnc) }));
  }
  /**
   * The second step of the common time base: how far each board's clock sits from the reference board's, in ms,
   * worked out from the packets they share, through other boards where two share none directly.
   * Returns Map(board -> { ms, spread, via }) with the reference at 0. Boards that cannot be reached are absent.
   */
  offsets(reference) {
    const rows = this.summary().filter(r => r.time.n >= MIN_SHARED), ids = [...new Set(rows.flatMap(r => [r.a, r.b]))].sort();
    const ref = reference != null && ids.includes(reference) ? reference : ids[0], out = new Map(); if (ref == null) return out;
    out.set(ref, { ms: 0, spread: 0, via: [] });
    for (let grew = true; grew;) {
      grew = false;
      // of the links from a placed board to an unplaced one, take the steadiest first
      const next = rows.flatMap(r => (out.has(r.a) && !out.has(r.b) ? [{ from: r.a, to: r.b, ms: r.time.mid, spread: r.time.spread }] : out.has(r.b) && !out.has(r.a) ? [{ from: r.b, to: r.a, ms: -r.time.mid, spread: r.time.spread }] : []))
        .sort((p, q) => (out.get(p.from).spread + p.spread) - (out.get(q.from).spread + q.spread))[0];
      if (next) { const f = out.get(next.from); out.set(next.to, { ms: f.ms + next.ms, spread: Math.hypot(f.spread, next.spread), via: [...f.via, next.from] }); grew = true; }
    }
    return out;
  }
}

/** A pair's level difference in words: who hears less, by how much, and whether that is settled. */
export function levelReading(row) {
  const l = row.level; if (l.n < MIN_SHARED) return `${l.n} shared so far: ${MIN_SHARED} are needed before a difference means anything`;
  const d = Math.abs(l.mid), who = l.mid < 0 ? row.b : row.a, other = l.mid < 0 ? row.a : row.b, steady = l.spread <= Math.max(1.5, d / 2);
  if (d < 1) return `${row.a} and ${row.b} hear these packets at the same level (within 1 dB)`;
  return `${who} hears ${d.toFixed(1)} dB less than ${other}` + (steady ? '' : `, but it varies by ±${l.spread.toFixed(1)} dB from packet to packet: placement or fading, not a fixed loss`);
}
/** A frequency difference between two boards as parts per million of the carrier. */
export const ppm = (kHz, carrierMHz) => (kHz == null || !carrierMHz ? null : kHz / carrierMHz * 1000);
