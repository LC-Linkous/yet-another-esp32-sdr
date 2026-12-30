// The copy of ESP-SDR in firmware/sdr-xw is what its records say: every
// upstream file present and untouched unless listed as changed, every change
// announced in the file and in CHANGES.md, and the check itself notices a
// file that was altered, added or removed.
//   node tests/sdrxw_source_test.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COPY, RECORD, OURS, checkCopy, contentHash, filesUnder } from '../tools/xw_source.mjs';

const record = JSON.parse(readFileSync(RECORD, 'utf8'));
const read = name => readFileSync(join(COPY, name), 'utf8');
const root = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

// ---- the copy matches its record ----
assert.deepEqual(checkCopy(record), [], 'firmware/sdr-xw matches upstream-files.json');
assert.equal(Object.keys(record.files).length, 172, 'every file upstream has at the commit');
assert.equal(record.changed.length, 15); assert.deepEqual(record.added, ['main/common/xw_health.c', 'main/common/xw_health.h', 'main/common/xw_when.h', 'sdkconfig.defaults.esp32bridge', 'sdkconfig.defaults.esp32s3bridge']);

// ---- one commit, named the same everywhere ----
const index = JSON.parse(root('firmware/index.json')), pin = JSON.parse(root('tools/upstream_watch.json'));
const xw = index.images.find(i => i.id === 'sdr-xw');
assert.equal(record.commit, xw.source.commit); assert.equal(record.commit, pin.commit); assert.equal(record.repo, xw.source.repo);
for (const doc of ['UPSTREAM.md', 'CHANGES.md', 'README.md']) assert.ok(read(doc).includes(record.commit), `${doc} names the commit`);
assert.ok(root('firmware/PROVENANCE.md').includes(record.commit));
const dsp = record.submodules['components/esp-dsp'];
assert.ok(/^[0-9a-f]{40}$/.test(dsp.commit) && read('UPSTREAM.md').includes(dsp.commit), 'the library that is fetched, not stored, is pinned and documented');
assert.ok(read('.gitmodules').includes('components/esp-dsp') && root('.gitignore').includes('firmware/sdr-xw/components/esp-dsp/'));

// ---- their license and credits are kept ----
assert.ok(!record.changed.includes('LICENSE') && read('LICENSE').includes('GNU GENERAL PUBLIC LICENSE') && read('LICENSE').includes('Version 3, 29 June 2007'));
assert.ok(read('README.md').includes('## Contributors') && read('README.md').includes('GPL-3.0-or-later'));
assert.ok(read('README.md').startsWith('> **This is a modified copy of ESP-SDR**'), 'the first thing a reader of the directory sees');
assert.ok(read('UPSTREAM.md').includes('https://github.com/ESPARGOS/esp-sdr') && root('firmware/LICENSE').includes('sdr-xw/'));

// ---- every changed file says so at its top, with a date; every added file says whose it is ----
for (const path of record.changed.filter(p => p !== 'README.md')) {
  const head = read(path).split('\n').slice(0, 4).join('\n');
  assert.ok(/Modified from ESP-SDR .*yet-another-esp32-sdr project, December 2026/.test(head), `${path} carries the notice`);
}
for (const path of record.added) assert.ok(/Copyright \(C\) 2026 LC Linkous/.test(read(path).split('\n').slice(0, 4).join('\n')) && /[Nn]ot part of upstream ESP-SDR/.test(read(path).slice(0, 400)), `${path} says it is an addition`);

