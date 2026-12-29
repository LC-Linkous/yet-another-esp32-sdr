// SPDX-License-Identifier: GPL-3.0-only
// The deploy stamp: every address of a script or stylesheet carries the build's version, the same one everywhere.
//   node tests/stamp_test.mjs
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stampScript, stampPage, stampSite } from '../tools/stamp_site.mjs';

// ---- one script ----
const js = stampScript(`import { a } from './a.js';\nimport {b}from"../b/b.js";\nimport './side.js';\nconst m = await import('./late.js');\nconst w = new Worker(new URL('../decode/worker.js', import.meta.url), { type: 'module' });\nimport x from 'https://cdn.example/x.js';\nimport y from 'bare';\nconst BASE = new URL('../firmware/', import.meta.url);\nconst text = "from './not-code.txt'";`, 'abc1234');
assert.match(js, /from '\.\/a\.js\?v=abc1234'/); assert.match(js, /from"\.\.\/b\/b\.js\?v=abc1234"/); assert.match(js, /import '\.\/side\.js\?v=abc1234'/);
assert.match(js, /import\('\.\/late\.js\?v=abc1234'\)/); assert.match(js, /new URL\('\.\.\/decode\/worker\.js\?v=abc1234', import\.meta\.url\)/, 'the worker is loaded by address, so it is stamped too');
assert.match(js, /'https:\/\/cdn\.example\/x\.js'/, 'an outside address is left alone'); assert.match(js, /from 'bare'/); assert.match(js, /new URL\('\.\.\/firmware\/', import\.meta\.url\)/, 'a folder is not a script');
assert.match(js, /'\.\/not-code\.txt'/);
assert.equal(stampScript(js, 'abc1234'), js, 'stamping twice changes nothing'); assert.equal((stampScript(js, 'next').match(/\?v=/g) || []).length, (js.match(/\?v=/g) || []).length, 'a new version replaces the old one');
assert.ok(!stampScript(js, 'next').includes('abc1234'));

// ---- one page ----
const page = stampPage(`<link rel="stylesheet" href="css/style.css?v=1.37.0"><link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet"><a href="about.html">About</a><a href="https://x.example/app.js">x</a>\n<script type="module" src="js/app.js?v=1.37.0"></script><script type="module">\n import { initTheme } from './js/ui/theme.js';\n</script><footer>build <span data-build>dev</span></footer>`, 'abc1234');
assert.match(page, /href="css\/style\.css\?v=abc1234"/); assert.match(page, /src="js\/app\.js\?v=abc1234"/); assert.match(page, /from '\.\/js\/ui\/theme\.js\?v=abc1234'/, 'an inline module script is stamped');
assert.match(page, /fonts\.googleapis\.com\/css2\?family=X"/); assert.match(page, /href="about\.html"/, 'a link to a page is not a script'); assert.match(page, /https:\/\/x\.example\/app\.js"/);
assert.match(page, /<span data-build>abc1234<\/span>/); assert.equal(stampPage(page, 'abc1234'), page);
assert.throws(() => stampSite('.', 'a b'), /letters, digits/); assert.throws(() => stampSite('.', '"><script>'), /letters, digits/);

// ---- the real site: stamp a copy, then every import in it must carry the version and still point at a file ----
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), copy = mkdtempSync(join(tmpdir(), 'stamp-'));
try {
  cpSync(join(root, 'web'), copy, { recursive: true, filter: p => !/[\\/]firmware$/.test(p) });
  const changed = stampSite(copy, 'abc1234'); assert.ok(changed > 30, `${changed} files stamped`);
  let imports = 0; const files = [];
  const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== 'vendor') walk(p); } else if (['.js', '.html'].includes(extname(n))) files.push(p); } };
  walk(copy);
  for (const f of files) {
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew URL\(\s*)['"](\.{1,2}\/[^'"]+?\.js)(\?[^'"]*)?['"]/g)) {
      imports++; assert.equal(m[2], '?v=abc1234', `${f}: ${m[0]}`);
      const base = f.endsWith('.html') ? dirname(f) : dirname(f); assert.ok(existsSync(resolve(base, m[1])), `${f}: ${m[1]} exists`);
    }
    if (f.endsWith('.html')) { for (const m of text.matchAll(/\b(?:src|href)="((?!https?:)[^"]+\.(?:js|css))(\?[^"]*)?"/g)) assert.equal(m[2], '?v=abc1234', `${f}: ${m[0]}`);
      if (!/firmware\.html$/.test(f)) assert.match(text, /data-build[^>]*>abc1234</, `${f} says which build it is`); }   // firmware.html only forwards to the Firmware tab
  }
  assert.ok(imports > 100, `${imports} imports checked`);
  assert.equal(stampSite(copy, 'abc1234'), 0, 'a second run changes no file');
  console.log(`stamp: ok (${changed} files, ${imports} imports)`);
} finally { rmSync(copy, { recursive: true, force: true }); }
