// SPDX-License-Identifier: GPL-3.0-only
// The local server: settings, the files it will and will not hand out, and the browser it starts.
//   node tests/serve_test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { parseEnv, settings, fileFor, browserCommand, makeServer, listen, lanAddresses, DEFAULTS } from '../tools/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- .env ----
assert.deepEqual(parseEnv('# a comment\nYA_ESP32_SDR_PORT=8080\n\nexport YA_ESP32_SDR_BROWSER = "C:\\Program Files\\Edge\\msedge.exe"\nYA_ESP32_SDR_PAGE=firmware   # the page\nYA_ESP32_SDR_FIRMWARE=\nnot a line\r\nYA_ESP32_SDR_HOST=\'0.0.0.0\'\r\n'),
  { YA_ESP32_SDR_PORT: '8080', YA_ESP32_SDR_BROWSER: 'C:\\Program Files\\Edge\\msedge.exe', YA_ESP32_SDR_PAGE: 'firmware', YA_ESP32_SDR_FIRMWARE: '', YA_ESP32_SDR_HOST: '0.0.0.0' });
assert.deepEqual(parseEnv(readFileSync(join(root, '.env.example'), 'utf8')), { YA_ESP32_SDR_PORT: '8000', YA_ESP32_SDR_HOST: '127.0.0.1', YA_ESP32_SDR_BROWSER: '', YA_ESP32_SDR_PAGE: 'tool', YA_ESP32_SDR_FIRMWARE: '' }, 'the example file is the defaults');
assert.deepEqual(settings([], {}, parseEnv(readFileSync(join(root, '.env.example'), 'utf8'))), DEFAULTS);

// ---- settings: flags over environment over .env over defaults ----
assert.deepEqual(settings(), DEFAULTS); assert.equal(DEFAULTS.host, '127.0.0.1', 'only this computer unless asked'); assert.equal(DEFAULTS.browser, '', 'the system browser unless asked');
const file = { YA_ESP32_SDR_PORT: '8001', YA_ESP32_SDR_PAGE: 'about', YA_ESP32_SDR_BROWSER: 'chrome' };
assert.equal(settings([], {}, file).port, 8001); assert.equal(settings([], { YA_ESP32_SDR_PORT: '8002' }, file).port, 8002); assert.equal(settings(['--port', '8003'], { YA_ESP32_SDR_PORT: '8002' }, file).port, 8003);
assert.equal(settings(['--port=8004'], {}, file).port, 8004); assert.equal(settings(['--browser', 'none'], {}, file).browser, 'none'); assert.equal(settings([], {}, file).page, 'about');
assert.equal(settings([], { PORT: '9', BROWSER: 'lynx', HOST: 'x' }, {}).port, 8000, "the system's own PORT and BROWSER variables are not read");
assert.equal(settings([], { BROWSER: 'lynx' }, {}).browser, '');
assert.throws(() => settings(['--port', 'eighty']), /whole number/); assert.throws(() => settings(['--port', '70000']), /whole number/); assert.throws(() => settings(['--page', 'home']), /tool, firmware or about/);
assert.throws(() => settings(['--host', 'my pc']), /address/); assert.throws(() => settings(['--verbose']), /unknown option/); assert.throws(() => settings(['--port']), /needs a value/);
assert.equal(settings(['--host', '0.0.0.0']).host, '0.0.0.0');

// ---- which file a request stands for ----
const R = sep === '\\' ? 'C:\\site\\web' : '/site/web';
assert.equal(fileFor(R, '/'), R); assert.equal(fileFor(R, '/js/app.js?v=abc'), join(R, 'js', 'app.js'), 'the version in an address is ignored');
for (const bad of ['/../secret', '/js/../../secret', '/%2e%2e/secret', '/..%2fsecret', '/%2e%2e%2f%2e%2e%2fetc/passwd', '/a%00b', '/%E0%A4%A']) assert.equal(fileFor(R, bad), null, bad);
assert.equal(fileFor(R, '/js/../css/style.css'), join(R, 'css', 'style.css'), 'going up and staying inside is fine');