// ---- CHANGES.md is the record of the changes: every changed or added file is named in an entry, and no other file is ----
{
  const changes = read('CHANGES.md');
  const entries = changes.split(/\n(?=## \d+\. )/).slice(1), named = new Set();
  const N = 10; assert.equal(entries.length, N);
  entries.forEach((entry, i) => {
    assert.ok(entry.startsWith(`## ${N - i}. `), 'newest first, numbered');
    const files = entry.slice(entry.lastIndexOf('\nFiles: ')).split('\n## ')[0];
    assert.ok(files.startsWith('\nFiles: '), `entry ${N - i} lists its files`);
    for (const m of files.matchAll(/`([^`]+)`/g)) named.add(m[1]);
    assert.ok(new RegExp(`^\\| ${N - i} \\|`, 'm').test(changes), `entry ${N - i} has a row in the table`);
  });
  assert.deepEqual([...named].sort(), [...record.changed, ...record.added].sort(), 'the entries name exactly the files recorded as changed or added');
  assert.ok(!/patches\//.test(changes) && !/patches\//.test(read('UPSTREAM.md')), 'no patch files: the directory is the source and this file is the record');
}

// ---- a build names its profile from the settings file it is built with, so each catalogue entry must be nameable that way ----
{
  const cmake = read('main/CMakeLists.txt'); assert.ok(cmake.includes('MATCHES "sdkconfig\\\\.defaults\\\\.(${IDF_TARGET}[a-z0-9]*)$"') && cmake.includes('--profile "${esp_sdr_profile}"') && !cmake.includes('--profile "${IDF_TARGET}"'));
  const xwProfiles = JSON.parse(root('firmware/index.json')).images.find(i => i.id === 'sdr-xw').profiles, catalogue = JSON.parse(read('firmware-targets.json')).profiles;
  for (const id of xwProfiles) { const p = catalogue.find(c => c.id === id), file = p.sdkconfig || 'sdkconfig.defaults.' + p.target, m = new RegExp(`sdkconfig\\.defaults\\.(${p.target}[a-z0-9]*)$`).exec(file);
    assert.equal(m && m[1], id, `${id}: built from ${file}, the build would call itself ${m && m[1]}`); assert.ok(read(file).length > 0); }
}

// ---- line ends do not matter, content does ----
assert.equal(contentHash(Buffer.from('a\r\nb\r\n')), contentHash(Buffer.from('a\nb\n')));
assert.notEqual(contentHash(Buffer.from('a\nb\n')), contentHash(Buffer.from('a\nc\n')));
assert.notEqual(contentHash(Buffer.from([0, 13, 10])), contentHash(Buffer.from([0, 10])), 'a binary file is compared as it is');

// ---- the check notices tampering ----
{
  const tmp = mkdtempSync(join(tmpdir(), 'xwcopy-'));
  cpSync(COPY, tmp, { recursive: true, filter: src => !/components[\\/]esp-dsp|[\\/]build-|__pycache__/.test(src) });
  assert.deepEqual(checkCopy(record, tmp), []);
  const quiet = 'main/common/burst_serial.c', orig = readFileSync(join(tmp, quiet));
  writeFileSync(join(tmp, quiet), Buffer.concat([orig, Buffer.from('\n/* edited */\n')]));
  assert.match(checkCopy(record, tmp).join('\n'), /burst_serial\.c: differs from upstream but is not listed as changed/);
  writeFileSync(join(tmp, quiet), orig);
  writeFileSync(join(tmp, 'main/common/extra.c'), 'int x;\n');
  assert.match(checkCopy(record, tmp).join('\n'), /extra\.c: in the copy, but neither upstream's nor listed as added/);
  unlinkSync(join(tmp, 'main/common/extra.c'));
  unlinkSync(join(tmp, 'docs/how-it-works.md'));
  assert.match(checkCopy(record, tmp).join('\n'), /how-it-works\.md: upstream has this file, the copy does not/);
  // build output and the fetched library are not part of the copy
  writeFileSync(join(tmp, 'sdkconfig'), 'x\n');
  assert.ok(!checkCopy(record, tmp).some(p => /sdkconfig/.test(p)));
  rmSync(tmp, { recursive: true, force: true });
}
assert.ok(!filesUnder(COPY).some(p => p.endsWith('.patch')) && !OURS.includes('patches/'), 'no patch files are kept');

console.log(`sdrxw source ok: ${Object.keys(record.files).length - record.changed.length} files identical to ${record.repo} at ${record.commit.slice(0, 7)}, ${record.changed.length} changed and ${record.added.length} added, each with its notice and its CHANGES.md entry`);
