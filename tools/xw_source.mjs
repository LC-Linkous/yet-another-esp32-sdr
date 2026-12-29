#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// The copy of ESP-SDR in firmware/sdr-xw: is it what its records say it is?
//
//   node tools/xw_source.mjs                      check the copy against firmware/sdr-xw/upstream-files.json (no network)
//   node tools/xw_source.mjs --verify <esp-sdr>   <esp-sdr> is a checkout of upstream at the recorded commit: require
//                                                 the record to be true to it (same files, same hashes), then check
//                                                 the copy against the record as above
//   node tools/xw_source.mjs --write <esp-sdr>    rewrite upstream-files.json from such a checkout (after moving to a
//                                                 newer upstream commit)
//
// upstream-files.json holds a SHA-256 of every file upstream has at the recorded
// commit. The check with no arguments needs nothing but this repository: every
// upstream file is present; each one is byte for byte upstream's unless it is
// listed as changed; and nothing else is in the directory but the files listed
// as added and this project's own records. Text is compared with line ends
// normalised, so a Windows checkout gives the same answer.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const COPY = join(ROOT, 'firmware', 'sdr-xw');
export const RECORD = join(COPY, 'upstream-files.json');
/** This project's own files inside the copy: records, not source. */
export const OURS = ['UPSTREAM.md', 'CHANGES.md', 'upstream-files.json'];
/** Made by a build or fetched for one; never part of the copy. */
const BUILT = [/^build([-_][^/]*)?\//, /^cmake-build-[^/]*\//, /^managed_components\//, /^artifacts\//, /^components\/esp-dsp(\/|$)/, /^sdkconfig$/, /^sdkconfig\.(?!defaults)/, /(^|\/)__pycache__\//, /\.py[cod]$/, /^\.esp-idf\//, /(^|\/)\.DS_Store$/];

/** SHA-256 of a file's content; text (no NUL byte) with CR LF read as LF. */
export function contentHash(bytes) {
  const text = !bytes.includes(0);
  return createHash('sha256').update(text ? Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : bytes).digest('hex');
}

/** Every file under dir, as forward-slash paths relative to it. skip(path) leaves a file or directory out. */
export function filesUnder(dir, skip = () => false, base = dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name), rel = relative(base, full).split(sep).join('/');
    if (name === '.git') continue;
    const isDir = statSync(full).isDirectory();
    if (skip(isDir ? rel + '/' : rel)) continue;
    if (isDir) filesUnder(full, skip, base, out); else out.push(rel);
  }
  return out;
}
const built = p => BUILT.some(re => re.test(p));
const ours = p => OURS.some(o => o.endsWith('/') ? p.startsWith(o) : p === o);

/** Problems with the copy in `copy`, judged against the record alone. An empty list means it is as recorded. */
export function checkCopy(record, copy = COPY) {
  const problems = [];
  const changed = new Set(record.changed), added = new Set(record.added);
  for (const [path, want] of Object.entries(record.files)) {
    const f = join(copy, path);
    if (!existsSync(f)) { problems.push(`${path}: upstream has this file, the copy does not`); continue; }
    const same = contentHash(readFileSync(f)) === want;
    if (changed.has(path) && same) problems.push(`${path}: listed as changed but identical to upstream`);
    if (!changed.has(path) && !same) problems.push(`${path}: differs from upstream but is not listed as changed`);
  }
  for (const path of changed) if (!(path in record.files)) problems.push(`${path}: listed as changed but upstream has no such file`);
  for (const path of added) {
    if (path in record.files) problems.push(`${path}: listed as added but upstream has it`);
    if (!existsSync(join(copy, path))) problems.push(`${path}: listed as added but missing`);
  }
  for (const path of filesUnder(copy, built)) if (!(path in record.files) && !added.has(path) && !ours(path)) problems.push(`${path}: in the copy, but neither upstream's nor listed as added`);
  return problems;
}

/** The record for an upstream checkout `up` and the present copy. */
export function makeRecord(up, previous = {}, copy = COPY) {
  const files = Object.fromEntries(filesUnder(up, p => /^components\/esp-dsp(\/|$)/.test(p)).map(p => [p, contentHash(readFileSync(join(up, p)))]));
  const here = filesUnder(copy, built).filter(p => !ours(p));
  return {
    about: 'What ESP-SDR had at the commit below: a SHA-256 of every file (text with line ends as LF). "changed" lists the files this project has altered, "added" the ones it has added; every other file in firmware/sdr-xw is byte for byte upstream\'s. Checked by tools/xw_source.mjs and tests/sdrxw_source_test.mjs. See UPSTREAM.md and CHANGES.md.',
    repo: previous.repo || 'ESPARGOS/esp-sdr', commit: git(up, 'rev-parse', 'HEAD'), commit_date: git(up, 'show', '-s', '--format=%cs', 'HEAD'), taken: new Date().toISOString().slice(0, 10),
    licence: 'GPL-3.0-or-later',
    submodules: previous.submodules || {},
    changed: here.filter(p => p in files && contentHash(readFileSync(join(copy, p))) !== files[p]),
    added: here.filter(p => !(p in files)),
    files,
  };
}
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

/** Is the record true to upstream? `up` is a checkout of upstream at the recorded commit. Returns the differences. */
export function verifyAgainst(up, record) {
  const head = git(up, 'rev-parse', 'HEAD');
  if (head !== record.commit) return [`${up} is at ${head}, the record says ${record.commit}`];
  const problems = [], seen = new Set();
  for (const p of filesUnder(up, q => /^components\/esp-dsp(\/|$)/.test(q))) {
    seen.add(p);
    if (!(p in record.files)) problems.push(`${p}: upstream has this file, the record does not`);
    else if (contentHash(readFileSync(join(up, p))) !== record.files[p]) problems.push(`${p}: the recorded hash is not upstream's`);
  }
  for (const p of Object.keys(record.files)) if (!seen.has(p)) problems.push(`${p}: in the record, but upstream has no such file`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, up] = process.argv.slice(2);
  const record = JSON.parse(readFileSync(RECORD, 'utf8'));
  if (mode === '--write' && up) {
    const next = makeRecord(up, record);
    writeFileSync(RECORD, JSON.stringify(next, null, 1) + '\n');
    console.log(`upstream-files.json: ${Object.keys(next.files).length} upstream files at ${next.commit.slice(0, 7)}, ${next.changed.length} changed, ${next.added.length} added`);
  } else if (mode === '--verify' && up) {
    const problems = [...verifyAgainst(up, record), ...checkCopy(record)];
    if (problems.length) { console.error('firmware/sdr-xw is NOT upstream plus the recorded changes:\n  - ' + problems.join('\n  - ')); process.exit(1); }
    console.log(`firmware/sdr-xw is ${record.repo} at ${record.commit.slice(0, 7)}: ${Object.keys(record.files).length - record.changed.length} files identical, ${record.changed.length} changed and ${record.added.length} added, as CHANGES.md lists`);
  } else if (!mode) {
    const problems = checkCopy(record);
    if (problems.length) { console.error('firmware/sdr-xw does not match its record:\n  - ' + problems.join('\n  - ')); process.exit(1); }
    console.log(`firmware/sdr-xw: ${Object.keys(record.files).length - record.changed.length} files identical to ${record.repo} at ${record.commit.slice(0, 7)}, ${record.changed.length} changed, ${record.added.length} added`);
  } else { console.error('usage: xw_source.mjs [--verify <esp-sdr checkout> | --write <esp-sdr checkout>]'); process.exit(1); }
}
