// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Survey view: the stitched spectrum of a survey (ui/survey.js). The
 * mean is the filled trace, the max hold the line above it; channels worth
 * naming are checked along the top, and what stands out is numbered to match
 * the list under the plot.
 */
import { cssVar, fit } from './dom.js';
import { BIN_MHZ } from '../ui/survey.js';

export class SurveyView {
  constructor(canvas, onPick = () => {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.stitch = null; this.found = []; this.box = null;
    canvas.addEventListener('click', e => { const f = this.mhzAt(e.clientX - canvas.getBoundingClientRect().left); if (f != null) onPick(f); });
  }
  set(stitch, found = []) { this.stitch = stitch; this.found = found; }
  mhzAt(x) { const b = this.box, s = this.stitch; if (!b || !s || x < b.left || x > b.right) return null; return s.lo + (x - b.left) / (b.right - b.left) * (s.hi - s.lo); }

  draw(now = {}) {
    const { canvas, ctx } = this; if (!canvas.clientWidth) return;
    const { W, H } = fit(canvas, ctx), s = this.stitch, mono = cssVar('--mono') || 'monospace';
    ctx.clearRect(0, 0, W, H); ctx.font = `11px ${mono}`; ctx.textBaseline = 'middle';
    if (!s || !s.captures) { ctx.fillStyle = cssVar('--muted'); ctx.textAlign = 'center'; ctx.fillText('Choose a range and press Start survey.', W / 2, H / 2); this.box = null; return; }
    const left = 44, right = W - 8, top = 22, bottom = H - 20; this.box = { left, right };
    const mean = s.mean(), X = f => left + (f - s.lo) / (s.hi - s.lo) * (right - left);
    let lo = Infinity, hi = -Infinity; for (let g = 0; g < s.n; g++) if (s.count[g]) { if (mean[g] < lo) lo = mean[g]; if (s.max[g] > hi) hi = s.max[g]; }
    const min = Math.floor((lo - 4) / 10) * 10, max = Math.max(min + 30, Math.ceil((hi + 3) / 10) * 10), Y = d => bottom - (Math.min(max, Math.max(min, d)) - min) / (max - min) * (bottom - top);
    // grid: levels, then round frequencies
    ctx.lineWidth = 1; ctx.strokeStyle = cssVar('--line'); ctx.fillStyle = cssVar('--faint'); ctx.textAlign = 'right';
    for (let d = min; d <= max; d += max - min > 60 ? 20 : 10) { ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(left, Y(d) + 0.5); ctx.lineTo(right, Y(d) + 0.5); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillText(String(d), left - 5, Y(d)); }
    const step = [5, 10, 20, 50, 100, 200].find(st => (s.hi - s.lo) / st * 52 <= right - left) || 500; ctx.textAlign = 'center';
    for (let f = Math.ceil(s.lo / step) * step; f <= s.hi; f += step) { ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(X(f) + 0.5, top); ctx.lineTo(X(f) + 0.5, bottom); ctx.stroke(); ctx.globalAlpha = 1; ctx.fillStyle = cssVar('--muted'); ctx.fillText(String(f), X(f), bottom + 10); }
    // the channels people plan around, checked along the top
    ctx.fillStyle = cssVar('--faint'); let lastX = -Infinity;
    for (const c of s.channels) { if (!c.key || c.set === '802.15.4' || c.set === 'BLE') continue; const x = X(c.mhz); if (x - lastX < 30) continue; lastX = x; ctx.fillText(String(c.ch), x, 8); ctx.globalAlpha = 0.5; ctx.fillRect(x, 14, 1, 5); ctx.globalAlpha = 1; }
    // mean (filled) and max hold (line); a gap where nothing has looked yet
    const colMean = cssVar('--cyan'), colMax = cssVar('--yellow');
    const runs = (get, each) => { let open = false; for (let g = 0; g < s.n; g++) { const ok = s.count[g] > 0; if (ok) { const x = X(s.lo + (g + 0.5) * BIN_MHZ), y = Y(get(g)); if (!open) { each('start', x, y); open = true; } else each('to', x, y); } else if (open) { each('end'); open = false; } } if (open) each('end'); };
    let x0 = 0, xl = 0;
    runs(g => mean[g], (what, x, y) => { if (what === 'start') { ctx.beginPath(); ctx.moveTo(x, y); x0 = xl = x; } else if (what === 'to') { ctx.lineTo(x, y); xl = x; } else { ctx.strokeStyle = colMean; ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineTo(xl, bottom); ctx.lineTo(x0, bottom); ctx.closePath(); ctx.globalAlpha = 0.14; ctx.fillStyle = colMean; ctx.fill(); ctx.globalAlpha = 1; } });
    runs(g => s.max[g], (what, x, y) => { if (what === 'start') { ctx.beginPath(); ctx.moveTo(x, y); } else if (what === 'to') ctx.lineTo(x, y); else { ctx.strokeStyle = colMax; ctx.lineWidth = 1; ctx.globalAlpha = 0.85; ctx.stroke(); ctx.globalAlpha = 1; } });
    // what stands out, numbered as in the list
    ctx.font = `600 11px ${mono}`; ctx.fillStyle = cssVar('--text');
    this.found.forEach((e, i) => { const x = X((e.lo + e.hi) / 2), y = Math.max(top + 8, Y(e.peakDb) - 9); ctx.fillText(String(i + 1), x, y); });
    // where each board is looking now
    for (const b of now.boards || []) { const a = X(b.mhz - b.span / 2), z = X(b.mhz + b.span / 2); ctx.fillStyle = b.colour; ctx.globalAlpha = 0.9; ctx.fillRect(Math.max(left, a), bottom - 2, Math.min(right, z) - Math.max(left, a), 2); ctx.globalAlpha = 1; }
    ctx.strokeStyle = cssVar('--line-strong'); ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
  }
}
