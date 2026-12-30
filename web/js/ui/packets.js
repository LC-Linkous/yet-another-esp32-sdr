'use strict';

/*
 * packets.js — the decoder and the dock's Packets tab: decoder choice, the
 * auto tune/hop control, the live counters, the packet table (text filter;
 * click a row to select it and see its fields and bytes), the selection the
 * "Selection" views follow, and export (JSON by default, pcap as a choice). Decoding itself runs in the Web Worker (js/decode/worker.js);
 * this module owns the worker and never blocks the capture loop: if a frame
 * arrives while the worker is busy, only the newest waiting frame is kept.
 */

import { $ } from '../plot/dom.js';
import { compile, conditionFor, combine, FIELDS, COLUMN_FIELDS } from './pktfilter.js';
import { Matcher, Coverage, PairStats, placeInTime } from './correlate.js';
import { packetKind } from './sessionreport.js';
import { Cal } from '../plot/cal.js';
import { toJson, toPcap } from '../decode/export.js';
import { ADV_CHANNELS } from '../decode/ble.js';
import { Z154_CHANNELS } from '../decode/ieee802154.js';
import { WIFI_CHANNELS } from '../decode/ieee80211.js';
import { WIFI5_CHANNELS } from '../decode/ieee80211g.js';

// Channel plan each decoder hops across in auto mode. A decoder with no entry
// (or whose signal fills the whole span) is left on whatever the user tuned.
const NRF_HOP = Array.from({ length: 40 }, (_, k) => ({ ch: 2 + 2 * k, mhz: 2402 + 2 * k }));      // nRF24 links sit on any whole megahertz: auto tune walks the band
// Bluetooth Classic uses all 79 channels: auto tune walks the band in steps a 16 MS/s span covers. ANT+ has one frequency.
const BT_HOP = [2409, 2423, 2437, 2451, 2465, 2474].map(mhz => ({ ch: mhz - 2402, mhz }));
const HOP_CHANNELS = { 'ant': [{ ch: 57, mhz: 2457 }], 'bt-classic': BT_HOP, 'nrf24': NRF_HOP, 'ble-adv': ADV_CHANNELS, 'ieee802154': Z154_CHANNELS, 'wifi-dsss': WIFI_CHANNELS, 'wifi-ofdm': WIFI_CHANNELS };
// OFDM exists in both Wi-Fi bands, so its plan follows the band the radio is in:
// tuned at 5 GHz it steps the 5 GHz channels, otherwise 1 / 6 / 11.
export const hopPlan = (decoder, mhz) => decoder === 'wifi-ofdm' && mhz >= 4900 ? WIFI5_CHANNELS : HOP_CHANNELS[decoder];

// Said on screen while a decoder is on: what it can and cannot read.
const DECODER_NOTE = {
  'ant': 'ANT+ sensors on 2457 MHz: heart-rate straps, bike power meters, speed and cadence sensors, trainers. Shown: the sensor\'s number and kind, and the heart rate, or power and cadence, it sends. The radio layer of ANT is not published; this follows what others have measured, tries the bit orders that fit their descriptions, and shows a packet only when its CRC is right in one of them (which one is in the packet\'s details). It has not met a real sensor yet: the first one decoded settles the order.',
  'bt-classic': 'Bluetooth Classic (headsets, speakers, car kits, older keyboards). Every packet begins with an access code made from the lower half of one device\'s address; the decoder finds that code on every channel in the span and shows that half (bt-xxxxxx). 9E8B33 is not a device: it is devices looking for others. Nothing after the access code is read, since it is scrambled with a clock the packet does not carry. These links change channel 1600 times a second across 79 MHz, so a capture catches about span / 79 of the packets: use the widest span that still decodes.',
  'lte': 'Tune to the middle of an LTE downlink, to the nearest whole megahertz (the survey shows them as flat blocks 5 to 20 MHz wide near 1.9, 2.1 and 2.5 GHz). A cell sends its two sync signals every 5 ms, so a 1 ms capture holds them about one time in five and a 4 ms one (an ESP32-C5 at 4 MS/s) most times. Shown: the cell\'s identity (0 to 503), FDD or TDD, and how far this board\'s tuning is from the cell\'s frequency, which is exact to 0.05 parts in a million. Not read: what the cell broadcasts, and 5G.',
  'nrf24': 'Nordic Enhanced ShockBurst at 1 and 2 Mbit/s (older wireless mice and keyboards, radio control, hobby links). These packets have no fixed marker to look for, so the decoder goes by energy: a burst is shown only when its preamble alternates, its length field matches how long the burst lasted, and its two-byte CRC is right. Above 8 MS/s only the three busiest whole megahertz of the span are searched. Not read: the older fixed-length format, 250 kbit/s, and links set to a one-byte CRC.',
  'wifi-ofdm': 'Reads the legacy header that every OFDM frame sends on each 20 MHz channel it uses: rate, length and airtime. Where that header says 6 Mbit/s it reads on: a plain frame that fits in the capture is read whole (beacons with their network name), and an 802.11n or 802.11ac frame has its signal field read (MCS, streams, width). Payloads at other rates are not read. A 40 or 80 MHz frame repeats that header on each of its channels; when the span covers more than one of them, matching copies in a capture are shown as one frame with its width. With a 20 MS/s span (what Optimize rate picks) you see one channel, in the longest window.',
};

