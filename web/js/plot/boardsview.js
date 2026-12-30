// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Boards view: every connected board's spectrum at once.
 *
 *   one row each    a row per board, each on its own frequency axis
 *   one spectrum    all boards on one frequency axis, each trace where its
 *                   board is tuned; boards far apart get a stretch each
 *                   with a break between (./boardsaxis.js)
 *   in a row        the boards' windows on one time axis, for boards capturing
 *                   one after another (device/when.js): each window's level
 *                   against time where it was really taken, and what each
 *                   join came to
 *
 * The view draws from each board's newest spectrum, smoothed a little so a
 * row does not flicker between captures. It owns no data of its own beyond
 * that smoothing: the rack is asked for the boards on every draw. Clicking
 * a board's row (or its trace) puts the page on that board.
 */
import { cssVar, fit } from './dom.js';
import { stretches, layout, columns, levelRange } from './boardsaxis.js';
import { joinRow } from '../device/when.js';

const EXTRA = ['#a78bfa', '#fb923c', '#60a5fa', '#f87171', '#34d399', '#e879f9'];
/** A color per board letter, the same wherever the board is drawn. */
export function boardColour(id) {
  const i = Math.max(0, (id || 'A').charCodeAt(0) - 65) % 10;
  return i < 4 ? cssVar(['--cyan', '--magenta', '--green', '--yellow'][i]) : EXTRA[i - 4];
}
const STALE_S = 2;      // no capture for this long: the row is dimmed

export class BoardsView {
  /**
   * @param canvas
   * @param boards   () => [{ id, title, selected, paused, last: { bins, center (MHz), rate (Hz), t (s) } | null }]
   * @param onSelect (id) => void
   * @param onReadout (text) => void
   */
  constructor(canvas, boards, onSelect = () => {}, onReadout = () => {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.boards = boards; this.onReadout = onReadout;
    this.mode = 'rows'; this.smooth = new Map(); this.hit = []; this.rowSource = () => null;      // rowSource: () => { slot, windows: [{ id, startMs, durMs, uncMs, env }] } | null
    canvas.addEventListener('click', e => { const r = canvas.getBoundingClientRect(), id = this.boardAt(e.clientX - r.left, e.clientY - r.top); if (id) onSelect(id); });
  }
  setMode(mode) { this.mode = mode === 'merged' || mode === 'time' ? mode : 'rows'; this.draw(); }
  /** Which board is drawn at this point of the canvas (CSS pixels), or null. */
  boardAt(x, y) { let best = null; for (const h of this.hit) if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1 && (!best || h.rank < best.rank)) best = h; return best ? best.id : null; }

  /** The board's trace reduced to n columns and eased toward the newest capture. */
  trace(b, n) {
    const now = columns(b.last.bins, n), key = `${b.id}|${n}|${b.last.center}|${b.last.rate}`; let s = this.smooth.get(b.id);
    if (!s || s.key !== key) { s = { key, t: null, v: now }; this.smooth.set(b.id, s); }
    else if (s.t !== b.last.t) for (let i = 0; i < n; i++) s.v[i] += 0.35 * (now[i] - s.v[i]);
    s.t = b.last.t; return s.v;
  }

  draw() {
    const { canvas, ctx } = this; if (!canvas.clientWidth) return;                 // parked: nothing to draw into
    const { W, H } = fit(canvas, ctx), list = this.boards(), live = list.filter(b => b.last);
    for (const id of this.smooth.keys()) if (!list.some(b => b.id === id)) this.smooth.delete(id);
    ctx.clearRect(0, 0, W, H); this.hit = [];
    ctx.font = `11px ${cssVar('--mono') || 'monospace'}`; ctx.textBaseline = 'middle';
    if (this.mode === 'time') { this.drawTime(W, H, list); return; }
    if (!live.length) { ctx.fillStyle = cssVar('--muted'); ctx.textAlign = 'center'; ctx.fillText('No captures yet.', W / 2, H / 2); this.onReadout(''); return; }
    const nowS = (performance.timeOrigin + performance.now()) / 1000, stale = b => b.paused || nowS - b.last.t > STALE_S;
    if (this.mode === 'merged') this.drawMerged(W, H, live, stale); else this.drawRows(W, H, list, stale);
  }

