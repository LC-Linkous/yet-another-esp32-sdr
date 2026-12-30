// Firmware: the index, choosing a build by chip, checking parts, the publish
// check, and the flasher's order of operations against a fake esptool.
//   node tests/firmware_test.mjs
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { variantFor, chipNames, manifestProblems, missingBuilds, linkOf, loadParts, sourceLinks, sha256, stampFor, bundled } from '../web/js/ui/firmware.js';
import { checkSet } from '../tools/firmware_check.mjs';
import { flash, chipId, ESPTOOL_VERSION } from '../web/flasher/flasher.js';

// ---- the index agrees with the upstream pin ----
const index = JSON.parse(readFileSync(new URL('../firmware/index.json', import.meta.url), 'utf8'));
const pin = JSON.parse(readFileSync(new URL('../tools/upstream_watch.json', import.meta.url), 'utf8'));
const image = index.images.find(i => i.id === 'sdr-stock');
assert.equal(image.source.commit, pin.commit, 'the firmware is built from the same commit the protocol baseline is pinned to');
assert.equal(image.source.repo, pin.repo); assert.equal(image.source.modified, false); assert.equal(image.licence, 'GPL-3.0-or-later');
assert.equal(image.release_tag, 'firmware-sdr-stock-' + pin.commit.slice(0, 7)); assert.deepEqual(image.profiles, ['esp32c3', 'esp32c5', 'esp32c6', 'esp32s3']);
assert.equal(readFileSync(new URL('../web/flasher/vendor/esptool-js/VERSION', import.meta.url), 'utf8').trim(), ESPTOOL_VERSION);
assert.ok(readFileSync(new URL('../firmware/PROVENANCE.md', import.meta.url), 'utf8').includes(pin.commit));
assert.ok(readFileSync(new URL('../.github/workflows/upstream-watch.yml', import.meta.url), 'utf8').includes("cron: '17 7 1 * *'"), 'the watch is monthly');

// ---- the signal source image: the page writes settings where the firmware's partition table puts them ----
{
  const src = index.images.find(i => i.id === 'sigsrc');
  assert.equal(src.licence, 'GPL-3.0-only'); assert.equal(src.source.path, 'firmware/sigsrc'); assert.ok(!src.source.commit, 'built from this repository, not from a pinned upstream commit');
  const csv = readFileSync(new URL('../firmware/sigsrc/partitions.csv', import.meta.url), 'utf8');
  const row = csv.split('\n').map(l => l.split(',').map(x => x.trim())).find(r => r[0] === src.settings.partition);
  assert.ok(row, 'the settings partition exists'); assert.equal(Number(row[3]), src.settings.offset); assert.equal(Number(row[4]), src.settings.size);
  const app = csv.split('\n').map(l => l.split(',').map(x => x.trim())).find(r => r[0] === 'factory');
  assert.ok(src.settings.offset + src.settings.size <= Number(app[3]) && src.settings.offset >= 0x9000, 'settings sit between the partition table and the application');
  assert.equal(sourceLinks(src, { built_by: 'LC-Linkous/yet-another-esp32-sdr@' + 'b'.repeat(40) })[0].href, 'https://github.com/LC-Linkous/yet-another-esp32-sdr/tree/' + 'b'.repeat(40) + '/firmware/sigsrc');
  assert.ok(!index.planned.some(p => p.name === 'Signal source'));
}

