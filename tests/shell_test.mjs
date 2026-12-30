// The page's frame: which panels a tab shows, the address, the task shortcuts,
// and that the markup and the module agree.
//   node tests/shell_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TABS, TASKS, shownOn, tabFromHash, initShell } from '../web/js/ui/shell.js';

// ---- which panels a tab shows ----
assert.ok(shownOn('plots devices measure', 'devices') && !shownOn('plots devices measure', 'packets'));
assert.ok(!shownOn('', 'plots') && !shownOn(undefined, 'plots'));
assert.ok(shownOn('plots packets', 'plots', { id: 'dock', alongside: true }));
assert.ok(!shownOn('plots packets', 'plots', { id: 'dock', alongside: false }), 'the table leaves the Plots tab when asked');
assert.ok(shownOn('plots packets', 'packets', { id: 'dock', alongside: false }), 'and is always on its own tab');
assert.ok(shownOn('plots', 'plots', { id: 'other', alongside: false }), 'only the dock follows that tick box');

// ---- the address ----
assert.equal(tabFromHash('#packets'), 'packets'); assert.equal(tabFromHash('settings'), 'settings');
assert.equal(tabFromHash('#nothing'), null); assert.equal(tabFromHash(''), null); assert.equal(tabFromHash(undefined), null);

// ---- the markup agrees with the module ----
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const tabButtons = [...html.matchAll(/class="mtab"[^>]*data-tab="([a-z]+)"/g)].map(m => m[1]);
assert.deepEqual(tabButtons, TABS, 'one button per tab, in order');
const used = new Set();
for (const m of html.matchAll(/data-tabs="([^"]+)"/g)) for (const t of m[1].split(/\s+/)) { assert.ok(TABS.includes(t), `data-tabs names a real tab: ${t}`); used.add(t); }
assert.deepEqual([...used].sort(), [...TABS].sort(), 'every tab shows something');
for (const m of html.matchAll(/class="task" data-task="([a-z]+)"/g)) assert.ok(TASKS[m[1]], `the ${m[1]} shortcut is known`);
for (const t of Object.values(TASKS)) assert.ok(TABS.includes(t.tab));
for (const view of [...Object.values(TASKS).map(t => t.view).filter(Boolean), ...[...html.matchAll(/id="measureTools"[\s\S]*?<\/div>/g)][0][0].matchAll(/data-view="([a-z]+)"/g)].map(v => Array.isArray(v) ? v[1] : v))
  assert.ok(html.includes(`class="viewblock" data-view="${view}"`), `the ${view} view exists`);
for (const card of ['boards', 'tune', 'display', 'decode']) assert.ok(html.includes(`data-card="${card}"`), `${card} card`);
assert.ok(html.indexOf('id="sourcebar"') < html.indexOf('class="presets"') && html.indexOf('class="presets"') < html.indexOf('id="shell"'), 'top bar, then the tasks, then sidebar and main area');
assert.ok(html.indexOf('class="presets"') < html.indexOf('id="stripToggle"') && html.indexOf('id="stripToggle"') < html.indexOf('class="presetlead"'), 'the sidebar button sits beside "I want to", not in the top bar');
assert.ok(/id="stripToggle"[^>]*aria-label="Hide the sidebar"/.test(html) && /id="stripToggle"[^>]*>\s*<svg/.test(html), 'an icon, with its name for a screen reader');
// the firmware tools are a tab: their markup is in the page, the old page only forwards, and no id is used twice
assert.ok(html.includes('id="fwPage" data-tabs="firmware"') && html.includes('id="fwCards"') && html.includes('id="hwConnect"') && html.includes('js/firmware-page.js'));
assert.ok(!/href="firmware\.html"/.test(html), 'no link to the old page');
{ const old = readFileSync(new URL('../web/firmware.html', import.meta.url), 'utf8'); assert.ok(old.includes("location.replace('./#' + (location.hash.slice(1) || 'firmware'))") && !old.includes('<main') && old.length < 1500, 'firmware.html forwards old links to the tab'); }
assert.ok(html.indexOf('id="sidebar"') < html.indexOf('id="stripBody"') && html.indexOf('id="stripBody"') < html.indexOf('id="mainArea"'), 'the controls are in the sidebar');

// the sidebar is not shown on the Firmware tab
{ const css = readFileSync(new URL('../web/css/style.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.shell:has(.mainarea[data-tab="firmware"]) .sidebar { display: none; }') && css.includes('body:has(.mainarea[data-tab="firmware"]) .sidetoggle { visibility: hidden; }')); }

// the Packets and Devices tabs do not repeat themselves inside the dock
{ const css = readFileSync(new URL('../web/css/style.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.mainarea[data-tab="packets"] #dockTabDevices { display: none; }') && css.includes('.mainarea[data-tab="devices"] .dockhead { display: none; }'));
  assert.ok(css.includes('#dockBody { display: block !important; }'), 'a collapsed dock cannot hide a whole tab'); }

