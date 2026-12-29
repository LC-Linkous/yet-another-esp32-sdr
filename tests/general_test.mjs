// The Settings tab's General part: saved setups, and the list of what the
// browser keeps for the page.
//   node tests/general_test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSetups, putSetup, dropSetup, summarise, cleanName, MAX_SETUPS, MAX_NAME, SETUPS_KEY, exportSetups, importSetups, SETUPS_FORMAT } from '../web/js/ui/setups.js';
import { holds } from '../web/js/record/folder.js';
import { describe, listStored, forgetAll, PREFIX, OLD_PREFIX } from '../web/js/ui/stored.js';
import { SETTING_IDS, sanitize } from '../web/js/ui/settings.js';

// ---- setups ----
assert.equal(cleanName('  BLE   38 \n'), 'BLE 38'); assert.equal(cleanName(null), ''); assert.equal(cleanName('x'.repeat(99)).length, MAX_NAME);
let list = [];
let r = putSetup(list, '  ', { freq: '2426' }); assert.ok(r.error && r.list === list, 'a setup needs a name');
r = putSetup(list, 'BLE 38', { freq: '2426', rate: '8000000', agc: true, decDecoder: 'ble-adv' }, new Date('2026-12-29T10:00:00Z')); list = r.list;
assert.equal(r.error, null); assert.equal(r.replaced, false); assert.equal(list[0].saved, '2026-12-29T10:00:00.000Z');
r = putSetup(list, 'Scan', { freq: '2442', rate: '80000000', agc: false, gain: '40', decDecoder: 'off' }); list = r.list;
assert.deepEqual(list.map(s => s.name), ['Scan', 'BLE 38'], 'newest first');
r = putSetup(list, 'ble 38', { freq: '2480' }); list = r.list;
assert.ok(r.replaced); assert.deepEqual(list.map(s => s.name), ['ble 38', 'Scan'], 'the same name, whatever its case, is replaced'); assert.equal(list[0].settings.freq, '2480');
assert.equal(summarise({ freq: '2426', rate: '8000000', agc: true, decDecoder: 'ble-adv' }), '2426 MHz · 8 MS/s · AGC · decoder ble-adv');
assert.equal(summarise({ freq: '2442', rate: '80000000', agc: false, gain: '40', decDecoder: 'off' }), '2442 MHz · 80 MS/s · gain 40'); assert.equal(summarise({}), 'AGC'); assert.equal(summarise(null), 'AGC');
assert.deepEqual(dropSetup(list, 'SCAN').map(s => s.name), ['ble 38']);
let full = []; for (let i = 0; i < MAX_SETUPS; i++) full = putSetup(full, 's' + i, {}).list;
assert.ok(putSetup(full, 'one more', {}).error, 'a full list says so'); assert.equal(putSetup(full, 's3', { a: 1 }).error, null, 'but an existing one can still be replaced');
// what is read back from storage is checked
assert.deepEqual(parseSetups('not json'), []); assert.deepEqual(parseSetups('{"a":1}'), []); assert.deepEqual(parseSetups(null), []);
assert.deepEqual(parseSetups(JSON.stringify([{ name: 'a', settings: { freq: '1' }, saved: 'x' }, { name: 'A', settings: {} }, { name: '', settings: {} }, { name: 'b' }, { name: 'c', settings: [] }, 7])).map(s => s.name), ['a']);
assert.equal(parseSetups(JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ name: 'n' + i, settings: {} })))).length, MAX_SETUPS);
// a setup is the settings file's object: the same check lets it in
{
  const kinds = Object.fromEntries(SETTING_IDS.map(id => [id, ['agc', 'decAuto', 'decOptRate', 'persist', 'iqcorrect'].includes(id) ? 'checkbox' : 'value']));
  const { settings, dropped } = sanitize({ freq: '2426', agc: true, evil: '<script>', rate: { no: 1 } }, kinds);
  assert.deepEqual(settings, { freq: '2426', agc: true }); assert.deepEqual(dropped.sort(), ['evil', 'rate']);
  assert.ok(readFileSync(new URL('../web/js/ui/settings.js', import.meta.url), 'utf8').includes('apply(sanitize(settings, kinds).settings)'), 'a setup goes through that check when used');
}