// How far above the channel to tune, to keep the chip's DC spike out of a
// narrow signal. Wide OFDM is the exception: it leaves its DC subcarrier null,
// so it tunes dead-centre and the spike lands on an unused bin.
// Bluetooth Classic sits on every whole megahertz, so there is nowhere to put the spike: it is left on one channel.
const HOP_OFFSET = { 'wifi-ofdm': 0, 'bt-classic': 0, 'lte': 0 }, HOP_OFFSET_DEFAULT = 2;
/** How far off a channel's center the radio is tuned for a decoder, in MHz (keeps the chip's DC spike out of the channel). */
export const hopOffset = (decoder, { coded = false, rate = null } = {}) => (decoder === 'ble-adv' && coded && rate === CODED_RATE ? CODED_OFFSET : HOP_OFFSET[decoder] ?? HOP_OFFSET_DEFAULT);
// BLE long range on a board that has 4 MS/s (the ESP32-C5): one capture then listens for 4.1 ms, and a long-range
// packet lasts 1.4 to 17 ms where an ordinary one lasts 0.4. Tuned 1 MHz off the channel, not 2, so the channel
// (0.5 MHz to either side, 1 MHz kept clear) still fits in the 4 MHz span. Ordinary advertising decodes there too.
// tools/hw_collect.py records long range the same way.
export const CODED_RATE = 4e6, CODED_OFFSET = 1;

const MAX_KEPT = 5000;     // packets kept for export
const MAX_ROWS = 200;      // rows shown
const HOP_DWELL_MS = 3000; // dwell per channel in auto mode — wall-clock, so it
                           // means the same on hardware (~18 bursts) and sim

// How each decoder prefers its capture rate. `unit`: the rate must be a
// multiple of it (the channelizer decimates by an integer), and the lowest
// such rate gives the longest listen window. `min`: any rate at or above this
// works (the decoder channelizes without decimation), and again the lowest is
// the longest window — used by Wi-Fi, which needs ~20 MHz of span but no exact
// ratio. Either way the toggle picks the lowest qualifying rate (audit item 4).
// `edge`: how far from the edge of the span the channel's center must stay
// (the same figure each decoder uses to decide a channel is inside the span).
// Because the radio is tuned off the channel's center (hopOffset), the span
// must reach offset + edge to either side: a rate that is a valid multiple
// but too narrow for that puts the channel out of the span. That was the case
// for BLE and 802.15.4 at 4 MS/s on the ESP32-C5, which decoded nothing there
// until December 2026: the lowest rate that fits is 8 MS/s.
const DECODER_RATE = {
  'ble-adv': { unit: 4e6, edge: 1e6 },
  'ieee802154': { unit: 4e6, edge: 1.2e6 },
  'nrf24': { unit: 8e6, edge: 1.2e6 },          // 8 MS/s: enough for its 2 Mbit/s rate too
  'ant': { unit: 4e6, edge: 0.9e6 },
  'bt-classic': { unit: 4e6, edge: 7e6 },        // as many of the 79 channels as a long window allows: 16 MS/s, or 20 where there is no 16
  'lte': { unit: 2e6, edge: 1.5e6 },             // the sync signals are 0.93 MHz wide and the carrier may sit 0.5 MHz from the tuned megahertz; the longest window wins
  'wifi-dsss': { min: 16e6, edge: 5.5e6 },
  'wifi-ofdm': { unit: 20e6, edge: 8.5e6 },   // 20 MHz channel → a clean 20 MS/s baseband (20/40/80)
};

export function preferredRate(decoder, rates, { coded = false } = {}) {
  const cfg = DECODER_RATE[decoder];
  if (!cfg || !rates || !rates.length) return null;
  if (decoder === 'ble-adv' && coded && rates.includes(CODED_RATE)) return CODED_RATE;
  const reach = (Math.abs(HOP_OFFSET[decoder] ?? HOP_OFFSET_DEFAULT) * 1e6 + cfg.edge) * 2;      // narrowest span that still holds the off-tuned channel
  const ok = rates.filter(r => (cfg.unit ? r % cfg.unit === 0 : r >= cfg.min) && r >= reach).sort((a, b) => a - b);
  return ok.length ? ok[0] : null;
}

const NO_BURSTS = { has: () => false, hold: () => false, release() {}, save() {}, clear() {}, held: () => null };

