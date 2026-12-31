#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * The chart of boards against bands in README.md and web/about.html, made from docs/band-chart.json.
 *
 *   node tools/band_chart.mjs            check that both charts match the file (exit 1 when they do not)
 *   node tools/band_chart.mjs --write    rewrite both charts from the file
 *
 * Each chart sits between two marker comments, <!-- band-chart:start --> and <!-- band-chart:end -->; nothing
 * outside them is touched. To record a result: edit docs/band-chart.json, then run this with --write.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url), START = '<!-- band-chart:start -->', END = '<!-- band-chart:end -->';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthFirst = iso => { const [y, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Problems with the data, as text; empty when it is sound. `has(file)` says whether an evidence file exists. */
export function problems(chart, has = () => true) {
  const out = [], bands = chart.bands.map(b => b.id);
  if (!/^\d{4}-\d\d-\d\d$/.test(chart.updated || '')) out.push('"updated" is not a date like 2026-12-31');
  for (const b of chart.boards) {
    for (const id of bands) if (!b.cells[id]) out.push(`${b.name}: no cell for ${id}`);
    for (const [id, c] of Object.entries(b.cells)) {
      if (!bands.includes(id)) out.push(`${b.name}: cell for an unknown band ${id}`);
      if (!chart.states[c.state]) out.push(`${b.name}, ${id}: unknown state ${c.state}`);
      // a claim about what a board did rests on a file and has a date
      if (['decoded', 'none', 'not-received'].includes(c.state)) {
        if (!c.evidence) out.push(`${b.name}, ${id}: "${c.state}" names no evidence file`);
        else if (!has(c.evidence)) out.push(`${b.name}, ${id}: hardware-log/${c.evidence} does not exist`);
        if (!/^\d{4}-\d\d-\d\d$/.test(c.date || '')) out.push(`${b.name}, ${id}: "${c.state}" has no date`);
      }
    }
  }
  for (const a of chart.antennas || []) {
    for (const k of ['name', 'used', 'bands', 'gain', 'match', 'fit', 'here']) if (!a[k]) out.push(`antenna ${a.name || '?'}: no "${k}"`);
    if (!/^https:\/\//.test(a.source || '')) out.push(`antenna ${a.name || '?'}: no https source for its figures`);
    if (!/^\d{4}-\d\d-\d\d$/.test(a.read || '')) out.push(`antenna ${a.name || '?'}: no date its source was read`);
  }
  return out;
}
const ANT_COLS = [['Antenna', 'name'], ['Used with', 'used'], ['Bands', 'bands'], ['Gain', 'gain'], ['Match', 'match'], ['Connector and size', 'fit'], ['For this project', 'here']];
const ANT_NOTE = 'Every figure is the maker\'s or the seller\'s, from the linked page; none has been measured here.';
const cellText = (chart, c) => ({ label: chart.states[c.state].label, detail: [c.note, c.date ? monthFirst(c.date) : null].filter(Boolean).join(', ') });

export function markdown(chart) {
  const head = `| Board | ${chart.bands.map(b => `${b.title}<br><sub>${b.range}</sub>`).join(' | ')} |`, rule = `|---|${chart.bands.map(() => '---').join('|')}|`;
  const rows = chart.boards.map(b => `| **${b.name}** | ${chart.bands.map(x => { const t = cellText(chart, b.cells[x.id]); return (b.cells[x.id].state === 'decoded' ? `**${t.label}**` : t.label) + (t.detail ? `<br><sub>${t.detail}</sub>` : ''); }).join(' | ')} |`);
  const key = Object.values(chart.states).map(s => `- **${s.label}**: ${s.means}.`);
  const ants = (chart.antennas || []).length ? ['', '### Antennas', '', `| ${ANT_COLS.map(c => c[0]).join(' | ')} |`, `|${ANT_COLS.map(() => '---').join('|')}|`,
    ...chart.antennas.map(a => `| ${ANT_COLS.map(([, k]) => (k === 'name' ? `[${a.name}](${a.source})` : a[k])).join(' | ')} |`), '', `${ANT_NOTE} Pages read ${monthFirst(chart.antennas.map(a => a.read).sort().at(-1))}.`] : [];
  return [head, rule, ...rows, '', ...key, ...ants, '', `Updated ${monthFirst(chart.updated)}, from the runs in [\`hardware-log/\`](hardware-log/README.md). The data is [\`docs/band-chart.json\`](docs/band-chart.json); \`node tools/band_chart.mjs --write\` redraws this chart from it.`].join('\n');
}
export function html(chart) {
  const th = chart.bands.map(b => `<th>${esc(b.title)}<br><span class="bandrange">${esc(b.range)}</span></th>`).join('');
  const rows = chart.boards.map(b => `      <tr><th scope="row">${esc(b.name)}</th>${chart.bands.map(x => { const c = b.cells[x.id], t = cellText(chart, c); return `<td class="band-${c.state}"><span class="bandstate">${esc(t.label)}</span>${t.detail ? `<br><span class="banddetail">${esc(t.detail)}</span>` : ''}</td>`; }).join('')}</tr>`);
  const key = Object.entries(chart.states).map(([id, s]) => `      <li><span class="bandstate band-${id}">${esc(s.label)}</span>: ${esc(s.means)}.</li>`);
  return [`  <div class="tablewrap">`, `    <table class="facts-table bandchart">`, `      <thead><tr><th scope="col">Board</th>${th}</tr></thead>`, `      <tbody>`, ...rows.map(r => '  ' + r), `      </tbody>`, `    </table>`, `  </div>`,
    `  <ul class="bandkey">`, ...key, `  </ul>`,
    ...((chart.antennas || []).length ? [`  <h3 class="subhead">Antennas</h3>`, `  <div class="tablewrap">`, `    <table class="facts-table antchart">`, `      <thead><tr>${ANT_COLS.map(c => `<th scope="col">${c[0]}</th>`).join('')}</tr></thead>`, `      <tbody>`,
      ...chart.antennas.map(a => `        <tr>${ANT_COLS.map(([, k]) => (k === 'name' ? `<th scope="row"><a href="${esc(a.source)}" rel="noopener">${esc(a.name)}</a></th>` : `<td>${esc(a[k])}</td>`)).join('')}</tr>`),
      `      </tbody>`, `    </table>`, `  </div>`, `  <p class="hint">${esc(ANT_NOTE)} Pages read ${monthFirst(chart.antennas.map(a => a.read).sort().at(-1))}.</p>`] : []), `  <p class="hint">Updated ${monthFirst(chart.updated)}, from the runs in <code>hardware-log/</code>. The data is <code>docs/band-chart.json</code>.</p>`].join('\n');
}
/** The text with the chart between its markers replaced; throws when the markers are missing. */
export function place(text, body) {
  const a = text.indexOf(START), z = text.indexOf(END);
  if (a < 0 || z < a) throw new Error('the markers <!-- band-chart:start --> and <!-- band-chart:end --> were not found');
  return text.slice(0, a + START.length) + '\n' + body + '\n' + text.slice(z);
}
export const TARGETS = [['README.md', markdown], ['web/about.html', html]];
export const readChart = () => JSON.parse(readFileSync(new URL('docs/band-chart.json', ROOT), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chart = readChart(), bad = problems(chart, f => existsSync(new URL('hardware-log/' + f, ROOT)));
  if (bad.length) { console.error('docs/band-chart.json:\n  ' + bad.join('\n  ')); process.exit(1); }
  const write = process.argv.includes('--write'); let stale = 0;
  for (const [file, render] of TARGETS) {
    const url = new URL(file, ROOT), now = readFileSync(url, 'utf8'), want = place(now, render(chart));
    if (want === now) continue;
    if (write) { writeFileSync(url, want); console.log(`${file}: chart rewritten`); } else { stale++; console.error(`${file}: the chart does not match docs/band-chart.json (run: node tools/band_chart.mjs --write)`); }
  }
  if (stale) process.exit(1);
  console.log(`band chart: ${chart.boards.length} boards by ${chart.bands.length} bands, ${write ? 'written' : 'both charts match the data'}`);
}
