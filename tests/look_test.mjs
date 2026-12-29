// How the page looks: the choice and what it comes to on this computer
// (js/look.js), that every tone and contrast keeps text readable (measured
// from the stylesheet's own colours), and the waterfall's colour maps.
//   node tests/look_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { heat, setColormap, colormap, onColormap, COLORMAPS } from '../web/js/plot/waterfall.js';

// ---- js/look.js, run against a stand-in window ----
const src = readFileSync(new URL('../web/js/look.js', import.meta.url), 'utf8');
function run({ stored = {}, media = [], storage = true } = {}) {
  const store = { ...stored }, root = { dataset: {} }, events = [];
  const win = { localStorage: storage ? { getItem: k => k in store ? store[k] : null, setItem: (k, v) => { store[k] = v; } } : { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } },
    matchMedia: q => ({ matches: media.includes(q), addEventListener() {} }), dispatchEvent: e => events.push(e.type) };
  new Function('window', 'document', 'Event', src)(win, { documentElement: root }, class { constructor(t) { this.type = t; } });
  return { look: win.yaLook, root, store, events };
}
{ // nothing chosen: the computer decides
  let r = run(); assert.deepEqual({ ...r.root.dataset }, { theme: 'dark', contrast: 'standard', text: 'normal', font: 'page', motion: 'full' });
  r = run({ media: ['(prefers-color-scheme: light)', '(prefers-contrast: more)', '(prefers-reduced-motion: reduce)'] });
  assert.deepEqual({ ...r.root.dataset }, { theme: 'light', contrast: 'high', text: 'normal', font: 'page', motion: 'reduce' });
  assert.equal(run({ media: ['(prefers-contrast: less)'] }).root.dataset.contrast, 'soft');
  assert.deepEqual(r.look.chosen(), { theme: 'system', contrast: 'system', textSize: 'normal', font: 'page', motion: 'system' });
}
{ // a choice wins over the computer, and is stored
  const r = run({ stored: { 'ya-esp32-sdr.theme': 'sepia', 'ya-esp32-sdr.contrast': 'soft' }, media: ['(prefers-color-scheme: light)', '(prefers-contrast: more)'] });
  assert.equal(r.root.dataset.theme, 'sepia'); assert.equal(r.root.dataset.contrast, 'soft');
  assert.ok(r.look.set('theme', 'dark')); assert.equal(r.root.dataset.theme, 'dark'); assert.equal(r.store['ya-esp32-sdr.theme'], 'dark'); assert.ok(r.events.includes('ya-look'));
  assert.ok(r.look.set('textSize', 'large')); assert.equal(r.root.dataset.text, 'large');
  assert.ok(r.look.set('motion', 'reduce')); assert.equal(r.root.dataset.motion, 'reduce');
  assert.equal(r.look.set('theme', 'neon'), false, 'an unknown value is refused'); assert.equal(r.look.set('nothing', 'x'), false); assert.equal(r.root.dataset.theme, 'dark');
  assert.ok(r.look.set('theme', 'system')); assert.equal(r.root.dataset.theme, 'light', 'back to the computer\'s');
}
{ // what a browser remembered before this version ("light" or "dark") still holds; rubbish falls back
  assert.equal(run({ stored: { 'ya-esp32-sdr.theme': 'light' } }).root.dataset.theme, 'light');
  assert.equal(run({ stored: { 'ya-esp32-sdr.theme': '<b>', 'ya-esp32-sdr.textSize': 'huge' } }).root.dataset.text, 'normal');
  // storage switched off: no error, and a choice still lasts for the visit
  const r = run({ storage: false }); assert.equal(r.root.dataset.theme, 'dark'); assert.ok(r.look.set('theme', 'sepia')); assert.equal(r.root.dataset.theme, 'sepia');
}
// every page loads it in its head, before the stylesheet, and none sets the theme by hand any more
for (const page of ['index.html', 'about.html', 'firmware.html']) {
  const html = readFileSync(new URL('../web/' + page, import.meta.url), 'utf8');
  assert.ok(html.indexOf('js/look.js') > 0 && html.indexOf('js/look.js') < html.indexOf('</head>') && html.indexOf('js/moved.js') < html.indexOf('js/look.js'), page);
  assert.ok(!html.includes("getItem('ya-esp32-sdr.theme')"), `${page} leaves it to look.js`);
}

