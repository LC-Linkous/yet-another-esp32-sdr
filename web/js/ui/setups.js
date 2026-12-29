// SPDX-License-Identifier: GPL-3.0-only
// Saved setups: the page's settings under a name, to come back to. A setup is
// the same { control id: value } object the settings file holds, so a setup
// from here and a settings file are interchangeable.
export const SETUPS_KEY = 'ya-esp32-sdr.setups', MAX_SETUPS = 24, MAX_NAME = 40;

/** A usable name, or '' if there is none. */
export const cleanName = name => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

/** The stored list, with anything malformed left out. Each: { name, saved, settings }. */
export function parseSetups(raw) {
  let list; try { list = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const s of list) {
    const name = cleanName(s?.name);
    if (!name || seen.has(name.toLowerCase()) || !s.settings || typeof s.settings !== 'object' || Array.isArray(s.settings)) continue;
    seen.add(name.toLowerCase()); out.push({ name, saved: typeof s.saved === 'string' ? s.saved : '', settings: s.settings });
    if (out.length >= MAX_SETUPS) break;
  }
  return out;
}
/** Add a setup, or replace the one of the same name (case ignored). Newest first. Returns { list, replaced, error }. */
export function putSetup(list, name, settings, now = new Date()) {
  const n = cleanName(name);
  if (!n) return { list, replaced: false, error: 'Give the setup a name first.' };
  const rest = list.filter(s => s.name.toLowerCase() !== n.toLowerCase()), replaced = rest.length !== list.length;
  if (!replaced && rest.length >= MAX_SETUPS) return { list, replaced: false, error: `${MAX_SETUPS} setups are kept at most. Delete one first.` };
  return { list: [{ name: n, saved: now.toISOString(), settings: { ...settings } }, ...rest], replaced, error: null };
}
export const dropSetup = (list, name) => list.filter(s => s.name.toLowerCase() !== cleanName(name).toLowerCase());
/** One line that tells two setups apart at a glance. */
export function summarise(settings) {
  const s = settings || {}, parts = [];
  if (s.freq) parts.push(`${s.freq} MHz`);
  if (s.rate) parts.push(`${Number(s.rate) / 1e6} MS/s`);
  parts.push(s.agc === false ? `gain ${s.gain ?? '?'}` : 'AGC');
  if (s.decDecoder && s.decDecoder !== 'off') parts.push(`decoder ${s.decDecoder}`);
  return parts.join(' · ');
}

// ---- as a file ----
export const SETUPS_FORMAT = 'ya-esp32-sdr-setups';
/** The text of a setups file: every setup in the list. */
export const exportSetups = (list, now = new Date()) => JSON.stringify({ format: SETUPS_FORMAT, version: 1, exported: now.toISOString(), setups: list }, null, 2) + '\n';
/**
 * Add the setups of a file to the list. One with the name of an existing setup replaces it; the rest are added
 * in front, as far as there is room. Returns { list, added, replaced, skipped, error }.
 */
export function importSetups(list, text) {
  let doc; try { doc = JSON.parse(text); } catch { return { list, added: 0, replaced: 0, skipped: 0, error: 'That file is not JSON.' }; }
  if (!doc || doc.format !== SETUPS_FORMAT || !Array.isArray(doc.setups)) return { list, added: 0, replaced: 0, skipped: 0, error: 'That is not a setups file from this page. (A settings file goes under Import settings.)' };
  const incoming = parseSetups(doc.setups);
  let out = list, added = 0, replaced = 0, skipped = doc.setups.length - incoming.length;
  for (const s of incoming.reverse()) {                  // reversed, so the file's first setup ends up first
    const exists = out.some(x => x.name.toLowerCase() === s.name.toLowerCase());
    if (!exists && out.length >= MAX_SETUPS) { skipped++; continue; }
    out = [{ name: s.name, saved: s.saved, settings: s.settings }, ...out.filter(x => x.name.toLowerCase() !== s.name.toLowerCase())];
    if (exists) replaced++; else added++;
  }
  return { list: out, added, replaced, skipped, error: null };
}
