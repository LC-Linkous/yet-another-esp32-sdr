#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * Run the site from this folder instead of from GitHub Pages.
 *
 *   node tools/serve.mjs [--port 8000] [--host 127.0.0.1] [--browser edge|chrome|firefox|<path>|none]
 *                        [--page tool|firmware|about] [--firmware fetch|<folder>]
 *
 * It hands out the files in web/ and nothing else: no endpoints, nothing is
 * written, and the pages are the very files the live site is made of. The
 * live site does not depend on this in any way.
 *
 * Settings come from, in order: the flags above, the environment, a `.env`
 * file in the repository root (see .env.example), and the defaults:
 *
 *   YA_ESP32_SDR_PORT      8000; if it is taken, the next free one
 *   YA_ESP32_SDR_HOST      127.0.0.1, so only this computer can open the page.
 *                    0.0.0.0 lets other devices on your network open it too.
 *   YA_ESP32_SDR_BROWSER   empty: the system's default browser. edge, chrome or
 *                    firefox, or the path of a program. none: only print the address.
 *   YA_ESP32_SDR_PAGE      tool (default), firmware or about: the page that opens
 *   YA_ESP32_SDR_FIRMWARE  empty: the Firmware page shows whatever is in web/firmware/.
 *                    fetch: download the published builds into it first.
 *                    a folder: serve that folder as /firmware/ (your own builds).
 *
 * Every file is sent with "do not keep", so a refresh always shows the files as they are now.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join, resolve, extname, dirname, sep, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULTS = { port: 8000, host: '127.0.0.1', browser: '', page: 'tool', firmware: '' };
const PAGES = { tool: '', firmware: '#firmware', about: 'about.html' };   // the firmware tools are a tab of the tool
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.bin': 'application/octet-stream', '.sigmf': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

/** The KEY=value lines of a .env file. `#` starts a comment; quotes around a value are dropped. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw); if (!m) continue;
    let v = m[2]; const q = /^(['"])(.*)\1$/.exec(v);
    out[m[1]] = q ? q[2] : v.replace(/\s+#.*$/, '');
  }
  return out;
}

/** Flags over environment over .env over defaults. Throws with a sentence a person can act on. */
export function settings(argv = [], env = {}, file = {}) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(port|host|browser|page|firmware)(?:=(.*))?$/.exec(argv[i]);
    if (!m) throw new Error(`unknown option ${argv[i]}; the options are --port --host --browser --page --firmware`);
    flags[m[1]] = m[2] ?? argv[++i]; if (flags[m[1]] === undefined) throw new Error(`--${m[1]} needs a value`);
  }
  // ESPSDR_…: the names these settings had for a day, before the project was renamed. Still read, after the new ones.
  const named = (src, k) => src['YA_ESP32_SDR_' + k.toUpperCase()] ?? src['ESPSDR_' + k.toUpperCase()];
  const pick = k => flags[k] ?? named(env, k) ?? named(file, k) ?? DEFAULTS[k];
  const s = { port: Number(pick('port')), host: String(pick('host')).trim(), browser: String(pick('browser')).trim(), page: String(pick('page')).trim().toLowerCase(), firmware: String(pick('firmware')).trim() };
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) throw new Error(`the port must be a whole number from 1 to 65535, not "${pick('port')}"`);
  if (!(s.page in PAGES)) throw new Error(`the page must be tool, firmware or about, not "${s.page}"`);
  if (!/^[0-9a-fA-F:.]+$|^localhost$/.test(s.host)) throw new Error(`the host must be an address such as 127.0.0.1 or 0.0.0.0, not "${s.host}"`);
  return s;
}

/** The file a request path stands for, or null when it would leave the folder being served. */
export function fileFor(root, urlPath) {
  let path; try { path = decodeURIComponent(urlPath.split('?')[0].split('#')[0]); } catch { return null; }
  if (path.includes('\0')) return null;
  const full = resolve(root, '.' + (path.startsWith('/') ? path : '/' + path)), base = resolve(root);
  return full === base || full.startsWith(base + sep) ? full : null;
}

/** The program and arguments that open `url`: in the system's browser when `browser` is empty. Null for "none". */
export function browserCommand(platform, browser, url) {
  const b = browser.toLowerCase();
  if (b === 'none') return null;
  if (!b) return platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const known = { edge: { win32: 'msedge', darwin: 'Microsoft Edge', linux: 'microsoft-edge' }, chrome: { win32: 'chrome', darwin: 'Google Chrome', linux: 'google-chrome' }, firefox: { win32: 'firefox', darwin: 'Firefox', linux: 'firefox' } }[b];
  if (!known) return [browser, [url]];                       // a path to a program
  const name = known[platform] ?? known.linux;
  return platform === 'win32' ? ['cmd', ['/c', 'start', '""', name, url]] : platform === 'darwin' ? ['open', ['-a', name, url]] : [name, [url]];
}