// ---- setups as a file: out and back in ----
{
  const mine = putSetup(putSetup([], 'BLE 38', { freq: '2426' }).list, 'Scan', { freq: '2442' }).list;
  const text = exportSetups(mine, new Date('2026-12-29T18:30:00Z')), doc = JSON.parse(text);
  assert.equal(doc.format, SETUPS_FORMAT); assert.equal(doc.version, 1); assert.equal(doc.exported, '2026-12-29T18:30:00.000Z'); assert.deepEqual(doc.setups.map(s => s.name), ['Scan', 'BLE 38']);
  let r = importSetups([], text); assert.equal(r.error, null); assert.deepEqual([r.added, r.replaced, r.skipped], [2, 0, 0]); assert.deepEqual(r.list.map(s => s.name), ['Scan', 'BLE 38'], 'the file\'s order is kept');
  // into a list that has one of them, changed, and one of its own
  const here = putSetup(putSetup([], 'ble 38', { freq: '2480' }).list, 'Mine', { freq: '2405' }).list;
  r = importSetups(here, text); assert.deepEqual([r.added, r.replaced, r.skipped], [1, 1, 0]); assert.deepEqual(r.list.map(s => s.name), ['Scan', 'BLE 38', 'Mine']);
  assert.equal(r.list.find(s => s.name === 'BLE 38').settings.freq, '2426', 'the file\'s setup replaces the one of the same name'); assert.equal(here.length, 2, 'the list passed in is not changed');
  // what is not a setups file is refused, and says what it is not
  assert.match(importSetups(here, 'not json').error, /not JSON/); assert.match(importSetups(here, '{"format":"ya-esp32-sdr-settings","settings":{}}').error, /not a setups file/); assert.match(importSetups(here, 'null').error, /not a setups file/);
  assert.equal(importSetups(here, 'x').list, here);
  // rubbish inside a real file is left out and counted; a full list takes no more, but still replaces
  r = importSetups([], JSON.stringify({ format: SETUPS_FORMAT, setups: [{ name: 'ok', settings: {} }, { name: '', settings: {} }, { nope: 1 }, 5] })); assert.deepEqual([r.added, r.skipped], [1, 3]);
  let full = []; for (let i = 0; i < MAX_SETUPS; i++) full = putSetup(full, 's' + i, {}).list;
  r = importSetups(full, JSON.stringify({ format: SETUPS_FORMAT, setups: [{ name: 'new', settings: {} }, { name: 'S3', settings: { a: 1 } }] })); assert.deepEqual([r.added, r.replaced, r.skipped], [0, 1, 1]); assert.equal(r.list.length, MAX_SETUPS);
  assert.equal(holds('ya-esp32-sdr-setups-20261229-1830.json'), 'safe', 'a setups file holds control values only');
}

