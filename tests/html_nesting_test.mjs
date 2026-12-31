// SPDX-License-Identifier: GPL-3.0-only
// The pages' tags are closed in the order they were opened. A browser repairs a misplaced </span> without a
// word, and the page then looks nearly right with controls inside the wrong parent; this says so instead.
//   node tests/html_nesting_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const TAGS = 'span|div|label|button|section|details|summary|select|table|thead|tbody|tr|ul|ol|main|aside|header|nav|h1|h2|h3|form|fieldset';
export function nesting(html) {
  const s = html.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' ')).replace(/<script[\s\S]*?<\/script>/g, m => m.replace(/[^\n]/g, ' ')).replace(/<style[\s\S]*?<\/style>/g, m => m.replace(/[^\n]/g, ' '));
  const stack = [], problems = [], line = i => s.slice(0, i).split('\n').length;
  for (const m of s.matchAll(new RegExp(`<(/?)(${TAGS})\\b[^>]*>`, 'g'))) {
    if (!m[1]) { stack.push({ tag: m[2], line: line(m.index) }); continue; }
    const top = stack.at(-1);
    if (top && top.tag === m[2]) { stack.pop(); continue; }
    problems.push(`</${m[2]}> on line ${line(m.index)} closes ${top ? `<${top.tag}> opened on line ${top.line}` : 'nothing'}`);
    const at = stack.map(x => x.tag).lastIndexOf(m[2]); if (at >= 0) stack.length = at;
  }
  for (const x of stack) problems.push(`<${x.tag}> opened on line ${x.line} is never closed`);
  return problems;
}
assert.deepEqual(nesting('<div><span>a</span><label>b</label></div>'), []);
assert.deepEqual(nesting('<div><span>a</div></span>'), ['</div> on line 1 closes <span> opened on line 1', '</span> on line 1 closes nothing']);
assert.deepEqual(nesting('<div>\n<span>a</span>'), ['<div> opened on line 1 is never closed']);
assert.deepEqual(nesting('<div><!-- </div> --><script>const a = "</span>";</script></div>'), []);
for (const page of ['index.html', 'about.html']) assert.deepEqual(nesting(readFileSync(new URL(`../web/${page}`, import.meta.url), 'utf8')), [], page);
console.log('html nesting ok: index.html and about.html close every tag in order');
