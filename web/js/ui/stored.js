// SPDX-License-Identifier: GPL-3.0-only
// What this browser keeps for the page, in words. Everything the page stores is
// under one prefix in the browser's local storage, plus one entry in its
// database for the recordings folder. Nothing is sent anywhere.
export const PREFIX = 'ya-esp32-sdr.', OLD_PREFIX = 'espsdr-web.';

const WHAT = {
  settings: 'The values of the Tune, Display, Decode and Advanced controls',
  remember: 'Whether to remember those controls',
  setups: 'Your saved setups',
  linkbaud: 'The serial rate that worked for each kind of USB-to-serial chip you connected through',
  theme: 'The tone: dark, light, sepia, or following this computer', contrast: 'The contrast: soft, standard or high', textSize: 'The text size', font: 'The page\'s font or this computer\'s', motion: 'Whether motion is reduced', wfmap: 'The waterfall\'s colors',
  tab: 'The tab you were on', startTab: 'The tab the page opens on',
  realAddresses: 'Whether files you make hold real addresses',
  pktAlongside: 'Whether the packet table sits under the plots',
  sidecards: 'Which sidebar cards are folded', stripFolded: 'Whether the sidebar is hidden',
  minimised: 'Which panels are minimized', windows2: 'The window layout and each window\'s view', workspace: 'Windows or Trace workspace',
  dock: 'Whether the dock is collapsed', docktab: 'The dock\'s tab',
  pktfilters: 'Your saved packet filters (a filter can hold an address you typed)',
  markers: 'Markers on the spectrum',
  cmdhistory: 'Commands you typed in the console', consolehidden: 'Console line kinds you hid', logheight: 'The console\'s height', logmode: 'The console\'s mode', logstamps: 'Whether console lines carry the time',
  followCarry: 'Whether a follow carries over a changed address', censusWindow: 'The census time window', censusJoin: 'Whether the census joins rotating addresses', anomSens: 'How sensitive the flags are',
  baselines: 'Baselines you saved of what is normally heard (counts by device kind; stand-in addresses)',
  healthPoll: 'Whether board health is read every 30 s',
  gaincal: 'Each calibrated board\'s gain table (every gain index in dB against one index), under the board\'s label or model',
  hwbands: 'Your table of bands on the Firmware page', surveyrange: 'The last survey range', boardsview: 'Rows, one spectrum or in a row in the Boards view',
  fwimage: 'The firmware tab last open', fwtool: 'The tool tab last open on the Firmware page',
  recAutoSave: 'Whether recordings are written to the folder as they stop', recNote: 'The note written into each recording',
  moved: 'A mark that settings from the old name were carried over',
};
/** Plain words for a stored key, and whether it may hold something personal. */
export function describe(key) {
  const short = key.startsWith(PREFIX) ? key.slice(PREFIX.length) : key.startsWith(OLD_PREFIX) ? key.slice(OLD_PREFIX.length) : key;
  const what = WHAT[short] || 'Something a part of the page remembered';
  return { key, what: key.startsWith(OLD_PREFIX) ? what + ' (from before the project was renamed)' : what, personal: ['pktfilters', 'cmdhistory', 'recNote', 'setups'].includes(short) };
}
/** Everything the page has in a storage object: [{ key, what, personal, bytes }], largest first. */
export function listStored(storage) {
  const out = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || !(key.startsWith(PREFIX) || key.startsWith(OLD_PREFIX))) continue;
    out.push({ ...describe(key), bytes: (storage.getItem(key) || '').length });
  }
  return out.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));
}
/** Remove everything of the page's from a storage object. Returns how many entries went. */
export function forgetAll(storage) {
  const keys = listStored(storage).map(e => e.key);
  for (const k of keys) storage.removeItem(k);
  return keys.length;
}
