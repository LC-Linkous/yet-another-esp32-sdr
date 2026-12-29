// The Settings tab's General part: saved setups, and the list of what the
// browser keeps for the page.
//   node tests/general_test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSetups, putSetup, dropSetup, summarise, cleanName, MAX_SETUPS, MAX_NAME, SETUPS_KEY } from '../web/js/ui/setups.js';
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
console.log('general ok: saved setups (add, replace, limit, checked on reading), the stored list in plain words, forget everything leaves other entries alone');
