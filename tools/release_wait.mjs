#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Wait until a release asset that was just uploaded is what the public
// download address serves, then exit. The firmware workflow runs this between
// replacing an asset and starting the Pages deploy.
//
//   node tools/release_wait.mjs <tag> <file> [--repo owner/name] [--minutes 6]
//
// <file> is the local file that was uploaded under its own name. Exits 0 when
// the served bytes have the same SHA-256, 1 if they still differ at the end.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

const args = process.argv.slice(2), opt = name => { const i = args.indexOf('--' + name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const repo = opt('repo') || process.env.GITHUB_REPOSITORY || 'LC-Linkous/yet-another-esp32-sdr', minutes = Number(opt('minutes') || 6);
const [tag, file] = args;
if (!tag || !file) { console.error('usage: release_wait.mjs <tag> <file> [--repo owner/name] [--minutes n]'); process.exit(2); }
const sha = b => createHash('sha256').update(b).digest('hex');
const want = sha(readFileSync(file)), url = `https://github.com/${repo}/releases/download/${tag}/${basename(file)}`;
const end = Date.now() + minutes * 60000;
for (let n = 1; ; n++) {
  let got = 'nothing';
  try { const r = await fetch(url, { redirect: 'follow', cache: 'no-store' }); got = r.ok ? sha(Buffer.from(await r.arrayBuffer())) : `HTTP ${r.status}`; } catch (e) { got = e.message; }
  if (got === want) { console.log(`${url} serves the uploaded file (${want.slice(0, 12)}), attempt ${n}`); process.exit(0); }
  if (Date.now() > end) { console.log(`::warning title=Release asset not yet served::${url} still gives ${String(got).slice(0, 12)} and not the uploaded ${want.slice(0, 12)} after ${minutes} minutes. Run the Pages deploy again later.`); process.exit(1); }
  console.log(`attempt ${n}: served ${String(got).slice(0, 12)}, uploaded ${want.slice(0, 12)}; waiting 10 s`);
  await new Promise(r => setTimeout(r, 10000));
}