// ---- this project's build of the receiver: built from the copy of ESP-SDR in firmware/sdr-xw ----
{
  const xw = index.images.find(i => i.id === 'sdr-xw'), stock = index.images.find(i => i.id === 'sdr-stock');
  assert.equal(xw.source.commit, stock.source.commit, 'the copy started from the commit the stock image is built from');
  assert.equal(xw.licence, 'GPL-3.0-or-later'); assert.equal(xw.source.modified, true); assert.equal(xw.derived, true);
  assert.equal(xw.source.path, 'firmware/sdr-xw'); assert.equal(xw.source.changes, 'firmware/sdr-xw/CHANGES.md'); assert.ok(bundled(xw) && !bundled(stock) && !bundled(index.images.find(i => i.id === 'sigsrc')));
  const src = name => readFileSync(new URL(`../${xw.source.path}/${name}`, import.meta.url), 'utf8');
  // the additions are in the source that is built
  const commands = src('main/common/burst_commands.h'), capture = src('main/common/burst_capture.h');
  for (const word of ['XW_META ON', 'XW_TIME?', 'XW_HEALTH?', 'XW_LABEL?', 'XW_GATE %s', 'ERR xw_gate_args', 'burst_serial_stop_requested', 'XW_AT %', 'XW_TRIG EDGE %', 'XW_EDGE %', 'XW_PULSE %', 'ERR xw_at_args', 'burst_gpio_free']) assert.ok(commands.includes(word), `the command code has ${word}`);
  for (const word of [' XW%u %', 'XW_GATE HIT', 'XW_GATE_STRIDE 4u']) assert.ok(capture.includes(word), `the capture code has ${word}`);
  for (const word of ['gpio_isr_handler_add', 'XW_AT_MAX_AHEAD_US']) assert.ok(src('main/common/xw_when.h').includes(word), `xw_when.h has ${word}`);
  assert.ok(src('main/CMakeLists.txt').includes('common/xw_health.c') && src('main/CMakeLists.txt').includes('esp_driver_tsens'));
  // all three receivers this project builds list the new words, after upstream's own (upstream's tests read the start of the list into a short buffer)
  for (const receiver of ['main/targets/esp32c3/receiver.c', 'main/targets/esp32s3/receiver.c', 'main/families/c5_c6_c61/receiver.c']) {
    const text = src(receiver);
    assert.equal((text.match(/XW_META XW_HEALTH XW_LABEL XW_GATE XW_WHEN\\n"\);/g) || []).length, 1, `${receiver} lists the capability words once, at the end`);
    assert.ok(!/"CAPS XW_/.test(text));
  }
  // upstream's own tests compile the shared code on a PC without ESP-IDF: the additions must stay out of their way
  assert.ok(commands.includes('#ifdef ESP_PLATFORM') && commands.includes('#ifdef XW_COMMANDS') && capture.includes('#define xw_now_us() ((int64_t)0)'));
  assert.ok(!xw.source.patches, 'nothing is applied at build time: the directory is the source');
  // revision stamps: the stock image carries the pin; a build from the copy carries a clean commit of this repository
  assert.equal(stampFor(stock), stock.source.commit); assert.equal(stampFor(xw), null);
  const ours = 'c'.repeat(40);
  const variant = rev => ({ schema_version: 1, variants: Object.fromEntries(xw.profiles.map(p => [p, { target: p, flash_size: '2MB', git_revision: rev, parts: [{ name: '0-a.bin', offset: 0, size: 16, sha256: 'a'.repeat(64) }] }])) });
  assert.deepEqual(manifestProblems(variant(ours), xw), []);
  assert.deepEqual(manifestProblems(variant(xw.source.commit + '-dirty'), xw), [], 'a build made before the source was kept here is still accepted by the page');
  assert.ok(manifestProblems(variant(xw.source.commit), xw).length, 'an unchanged upstream build is not accepted as this image');
  assert.ok(manifestProblems(variant(ours + '-dirty'), xw).length, 'nor is a build of a tree with uncommitted changes');
  assert.ok(manifestProblems(variant(ours), stock).length && manifestProblems(variant(xw.source.commit + '-dirty'), stock).length, 'and neither is accepted as the stock one');
  // the publish check is stricter than the page: the stamp must be the commit being built
  {
    const dir = mkdtempSync(join(tmpdir(), 'xwset-')), data = Buffer.from('0123456789abcdef'), sum = createHash('sha256').update(data).digest('hex');
    const set = rev => { const m = variant(rev); for (const [id, v] of Object.entries(m.variants)) { v.parts[0].sha256 = sum; mkdirSync(join(dir, id), { recursive: true }); writeFileSync(join(dir, id, '0-a.bin'), data); } writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m)); };
    set(ours); assert.deepEqual(checkSet(xw, dir, ours).problems, []);
    assert.match(checkSet(xw, dir, 'd'.repeat(40)).problems.join(), /not the commit being built/);
    set(ours + '-dirty'); assert.match(checkSet(xw, dir, ours).problems.join(), /not a clean commit/);
    set(xw.source.commit + '-dirty'); assert.ok(checkSet(xw, dir, ours).problems.length, 'an old-style build cannot be published as a new one');
    rmSync(dir, { recursive: true, force: true });
  }
  const links = sourceLinks(xw, { built_by: 'LC-Linkous/yet-another-esp32-sdr@' + ours, idf: {} });
  assert.equal(links[0].href, 'https://github.com/ESPARGOS/esp-sdr/tree/' + xw.source.commit, 'the original is linked first');
  assert.equal(links[1].href, `https://github.com/LC-Linkous/yet-another-esp32-sdr/tree/${ours}/firmware/sdr-xw`);
  assert.equal(links[2].href, `https://github.com/LC-Linkous/yet-another-esp32-sdr/blob/${ours}/firmware/sdr-xw/CHANGES.md`);
  const snf = index.images.find(i => i.id === 'sniffer');
  assert.equal(snf.licence, 'GPL-3.0-only'); assert.equal(snf.source.path, 'firmware/sniffer'); assert.equal(index.planned.length, 0);
  const tone = index.images.find(i => i.id === 'tone');
  assert.equal(tone.licence, 'GPL-3.0-only'); assert.equal(tone.source.path, 'firmware/tone'); assert.equal(tone.release_tag, 'firmware-tone');
  assert.ok(readFileSync(new URL('../firmware/tone/sdkconfig.defaults', import.meta.url), 'utf8').includes('CONFIG_ESP_PHY_ENABLE_CERT_TEST=y'), 'the RF test functions are switched on for this image only');
  {
    const rows = readFileSync(new URL('../firmware/tone/partitions.csv', import.meta.url), 'utf8').split('\n').map(l => l.split(',').map(x => x.trim()));
    const cfg = rows.find(r => r[0] === tone.settings.partition), app = rows.find(r => r[0] === 'factory'), nvs = rows.find(r => r[0] === 'nvs');
    assert.equal(Number(cfg[3]), tone.settings.offset); assert.equal(Number(cfg[4]), tone.settings.size); assert.equal(tone.settings.format, 'xwt1');
    assert.ok(Number(nvs[3]) + Number(nvs[4]) <= tone.settings.offset && tone.settings.offset + tone.settings.size <= Number(app[3]), 'the settings partition overlaps nothing');
  }
  for (const other of ['sigsrc', 'sniffer']) assert.ok(!readFileSync(new URL(`../firmware/${other}/sdkconfig.defaults`, import.meta.url), 'utf8').includes('CERT_TEST'), `${other} is built without them`);
}

// ---- a set shaped like the one upstream's tools write ----
const sum = b => createHash('sha256').update(b).digest('hex');
const dir = mkdtempSync(join(tmpdir(), 'fw-'));
const files = {}, manifest = { schema_version: 1, version: pin.commit, variants: {} };
for (const id of image.profiles) {
  const parts = [['0-bootloader.bin', 0x0, 300], ['1-partition-table.bin', 0x8000, 64], ['2-esp-sdr.bin', 0x10000, 5000]].map(([name, offset, size]) => {
    const data = Uint8Array.from({ length: size }, (_, k) => (k * 7 + id.length + offset) & 255); files[`${id}/${name}`] = data;
    return { name, offset, size, sha256: sum(data), md5: 'x' };
  });
  manifest.variants[id] = { revision: id, label: id, target: id, chip: 'ESP32-' + id.slice(5).toUpperCase(), version: pin.commit, flash_size: '2MB', flash_size_policy: 'minimum', parts, git_revision: pin.commit, build_timestamp: '2026-12-08T01:02:03Z' };
  mkdirSync(join(dir, id)); for (const p of parts) writeFileSync(join(dir, id, p.name), files[`${id}/${p.name}`]);
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));

assert.deepEqual(manifestProblems(manifest, image), []);
assert.equal(variantFor(manifest, 'esp32c5').id, 'esp32c5'); assert.equal(variantFor(manifest, 'esp32h2'), null);
assert.equal(chipNames(image.profiles), 'ESP32-C3, ESP32-C5, ESP32-C6 and ESP32-S3'); assert.equal(chipNames(['esp32']), 'ESP32');
assert.deepEqual(checkSet(image, dir).problems, []);
assert.equal(await sha256(files['esp32s3/2-esp-sdr.bin']), manifest.variants.esp32s3.parts[2].sha256);
assert.equal(sourceLinks(image, { idf: { esp32c3: 'a'.repeat(40), esp32s3: 'a'.repeat(40) }, run_url: 'https://x/run' }).length, 3, 'source, one ESP-IDF commit, the run');

// what must stop a publish or a flash
const bad = fn => { const m = structuredClone(manifest); fn(m); return manifestProblems(m, image).join(' | '); };
// A profile with no build yet: the page goes on offering the others and says which is missing; the workflow's check refuses the set
{ const m = structuredClone(manifest); delete m.variants.esp32c5; assert.deepEqual(manifestProblems(m, image), []); assert.deepEqual(missingBuilds(m, image), ['esp32c5']); assert.deepEqual(missingBuilds(manifest, image), []); }
// Two builds for one chip: the plain one, and one for boards whose socket goes through a USB-to-serial chip
{ const links = index.links, m = structuredClone(manifest); m.variants.esp32s3bridge = { ...m.variants.esp32s3 }; m.variants.esp32bridge = { ...m.variants.esp32s3, target: 'esp32' };
  assert.equal(linkOf(0x303a), 'usb'); assert.equal(linkOf(0x10c4), 'bridge'); assert.equal(linkOf(0x1a86), 'bridge'); assert.equal(linkOf(undefined), null);
  assert.deepEqual(links.bridge, { esp32s3: 'esp32s3bridge', esp32: 'esp32bridge' }); assert.equal(links.bridge_baud, 921600);
  assert.equal(variantFor(m, 'esp32s3', { link: 'usb', links }).id, 'esp32s3'); assert.equal(variantFor(m, 'esp32s3', { link: 'bridge', links }).id, 'esp32s3bridge'); assert.equal(variantFor(m, 'esp32s3', { links }).id, 'esp32s3', 'a port that does not say what it is gets the plain build');
  assert.equal(variantFor(m, 'esp32s3').id, 'esp32s3'); assert.equal(variantFor(m, 'esp32', { link: 'bridge', links }).id, 'esp32bridge'); assert.equal(variantFor(m, 'esp32', { link: 'usb', links }).id, 'esp32bridge', 'the only build for that chip');
  assert.equal(variantFor(m, 'esp32c3', { link: 'bridge', links }).id, 'esp32c3', 'no bridge build for that chip: the plain one'); assert.equal(variantFor(manifest, 'esp32s3', { link: 'bridge', links }).id, 'esp32s3', 'the bridge build not made yet: the caller sees it got the plain one');
  assert.equal(chipNames(['esp32s3bridge', 'esp32bridge', 'esp32c5']), 'ESP32-S3 through a serial chip, ESP32 through a serial chip and ESP32-C5');
  // the index: the receiver build lists both, every listed profile is in the copy's catalogue, and each bridge profile starts its UART at the rate the index says
  const xw = index.images.find(i => i.id === 'sdr-xw'), catalogue = JSON.parse(readFileSync(new URL('../firmware/sdr-xw/firmware-targets.json', import.meta.url), 'utf8')).profiles;
  for (const [target, id] of Object.entries(links.bridge)) { assert.ok(xw.profiles.includes(id)); const prof = catalogue.find(c => c.id === id); assert.equal(prof.target, target); assert.match(id, /^esp32[a-z0-9]*$/, 'ESP-SDR\'s export tool takes only such names');
    const cfg = readFileSync(new URL('../firmware/sdr-xw/' + prof.sdkconfig, import.meta.url), 'utf8'); assert.match(cfg, new RegExp(`^CONFIG_ESP_SDR_UART_BAUD=${links.bridge_baud}$`, 'm')); assert.match(cfg, new RegExp(`^CONFIG_IDF_TARGET="${target}"$`, 'm'));
    const base = readFileSync(new URL('../firmware/sdr-xw/sdkconfig.defaults.' + target, import.meta.url), 'utf8').split('\n').filter(l => l && !/UART_BAUD/.test(l)); for (const line of base) assert.ok(cfg.includes(line), `${id} keeps ${line}`); }
  for (const id of xw.profiles) assert.ok(catalogue.some(c => c.id === id), `${id} is in the copy's catalogue`);
  for (const b of index.boards) for (const id of b.profiles) assert.ok(xw.profiles.includes(id), `${b.name}: ${id}`); assert.ok(index.boards.filter(b => /Heltec/.test(b.name)).every(b => b.tested === false), 'no Heltec board has been run yet, and the index says so'); }
assert.match(bad(m => { m.variants.esp32c3.git_revision = pin.commit + '-dirty'; }), /not the pinned/);
assert.match(bad(m => { m.variants.esp32c3.parts[1].offset = 0x100; }), /overlaps/);
assert.match(bad(m => { m.variants.esp32s3.parts[2].size = 3 * 1024 * 1024; }), /past the flash/);
assert.match(bad(m => { m.variants.esp32s3.parts[0].name = '../x.bin'; }), /bad part name/);
writeFileSync(join(dir, 'esp32c3', '2-esp-sdr.bin'), new Uint8Array(5000));
assert.match(checkSet(image, dir).problems.join(), /esp32c3\/2-esp-sdr.bin: SHA-256 differs/);

// loading parts: order, and a changed byte is refused
const get = id => async name => files[`${id}/${name}`];
const parts = await loadParts(variantFor(manifest, 'esp32s3'), get('esp32s3'));
assert.deepEqual(parts.map(p => [p.name, p.address]), [['0-bootloader.bin', 0], ['1-partition-table.bin', 0x8000], ['2-esp-sdr.bin', 0x10000]]);
await assert.rejects(loadParts(variantFor(manifest, 'esp32s3'), async name => { const d = files[`esp32s3/${name}`].slice(); d[5] ^= 1; return d; }), /SHA-256 does not match/);
await assert.rejects(loadParts(variantFor(manifest, 'esp32s3'), async name => files[`esp32s3/${name}`].slice(1)), /bytes, the manifest says/);

// ---- the flasher: detect, ask for parts, only then erase and write ----
assert.equal(chipId('ESP32-C5 (revision v1.0)'), 'esp32c5'); assert.equal(chipId('ESP32-S3 (QFN56) (revision v0.2)'), 'esp32s3'); assert.equal(chipId('ESP32-C61'), 'esp32c61'); assert.equal(chipId('ESP32-D0WD-V3'), 'esp32');
function fakeEsptool(chip) {
  const calls = [];
  class Transport { constructor() {} async disconnect() { calls.push('disconnect'); } }
  class ESPLoader {
    constructor() { this.chip = { getChipFeatures: async () => ['WiFi'], getCrystalFreq: async () => 40, readMac: async () => 'AA:BB:CC:00:11:22' }; }
    async main() { calls.push('connect'); return chip; }
    async eraseFlash() { calls.push('erase'); }
    async writeFlash(o) { calls.push('write ' + o.fileArray.map(f => '0x' + f.address.toString(16)).join(',')); o.fileArray.forEach((f, i) => { assert.ok(f.data instanceof Uint8Array); o.reportProgress(i, f.data.length, f.data.length); }); assert.equal(o.flashSize, 'keep'); }
    async after(mode) { calls.push(mode); }
  }
  return { lib: { Transport, ESPLoader }, calls };
}
{
  const { lib, calls } = fakeEsptool('ESP32-S3 (QFN56) (revision v0.2)'); const progress = [];
  const f = await flash(async target => { calls.push('pick ' + target); return loadParts(variantFor(manifest, target), get(target)); }, { impl: lib, onProgress: p => progress.push(p) });
  assert.deepEqual(calls, ['connect', 'pick esp32s3', 'erase', 'write 0x0,0x8000,0x10000', 'hard_reset', 'disconnect']);
  assert.equal(f.target, 'esp32s3'); assert.equal(f.flash_ok, 'yes'); assert.equal(f.mac, 'aa:bb:cc:00:11:22'); assert.equal(f.parts.length, 3);
  assert.ok(progress.at(-1) > 0.99 && progress.every((p, i) => !i || p >= progress[i - 1]), 'progress runs to 1 across all parts');
}
{ // a chip with no build: stopped before anything is erased
  const { lib, calls } = fakeEsptool('ESP32-H2 (revision v0.1)');
  await assert.rejects(flash(async target => { if (!variantFor(manifest, target)) throw new Error('no build for ' + target); }, { impl: lib }), e => /no build for esp32h2/.test(e.message) && e.facts.erase_ok === '' && e.facts.flash_ok === 'no');
  assert.deepEqual(calls, ['connect', 'disconnect']);
}
{ // erase off: nothing erased
  const { lib, calls } = fakeEsptool('ESP32-C3 (QFN32)');
  await flash(async t => loadParts(variantFor(manifest, t), get(t)), { impl: lib, eraseAll: false });
  assert.ok(!calls.includes('erase'));
}
rmSync(dir, { recursive: true, force: true });
console.log('firmware ok: index matches the pin, manifest and publish checks, part hashes, flasher order (detect, pick, erase, write, reset)');