// ---- the palettes: contrast worked out from the stylesheet itself ----
const css = readFileSync(new URL('../web/css/style.css', import.meta.url), 'utf8');
const block = sel => { const i = css.indexOf(sel + ' {'); assert.ok(i >= 0, `the stylesheet has ${sel}`); return Object.fromEntries([...css.slice(i, css.indexOf('}', i)).matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()])); };
const lum = hex => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; const n = parseInt(hex.slice(1), 16); return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const base = block(':root'), light = block(':root[data-theme="light"]'), sepia = block(':root[data-theme="sepia"]');
const palettes = {
  'dark high': base, 'dark standard': { ...base, ...block(':root[data-theme="dark"][data-contrast="standard"]') }, 'dark soft': { ...base, ...block(':root[data-theme="dark"][data-contrast="soft"]') },
  'light high': { ...base, ...light }, 'light standard': { ...base, ...light, ...block(':root[data-theme="light"][data-contrast="standard"]') }, 'light soft': { ...base, ...light, ...block(':root[data-theme="light"][data-contrast="soft"]') },
  'sepia high': { ...base, ...sepia }, 'sepia standard': { ...base, ...sepia, ...block(':root[data-theme="sepia"][data-contrast="standard"]') }, 'sepia soft': { ...base, ...sepia, ...block(':root[data-theme="sepia"][data-contrast="soft"]') },
};
let lowest = 99;
for (const [name, p] of Object.entries(palettes)) {
  const high = name.endsWith('high'), need = high ? 7 : 4.5;
  for (const ground of ['card', 'bg', 'bg-2']) for (const ink of ['text', 'muted', 'faint']) { const r = ratio(p[ink], p[ground]); lowest = Math.min(lowest, r); assert.ok(r >= need, `${name}: ${ink} on ${ground} is ${r.toFixed(2)}:1, needs ${need}`); }
  for (const ink of ['cyan', 'magenta', 'green', 'yellow', 'err', 'st-ok', 'st-warn', 'st-fail', 'st-b']) { const r = ratio(p[ink], p.card); assert.ok(r >= 4.5, `${name}: ${ink} on card is ${r.toFixed(2)}:1`); }
  assert.ok(ratio(p['line-strong'], p.card) >= (high ? 3 : 2), `${name}: a control's border shows (${ratio(p['line-strong'], p.card).toFixed(2)}:1)`);
  assert.ok(ratio(p.text, p.card) > ratio(p.muted, p.card) && ratio(p.muted, p.card) > ratio(p.faint, p.card), `${name}: text, muted, faint in that order`);
}
for (const tone of ['dark', 'light', 'sepia']) { const c = n => ratio(palettes[`${tone} ${n}`].text, palettes[`${tone} ${n}`].card); assert.ok(c('soft') < c('standard') && c('standard') < c('high'), `${tone}: soft is softer than standard, standard than high`); }
for (const sel of [':root[data-text="large"] body', ':root[data-text="small"] body', ':root[data-font="system"]', ':root[data-motion="reduce"] *']) assert.ok(css.includes(sel), sel);

// ---- the waterfall's colours ----
assert.deepEqual(COLORMAPS, ['classic', 'viridis', 'cividis', 'grey']); assert.equal(colormap(), 'classic');
assert.deepEqual(heat(0, 'classic'), [20, 26, 34]); assert.equal(heat(0.5, 'classic')[1], 255, 'classic is unchanged: a dark floor, green in the middle');
assert.deepEqual(heat(0, 'viridis'), [0x44, 0x01, 0x54]); assert.deepEqual(heat(1, 'viridis'), [0xfd, 0xe7, 0x25]); assert.deepEqual(heat(0, 'cividis'), [0x00, 0x22, 0x4e]); assert.deepEqual(heat(1, 'cividis'), [0xfe, 0xe8, 0x38]);
const lightness = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
for (const map of ['viridis', 'cividis', 'grey']) for (let i = 1; i <= 20; i++) assert.ok(lightness(heat(i / 20, map)) > lightness(heat((i - 1) / 20, map)), `${map} gets lighter all the way up: a stronger signal is never darker`);
for (const map of COLORMAPS) for (const t of [-1, 0, 0.33, 1, 2, NaN]) { const c = heat(t, map); assert.ok(c.length === 3 && c.every(v => Number.isInteger(v) && v >= 0 && v <= 255), `${map} at ${t}`); }
{ let told = null; onColormap(n => { told = n; }); assert.ok(setColormap('cividis')); assert.equal(told, 'cividis'); assert.deepEqual(heat(1), [0xfe, 0xe8, 0x38], 'with no map named, the chosen one'); assert.equal(setColormap('rainbow'), false); assert.equal(colormap(), 'cividis'); setColormap('classic'); }

console.log(`look ok: follows the computer unless told, 9 palettes with text at ${lowest.toFixed(1)}:1 or better (7:1 on high), 4 waterfall maps`);