  path(v, x0, x1, y0, y1, range) {
    const { ctx } = this, n = v.length, y = d => y1 - (Math.min(range.max, Math.max(range.min, d)) - range.min) / (range.max - range.min) * (y1 - y0);
    ctx.beginPath(); for (let i = 0; i < n; i++) { const x = x0 + (i + 0.5) / n * (x1 - x0); if (i) ctx.lineTo(x, y(v[i])); else ctx.moveTo(x, y(v[i])); }
  }

  drawRows(W, H, list, stale) {
    const { ctx } = this, left = Math.round(Math.min(190, Math.max(120, W * 0.27))), right = W - 8, rowH = Math.max(34, Math.min(120, (H - 4) / list.length)), n = Math.max(16, Math.floor((right - left) / 2));
    const traces = list.map(b => (b.last ? this.trace(b, n) : null)), range = levelRange(traces.filter(Boolean));
    list.forEach((b, i) => {
      const y0 = 2 + i * rowH, y1 = y0 + rowH - 14, col = boardColour(b.id), dim = !b.last || stale(b);
      this.hit.push({ id: b.id, x0: 0, x1: W, y0, y1: y0 + rowH, rank: 0 });
      if (b.selected) { ctx.fillStyle = cssVar('--card-hover'); ctx.fillRect(0, y0, W, rowH - 2); ctx.fillStyle = col; ctx.fillRect(0, y0, 3, rowH - 2); }
      ctx.globalAlpha = dim ? 0.45 : 1;
      ctx.save(); ctx.beginPath(); ctx.rect(0, y0, left - 6, rowH); ctx.clip();            // a long name stops at the plot's edge
      ctx.textAlign = 'left'; ctx.fillStyle = col; ctx.font = `600 15px ${cssVar('--mono') || 'monospace'}`; ctx.fillText(b.id, 10, y0 + 13);
      ctx.font = `11px ${cssVar('--mono') || 'monospace'}`; ctx.fillStyle = cssVar('--text'); ctx.fillText(b.name || '', 28, y0 + 13);
      ctx.fillStyle = cssVar('--muted');
      ctx.fillText(b.last ? `${b.last.center} MHz · ${b.last.rate / 1e6} MS/s` : 'connecting…', 10, y0 + 29);
      if (rowH >= 50) ctx.fillText(b.paused ? 'paused' : b.last && stale(b) ? 'no captures' : b.note || '', 10, y0 + 44);
      ctx.restore();
      if (b.last) {
        ctx.strokeStyle = cssVar('--line'); ctx.lineWidth = 1; ctx.strokeRect(left + 0.5, y0 + 0.5, right - left - 1, y1 - y0 - 1);
        this.path(traces[i], left, right, y0 + 2, y1 - 1, range);
        ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.lineTo(right, y1 - 1); ctx.lineTo(left, y1 - 1); ctx.closePath(); ctx.globalAlpha = (dim ? 0.45 : 1) * 0.13; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = dim ? 0.45 : 1;
        const lo = b.last.center - b.last.rate / 2e6, hi = b.last.center + b.last.rate / 2e6; ctx.fillStyle = cssVar('--faint');
        ctx.textAlign = 'left'; ctx.fillText(String(+lo.toFixed(1)), left, y1 + 7); ctx.textAlign = 'center'; ctx.fillText(String(b.last.center), (left + right) / 2, y1 + 7); ctx.textAlign = 'right'; ctx.fillText(String(+hi.toFixed(1)), right, y1 + 7);
      }
      ctx.globalAlpha = 1;
    });
    this.onReadout(`${list.length} board${list.length === 1 ? '' : 's'}, each on its own frequency axis; levels ${range.min} to ${range.max} dBFS in every row. Click a row to put the page on that board.`);
  }