// ---- behaviour, on a small stand-in document ----
function fakeDoc() {
  const mk = (id, extra = {}) => { const cls = new Set(extra.cls || []); return { id, dataset: extra.dataset || {}, attrs: {}, tabIndex: 0, checked: extra.checked ?? false, listeners: {}, style: { setProperty() {} }, offsetHeight: 50,
    classList: { toggle(c, on) { on ? cls.add(c) : cls.delete(c); }, contains: c => cls.has(c) },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(e, f) { (this.listeners[e] ||= []).push(f); }, click() { for (const f of this.listeners.click || []) f({}); }, focus() {}, querySelector: () => null }; };
  const tabs = TABS.map(t => mk('mtab-' + t, { dataset: { tab: t } }));
  const panels = [mk('spec', { dataset: { tabs: 'plots' } }), mk('plotarea', { dataset: { tabs: 'plots devices measure' } }), mk('dock', { dataset: { tabs: 'plots packets devices measure' } }), mk('settabs', { dataset: { tabs: 'settings' } }), mk('recPanel', { dataset: { tabs: 'recordings' } })];
  const byId = { mainArea: mk('mainArea'), pktAlongside: mk('pktAlongside', { checked: true }), measureCompare: mk('measureCompare'), measureSelfTest: mk('measureSelfTest'), sourcebar: mk('sourcebar'), stripToggle: mk('stripToggle'), 'stab-diag': mk('stab-diag') };
  const tasks = Object.keys(TASKS).map(k => mk('task-' + k, { dataset: { task: k } })), presets = [mk('preset-ble', { dataset: { preset: 'ble' } })];
  const head = mk('head'); const card = mk('card', { dataset: { card: 'tune' } }); card.querySelector = () => head;
  return { tabs, panels, byId, tasks, presets, card, head, documentElement: mk('html'),
    querySelector: s => s.startsWith('#') ? byId[s.slice(1)] || null : null,
    querySelectorAll: s => s === '.mtab' ? tabs : s === '#mainArea [data-tabs]' ? panels : s === '.task' ? tasks : s === '.preset' ? presets : s === '.sidecard[data-card]' ? [card] : [] };
}
function fakeWin(hash = '', stored = {}) {
  const store = { ...stored };
  globalThis.localStorage = { getItem: k => k in store ? store[k] : null, setItem: (k, v) => { store[k] = String(v); } };
  return { store, location: { hash, pathname: '/', search: '' }, history: { replaceState(_, __, url) { this.url = url; } }, addEventListener() {}, setTimeout: f => f() };
}
const off = (doc, id) => doc.panels.find(p => p.id === id).classList.contains('tab-off');
{
  const doc = fakeDoc(), win = fakeWin(), calls = [];
  const shell = initShell({ doc, win, openView: v => calls.push('view ' + v), setDockTab: t => calls.push('dock ' + t), onLayout: () => calls.push('layout') });
  assert.equal(shell.tab(), 'plots'); assert.ok(!off(doc, 'spec') && !off(doc, 'dock') && off(doc, 'settabs') && off(doc, 'recPanel'));
  doc.tabs[1].click();   // Packets
  assert.equal(shell.tab(), 'packets'); assert.ok(off(doc, 'spec') && off(doc, 'plotarea') && !off(doc, 'dock')); assert.ok(calls.includes('dock packets'));
  assert.equal(win.store['ya-esp32-sdr.tab'], 'packets'); assert.equal(win.history.url, '#packets'); assert.equal(doc.tabs[1].attrs['aria-selected'], 'true'); assert.equal(doc.tabs[0].tabIndex, -1);
  doc.tasks[1].click();  // Survey a band
  assert.equal(shell.tab(), 'measure'); assert.ok(calls.includes('view survey'));
  doc.tasks[2].click();  // Compare boards
  assert.ok(calls.includes('view boards') && calls.includes('dock compare'));
  doc.byId.measureSelfTest.click(); assert.equal(shell.tab(), 'settings');
  doc.presets[0].click(); assert.equal(shell.tab(), 'plots', 'a decoding task brings the plots back from Settings');
  doc.tabs[1].click(); doc.presets[0].click(); assert.equal(shell.tab(), 'packets', 'but leaves the Packets tab alone');
  // the table leaves the Plots tab when the box is cleared, and that is remembered
  doc.tabs[0].click(); doc.byId.pktAlongside.checked = false; doc.byId.pktAlongside.listeners.change[0]();
  assert.ok(off(doc, 'dock')); assert.equal(win.store['ya-esp32-sdr.pktAlongside'], '0');
  // a card folds and is remembered
  doc.head.click(); assert.ok(doc.card.classList.contains('folded')); assert.equal(doc.head.attrs['aria-expanded'], 'false'); assert.deepEqual(JSON.parse(win.store['ya-esp32-sdr.sidecards']), { tune: true });
  assert.ok(calls.includes('layout'));
}
{ // what was remembered comes back; the address wins over it
  let doc = fakeDoc(), win = fakeWin('', { 'ya-esp32-sdr.tab': 'devices', 'ya-esp32-sdr.pktAlongside': '0', 'ya-esp32-sdr.sidecards': '{"tune":true}' });
  let shell = initShell({ doc, win });
  assert.equal(shell.tab(), 'devices'); assert.equal(doc.byId.pktAlongside.checked, false); assert.ok(doc.card.classList.contains('folded'));
  doc = fakeDoc(); win = fakeWin('#settings', { 'ya-esp32-sdr.tab': 'devices' }); shell = initShell({ doc, win }); assert.equal(shell.tab(), 'settings');
  doc = fakeDoc(); win = fakeWin('', { 'ya-esp32-sdr.tab': 'gone', 'ya-esp32-sdr.sidecards': 'not json' }); shell = initShell({ doc, win }); assert.equal(shell.tab(), 'plots', 'a tab that no longer exists falls back');
}
console.log(`shell ok: ${TABS.length} tabs, each showing its panels; address, shortcuts, the packets tick box and card folding remembered`);
