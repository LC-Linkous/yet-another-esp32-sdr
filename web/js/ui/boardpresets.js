// SPDX-License-Identifier: GPL-3.0-only
/**
 * Several boards, set up in one step: what each board should be tuned to for
 * a few common jobs. This module only works out the plan; the page applies it.
 *
 *   plan(id, boards, selectedId, { rateFor, offsetFor })
 *     boards     [{ id, family, rates: [Hz], frequency (MHz), rate (Hz), fixed }] in letter order
 *                fixed: a simulated board or a recording, which is listed but not counted on
 *     returns    { ok, why, decoder, boards: [{ id, frequency, rate }], notes: [text] }
 *                decoder null leaves the decoder as it is; a board missing from `boards` is left alone
 *
 * A plan never sends a board where its chip has not been seen to receive
 * (device/ranges.js): that board is left where it is and a note says so.
 */
import { receives, supports5GHz } from '../device/ranges.js';

export const PRESETS = [
  { id: 'ble3', label: 'BLE: one advertising channel each', help: 'Boards go to channels 37, 38 and 39 in turn and the BLE decoder is turned on. Three boards hear every advertisement a single hopping board would mostly miss.' },
  { id: 'wifi3', label: 'Wi-Fi: channels 1, 6 and 11', help: 'Boards go to Wi-Fi channels 1, 6 and 11 in turn and the Wi-Fi (802.11b) decoder is turned on.' },
  { id: 'same', label: 'All on the selected board\'s frequency', help: 'Every board is tuned where the selected one is. Each catches different captures of the same channel: more packets, and the share both hear gives an estimate of how many were sent.' },
  { id: 'row', label: 'Side by side, upward from the selected board', help: 'Each board is tuned next to the one before it, spans touching, starting from the selected board. The Boards view then shows one wide spectrum.' },
  { id: 'split', label: '2.4 GHz and 5 GHz by chip', help: 'Boards that receive 5 GHz (ESP32-C5) go to 5 GHz Wi-Fi channels 36, 40, 44 and 48; the others spread over 2.4 GHz channels 1, 6 and 11.' },
];
const BLE = [2402, 2426, 2480], WIFI = [2412, 2437, 2462], WIFI5 = [5180, 5200, 5220, 5240];
const OVERLAP = 0.8;          // side by side: neighbours overlap by a fifth, where the receiver's filter has rolled off

export function plan(id, boards, selectedId, { rateFor = () => null, offsetFor = () => 0 } = {}) {
  const preset = PRESETS.find(p => p.id === id); if (!preset) return { ok: false, why: `unknown preset: ${id}`, decoder: null, boards: [], notes: [] };
  const live = boards.filter(b => !b.fixed);
  if (live.length < 2) return { ok: false, why: 'This needs two or more boards connected.', decoder: null, boards: [], notes: [] };
  const out = [], notes = [];
  // tune one board, unless its chip has not been seen to receive there
  const put = (b, mhz, rate, what) => {
    if (receives(b.family, mhz) === false) { notes.push(`${b.id} stays at ${b.frequency} MHz: its chip has not been seen to receive ${what ?? mhz + ' MHz'}`); return false; }
    out.push({ id: b.id, frequency: mhz, rate: rate ?? b.rate }); return true;
  };
  const best = (b, decoder) => rateFor(decoder, b.rates) ?? b.rate;
  let decoder = null;

  if (id === 'ble3' || id === 'wifi3') {
    decoder = id === 'ble3' ? 'ble-adv' : 'wifi-dsss';
    const chans = id === 'ble3' ? BLE : WIFI, off = offsetFor(decoder);
    live.forEach((b, i) => put(b, chans[i % chans.length] + off, best(b, decoder)));
    if (live.length < chans.length) notes.push(`${live.length} boards cover ${live.length} of the ${chans.length} channels`);
  } else if (id === 'same') {
    const sel = live.find(b => b.id === selectedId) ?? live[0];
    for (const b of live) if (b !== sel) put(b, sel.frequency, b.rates.includes(sel.rate) ? sel.rate : b.rate);
    out.push({ id: sel.id, frequency: sel.frequency, rate: sel.rate });
    for (const b of live) if (b !== sel && !b.rates.includes(sel.rate)) notes.push(`${b.id} keeps ${b.rate / 1e6} MS/s: it has no ${sel.rate / 1e6} MS/s`);
  } else if (id === 'row') {
    const sel = live.find(b => b.id === selectedId) ?? live[0], order = [sel, ...live.filter(b => b !== sel)];
    let edge = sel.frequency + sel.rate / 2e6 * OVERLAP;                     // the upper edge of what has been placed, MHz
    out.push({ id: sel.id, frequency: sel.frequency, rate: sel.rate });
    for (const b of order.slice(1)) {
      const half = b.rate / 2e6 * OVERLAP, mhz = Math.round(edge + half);
      if (put(b, mhz, b.rate)) edge = mhz + half;
    }
  } else if (id === 'split') {
    const five = live.filter(b => supports5GHz(b.family)), two = live.filter(b => !supports5GHz(b.family));
    if (!five.length) return { ok: false, why: 'None of these boards receives 5 GHz. An ESP32-C5 does.', decoder: null, boards: [], notes: [] };
    five.forEach((b, i) => put(b, WIFI5[i % WIFI5.length], best(b, 'wifi-ofdm')));
    two.forEach((b, i) => put(b, WIFI[i % WIFI.length], b.rate));
    if (!two.length) notes.push('every board here receives 5 GHz, so none is left on 2.4 GHz');
  }
  if (!out.length) return { ok: false, why: notes.join('; ') || 'Nothing to change.', decoder: null, boards: [], notes };
  return { ok: true, why: null, decoder, boards: out.sort((a, b) => a.id.localeCompare(b.id)), notes };
}
