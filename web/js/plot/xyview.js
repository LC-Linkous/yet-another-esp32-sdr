// SPDX-License-Identifier: GPL-3.0-only
/**
 * A plain plot of a few series against a common x axis, for measurement
 * results (the Measure view): level against gain index, offset or frequency.
 */
import { cssVar, fit } from './dom.js';

const nice = (lo, hi, want) => { const raw = (hi - lo) / want, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw) || raw; return step; };

export class XYView {
  constructor(canvas) { this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.data = null; }
  /** data: { series: [{ id, colour, points: [{ x, y }] }], xLabel, yLabel, empty } */
  set(data) { this.data = data; this.draw(); }
  draw() {
    const { canvas, ctx, data } = this; if (!canvas.clientWidth) return;
    const { W, H } = fit(canvas, ctx), mono = cssVar('--mono') || 'monospace'; ctx.clearRect(0, 0, W, H); ctx.font = `11px ${mono}`; ctx.textBaseline = 'middle';
    const pts = (data?.series || []).flatMap(s => s.points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    if (!pts.length) { ctx.fillStyle = cssVar('--muted'); ctx.textAlign = 'center'; ctx.fillText(data?.empty || 'No measurement yet.', W / 2, H / 2); return; }
    const left = 48, right = W - 10, top = 10, bottom = H - 30;
    let x0 = Math.min(...pts.map(p => p.x)), x1 = Math.max(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y)), y1 = Math.max(...pts.map(p => p.y));
    if (x1 === x0) { x0 -= 1; x1 += 1; } if (y1 - y0 < 4) { const m = (y0 + y1) / 2; y0 = m - 2; y1 = m + 2; }
    const ys = nice(y0, y1, 5), xs = nice(x0, x1, Math.max(3, Math.floor((right - left) / 70))); y0 = Math.floor(y0 / ys) * ys; y1 = Math.ceil(y1 / ys) * ys;
    const X = x => left + (x - x0) / (x1 - x0) * (right - left), Y = y => bottom - (y - y0) / (y1 - y0) * (bottom - top);
    ctx.lineWidth = 1; ctx.strokeStyle = cssVar('--line');
    ctx.textAlign = 'right'; for (let y = y0; y <= y1 + 1e-9; y += ys) { ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(left, Y(y) + 0.5); ctx.lineTo(right, Y(y) + 0.5); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillStyle = cssVar('--faint'); ctx.fillText(String(+y.toFixed(2)), left - 5, Y(y)); }
    ctx.textAlign = 'center'; for (let x = Math.ceil(x0 / xs) * xs; x <= x1 + 1e-9; x += xs) { ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(X(x) + 0.5, top); ctx.lineTo(X(x) + 0.5, bottom); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillStyle = cssVar('--muted'); ctx.fillText(String(+x.toFixed(2)), X(x), bottom + 9); }
    ctx.fillStyle = cssVar('--faint'); ctx.fillText(data.xLabel || '', (left + right) / 2, H - 7);
    ctx.save(); ctx.translate(10, (top + bottom) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(data.yLabel || '', 0, 0); ctx.restore();
    data.series.forEach((s, i) => {
      const p = s.points.filter(q => Number.isFinite(q.x) && Number.isFinite(q.y)); if (!p.length) return;
      ctx.strokeStyle = ctx.fillStyle = s.colour; ctx.lineWidth = 1.4; ctx.beginPath(); p.forEach((q, k) => (k ? ctx.lineTo(X(q.x), Y(q.y)) : ctx.moveTo(X(q.x), Y(q.y)))); ctx.stroke();
      for (const q of p) { ctx.beginPath(); ctx.arc(X(q.x), Y(q.y), 2.4, 0, 2 * Math.PI); ctx.fill(); }
      ctx.font = `600 12px ${mono}`; ctx.textAlign = 'left'; ctx.fillText(s.id, left + 8 + i * 18, top + 9); ctx.font = `11px ${mono}`;
    });
    ctx.strokeStyle = cssVar('--line-strong'); ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
  }
}
