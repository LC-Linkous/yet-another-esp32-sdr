// SPDX-License-Identifier: GPL-3.0-only
// The rename of 28 December 2026 (espsdr-web -> yet-another-esp32-sdr): what a browser remembered
// moves across once, and files written under the old name are still read.
//   node tests/moved_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFile } from '../web/js/ui/settings.js';
import { Watcher, ANOMALY_FORMAT } from '../web/js/ui/anomaly.js';
import { settings as serveSettings } from '../tools/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), script = readFileSync(join(root, 'web/js/moved.js'), 'utf8');
const storage = seed => { const m = new Map(Object.entries(seed)); return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, dump: () => Object.fromEntries(m) }; };
const run = store => new Function('window', script)({ localStorage: store });

// both old prefixes move; other sites' keys on the same origin are left alone; old entries stay
let s = storage({ 'espsdr-web.theme': 'light', 'espsdr-web.settings': '{"a":1}', 'espsdr.pktfilters': '["rssi > -60"]', 'hackrf-web.theme': 'dark', 'espsdrother': 'x' });
run(s);
assert.deepEqual(s.dump(), { 'espsdr-web.theme': 'light', 'espsdr-web.settings': '{"a":1}', 'espsdr.pktfilters': '["rssi > -60"]', 'hackrf-web.theme': 'dark', 'espsdrother': 'x',
  'ya-esp32-sdr.theme': 'light', 'ya-esp32-sdr.settings': '{"a":1}', 'ya-esp32-sdr.pktfilters': '["rssi > -60"]', 'ya-esp32-sdr.moved': '1' });
// once only: a setting changed afterwards is not overwritten by the old value on the next visit
s.setItem('ya-esp32-sdr.theme', 'dark'); run(s); assert.equal(s.getItem('ya-esp32-sdr.theme'), 'dark');
// a value already set under the new name wins
s = storage({ 'espsdr-web.theme': 'light', 'ya-esp32-sdr.theme': 'dark' }); run(s); assert.equal(s.getItem('ya-esp32-sdr.theme'), 'dark');
// a fresh browser: only the mark
s = storage({}); run(s); assert.deepEqual(s.dump(), { 'ya-esp32-sdr.moved': '1' });
// storage switched off: no error reaches the page
assert.doesNotThrow(() => new Function('window', script)({ get localStorage() { throw new Error('denied'); } }));
// every page loads it before anything else reads a setting
for (const [page, src] of [['web/index.html', 'js/moved.js'], ['web/firmware.html', 'js/moved.js'], ['web/about.html', 'js/moved.js'], ['web/classic/index.html', '../js/moved.js']]) {
  const html = readFileSync(join(root, page), 'utf8'), at = html.indexOf(`<script src="${src}`); assert.ok(at > 0, `${page} loads moved.js`);
  const first = html.search(/localStorage|<script type="module"/); assert.ok(first < 0 || at < first, `${page}: before the first use of storage`);
}
// nothing in the pages still reads or writes the old keys
for (const f of ['web/js/app.js', 'web/js/ui/settings.js', 'web/js/ui/theme.js', 'web/js/ui/console.js', 'web/js/ui/packets.js', 'web/js/firmware-page.js', 'web/index.html'])
  assert.ok(!/['"`]espsdr(-web)?\./.test(readFileSync(join(root, f), 'utf8')), `${f} uses the new names`);

// ---- files written under the old name still open ----
assert.deepEqual(parseFile(JSON.stringify({ app: 'espsdr-web', kind: 'settings', version: '1.0.0', settings: {} })), parseFile(JSON.stringify({ app: 'yet-another-esp32-sdr', kind: 'settings', version: '1.0.0', settings: {} })));
assert.throws(() => parseFile(JSON.stringify({ app: 'hackrf-web', kind: 'settings', settings: {} })), /hackrf-web/);
for (const kind of ['espsdr-baseline', 'ya-esp32-sdr-baseline']) { const w = new Watcher(); assert.doesNotThrow(() => w.load({ kind, format: ANOMALY_FORMAT, name: 'kept', lanes: {} }), kind); assert.equal(w.baselines.length, 1); assert.equal(w.baselines[0].kind, 'ya-esp32-sdr-baseline', 'kept under the new name'); }
assert.throws(() => new Watcher().load({ kind: 'something-else', format: ANOMALY_FORMAT, lanes: {} }), /not a baseline/);
// the local server's settings: the new names, and the day-old ones still read after them
assert.equal(serveSettings([], { YA_ESP32_SDR_PORT: '8101' }, {}).port, 8101); assert.equal(serveSettings([], {}, { ESPSDR_PORT: '8102' }).port, 8102);
assert.equal(serveSettings([], {}, { ESPSDR_PORT: '8102', YA_ESP32_SDR_PORT: '8103' }).port, 8103, 'the new name wins');
console.log('moved: ok');
