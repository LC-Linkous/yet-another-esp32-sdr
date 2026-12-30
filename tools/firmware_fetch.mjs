#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Put the built firmware where the site serves it: web/firmware/.
//
//   node tools/firmware_fetch.mjs [--repo owner/name]
//
// Copies firmware/index.json there, then for each image downloads its release
// asset (firmware-<id>.tar.gz from the release named in index.json) and
// unpacks it into web/firmware/<path>/. An image whose release does not exist
// yet is skipped with a note; the Firmware page then says "not built yet".
//
// With GITHUB_TOKEN or GH_TOKEN set (the Pages deploy sets it) the asset is
// found and downloaded through the GitHub API, by its id. Without one it comes
// from the public download address, which on December 22, 2026, served the
// previous file for a while after a release's asset had been replaced: the
// site went out with a week-old build while every workflow was green. For the
// same reason, what was unpacked is checked against index.json afterwards
// and anything missing is reported as a warning on the workflow run.
// The Pages deploy runs this; run it by hand to test the page locally.
// web/firmware/ is generated and not committed.
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { manifestProblems } from '../web/js/ui/firmware.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--repo');
const repo = i > 0 ? process.argv[i + 1] : process.env.GITHUB_REPOSITORY || 'LC-Linkous/yet-another-esp32-sdr';
const index = JSON.parse(readFileSync(join(ROOT, 'firmware/index.json'), 'utf8'));
const out = join(ROOT, 'web/firmware');
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
copyFileSync(join(ROOT, 'firmware/index.json'), join(out, 'index.json'));

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
let got = 0, stale = 0;
for (const image of index.images) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(image.path) || !/^[A-Za-z0-9._-]+$/.test(image.release_tag)) { console.error(`${image.id}: bad path or tag in index.json`); process.exit(1); }
  const name = `firmware-${image.id}.tar.gz`;
  const url = `https://github.com/${repo}/releases/download/${image.release_tag}/${name}`;
  try {
    let r = null;
    if (token) {
      // through the API, by asset id; if the API will not answer (a token without access, a rate limit), fall back to the public address
      try {
        const api = { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ya-esp32-sdr-firmware-fetch' };
        const rel = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${image.release_tag}`, { headers: { ...api, Accept: 'application/vnd.github+json' } });
        if (rel.status === 404) { console.log(`${image.id}: no release ${image.release_tag} yet, skipped`); continue; }
        if (!rel.ok) throw new Error(`release lookup: HTTP ${rel.status}`);
        const asset = (await rel.json()).assets.find(a => a.name === name);
        if (!asset) { console.log(`${image.id}: release ${image.release_tag} has no ${name} yet, skipped`); continue; }
        console.log(`${image.id}: ${name} last replaced ${asset.updated_at}, ${asset.size} bytes`);
        const a = await fetch(asset.url, { headers: { ...api, Accept: 'application/octet-stream' }, redirect: 'follow' });
        if (!a.ok) throw new Error(`asset download: HTTP ${a.status}`);
        r = a;
      } catch (e) { console.log(`${image.id}: the API route failed (${e.message}); using the public download address`); }
    }
    if (!r) r = await fetch(url, { redirect: 'follow' });
    if (r.status === 404) { console.log(`${image.id}: no release ${image.release_tag} yet, skipped`); continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const tgz = join(tmpdir(), `firmware-${image.id}-${process.pid}.tar.gz`);
    writeFileSync(tgz, Buffer.from(await r.arrayBuffer()));
    mkdirSync(join(out, image.path), { recursive: true });
    execFileSync('tar', ['-xzf', tgz, '-C', join(out, image.path), '--strip-components=1', '--no-same-owner']);
    rmSync(tgz, { force: true });
    console.log(`${image.id}: unpacked ${image.release_tag} into web/firmware/${image.path}/`); got++;
    // Is what is now on the site what index.json promises? A build still running makes this true for a few minutes after
    // a chip is added, so it is a warning, not a failure: the deploy that follows that build clears it.
    let problems;
    try { problems = manifestProblems(JSON.parse(readFileSync(join(out, image.path, 'manifest.json'), 'utf8')), image); } catch (e) { problems = ['manifest.json unreadable: ' + e.message]; }
    for (const p of problems) { stale++; console.log(`::warning title=Firmware on the site does not match firmware/index.json::${image.id}: ${p}. The Firmware page will not offer this image until a deploy picks up a matching build.`); }
  } catch (e) { console.log(`${image.id}: could not fetch ${url} (${e.message}); skipped`); }
}
console.log(`${got} of ${index.images.length} images in place` + (stale ? `, ${stale} problem${stale > 1 ? 's' : ''} reported above` : got ? ', all matching firmware/index.json' : ''));
