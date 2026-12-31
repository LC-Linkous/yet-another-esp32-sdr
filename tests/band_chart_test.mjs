// SPDX-License-Identifier: GPL-3.0-only
// The chart of boards against bands: the data is sound, every claim rests on a file that exists, and the charts in
// README.md and web/about.html are the ones the data gives.
//   node tests/band_chart_test.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { readChart, problems, markdown, html, place, TARGETS, monthFirst } from '../tools/band_chart.mjs';

const chart = readChart(), root = new URL('../', import.meta.url);
assert.deepEqual(problems(chart, f => existsSync(new URL('hardware-log/' + f, root))), []);
for (const [file, render] of TARGETS) { const now = readFileSync(new URL(file, root), 'utf8'); assert.equal(place(now, render(chart)), now, `${file}: run node tools/band_chart.mjs --write`); }
// what a "decoded" cell says is what its file holds: the count in the note is in the self-test's own result
for (const b of chart.boards) for (const [band, c] of Object.entries(b.cells)) {
  if (c.state !== 'decoded') continue;
  const st = JSON.parse(readFileSync(new URL('hardware-log/' + c.evidence, root), 'utf8')).steps, n = Number((c.note.match(/(\d+) (packets|frames?|frame headers)/) || [])[1]);
  const got = band === 'wifi5' ? st.decode5.frames : st.decoders[{ ble: 'ble-adv', wifi24: 'wifi-dsss', ieee802154: 'ieee802154' }[band]].good;
  assert.equal(got, n, `${b.name}, ${band}: the note says ${n}, ${c.evidence} says ${got}`);
}
// the checks themselves: a claim with no file, a missing file, an unknown state, a missing cell
{ const bad = structuredClone(chart); bad.boards[0].cells.ble = { state: 'decoded', note: 'x' }; bad.boards[1].cells.wifi24.evidence = 'nope.json'; bad.boards[2].cells.wifi5.state = 'heard'; delete bad.boards[3].cells.subghz; bad.updated = 'yesterday';
  const p = problems(bad, f => f !== 'nope.json'); assert.ok(p.some(x => /ESP32-C3, ble: "decoded" names no evidence file/.test(x))); assert.ok(p.some(x => /ESP32-C3, ble: "decoded" has no date/.test(x))); assert.ok(p.some(x => /hardware-log\/nope\.json does not exist/.test(x)));
  assert.ok(p.some(x => /unknown state heard/.test(x))); assert.ok(p.some(x => /XIAO ESP32-C6: no cell for subghz/.test(x))); assert.ok(p.some(x => /"updated" is not a date/.test(x))); }
// how it is drawn
{ const small = { updated: '2026-12-31', states: { decoded: { label: 'Decoded', means: 'm1' }, untested: { label: 'Not tested', means: 'm2' } }, bands: [{ id: 'a', title: 'A & B', range: '1 to 2 MHz' }], boards: [{ name: 'Board <1>', cells: { a: { state: 'decoded', note: '3 packets', date: '2026-12-08', evidence: 'f.json' } } }, { name: 'Board 2', cells: { a: { state: 'untested' } } }] };
  const md = markdown(small); assert.match(md, /^\| Board \| A & B<br><sub>1 to 2 MHz<\/sub> \|\n\|---\|---\|\n\| \*\*Board <1>\*\* \| \*\*Decoded\*\*<br><sub>3 packets, December 8, 2026<\/sub> \|\n\| \*\*Board 2\*\* \| Not tested \|/); assert.match(md, /- \*\*Decoded\*\*: m1\./); assert.match(md, /Updated December 31, 2026/);
  const h = html(small); assert.match(h, /<th scope="row">Board &lt;1&gt;<\/th><td class="band-decoded"><span class="bandstate">Decoded<\/span><br><span class="banddetail">3 packets, December 8, 2026<\/span><\/td>/); assert.match(h, /<th>A &amp; B<br>/); assert.match(h, /<td class="band-untested"><span class="bandstate">Not tested<\/span><\/td>/);
  assert.equal(place('x <!-- band-chart:start -->old<!-- band-chart:end --> y', 'NEW'), 'x <!-- band-chart:start -->\nNEW\n<!-- band-chart:end --> y'); assert.throws(() => place('no markers', 'x'), /were not found/); assert.equal(monthFirst('2026-01-05'), 'January 5, 2026'); }
// antennas: each has its figures, an https source and the date it was read; the README links each to its source
{ assert.ok(chart.antennas.length >= 4); const md = markdown(chart), h = html(chart);
  for (const a of chart.antennas) { assert.ok(md.includes(`[${a.name}](${a.source})`), a.name); assert.ok(h.includes(`<a href="${a.source}" rel="noopener">${a.name}</a>`), a.name); }
  assert.match(md, /none has been measured here/); assert.match(h, /none has been measured here/);
  const bad = structuredClone(chart); delete bad.antennas[0].gain; bad.antennas[1].source = 'http://example.test/x'; bad.antennas[2].read = 'today';
  const p = problems(bad); assert.ok(p.some(x => /A-01: no "gain"/.test(x))); assert.ok(p.some(x => /A-02: no https source/.test(x))); assert.ok(p.some(x => /ATIF2458G-3010: no date its source was read/.test(x)));
  const none = structuredClone(chart); delete none.antennas; assert.ok(!/Antennas/.test(markdown(none)) && !/antchart/.test(html(none)), 'no antenna table when there are none'); }
console.log(`band chart ok: ${chart.boards.length} boards by ${chart.bands.length} bands, every result names a file that holds it, README and About match the data`);
