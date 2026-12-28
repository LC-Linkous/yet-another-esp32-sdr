// SPDX-License-Identifier: GPL-3.0-only
/**
 * The track: one followed device over time. One point per packet, with what
 * could be measured from it, drawn as lanes against time so that drift, fading
 * and gaps show. Click a point (or step with the arrow keys) to put that
 * packet in the Selection views.
 *
 * Lanes:
 *   level    the packet's strength, in the unit the table shows
 *   offset   how far its carrier sat from the channel centre, kHz. For Wi-Fi
 *            OFDM this is the decoder's own estimate; for the others it is the
 *            mean frequency of the packet's samples, which is the carrier
 *            offset when the data is balanced (BLE and 802.15.4 whiten or
 *            spread their data, so it nearly is)
 *   I/Q error  for Wi-Fi OFDM, the error of the equalised subcarriers against
 *            the ideal constellation (EVM), dB. For BLE and 802.15.4, whose
 *            signals should have a constant envelope, how much the envelope
 *            wobbled, dB. Lower is cleaner in both; they are not the same
 *            measurement and are not comparable between protocols
 *   gap      seconds since the previous packet from the device. A burst
 *            receiver misses most packets, so this is an upper bound on the
 *            device's real interval
 */
export const LANES = [
  { key: 'level', label: 'level', unit: 'dB', digits: 1 },
  { key: 'offsetKHz', label: 'offset', unit: 'kHz', digits: 1 },
  { key: 'errDb', label: 'I/Q error', unit: 'dB', digits: 1 },
  { key: 'gapS', label: 'gap', unit: 's', digits: 2, zero: true },
];
export const MAX_POINTS = 2000, TRAIL_POINTS = 160;

/**
 * Carrier offset and envelope error from a packet's own samples.
 * @param s  what constellation.js packetSamples() returns: { channelI, channelQ, keptIndex, rate, gated }
 * @param strong  the packet is known to have been received well (its checksum was right). Then it is measured even when
 *                the samples could not be narrowed to the packet, which happens when the packet fills the whole capture.
 * @returns { offsetKHz, errDb }, each null when it cannot be measured (the packet did not stand out from the noise)
 */
export function measure(s, strong = false) {
  if (!s || !(s.gated || strong) || !s.keptIndex || s.keptIndex.length < 32) return { offsetKHz: null, errDb: null };
  const { channelI: I, channelQ: Q, keptIndex: idx, rate } = s;
  let re = 0, im = 0, sum = 0, sum2 = 0, n = 0;
  for (let j = 1; j < idx.length; j++) {
    const k = idx[j], m = Math.hypot(I[k], Q[k]); sum += m; sum2 += m * m; n++;
    if (idx[j - 1] !== k - 1) continue;                                  // only neighbours: a gap in the kept samples is not a phase step
    re += I[k] * I[k - 1] + Q[k] * Q[k - 1]; im += Q[k] * I[k - 1] - I[k] * Q[k - 1];
  }
  const mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return { offsetKHz: re || im ? Math.atan2(im, re) * rate / (2 * Math.PI) / 1000 : null, errDb: mean > 0 ? 20 * Math.log10(Math.max(sd / mean, 1e-4)) : null };
}

/** A few of a packet's display samples, kept for the scatter's trail. */
export function thin(iq, points = TRAIL_POINTS) {
  const n = iq.length >> 1, step = Math.max(1, Math.ceil(n / points)), out = new Float32Array(Math.ceil(n / step) * 2);
  for (let j = 0, o = 0; j < n; j += step) { out[o++] = iq[2 * j]; out[o++] = iq[2 * j + 1]; }
  return out;
}

export class Track {
  constructor() { this.points = []; }
  clear() { this.points = []; }
  get size() { return this.points.length; }

