// SPDX-License-Identifier: GPL-3.0-only
/**
 * Firmware images as data: reading the index and a build's manifest, choosing
 * the build for a detected chip, and checking each part before it is written.
 * No DOM here; web/js/firmware-page.js is the page around it.
 *
 * A build's manifest is the one ESP-SDR's own tools write
 * (tools/export_web_firmware.py, schema 1): variants by profile id, each with
 * a target, a flash size and a list of parts { name, offset, size, sha256 }.
 */

/** The variant of a manifest built for an ESP-IDF target ("esp32c5"), or null. */
export function variantFor(manifest, target) {
  for (const [id, v] of Object.entries(manifest?.variants || {})) if (v.target === target) return { id, ...v };
  return null;
}

/** "ESP32-C3, ESP32-C5 and ESP32-S3" for a list of targets or profile ids. */
export function chipNames(ids) {
  const names = ids.map(t => 'ESP32' + (t.slice(5) ? '-' + t.slice(5).toUpperCase() : ''));
  return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/**
 * Problems with a manifest, as text; empty when it is usable. Checked before
 * the page offers to flash from it.
 */
/** The revision a build of an image fetched from upstream must carry: the pinned commit (upstream's build marks a changed tree "-dirty"). Null for an image built from this repository, whose revision is this repository's own commit. */
export const stampFor = image => image?.source?.commit && !image.source.path ? image.source.commit + (image.source.modified ? '-dirty' : '') : null;
/** True for an image built from a copy of upstream's source kept in this repository (source.commit says which
 *  upstream commit the copy started from, source.path where the copy is). Its builds carry the commit of this
 *  repository that built them, which only the build itself knows. */
export const bundled = image => !!(image?.source?.commit && image.source.path);

export function manifestProblems(manifest, image) {
  const out = [];
  if (!manifest || manifest.schema_version !== 1 || !manifest.variants) return ['not a schema-1 firmware manifest'];
  const have = Object.keys(manifest.variants);
  for (const p of image?.profiles || []) if (!have.includes(p)) out.push(`no build for ${p}`);
  for (const [id, v] of Object.entries(manifest.variants)) {
    if (!/^esp32[a-z0-9]*$/.test(v.target || '')) out.push(`${id}: bad target`);
    const mb = /^(\d+)MB$/.exec(v.flash_size || ''), limit = mb ? Number(mb[1]) * 1024 * 1024 : 0;
    if (!limit) out.push(`${id}: no flash size`);
    let end = 0;
    for (const part of [...(v.parts || [])].sort((a, b) => a.offset - b.offset)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.bin$/.test(part.name || '')) out.push(`${id}: bad part name`);
      if (!Number.isInteger(part.offset) || !Number.isInteger(part.size) || part.size <= 0 || part.offset < end || (limit && part.offset + part.size > limit)) out.push(`${id}: ${part.name} overlaps or runs past the flash`);
      if (!/^[a-f0-9]{64}$/.test(part.sha256 || '')) out.push(`${id}: ${part.name} has no SHA-256`);
      end = part.offset + part.size;
    }
    if (!(v.parts || []).length) out.push(`${id}: no parts`);
    const want = stampFor(image);
    if (want && v.git_revision && v.git_revision !== want) out.push(`${id}: built from ${String(v.git_revision).slice(0, 12)}, not the pinned ${want.slice(0, 7)}`);
    // From the copy in this repository: a clean commit of this repository, which cannot be the upstream pin itself.
    // "<pin>-dirty" is what builds made before the source was kept here carry; they stay accepted until replaced.
    if (bundled(image) && v.git_revision && v.git_revision !== image.source.commit + '-dirty' && (!/^[0-9a-f]{40}$/.test(v.git_revision) || v.git_revision === image.source.commit))
      out.push(`${id}: built from ${String(v.git_revision).slice(0, 12)}, not from a commit of this repository`);
  }
  return out;
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function sha256(bytes) { return hex(await crypto.subtle.digest('SHA-256', bytes)); }

/**
 * Fetch and check the parts of one variant. Every part must have the size and
 * SHA-256 the manifest gives, or nothing is returned.
 * @param get async name => Uint8Array  (the page fetches `${base}/${variant.id}/${name}`)
 * @returns [{ name, address, data }] in flash order
 */
export async function loadParts(variant, get) {
  const parts = [];
  for (const part of [...variant.parts].sort((a, b) => a.offset - b.offset)) {
    const data = await get(part.name);
    if (!(data instanceof Uint8Array)) throw new Error(`${part.name}: not loaded`);
    if (data.length !== part.size) throw new Error(`${part.name}: ${data.length} bytes, the manifest says ${part.size}`);
    const sum = await sha256(data);
    if (sum !== part.sha256) throw new Error(`${part.name}: SHA-256 does not match the manifest. Not flashing.`);
    parts.push({ name: part.name, address: part.offset, data });
  }
  return parts;
}

/** Where an image's source can be read: the upstream commit, or this repository. */
export function sourceLinks(image, build) {
  const links = [];
  if (image.source?.repo && image.source.commit) links.push({ text: `${image.source.repo} at ${image.source.commit.slice(0, 7)}`, href: `https://github.com/${image.source.repo}/tree/${image.source.commit}` });
  else if (image.source?.repo && image.source.path) {
    const at = /@([0-9a-f]{40})$/.exec(build?.built_by || '')?.[1];                 // the commit that built it, when known
    links.push({ text: `${image.source.repo}/${image.source.path}` + (at ? ` at ${at.slice(0, 7)}` : ''), href: `https://github.com/${image.source.repo}/tree/${at || 'main'}/${image.source.path}` });
  }
  if (bundled(image)) {
    const at = /@([0-9a-f]{40})$/.exec(build?.built_by || '')?.[1], tree = `https://github.com/LC-Linkous/yet-another-esp32-sdr/tree/${at || 'main'}/`;
    links.push({ text: `the copy built here, ${image.source.path}` + (at ? ` at ${at.slice(0, 7)}` : ''), href: tree + image.source.path });
    if (image.source.changes) links.push({ text: 'what was changed', href: tree.replace('/tree/', '/blob/') + image.source.changes });
  }
  for (const ref of new Set(Object.values(build?.idf || {}))) links.push({ text: `ESP-IDF at ${String(ref).slice(0, 7)}`, href: `https://github.com/espressif/esp-idf/tree/${ref}` });
  if (build?.run_url) links.push({ text: 'the build that made it', href: build.run_url });
  return links;
}