export function initPackets({ log, session, setFrequency, setRate, rates = () => [], onResult = () => {}, bursts = NO_BURSTS, onPacket = () => {}, onSelect = () => {}, follow = { note: () => {}, owns: () => true, active: () => false }, traceOf = () => null, extraActions = () => [], boardCount = () => 1, onHeard = () => {} }) {
  // RSSI is a relative dBFS level; Cal shows it as dBm when calibrated.
  const fmtLevel = v => Cal.format(v);
  const ui = {
    decoder: $('#decDecoder'), auto: $('#decAuto'), optRate: $('#decOptRate'), counters: $('#decCounters'),
    body: $('#pktBody'), empty: $('#pktEmpty'),
    filter: $('#pktFilter'), shown: $('#pktShown'), filterError: $('#pktFilterError'), saved: $('#pktSaved'), save: $('#pktSave'), help: $('#pktFilterHelp'),
    clear: $('#pktClear'), format: $('#pktFormat'), export: $('#pktExport'), pause: $('#pktPause'),
    holdNext: $('#pktHoldNext'), note: $('#decNote'), freq: $('#freq'),
    selection: $('#pktSelection'), follow: $('#pktFollow'), coverage: $('#pktCoverage'), table: $('#pktTable'),
  };
  const state = {
    decoder: 'off', packets: [], shown: 0, paused: false,
    bursts: 0, detections: 0, valid: 0, crcFails: 0, truncated: 0,
    busy: false, pending: null, seq: 0, t0: null,
    hopI: 0, lastHop: 0, airByRate: new Map(), filter: '', open: 0, heldPacket: null, holdNext: false, autoPaused: false,
    multi: false,          // more than one board has been in use: the Board column and the coverage line are shown
    selected: null,        // the packet the Selection views stay on; null = follow the newest that passes the filter
  };

  const worker = new Worker(new URL('../decode/worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ev => {
    const m = ev.data;
    if (m.type !== 'result') return;
    state.busy = false;
    if (m.error) log('⚠ decoder: ' + m.error);
    state.detections += m.detections; state.crcFails += m.crcFails;
    for (const p of m.packets) { p.burst = m.seq; arrive(p, m.meta); }   // burst: which capture it was decoded from
    if ((state.filter || follow.active()) && m.packets.length && !state.paused) shownNote();
    counters();
    onResult({ seq: m.seq, interesting: !!m.interesting, packets: m.packets.length });   // record-on-decode, burst memory
    if (state.pending) { const f = state.pending; state.pending = null; submit(f); }
  };

  // what the decoder is told besides its name; so far one thing, for Bluetooth
  const decoderOptions = () => ({ secondary: !!$('#decBleExt')?.checked, coded: !!$('#decBleCoded')?.checked });
  const post = (w, frame) => w.postMessage({ type: 'frame', seq: frame.seq, iq: frame.iq, rateHz: frame.rateHz, centerHz: frame.centerHz, t: frame.t, meta: frame.meta }, [frame.iq.buffer]);
  function submit(frame) { state.busy = true; post(worker, frame); }
  // which board took the capture, and when on the computer's clock (app.js works that out from the board's own clock)
  const frameOf = cap => ({ seq: cap.seq, iq: cap.iq, rateHz: cap.rate, centerHz: cap.frequency * 1e6, t: cap.t ?? Date.now() / 1000,
    meta: { board: cap.board ?? null, tc: cap.tc ?? cap.t ?? Date.now() / 1000, tcUnc: cap.tcUnc ?? null, durMs: cap.iq.length / 2 / cap.rate * 1000, boardStartUs: cap.boardUs != null ? cap.boardUs - cap.iq.length / 2 / cap.rate * 1e6 : null,
      gainDb: cap.gainDb ?? null, gainRef: cap.gainRef ?? null } });       // this capture's gain against the board's reference index, where the board's gain has been calibrated (device/gaincal.js)

  // ---- several boards ----
  // The selected board's captures go through push() below and keep everything they always had (burst memory, hold,
  // record-on-decode, auto tune). Every other board has a decoder of its own here: its packets join the same list,
  // marked with its letter, but its captures are not kept, so those packets have no burst to show.
  // A packet two boards both decoded is one transmission: it stays one row, and the second board is added to it.
  const kinds = {};
  const sides = new Map(), matcher = new Matcher(), coverage = new Coverage(), pairs = new PairStats();
  // The second step of the common clock: each board's offset from the first, from the packets they share. Worked out
  // again at most once a second. Matching goes on using the boards' own clocks, so a wrong offset can never stop
  // packets from being recognized as shared (which is what the offsets are made from).
  let aligned = new Map(), alignedAt = 0;
  function alignment() { const now = performance.now(); if (now - alignedAt > 1000) { alignedAt = now; aligned = pairs.offsets(); } return aligned; }
  function align(p) { const o = alignment().get(p.board); if (o && Number.isFinite(p.tc)) { p.tcAligned = +(p.tc - o.ms / 1000).toFixed(6); p.tcAlignedUnc = +Math.max(0.01, o.spread).toFixed(3); } }
  function sideFor(id) {
    let s = sides.get(id); if (s) return s;
    s = { worker: new Worker(new URL('../decode/worker.js', import.meta.url), { type: 'module' }), busy: false, pending: null };
    s.worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() });
    s.worker.onmessage = ev => {
      const m = ev.data; if (m.type !== 'result') return;
      s.busy = false;
      if (m.error) log(`⚠ decoder (board ${id}): ${m.error}`);
      state.detections += m.detections; state.crcFails += m.crcFails;      // the counters are for every board together
      for (const p of m.packets) { p.burst = null; arrive(p, m.meta); }
      if ((state.filter || follow.active()) && m.packets.length && !state.paused) shownNote();
      counters();
      if (s.pending) { const f = s.pending; s.pending = null; s.busy = true; post(s.worker, f); }
    };
    sides.set(id, s); return s;
  }
  /** A capture from a board that is not the selected one; iq's buffer is taken over. */
  function pushOther(cap) {
    if (state.decoder === 'off' || cap.board == null) return;
    setMulti(true); state.bursts++;
    const s = sideFor(cap.board), frame = frameOf(cap);
    if (s.busy) { s.pending = frame; return; }          // newest wins, as for the selected board
    s.busy = true; post(s.worker, frame);
  }
  /** A board was disconnected: its decoder goes with it. Its packets stay in the list. */
  function dropBoard(id) { const s = sides.get(id); if (s) { s.worker.terminate(); sides.delete(id); } }
  function setMulti(on) {
    if (state.multi === on) return;
    state.multi = on; ui.table.classList.toggle('multi', on); ui.coverage.hidden = !on; if (on) coverageNote(); rebuild();
  }
  let coverageDue = 0;
  function coverageNote(force) {
    if (!state.multi) return;
    const now = performance.now(); if (!force && now - coverageDue < 400) return; coverageDue = now;
    ui.coverage.textContent = coverage.text() || 'Several boards: packets from all of them are listed here, each once. Figures appear once two boards have decoded something.';
  }
  /** Every decoded packet comes through here, whichever board it was. */
  function arrive(p, meta) {
    placeInTime(p, meta, state.decoder);
    if (meta?.gainDb != null && p.rssiDbfs != null) { p.rssiAtRefDbfs = +(p.rssiDbfs - meta.gainDb).toFixed(1); p.gainRef = meta.gainRef; }      // the level as it would have read with the gain at the reference index
    Object.defineProperty(p, '_decoder', { value: state.decoder, enumerable: false });   // for the filter's proto and source fields, and for matching; kept out of exports
    const first = matcher.take(p);
    if (first) {                                        // another board had this transmission already
      coverage.again(first, p.board); coverageNote(); pairs.note(first);
      onHeard(first, first.heard[first.heard.length - 1]);
      if (!state.paused) { const tr = [...ui.body.children].find(r => r._packet === first); if (tr) tr.children[1].textContent = boardsOf(first); }
      return;
    }
    coverage.fresh(p); coverageNote(); align(p);
    { const k = packetKind(p); kinds[k] = (kinds[k] || 0) + 1; }          // what the session decoded, by kind: for the diagnostics
    addPacket(p);
  }
  // how far apart two boards put the same packet: by their own clocks, and once the clocks are lined up on shared packets
  function heardApart(a, h) {
    const raw = (h.tc - a.tc) * 1000, al = alignment(), oa = al.get(a.board), oh = al.get(h.board);
    return `${raw.toFixed(2)} ms against ${a.board}` + (oa && oh ? `; ${(raw - (oh.ms - oa.ms)).toFixed(2)} ms once the clocks are lined up` : '');
  }
  const boardsOf = p => (state.multi ? (p.heard ? p.heard.map(h => h.board) : [p.board]).filter(b => b != null).join(' ') : '');

  /** The capture loop hands every frame here; iq's buffer is taken over. */
  function push(cap) {
    if (state.decoder === 'off') return;
    state.bursts++;
    hopTick();
    if (boardCount() > 1) setMulti(true);
    const frame = frameOf(cap);
    if (state.busy) {
      // newest frame wins; the one it replaces is dropped and will get no
      // decode result, so tell record-on-decode to stop waiting on it.
      if (state.pending) onResult({ seq: state.pending.seq, interesting: false, dropped: true });
      state.pending = frame;
      return;
    }
    submit(frame);
  }

  // ---- table rows ----
  function cellsFor(p) {
    const f = p.fields || {};
    const info = p.truncated ? '(truncated by the end of the burst)'
      : f.summary != null ? f.summary                                     // 802.15.4: MAC/NWK/6LoWPAN summary
      : [f.name && `“${f.name}”`, f.payload ? f.payload.text : f.company, f.txPower != null && `${f.txPower} dBm`].filter(Boolean).join(' · ');   // a payload that was read says more than the maker's name
    return [
      (p.t - state.t0).toFixed(1) + ' s', boardsOf(p), String(p.channel ?? ''), p.type || '',
      p.addr || '—',
      p.rssiDbfs != null ? fmtLevel(p.rssiDbfs) : '—',
      p.snrDb != null ? p.snrDb.toFixed(0) : '—',
      info, p.len ?? '', p.crcOk ? '✓' : '✗',
    ];
  }
  // The filter in force (./pktfilter.js): plain words, or an expression such as  type == ble && rssi > -70
  let flt = compile('');
  // A follow (./follow.js) comes first: while one device is followed, only its packets are shown, and the filter narrows those.
  const matches = (cells, p) => follow.owns(p) && flt.test(p, cells, { t0: state.t0 });

  // Everything the decoder knew about one packet, as label/value pairs:
  // scalars first, then the parsed fields, then the raw bytes.
  const show = v => v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  function detailFor(p) {
    const dl = document.createElement('dl'); dl.className = 'pktfields';
    const add = (k, v) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k; dd.textContent = show(v); dl.append(dt, dd);
    };
    for (const [k, v] of Object.entries(p)) if (k !== 'fields' && k !== 'raw' && (v == null || typeof v !== 'object')) add(k, v);
    for (const [k, v] of Object.entries(p.fields || {})) {
      if (k !== 'payload') { add(k, v); continue; }
      add('payload', v.text);                                 // what the advertisement says (decode/bleadv.js), then each reading on its own line
      for (const [name, value] of Object.entries(v.values || {})) add(`· ${name}`, Array.isArray(value) ? value.join(', ') : value);
    }
    for (const [k, v] of Object.entries(p)) if (k !== 'fields' && k !== 'heard' && v != null && typeof v === 'object') add(k, v);
    if (p.heard && (p.heard.length > 1 || state.multi)) add('heard by', p.heard.map((h, i) => `${h.board ?? '—'}${h.rssiDbfs != null ? ' ' + fmtLevel(h.rssiDbfs) : ''}${i && Number.isFinite(h.tc) && Number.isFinite(p.tc) ? ` (${heardApart(p.heard[0], h)})` : ''}`).join(' · '));
    if (p.rssiAtRefDbfs != null) add(`level at gain index ${p.gainRef}`, `${fmtLevel(p.rssiAtRefDbfs)} (as measured: ${fmtLevel(p.rssiDbfs)}; this board's gain calibration)`);
    add('bytes', p.raw ? p.raw.replace(/(..)(?=.)/g, '$1 ') : 'none (truncated or CRC failed)');

    // The burst this packet was decoded from: show it in the views, or save its I/Q.
    const wrap = document.createElement('div'), actions = document.createElement('div');
    actions.className = 'pktactions';
    const there = bursts.has(p.burst), isHeld = state.heldPacket === p;
    const button = (text, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = text;
      b.disabled = !there && !isHeld;
      b.addEventListener('click', e => { e.stopPropagation(); fn(); });
      actions.appendChild(b); return b;
    };
    // Tracing: follow this device, or keep this very packet in a trace of its own.
    for (const a of extraActions(p)) { const b = button(a.text, a.run); b.disabled = !!a.disabled; if (a.title) b.title = a.title; }
    if (isHeld) button('Back to live', () => bursts.release());
    else button('Show this burst in the views', () => hold(p));
    button('Save burst I/Q (.sigmf)', () => bursts.save(p.burst, p));
    if (!there && !isHeld) {
      const note = document.createElement('span'); note.className = 'hint';
      note.textContent = p.burst == null ? `Board ${p.board} was not the selected board when it decoded this: only the selected board's captures are kept. Select board ${p.board} to hold its bursts.` : 'This burst is no longer in memory; the page keeps the most recent ones that decoded.';
      actions.appendChild(note);
    }
    wrap.append(actions, dl);
    return wrap;
  }

  // ---- holding one packet's burst ----
  // The views freeze on the burst a packet came from, and the table freezes
  // with them so the row stays put. "Hold next packet" does it for the first
  // packet that arrives (and passes the filter), which is the practical way to
  // catch one when the list is moving.
  function setPaused(paused, auto = false) {
    if (state.paused === paused) return;
    state.paused = paused; state.autoPaused = paused && auto;
    ui.pause.textContent = paused ? 'Resume table' : 'Pause table';
    if (!paused) rebuild();           // show what arrived while the table was frozen
  }
  function armHoldNext(on) {
    state.holdNext = on;
    ui.holdNext.setAttribute('aria-pressed', String(on));
    ui.holdNext.textContent = on ? 'Waiting for a packet…' : 'Hold next packet';
  }
  function hold(p) {
    if (!bursts.hold(p.burst, p)) { log('⚠ [hold] that burst is no longer in memory'); return false; }
    state.heldPacket = p;
    setPaused(true, !state.paused);
    rebuild();
    const tr = [...ui.body.children].find(r => r._packet === p);
    if (tr) { toggleRow(tr, p); tr.scrollIntoView({ block: 'nearest' }); }
    return true;
  }
  /** The page calls this when the hold ends (Back to live, Clear, a new session). */
  function released() {
    if (!state.heldPacket) return;
    state.heldPacket = null;
    if (state.autoPaused) setPaused(false); else rebuild();
  }

  // ---- the selection ----
  // One packet the "Selection" views (I/Q scatter, time domain) stay on.
  // Nothing selected means they follow the newest packet that passes the filter.
  const describe = p => [p.type, p.addr && p.addr !== '—' ? p.addr : null, p.channel != null ? `ch ${p.channel}` : null].filter(Boolean).join(' · ');
  function select(p) {
    state.selected = p || null;
    if (p) bursts.keep?.(p.burst);
    ui.selection.textContent = p ? `Selection: ${describe(p)} at ${(p.t - state.t0).toFixed(1)} s` : 'Selection: the newest packet' + (follow.active() ? ' from the followed device' : '') + (state.filter ? ' that passes the filter' : '');
    ui.selection.classList.toggle('on', !!p);
    ui.follow.hidden = !p;
    for (const r of ui.body.children) if (r._packet) r.classList.toggle('selected', r._packet === state.selected);
    onSelect(state.selected);
  }

  function toggleRow(tr, p) {
    const next = tr.nextElementSibling;
    if (next && next.classList.contains('pkt-detail')) { next.remove(); state.open--; tr.classList.remove('open'); tr.setAttribute('aria-expanded', 'false'); return; }
    const d = document.createElement('tr'); d.className = 'pkt-detail';
    const td = document.createElement('td'); td.colSpan = tr.children.length; td.appendChild(detailFor(p));
    d.appendChild(td); tr.after(d);
    state.open++; tr.classList.add('open'); tr.setAttribute('aria-expanded', 'true');
  }

  function makeRow(p, cells) {
    const tr = document.createElement('tr');
    cells.forEach((c, i) => { const td = document.createElement('td'); td.textContent = c; td.dataset.field = COLUMN_FIELDS[i]; tr.appendChild(td); });
    tr.addEventListener('contextmenu', e => { const td = e.target.closest('td[data-field]'); if (td && cellMenu(p, td.dataset.field, e.clientX, e.clientY)) e.preventDefault(); });
    tr.className = (p.crcOk ? 'pkt' : 'pkt pkt-bad') + (state.heldPacket === p ? ' held' : '') + (state.selected === p ? ' selected' : '');
    tr._packet = p;
    const letter = traceOf(p); if (letter) tr.dataset.trace = letter;   // tinted with its trace's color
    tr.tabIndex = 0; tr.setAttribute('aria-expanded', 'false');
    const pick = () => { const opening = !tr.classList.contains('open'); if (opening) select(p); toggleRow(tr, p); };
    tr.addEventListener('click', pick);
    tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    return tr;
  }

  function shownNote() {
    if (!state.filter && !follow.active()) { ui.shown.textContent = ''; return; }
    const n = state.packets.reduce((k, p) => k + (matches(cellsFor(p), p) ? 1 : 0), 0);
    ui.shown.textContent = `${n} of ${state.packets.length} ${follow.active() && !state.filter ? 'from the followed device' : 'match'}`;
  }

  /** Redraw the table from the kept packets (after a filter change or Resume). */
  function rebuild() {
    const rows = [];
    for (let i = state.packets.length - 1; i >= 0 && rows.length < MAX_ROWS; i--) {
      const p = state.packets[i], cells = cellsFor(p);
      if (matches(cells, p)) rows.push(makeRow(p, cells));
    }
    state.open = 0;
    ui.body.replaceChildren(...rows);
    ui.empty.hidden = state.packets.length > 0;
    shownNote();
  }

  function addPacket(p) {
    if (p.truncated) state.truncated++; else state.valid++;
    if (p.airtimeUs && p.rateMbps) state.airByRate.set(p.rateMbps, (state.airByRate.get(p.rateMbps) || 0) + p.airtimeUs);
    if (state.t0 == null) state.t0 = p.t;
    state.packets.push(p);
    if (state.packets.length > MAX_KEPT) state.packets.shift();
    follow.note(p);                     // before it is judged: this packet may be what moves a follow to a changed address
    const passes = matches(cellsFor(p), p);
    if (state.holdNext && passes && bursts.has(p.burst)) { armHoldNext(false); hold(p); }
    onPacket(p, passes);                // the device list and traces see every packet; the Selection views only those that pass
    if (state.paused) return;
    ui.empty.hidden = true;
    const cells = cellsFor(p);
    if (!matches(cells, p)) return;
    ui.body.prepend(makeRow(p, cells));
    while (ui.body.children.length > MAX_ROWS + state.open) {
      if (ui.body.lastChild.classList.contains('pkt-detail')) state.open--;
      ui.body.lastChild.remove();
    }
  }

  function counters() {
    if (state.decoder === 'off') { ui.counters.textContent = ''; ui.counters.classList.remove('warn'); return; }
    let s = `${state.multi ? 'all boards: ' : ''}${state.bursts} bursts · ${state.detections} detections · ${state.valid} valid · ${state.truncated} truncated · ${state.crcFails} CRC fail`;
    // Airtime by rate: the point of the OFDM decoder — who is using the air,
    // at what rate. Summed captured airtime per PHY rate, fastest first.
    if (state.decoder === 'wifi-ofdm' && state.airByRate.size) {
      const parts = [...state.airByRate.entries()].sort((a, b) => b[0] - a[0])
        .map(([r, us]) => `${r}M ${us >= 1000 ? (us / 1000).toFixed(1) + ' ms' : us + ' µs'}`);
      s += ` · airtime: ${parts.join(' · ')}`;
    }
    // Inform, don't hide: on a live board with Optimize rate off, a high sample
    // rate means a short listen window and few packets. Say so, with the gain.
    let warn = false;
    if (!ui.optRate.checked && !session.simulated && !session.replay) {
      const cur = Number($('#rate').value) || 0, pref = preferredRate(state.decoder, rates(), decoderOptions());
      if (pref && cur > pref) { s += ` · low duty at ${cur / 1e6} MS/s — enable Optimize rate for ~${Math.round(cur / pref)}× more on-air`; warn = true; }
    }
    ui.counters.textContent = s;
    ui.counters.classList.toggle('warn', warn);
  }

  // ---- auto tune + hop ----
  // With a real board: step across the active decoder's channel plan every
  // HOP_DWELL_MS (offset +2 MHz so the chip's DC spike stays out of the
  // channel — the channelizer mixes it back to baseband). The channel is
  // recorded per packet. Replay and the simulator are never retuned. The
  // sample rate is handled separately by applyRateOpt, so hopping works at any
  // rate (just with worse duty cycle at high rates).
  function hopTick() {
    const plan = hopPlan(state.decoder, Number(ui.freq.value));
    if (!ui.auto.checked || !plan || session.simulated || session.replay) return;
    const now = performance.now();
    if (state.lastHop && now - state.lastHop < HOP_DWELL_MS) return;
    state.lastHop = now;
    const ch = plan[state.hopI++ % plan.length];
    const offMHz = hopOffset(state.decoder, { coded: decoderOptions().coded, rate: Number($('#rate').value) || null });
    setFrequency(ch.mhz + offMHz);
    log(`[auto] ch ${ch.ch} (${ch.mhz} MHz${offMHz ? `, +${offMHz} MHz off` : ', centered'})`);
  }

  // Optimize the sample rate for the active decoder (audit item 4): a toggle,
  // on by default, that drops a live board to the lowest rate the decoder can
  // use — a longer window per burst, so more packets land in it. Off leaves
  // the rate exactly as the user set it.
  function applyRateOpt() {
    if (!ui.optRate.checked || state.decoder === 'off' || !session.connected || session.simulated || session.replay) return;
    const pref = preferredRate(state.decoder, rates(), decoderOptions());
    if (pref && setRate(pref)) log(`[decode] rate → ${pref / 1e6} MS/s · ${(16380 / pref * 1e3).toFixed(1)} ms/burst (longer listen window; uncheck "Optimize rate" to keep your rate)`);
  }

  // ---- controls ----
  ui.decoder.addEventListener('change', () => {
    state.decoder = ui.decoder.value;
    worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() });
    for (const s of sides.values()) { s.pending = null; s.worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() }); }
    ui.note.textContent = DECODER_NOTE[state.decoder] || ''; ui.note.hidden = !DECODER_NOTE[state.decoder];
    state.lastHop = 0;
    counters();
    log(state.decoder === 'off' ? '[decode] off' : `[decode] ${ui.decoder.selectedOptions[0].textContent}${ui.auto.checked ? ' · auto tune/hop' : ''}`);
    applyRateOpt();
  });
  ui.auto.addEventListener('change', () => { state.lastHop = 0; });
  const bleExt = $('#decBleExt'), showBleExt = () => { bleExt.closest('label').hidden = state.decoder !== 'ble-adv'; };
  bleExt.addEventListener('change', () => { worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() }); for (const s of sides.values()) s.worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() }); log(`[decode] extended advertising on the other channels: ${bleExt.checked ? 'on' : 'off'}`); });
  const bleCoded = $('#decBleCoded'); if (bleCoded) { const show = () => { bleCoded.closest('label').hidden = state.decoder !== 'ble-adv'; }; ui.decoder.addEventListener('change', show); show();
    bleCoded.addEventListener('change', () => { worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() }); for (const s of sides.values()) s.worker.postMessage({ type: 'config', decoder: state.decoder, options: decoderOptions() }); log(`[decode] long range (coded PHY): ${bleCoded.checked ? 'on' : 'off'}`);
      applyRateOpt(); state.lastHop = 0; hopTick();
      if (bleCoded.checked && !ui.auto.checked && Number($('#rate').value) === CODED_RATE && session.connected && !session.simulated && !session.replay) log('[decode] at 4 MS/s the span is 4 MHz: tune 1 MHz above the advertising channel (2403, 2427 or 2481 MHz), or turn Auto tune on'); }); }      // the rate and the tuning offset may differ with long range on (4 MS/s on a C5)
  ui.decoder.addEventListener('change', showBleExt); showBleExt();
  ui.optRate.addEventListener('change', () => { applyRateOpt(); counters(); });
  ui.pause.addEventListener('click', () => setPaused(!state.paused));
  ui.holdNext.addEventListener('click', () => {
    if (!state.holdNext && state.decoder === 'off') { log('[hold] turn a decoder on first: there are no packets to wait for'); return; }
    if (!state.holdNext && state.heldPacket) bursts.release();   // let go of the current one and wait for another
    armHoldNext(!state.holdNext);
  });
  ui.clear.addEventListener('click', () => {
    state.packets = []; state.bursts = 0; state.detections = 0; state.valid = 0;
    state.crcFails = 0; state.truncated = 0; state.t0 = null; state.airByRate.clear();
    state.open = 0; ui.body.replaceChildren(); ui.empty.hidden = false; shownNote(); counters();
    armHoldNext(false); bursts.release(); bursts.clear(); select(null);
    matcher.clear(); coverage.clear(); pairs.clear(); aligned = new Map(); if (boardCount() < 2) setMulti(false); else coverageNote(true);
  });
  ui.follow.addEventListener('click', () => select(null));

  // A filter that cannot be read is said under the box and changes nothing: the table keeps the last one that could.
  const applyFilter = () => {
    const f = compile(ui.filter.value);
    ui.filter.classList.toggle('bad', !f.ok); ui.filter.classList.toggle('expr', f.ok && f.mode === 'expr');
    ui.filterError.textContent = f.ok ? '' : f.error; ui.save.disabled = !f.ok || f.mode === 'none';
    if (!f.ok) return;
    flt = f; state.filter = f.source.toLowerCase(); rebuild(); if (!state.selected) select(null);
  };

  // ---- "filter on this cell": right-click a cell (or the menu key on a focused row's cell) ----
  let menu = null;
  const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };
  function cellMenu(p, field, x, y) {
    closeMenu();
    const cond = conditionFor(field, p, { t0: state.t0 }); if (!cond) return false;
    menu = document.createElement('div'); menu.className = 'pktmenu'; menu.setAttribute('role', 'menu');
    const head = document.createElement('div'); head.className = 'pktmenu-head'; head.textContent = cond; menu.appendChild(head);
    const joined = flt.mode === 'expr';
    for (const [how, label] of [['only', 'Show only this'], ...(joined ? [['and', '… and this'], ['or', '… or this']] : []), ['not', 'Hide this'], ...(joined ? [['and-not', '… and not this']] : [])]) {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = label;
      b.addEventListener('click', () => { closeMenu(); setFilter(combine(ui.filter.value, cond, how)); });
      menu.appendChild(b);
    }
    document.body.appendChild(menu);
    menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + 'px'; menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + 'px';
    menu.querySelector('button').focus();
    return true;
  }
  document.addEventListener('click', e => { if (menu && !menu.contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

  // ---- saved filters: chips under the box ----
  const SAVED_KEY = 'ya-esp32-sdr.pktfilters', STARTERS = [{ name: 'my source', text: 'source' }, { name: 'BLE', text: 'proto == ble' }, { name: 'good checksum', text: 'crc' }];
  let saved = STARTERS; try { const s = JSON.parse(localStorage.getItem(SAVED_KEY)); if (Array.isArray(s)) saved = s.filter(x => x && typeof x.name === 'string' && typeof x.text === 'string').slice(0, 12); } catch { /* the starters */ }
  const storeSaved = () => { try { localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); } catch { /* not remembered */ } };
  function drawSaved() {
    ui.saved.replaceChildren(...saved.map((s, i) => {
      const chip = document.createElement('span'); chip.className = 'pktchip' + (s.text === ui.filter.value.trim() ? ' on' : '');
      const use = document.createElement('button'); use.type = 'button'; use.textContent = s.name; use.title = s.text; use.addEventListener('click', () => setFilter(s.text === ui.filter.value.trim() ? '' : s.text));
      const drop = document.createElement('button'); drop.type = 'button'; drop.className = 'x'; drop.textContent = '×'; drop.setAttribute('aria-label', `Forget the filter "${s.name}"`); drop.addEventListener('click', () => { saved.splice(i, 1); storeSaved(); drawSaved(); });
      chip.append(use, drop); return chip;
    }));
  }
  ui.save.addEventListener('click', () => {
    const text = ui.filter.value.trim(); if (!text || !compile(text).ok) return;
    const name = (prompt('A short name for this filter:', text.length > 24 ? '' : text) || '').trim().slice(0, 24); if (!name) return;
    saved = [...saved.filter(s => s.name !== name), { name, text }].slice(-12); storeSaved(); drawSaved();
  });
  ui.help.replaceChildren(...Object.entries(FIELDS).map(([k, f]) => { const li = document.createElement('li'); const c = document.createElement('code'); c.textContent = k; li.append(c, ` ${f.kind === 'number' ? '(number)' : f.kind === 'flag' ? '(yes/no)' : '(text)'}: ${f.help}`); return li; }));
  ui.filter.addEventListener('input', drawSaved); ui.filter.addEventListener('filterset', drawSaved); drawSaved(); ui.save.disabled = true;
  ui.filter.addEventListener('input', applyFilter);
  /** Set the filter text from code (the Devices tab's "show its packets"). */
  function setFilter(text) { ui.filter.value = text; applyFilter(); ui.filter.dispatchEvent(new Event('filterset')); }

  let lastUrl = null;
  ui.export.addEventListener('click', () => {
    if (!state.packets.length) { log('⚠ nothing to export yet'); return; }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    let blob, name;
    let pcap = ui.format.value === 'pcap';
    if (pcap) {
      // Some decoders (OFDM, which reads only the PHY header) have no MAC bytes
      // to write — fall back to JSON rather than an empty or bogus pcap.
      try { toPcap(state.packets.slice(0, 1), state.decoder); }
      catch { pcap = false; log('[export] no MAC bytes for this decoder — exporting JSON instead of pcap'); }
    }
    if (pcap) {
      const { bytes, skipped } = toPcap(state.packets, state.decoder);
      blob = new Blob([bytes], { type: 'application/vnd.tcpdump.pcap' });
      name = `ya-esp32-sdr-${stamp}.pcap`;
      if (skipped) log(`[export] ${skipped} truncated packet(s) have no bytes and stay out of the pcap`);
    } else {
      blob = new Blob([toJson(state.packets)], { type: 'application/json' });
      name = `ya-esp32-sdr-${stamp}.json`;
    }
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = lastUrl; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    log(`[export] ${name} (${state.packets.length} packets)`);
  });

  counters();
  /** The newest packet for which `ok(p)` holds and whose burst is still in memory, or null. */
  function latestWhere(ok) {
    for (let i = state.packets.length - 1; i >= 0; i--) {
      const p = state.packets[i];
      if (bursts.has(p.burst) && ok(p)) return p;
    }
    return null;
  }
  /** The newest packet that passes the table filter and whose burst is still in memory, or null. */
  const latestMatching = () => latestWhere(p => matches(cellsFor(p), p));

  return { push, pushOther, dropBoard, kinds: () => ({ ...kinds }), coverage: () => coverage.summary(), pairs: () => ({ rows: pairs.summary(), offsets: pairs.offsets() }), clearPairs: () => { pairs.clear(); aligned = new Map(); }, multi: () => state.multi, refreshHint: counters, released, latestMatching, latestWhere, rebuild, select, selected: () => state.selected, setFilter, where: ok => state.packets.filter(ok), filterText: () => flt.mode === 'text' ? flt.source : '', hold, count: () => state.packets.length, t0: () => state.t0 };
}