  /** @param pt { t, level, offsetKHz, errDb, packet, trail } in arrival order; gapS is worked out here */
  add(pt) {
    const prev = this.points.at(-1);
    const point = { ...pt, gapS: prev ? Math.max(0, pt.t - prev.t) : null };
    this.points.push(point); if (this.points.length > MAX_POINTS) this.points.shift();
    return point;
  }
  indexOf(packet) { return this.points.findIndex(p => p.packet === packet); }
  /** The point one step earlier (-1) or later (+1) than `packet`; from nothing selected, the newest or the oldest. */
  step(packet, dir) {
    if (!this.points.length) return null;
    const i = this.indexOf(packet);
    if (i < 0) return dir < 0 ? this.points.at(-1) : this.points[0];
    return this.points[Math.max(0, Math.min(this.points.length - 1, i + dir))];
  }
  /** The points inside a window ending at `now`. windowS 0 = everything. */
  within(now, windowS) { return windowS ? this.points.filter(p => p.t >= now - windowS && p.t <= now + 1) : this.points.slice(); }
  /** The trails of up to `count` packets before `packet` (or before the newest), oldest first. */
  trailBefore(packet, count = 30) {
    let i = this.indexOf(packet); if (i < 0) i = this.points.length - 1;
    return this.points.slice(Math.max(0, i - count), i).map(p => p.trail).filter(Boolean);
  }
  /** Lowest, highest and median of one lane over some points. */
  static stats(points, key) {
    const v = points.map(p => p[key]).filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b);
    return v.length ? { min: v[0], max: v.at(-1), median: v[Math.floor(v.length / 2)], n: v.length } : null;
  }

  /**
   * Where everything goes, for drawing and for finding the point under the pointer.
   * @returns { lanes: [{ key, top, height, lo, hi }], x(t), t0, t1, plotLeft, plotRight, points }
   */
  layout(W, H, now, windowS) {
    const points = this.within(now, windowS), left = 78, right = W - 10, top = 6, bottom = H - 18, laneH = (bottom - top) / LANES.length;
    const t1 = now, t0 = windowS ? now - windowS : Math.min(points[0]?.t ?? now - 60, now - 10);
    const lanes = LANES.map((l, i) => {
      const s = Track.stats(points, l.key); let lo = s ? s.min : 0, hi = s ? s.max : 1;
      if (l.zero) lo = 0;
      const pad = Math.max((hi - lo) * 0.15, l.key === 'gapS' ? 0.05 : 0.5); hi += pad; if (!l.zero) lo -= pad;
      return { ...l, top: top + i * laneH, height: laneH, lo, hi, stats: s };
    });
    return { lanes, points, t0, t1, plotLeft: left, plotRight: right, x: t => left + (t - t0) / Math.max(t1 - t0, 1e-9) * (right - left) };
  }
  /** The point nearest to a horizontal position, within `reach` pixels; null when none is. */
  static pick(layout, px, reach = 14) {
    let best = null, d = reach;
    for (const p of layout.points) { const dx = Math.abs(layout.x(p.t) - px); if (dx <= d) { d = dx; best = p; } }
    return best;
  }

  /** @param o { now, windowS, selected (a packet or null), flags: [{ t, lane }] to mark, colors: { text, muted, grid, accent, panel, band, flag } } */
  draw(ctx, W, H, o) {
    const L = this.layout(W, H, o.now, o.windowS), c = o.colors;
    ctx.fillStyle = c.panel; ctx.fillRect(0, 0, W, H);
    ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
    const sel = L.points.find(p => p.packet === o.selected);
    if (sel) { ctx.fillStyle = c.band; ctx.fillRect(L.x(sel.t) - 6, 2, 12, H - 20); }
    for (const lane of L.lanes) {
      const y = v => lane.top + lane.height - 6 - (v - lane.lo) / Math.max(lane.hi - lane.lo, 1e-9) * (lane.height - 14);
      ctx.strokeStyle = c.grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(L.plotLeft, lane.top + lane.height - 0.5); ctx.lineTo(L.plotRight, lane.top + lane.height - 0.5); ctx.stroke();
      ctx.fillStyle = c.text; ctx.textAlign = 'left'; ctx.fillText(lane.label, 4, lane.top + lane.height / 2 - 7);
      ctx.fillStyle = c.muted; ctx.fillText(lane.stats ? `${lane.stats.min.toFixed(lane.digits)} to ${lane.stats.max.toFixed(lane.digits)}` : 'no data', 4, lane.top + lane.height / 2 + 7);
      const pts = L.points.filter(p => p[lane.key] != null && Number.isFinite(p[lane.key]));
      if (lane.key === 'gapS') { ctx.fillStyle = c.muted; for (const p of pts) { const yy = y(p.gapS); ctx.fillRect(L.x(p.t) - 1.5, yy, 3, lane.top + lane.height - 6 - yy); } }
      else {
        ctx.strokeStyle = c.accent; ctx.globalAlpha = 0.35; ctx.beginPath(); pts.forEach((p, i) => { const X = L.x(p.t), Y = y(p[lane.key]); if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }); ctx.stroke(); ctx.globalAlpha = 1;
        ctx.fillStyle = c.accent; for (const p of pts) { ctx.beginPath(); ctx.arc(L.x(p.t), y(p[lane.key]), p === sel ? 4.5 : 2.5, 0, 2 * Math.PI); ctx.fill(); }
      }
    }
    // flags for interest (./anomaly.js): a small mark at the top of the lane it is about
    for (const f of o.flags || []) {
      if (f.t < L.t0 || f.t > L.t1 + 1) continue;
      const lane = L.lanes.find(l => l.key === f.lane) || L.lanes.at(-1), X = L.x(f.t), Y = lane.top + 3;
      ctx.fillStyle = c.flag || c.accent; ctx.beginPath(); ctx.moveTo(X - 5, Y); ctx.lineTo(X + 5, Y); ctx.lineTo(X, Y + 8); ctx.closePath(); ctx.fill();
    }
    // time axis: seconds before now
    ctx.fillStyle = c.muted; ctx.textAlign = 'center'; const span = L.t1 - L.t0, tick = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600].find(s => span / s <= 8) || 7200;
    for (let s = 0; s <= span; s += tick) { const X = L.x(L.t1 - s); ctx.fillText(s === 0 ? 'now' : s < 120 ? `-${s} s` : `-${Math.round(s / 60)} min`, Math.min(X, W - 16), H - 8); }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    return L;
  }
}