  drawTime(W, H, list) {
    const { ctx } = this, row = this.rowSource(), j = row && joinRow(row.windows);
    if (!j) { ctx.fillStyle = cssVar('--muted'); ctx.textAlign = 'center'; ctx.fillText('No row yet. Check "In a row" in the board list: boards with the ya-esp32-sdr receiver build then capture one after another.', W / 2, H / 2); this.onReadout('Windows in a row need two or more boards whose firmware can capture at a set time (XW_WHEN), on one frequency.'); return; }
    const left = 44, right = W - 8, top = 18, bottom = H - 34, x = ms => left + (ms - j.startMs) / Math.max(j.spanMs, 1e-6) * (right - left);
    const range = levelRange(j.windows.map(w => w.env).filter(Boolean)), y = d => bottom - (Math.min(range.max, Math.max(range.min, d)) - range.min) / (range.max - range.min) * (bottom - top);
    ctx.strokeStyle = cssVar('--line'); ctx.fillStyle = cssVar('--faint'); ctx.lineWidth = 1; ctx.textAlign = 'right';
    for (let d = range.min; d <= range.max; d += (range.max - range.min) > 60 ? 20 : 10) { ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(left, y(d) + 0.5); ctx.lineTo(right, y(d) + 0.5); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillText(String(d), left - 6, y(d)); }
    // time marks: round steps of the span, in ms from the row's start
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10].find(s => j.spanMs / s <= 10) ?? 20; ctx.textAlign = 'center'; ctx.fillStyle = cssVar('--muted');
    for (let t = 0; t <= j.spanMs + 1e-9; t += step) { const px = x(j.startMs + t); ctx.fillText(String(+t.toFixed(1)), px, bottom + 9); }
    ctx.textAlign = 'right'; ctx.fillText('ms', right, bottom + 22);
    j.windows.forEach((w, i) => {
      const x0 = x(w.startMs), x1 = x(w.startMs + w.durMs), col = boardColour(w.id), sel = list.find(b => b.id === w.id)?.selected;
      this.hit.push({ id: w.id, x0, x1, y0: 0, y1: H, rank: i });
      ctx.globalAlpha = 0.1; ctx.fillStyle = col; ctx.fillRect(x0, top, x1 - x0, bottom - top); ctx.globalAlpha = 1;
      if (w.env) { this.path(w.env, x0, x1, top + 2, bottom - 1, range); ctx.strokeStyle = col; ctx.lineWidth = sel ? 1.8 : 1.2; ctx.stroke(); }
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, top + 0.5, Math.max(1, x1 - x0 - 1), bottom - top - 1);
      ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.font = `600 12px ${cssVar('--mono') || 'monospace'}`; ctx.fillText(w.id, (x0 + x1) / 2, 8); ctx.font = `11px ${cssVar('--mono') || 'monospace'}`;
    });
    // each join: a hole is hatched, a doubling is where two windows lie on each other; its size is written under the axis
    for (const g of j.joins) {
      const a = j.windows.find(w => w.id === g.from), at = a.startMs + a.durMs, x0 = x(Math.min(at, at + g.gapMs)), x1 = x(Math.max(at, at + g.gapMs)), within = Math.abs(g.gapMs) <= g.uncMs;
      if (g.gapMs > 0 && !within) { ctx.fillStyle = cssVar('--muted'); ctx.globalAlpha = 0.25; ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top); ctx.globalAlpha = 1; }
      const us = Math.abs(g.gapMs) >= 1 ? `${Math.abs(g.gapMs).toFixed(2)} ms` : `${Math.round(Math.abs(g.gapMs) * 1000)} µs`;
      ctx.fillStyle = within ? cssVar('--muted') : cssVar('--yellow') || cssVar('--text'); ctx.textAlign = 'center'; ctx.fillText(within ? 'joined' : g.gapMs > 0 ? `${us} missing` : `${us} twice`, Math.min(right - 30, Math.max(left + 30, (x0 + x1) / 2)), bottom + 22);
    }
    this.onReadout(`${j.text} Each window is drawn where its board's clock puts it; the level is the strongest sample in each stretch, dBFS. A join is only as good as the clocks are tied: shared packets, or a wire (Compare boards).`);
  }

  drawMerged(W, H, live, stale) {
    const { ctx } = this, left = 44, right = W - 8, top = 16, bottom = H - 20;
    const spans = live.map(b => ({ id: b.id, lo: b.last.center - b.last.rate / 2e6, hi: b.last.center + b.last.rate / 2e6 })), ax = layout(stretches(spans), left, right);
    const drawn = live.map(b => { const s = spans.find(x => x.id === b.id), x0 = ax.x(s.lo), x1 = ax.x(s.hi); return { b, s, x0, x1, v: this.trace(b, Math.max(8, Math.floor((x1 - x0) / 2))) }; });
    const range = levelRange(drawn.map(d => d.v));
    // level grid
    ctx.strokeStyle = cssVar('--line'); ctx.fillStyle = cssVar('--faint'); ctx.textAlign = 'right'; ctx.lineWidth = 1;
    for (let d = range.min; d <= range.max; d += (range.max - range.min) > 60 ? 20 : 10) { const y = bottom - (d - range.min) / (range.max - range.min) * (bottom - top); ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(left, y + 0.5); ctx.lineTo(right, y + 0.5); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillText(String(d), left - 5, y); }
    // each stretch of axis: its edges, and a mark where the axis breaks
    ax.parts.forEach((p, i) => {
      ctx.strokeStyle = cssVar('--line-strong'); ctx.strokeRect(p.x0 + 0.5, top + 0.5, p.x1 - p.x0 - 1, bottom - top - 1);
      ctx.fillStyle = cssVar('--muted'); const wide = p.x1 - p.x0 > 110;
      ctx.textAlign = 'left'; ctx.fillText(String(+p.lo.toFixed(1)), p.x0, bottom + 10); if (wide) { ctx.textAlign = 'right'; ctx.fillText(String(+p.hi.toFixed(1)), p.x1, bottom + 10); }
      // round frequencies in between, where there is room for them
      const step = [5, 10, 20, 50, 100, 200].find(st => (p.hi - p.lo) / st * 46 <= p.x1 - p.x0);
      if (step && wide) { ctx.textAlign = 'center'; for (let f = Math.ceil(p.lo / step) * step; f < p.hi; f += step) { const x = ax.x(f); if (x - p.x0 < 44 || p.x1 - x < 44) continue; ctx.fillStyle = cssVar('--muted'); ctx.fillText(String(f), x, bottom + 10); ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(x + 0.5, top); ctx.lineTo(x + 0.5, bottom); ctx.stroke(); ctx.globalAlpha = 1; } }
      if (i) { ctx.textAlign = 'center'; ctx.fillText('⋯', (ax.parts[i - 1].x1 + p.x0) / 2, (top + bottom) / 2); }
    });
    // the traces, the selected board's last so it lies on top
    for (const d of [...drawn].sort((a, b) => (a.b.selected ? 1 : 0) - (b.b.selected ? 1 : 0))) {
      const col = boardColour(d.b.id), dim = stale(d.b);
      this.hit.push({ id: d.b.id, x0: d.x0, x1: d.x1, y0: 0, y1: H, rank: d.x1 - d.x0 });       // where spans overlap, the narrower one is picked
      ctx.globalAlpha = dim ? 0.4 : 1; this.path(d.v, d.x0, d.x1, top + 2, bottom - 1, range); ctx.strokeStyle = col; ctx.lineWidth = d.b.selected ? 1.8 : 1.1; ctx.stroke();
      ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.font = `600 12px ${cssVar('--mono') || 'monospace'}`;
      // letters of boards on the same frequency sit side by side
      const same = drawn.filter(o => Math.abs((o.x0 + o.x1) - (d.x0 + d.x1)) < 24), k = same.indexOf(d);
      ctx.fillText(d.b.id, (d.x0 + d.x1) / 2 + (k - (same.length - 1) / 2) * 13, 8);
      ctx.font = `11px ${cssVar('--mono') || 'monospace'}`; ctx.globalAlpha = 1;
    }
    const mhz = ax.parts.reduce((s, p) => s + p.hi - p.lo, 0);
    this.onReadout(`${live.length} board${live.length === 1 ? '' : 's'} on one axis: ${+mhz.toFixed(1)} MHz in view${ax.parts.length > 1 ? `, in ${ax.parts.length} stretches (⋯ marks where the axis skips)` : ''}. Levels in dBFS; boards differ in gain, so compare shapes rather than heights. Click a trace to put the page on that board.`);
  }
}