// ---- what the browser keeps ----
function storage(init) { const m = new Map(Object.entries(init)); return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.has(k) ? m.get(k) : null, removeItem: k => { m.delete(k); }, keys: () => [...m.keys()] }; }
{
  const s = storage({ [PREFIX + 'settings']: 'x'.repeat(500), [PREFIX + 'theme']: 'light', [OLD_PREFIX + 'theme']: 'dark', 'someone-else': 'keep', [PREFIX + 'pktfilters']: '[]', [PREFIX + 'brandnew']: '1' });
  const rows = listStored(s);
  assert.deepEqual(rows.map(r => r.key), [PREFIX + 'settings', PREFIX + 'theme', OLD_PREFIX + 'theme', PREFIX + 'pktfilters', PREFIX + 'brandnew'], 'only the page\'s own entries, largest first');
  assert.equal(rows[0].bytes, 500); assert.ok(rows[0].what.startsWith('The values of'));
  assert.ok(rows.find(r => r.key === OLD_PREFIX + 'theme').what.includes('before the project was renamed'));
  assert.ok(rows.find(r => r.key === PREFIX + 'pktfilters').personal && !rows[0].personal);
  assert.equal(rows.find(r => r.key === PREFIX + 'brandnew').what, 'Something a part of the page remembered', 'an entry with no description is still listed');
  assert.equal(forgetAll(s), 5); assert.deepEqual(s.keys(), ['someone-else'], 'another site\'s or tool\'s entries are never touched');
}
// every key the page's code names has a description
{
  const root = fileURLToPath(new URL('../web/', import.meta.url)), found = new Set();
  const walk = dir => { for (const n of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, n.name); if (n.isDirectory()) { if (!['vendor', 'firmware'].includes(n.name)) walk(p); } else if (/\.(js|html)$/.test(n.name)) for (const m of readFileSync(p, 'utf8').matchAll(/ya-esp32-sdr\.([A-Za-z0-9_]+)/g)) found.add(m[1]); } };
  walk(root);
  for (const k of found) assert.notEqual(describe(PREFIX + k).what, 'Something a part of the page remembered', `"${k}" is stored by the page and needs a line in stored.js`);
  assert.ok(found.has('setups') && SETUPS_KEY === PREFIX + 'setups' && found.size >= 30);
}
// the page has the controls
{
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const id of ['setupName', 'setupSave', 'setupStatus', 'setupBody', 'setupWrap', 'setupEmpty', 'setStartTab', 'setRealAddr', 'storedBody', 'storedRefresh', 'storedForgetAll', 'storedStatus', 'evlogReal', 'drReal']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.indexOf('id="stab-set"') < html.indexOf('id="stab-adv"') && /id="stab-set"[^>]*aria-selected="true"/.test(html) && /id="spanel-adv"[^>]*hidden/.test(html), 'General is first and shown first');
}
// ---- everything that saves says where: the same words everywhere ----
{
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const group = legend => { const i = html.indexOf(`<legend>${legend}</legend>`); assert.ok(i > 0, legend); return html.slice(i, html.indexOf('</fieldset>', i)); };
  for (const g of ['Remembered controls', 'Look', 'Saved setups', 'When the page opens', 'Addresses in the files you make', 'A note in each recording']) assert.ok(group(g).includes('class="where where-browser"'), `"${g}" says it is kept in this browser`);
  for (const g of ['Remembered controls', 'Saved setups']) assert.ok(group(g).includes('class="where where-file"'), `"${g}" says it can also be a file`);
  assert.ok(group('Where they go').includes('class="where where-folder"') && group('Where they go').includes('class="where where-browser"'));
  assert.ok(group('What this browser keeps for the page').includes('local storage') && group('What this browser keeps for the page').includes('not a cookie'));
  for (const id of ['pktSave', 'anomFreeze']) assert.ok(new RegExp(`id="${id}"[^>]*data-where="browser"`).test(html), id);
  assert.ok(/id="evlogDownload"[^>]*data-where="file"/.test(html) && /id="evlogOn"> Keep a log<\/label> <span class="where where-tab"/.test(html));
  for (const sel of ['id="hwLabelSet"', 'id="toneSave"', 'data-cmd="SAVE"']) assert.ok(new RegExp(`${sel}[^>]*data-where="board"`).test(html), sel);
  assert.ok(html.includes('>Save to the board</button>') && html.includes('the table is kept in this browser'));
  for (const id of ['setupExport', 'setupImport', 'setupFile']) assert.ok(html.includes(`id="${id}"`), id);
  const titles = [...html.matchAll(/class="where where-browser" title="([^"]+)"/g)].map(m => m[1]);
  assert.ok(titles.length >= 7 && titles.every(t => /local storage/.test(t) && /not a cookie/.test(t)), 'each such mark explains itself the same way');
}
console.log('general ok: saved setups (add, replace, limit, checked on reading), the stored list in plain words, forget everything leaves other entries alone');
