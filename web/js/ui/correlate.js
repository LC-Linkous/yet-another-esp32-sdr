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
const hearing = p => ({ board: p.board, rssiDbfs: p.rssiDbfs ?? null, snrDb: p.snrDb ?? null, tc: p.tc });

/**
 * Put a decoded packet on the common clock. meta is what the capture carried: { board, tc (capture start, seconds
 * on the computer's clock), tcUnc (ms), durMs }. A BLE packet knows where in its capture it began (s0, at 4 MS/s);
 * the other decoders do not say, so their packets get the capture's start and its length as extra uncertainty.
 */
export function placeInTime(p, meta, decoder) {
  p.board = meta?.board ?? null;
  if (!meta || !Number.isFinite(meta.tc)) { p.tc = p.t ?? null; p.tcUnc = null; return p; }
  const at = decoder === 'ble-adv' && Number.isFinite(p.s0) ? p.s0 / 4e6 : null;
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