/** A server for `webRoot`, with `firmwareDir` (if given) standing in for /firmware/. Not yet listening. */
export function makeServer(webRoot, firmwareDir = null) {
  return createServer((req, res) => {
    const send = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(req.method === 'HEAD' ? undefined : text + '\n'); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'This server only hands out files.');
    const path = (req.url || '/').split('?')[0];
    let file = firmwareDir && (path === '/firmware' || path.startsWith('/firmware/')) ? fileFor(firmwareDir, path.slice('/firmware'.length) || '/') : fileFor(webRoot, path);
    if (!file) return send(403, 'Outside the folder being served.');
    if (existsSync(file) && statSync(file).isDirectory()) {
      if (!path.endsWith('/')) { res.writeHead(301, { Location: path + '/', 'Cache-Control': 'no-store' }); return res.end(); }   // so that relative addresses in the page resolve
      file = join(file, 'index.html');
    }
    if (!existsSync(file) || !statSync(file).isFile()) return send(404, `Not found: ${path}`);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': statSync(file).size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

/** Listen on `port`, or on the next free one up to 20 further on. Resolves with the port in use. */
export function listen(server, port, host) {
  return new Promise((done, fail) => {
    let tries = 0;
    const attempt = p => { server.once('error', e => { if (e.code === 'EADDRINUSE' && tries++ < 20 && p) attempt(p + 1); else fail(e); }); server.listen(p, host, () => done(server.address().port)); };
    attempt(port);
  });
}

/** This computer's addresses on the local network. */
export const lanAddresses = (nets = networkInterfaces()) => Object.values(nets).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);

async function main() {
  const envFile = join(ROOT, '.env');
  let s; try { s = settings(process.argv.slice(2), process.env, existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}); }
  catch (e) { console.error(`serve: ${e.message}`); process.exit(2); }
  const web = join(ROOT, 'web'); let firmwareDir = null;
  if (s.firmware.toLowerCase() === 'fetch') {
    console.log('Fetching the published firmware builds into web/firmware/ …');
    const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'firmware_fetch.mjs')], { stdio: 'inherit' });
    if (r.status !== 0) console.log('That did not complete; the Firmware page will show what is there.');
  } else if (s.firmware) {
    firmwareDir = isAbsolute(s.firmware) ? s.firmware : resolve(ROOT, s.firmware);
    if (!existsSync(join(firmwareDir, 'index.json'))) { console.error(`serve: ${firmwareDir} has no index.json, so it is not a firmware folder as the Firmware page reads it (firmware/README.md describes the layout).`); process.exit(2); }
  }
  const server = makeServer(web, firmwareDir);
  let port; try { port = await listen(server, s.port, s.host); } catch (e) { console.error(`serve: cannot listen on ${s.host}:${s.port}: ${e.message}`); process.exit(1); }
  const local = s.host === '0.0.0.0' || s.host === '::' ? 'localhost' : s.host === '127.0.0.1' ? 'localhost' : s.host, url = `http://${local}:${port}/${PAGES[s.page]}`;
  console.log(`\nyet-another-esp32-sdr, from ${web}\n\n  ${url}\n`);
  if (port !== s.port) console.log(`  (port ${s.port} was taken)`);
  console.log(`  Firmware page: ${firmwareDir ? 'your folder ' + firmwareDir : existsSync(join(web, 'firmware', 'index.json')) ? 'the builds in web/firmware/' : 'no builds here; start with --firmware fetch to download the published ones'}`);
  if (s.host === '0.0.0.0' || s.host === '::') {
    console.log('\n  Other devices on your network can open it too:');
    for (const a of lanAddresses()) console.log(`    http://${a}:${port}/${PAGES[s.page]}`);
    console.log('  A board can only be connected from this computer: browsers allow Web Serial on localhost and https only.\n  Elsewhere the simulator and recordings work. Anyone on the network can read the files in web/ while this runs.');
  } else console.log('  Only this computer can open it.');
  console.log('\n  Ctrl+C stops it.\n');
  const cmd = browserCommand(process.platform, s.browser, url);
  if (cmd) { try { const c = spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' }); c.on('error', () => console.log(`  Could not start the browser (${s.browser || 'system default'}); open the address above yourself.`)); c.unref(); } catch { console.log('  Could not start the browser; open the address above yourself.'); } }
  process.on('SIGINT', () => { server.close(); process.exit(0); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