// ---- the browser ----
const U = 'http://localhost:8000/';
assert.equal(browserCommand('win32', 'none', U), null); assert.equal(browserCommand('linux', 'NONE', U), null);
assert.deepEqual(browserCommand('win32', '', U), ['cmd', ['/c', 'start', '""', U]]); assert.deepEqual(browserCommand('darwin', '', U), ['open', [U]]); assert.deepEqual(browserCommand('linux', '', U), ['xdg-open', [U]]);
assert.deepEqual(browserCommand('win32', 'edge', U), ['cmd', ['/c', 'start', '""', 'msedge', U]]); assert.deepEqual(browserCommand('darwin', 'Chrome', U), ['open', ['-a', 'Google Chrome', U]]); assert.deepEqual(browserCommand('linux', 'firefox', U), ['firefox', [U]]);
assert.deepEqual(browserCommand('win32', 'C:\\Apps\\browser.exe', U), ['C:\\Apps\\browser.exe', [U]], 'anything else is taken as a program');
assert.deepEqual(lanAddresses({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }], eth: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }, { family: 'IPv6', internal: false, address: 'fe80::1' }] }), ['192.168.1.20']);

// ---- a real server on a made-up site ----
const get = (port, path, method = 'GET') => new Promise((done, fail) => { const r = request({ host: '127.0.0.1', port, path, method }, res => { const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() })); }); r.on('error', fail); r.end(); });
const dir = mkdtempSync(join(tmpdir(), 'serve-')), web = join(dir, 'web'), fw = join(dir, 'mine');
mkdirSync(join(web, 'js'), { recursive: true }); mkdirSync(join(web, 'firmware')); mkdirSync(fw); mkdirSync(join(web, 'classic'));
writeFileSync(join(web, 'index.html'), '<h1>tool</h1>'); writeFileSync(join(web, 'js', 'app.js'), 'export const a = 1;'); writeFileSync(join(web, 'firmware', 'index.json'), '{"from":"web"}');
writeFileSync(join(fw, 'index.json'), '{"from":"mine"}'); writeFileSync(join(fw, 'image.bin'), Buffer.from([1, 2, 3, 4])); writeFileSync(join(dir, 'secret.txt'), 'not for serving'); writeFileSync(join(web, 'classic', 'index.html'), 'old');
const a = makeServer(web), b = makeServer(web, fw), c = makeServer(web);
try {
  const pa = await listen(a, 0, '127.0.0.1'); assert.ok(pa > 0); assert.equal(a.address().address, '127.0.0.1', 'bound to this computer only');
  let r = await get(pa, '/'); assert.equal(r.status, 200); assert.equal(r.body, '<h1>tool</h1>'); assert.match(r.headers['content-type'], /^text\/html/); assert.equal(r.headers['cache-control'], 'no-store', 'a refresh always shows the files as they are');
  r = await get(pa, '/js/app.js?v=abc1234'); assert.equal(r.status, 200); assert.match(r.headers['content-type'], /^text\/javascript/, 'a module must be sent as a script or the browser refuses it');
  r = await get(pa, '/firmware/index.json'); assert.equal(r.body, '{"from":"web"}');
  r = await get(pa, '/classic'); assert.equal(r.status, 301); assert.equal(r.headers.location, '/classic/'); assert.equal((await get(pa, '/classic/')).body, 'old');
  assert.equal((await get(pa, '/nothing.html')).status, 404); assert.equal((await get(pa, '/js/')).status, 404, 'a folder is not listed');
  for (const bad of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/js/..%2f..%2fsecret.txt']) { r = await get(pa, bad); assert.ok([403, 404].includes(r.status) && !r.body.includes('not for serving'), `${bad} -> ${r.status}`); }
  assert.equal((await get(pa, '/', 'POST')).status, 405); assert.equal((await get(pa, '/index.html', 'DELETE')).status, 405);
  r = await get(pa, '/index.html', 'HEAD'); assert.equal(r.status, 200); assert.equal(r.body, ''); assert.equal(r.headers['content-length'], '13');
  // your own firmware folder stands in for /firmware/, and nothing outside it is reachable through it
  const pb = await listen(b, 0, '127.0.0.1');
  assert.equal((await get(pb, '/firmware/index.json')).body, '{"from":"mine"}'); r = await get(pb, '/firmware/image.bin'); assert.equal(r.headers['content-type'], 'application/octet-stream'); assert.equal(r.headers['content-length'], '4');
  r = await get(pb, '/firmware/..%2fsecret.txt'); assert.ok(!r.body.includes('not for serving')); assert.equal((await get(pb, '/')).body, '<h1>tool</h1>');
  // a taken port: the next free one
  const pc = await listen(c, pa, '127.0.0.1'); assert.ok(pc > pa && pc <= pa + 20, `port ${pa} was taken, got ${pc}`); assert.equal((await get(pc, '/')).status, 200);
  console.log('serve: ok');
} finally { for (const s of [a, b, c]) s.close(); rmSync(dir, { recursive: true, force: true }); }
