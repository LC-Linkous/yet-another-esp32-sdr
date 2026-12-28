#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * Stamp a build of the site so that a browser never mixes files of two deploys.
 *
 *   node tools/stamp_site.mjs <site directory> <version>
 *
 * The pages are plain ES modules with no build step. A browser keeps each
 * script file for a while, each on its own clock, so after a deploy it could
 * run the new page with an old copy of a file that page imports (seen on
 * 28 December 2026: the new Firmware page with the old Check hardware tab).
 * The cure is the usual one: put the version in every address. This is done
 * here, on the copy that is deployed, and never in the repository:
 *
 *   import … from './x.js'            ->  './x.js?v=<version>'
 *   import('./x.js'), import './x.js' ->  the same
 *   new URL('./x.js', import.meta.url)->  the same (the decode worker is loaded this way)
 *   <script src="js/app.js?v=1.2.3">, <link href="css/style.css?v=1.2.3">  ->  ?v=<version>
 *   <span data-build>dev</span>       ->  the version, so a page says which build it is
 *
 * Every file gets the same version, which matters: the same file under two
 * addresses would be loaded twice and keep two copies of its state.
 * Only relative addresses are touched. `classic/` (the frozen earlier layout)
 * and `vendor/` are left alone. Running it twice is harmless.
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP = new Set(['classic', 'vendor', 'firmware']);
const REL = String.raw`(?!(?:[a-z]+:)?//)(?:\.{1,2}/)?[^'"?#\s]+`;     // a relative address, without query

/** The text of one script, stamped. */
export function stampScript(text, version) {
  const add = (_, head, q, path) => `${head}${q}${path}?v=${version}${q}`;
  return text
    .replace(new RegExp(String.raw`(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}/[^'"?#]+\.js)(?:\?v=[^'"]*)?\2`, 'g'), add)
    .replace(new RegExp(String.raw`(\bnew URL\(\s*)(['"])(\.{1,2}/[^'"?#]+\.js)(?:\?v=[^'"]*)?\2`, 'g'), add);
}

/** The text of one page, stamped: its script and stylesheet addresses, its inline module scripts, and its build mark. */
export function stampPage(text, version) {
  return text
    .replace(new RegExp(String.raw`(\b(?:src|href)=")(${REL}\.(?:js|css))(?:\?v=[^"]*)?(")`, 'g'), (_, head, path, tail) => `${head}${path}?v=${version}${tail}`)
    .replace(/(<script type="module">)([\s\S]*?)(<\/script>)/g, (_, open, body, close) => open + stampScript(body, version) + close)
    .replace(/(<[a-z]+[^>]*\bdata-build[^>]*>)[^<]*(<)/g, `$1${version}$2`);
}

/** Stamp every page and script under `dir`; returns how many files changed. */
export function stampSite(dir, version) {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(version)) throw new Error('the version may hold letters, digits, dot, dash and underscore only');
  let changed = 0;
  const walk = d => { for (const name of readdirSync(d)) {
    const path = join(d, name);
    if (statSync(path).isDirectory()) { if (!SKIP.has(name)) walk(path); continue; }
    const ext = extname(name); if (ext !== '.js' && ext !== '.html') continue;
    const before = readFileSync(path, 'utf8'), after = ext === '.js' ? stampScript(before, version) : stampPage(before, version);
    if (after !== before) { writeFileSync(path, after); changed++; }
  } };
  walk(dir); return changed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {   // also true on Windows, where a path is not a file address
  const [dir, version] = process.argv.slice(2);
  if (!dir || !version) { console.error('usage: node tools/stamp_site.mjs <site directory> <version>'); process.exit(2); }
  console.log(`stamped ${stampSite(dir, version)} files in ${dir} as ${version}`);
}
