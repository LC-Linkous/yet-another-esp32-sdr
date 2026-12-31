'use strict';

/*
 * app.js — yet-another-esp32-sdr glue. Runs a capture loop against either a real
 * ESP-SDR board (Web Serial) or the SimSdr and hands each capture to the
 * views. The modules:
 *
 *   js/device/espsdr.js   Web Serial client for ESP-SDR burst firmware
 *   js/device/sim.js      "Try without hardware": a simulated S3
 *   js/plot/dom.js        $, cssVar, canvas fit, console log writer
 *   js/plot/spectrum.js   power spectrum: averaging, hold, persistence,
 *                         band overlay, markers, click-to-tune
 *   js/plot/waterfall.js  scrolling waterfall
 *   js/plot/iq.js         I/Q scatter
 *   js/plot/timeview.js   one capture in time: envelope or I/Q, clipping
 *   js/plot/occupancy.js  per-channel busy share over recent captures
 *   js/plot/stats.js      numeric readouts
 *
 * Every capture frame flows: render (views) → stats → recorder (SigMF) →
 * decoder worker (js/ui/packets.js owns it; the frame's buffer is handed
 * over last, so the copy-free transfer is safe).
 */

import { EspSdr, PROTOCOL_BASELINE } from './device/espsdr.js';
import { SimSdr } from './device/sim.js';
import { gateFor, noiseCeiling, GateTally, GATE_CALIBRATION, FLAG_PROBES } from './device/gate.js';
import { Rack, MAX_BOARDS } from './device/rack.js';
import { captureTime, hostNow, ARRIVAL_UNCERTAINTY_MS } from './device/clock.js';
import { BoardsView, boardColour } from './plot/boardsview.js';
import { SurveyView } from './plot/surveyview.js';
import { XYView } from './plot/xyview.js';
import { Transmitter } from './device/transmitter.js';
import * as Bench from './ui/bench.js';
import { buildSessionReport, summaryText, exercised as exercisedList } from './ui/sessionreport.js';
import { shape as packetShape, nominalFor, buildDeviceReport, reportRows, reportHtml } from './ui/devreport.js';
import { surveyRate } from './ui/survey.js';
import { Together, WireLink, Aim, rowPlan, RowLog, envelope, markTime } from './device/when.js';
import { stitchGain, gainOf, relDb, calKey, loadCal, saveCal, forgetCal, GAINCAL_ATTENS } from './device/gaincal.js';
import { RANGES as SURVEY_RANGES, planSurvey, chipRange, Stitch, emitters, quietestText, OccupancyLog, USABLE as SURVEY_USABLE } from './ui/survey.js';
import { levelReading, ppm as pairPpm } from './ui/correlate.js';
import { PRESETS as BOARD_PRESETS, plan as boardPlan } from './ui/boardpresets.js';
import { SigmfPlayer, SessionPlayer } from './device/player.js';
import { SessionRecorder, parseSession, isSessionBundle } from './record/session.js';
import { initRecorder } from './ui/recorder.js';
import { initPackets, preferredRate, hopOffset } from './ui/packets.js';
import { initDiag } from './ui/diag.js';
import { initSelfTest, runSelfTest } from './ui/selftest.js';
import { initMarkers } from './ui/markers.js';
import { $, cssVar, fit } from './plot/dom.js';
import { initConsole } from './ui/console.js';
import { initTheme } from './ui/theme.js';
import { BurstStore } from './ui/bursts.js';
import { packetSamples, ofdmPoints, packetExport } from './ui/constellation.js';
import { receives, supports5GHz, rangeText } from './device/ranges.js';
import { SigmfRecorder } from './record/sigmf.js';
import { initBoard } from './ui/board.js';
import { initSettings } from './ui/settings.js';
import { SpectrumView } from './plot/spectrum.js';
import { WaterfallView } from './plot/waterfall.js';
import { IqView } from './plot/iq.js';
import { TimeView } from './plot/timeview.js';
import { OccupancyView } from './plot/occupancy.js';
import { Stats } from './plot/stats.js';
import { Cal } from './plot/cal.js';
import { BANDS } from './plot/bands.js';
import { createPanes } from './ui/panes.js';
import { DeviceBook, deviceKey } from './ui/devices.js';
import { Follower } from './ui/follow.js';
import { initMinimise } from './ui/minimise.js';
import { initShell } from './ui/shell.js';
import { initRecordings } from './ui/recordings.js';
import { initGeneral } from './ui/general.js';
import { BAND_PRESETS, healthFindings } from './ui/hwcheck.js';
import { Track, measure, thin, LANES } from './ui/track.js';
import { Watcher } from './ui/anomaly.js';
import { EventLog } from './ui/eventlog.js';
import { explain, othersAround } from './ui/hints.js';
import { Census } from './ui/census.js';
import { FIELDS as PACKET_FIELDS } from './ui/pktfilter.js';
import { TraceSet } from './ui/traces.js';
import { initTracePanel, TRACE_STYLE } from './ui/tracepanel.js';

// The console owns the log; sendCommand and describeSession are defined further
// down (function declarations), and are only called once the page is running.
const { log, lines: logLines } = initConsole({ send: cmd => sendCommand(cmd), describe: () => describeSession() });

// Shared, read live by the panels.
let savedSettings = null;      // the Settings tab's store; set once every control is wired (end of this file)
// The boards the page holds (device/rack.js). `session` is what the rest of the page has always read: it now
// answers for whichever board is selected, so the modules handed it (recorder, packets, diagnostics, self-test,
// the Board tab) need not know there can be more than one.
const rack = new Rack();
const session = Object.defineProperties({ everConnected: false }, {
  board: { get: () => rack.selected },
  radio: { get: () => rack.selected?.radio ?? null },
  running: { get: () => !!rack.selected?.running },
  connected: { get: () => !!rack.selected?.connected },
  simulated: { get: () => !!rack.selected?.simulated },
  replay: { get: () => !!rack.selected?.replay },
  paused: { get: () => !!rack.selected?.paused, set: v => { if (rack.selected) rack.selected.paused = !!v; } },
});

// ---- capture settings from the controls ----
function settings() {
  return {
    frequency: Number($('#freq').value),
    rate: Number($('#rate').value),
    bandwidth: $('#bw').value === 'auto' ? 'auto' : Number($('#bw').value),
    bits: Number($('#bits').value),
    fft: Number($('#fft').value),
    window: $('#win').value,
    iqCorrect: $('#iqcorrect').checked,
    gainMode: $('#agc').checked ? 'HARDWARE' : 'MANUAL',
    gain: Number($('#gain').value),
  };
}
const display = () => ({
  floor: Number($('#floor').value), range: Number($('#range').value),
  avgmode: $('#avgmode').value, hold: $('#hold').value,
  bands: $('#bands').value, persist: $('#persist').checked,
});

// ---- views ----
const spectrum = new SpectrumView($('#spectrum'), {
  display, log,
  onHover: t => { $('#specreadout').textContent = t; },
  onMarkers: t => { $('#markerreadout').textContent = t; },
  onMarkerList: (ms, changed) => markerTable?.onList(ms, changed),
  onTune: mhz => {
    const f = Math.round(mhz);
    if (f === Number($('#freq').value)) return;
    $('#freq').value = f;
    $('#freq').dispatchEvent(new Event('change'));
    log(`tune → ${f} MHz`);
  },
});
const waterfall = new WaterfallView($('#waterfall'));
let markerTable = null;
markerTable = initMarkers({ spectrum, log, tune: mhz => tuneTo(Math.round(mhz)), bands: () => $('#bands').value, redraw: () => redrawHeld() });
const iqView = new IqView($('#iq'));
const timeView = new TimeView($('#timedomain'),
  () => ({ mode: $('#tdmode').value, window: Number($('#tdwin').value) }),
  (text, warn) => { const el = $('#tdreadout'); el.textContent = text; el.classList.toggle('warn', warn); });
const occupancy = new OccupancyView($('#occupancy'),
  () => ({ band: $('#occband').value, threshold: Number($('#occthr').value), window: Number($('#occwin').value) }),
  text => { $('#occreadout').textContent = text; });
const stats = new Stats();
const VERSION = '1.0.0';
// The Recordings tab: the folder recordings are written into, and the list of them.
const recordings = initRecordings({ log, canReplay: () => !session.connected, replay: files => startReplay(files) });
const recording = initRecorder({
  log, session,
  onReplayFiles: files => startReplay(files),
  decoderActive: () => $('#decDecoder').value !== 'off',
  extraMeta: () => recordings.extraMeta(),
  onStopped: make => recordings.stopped(make),
});
const diag = initDiag({ log, session, settings, version: VERSION });
let selfTest = null;              // set up further down, next to the link controls it borrows
const board = initBoard({ session, log });
// Recent captures, so a packet can be traced back to the burst it came from.
const bursts = new BurstStore();
let held = null;                 // { seq, frame, packet } while the views are frozen on one burst
// Who has been heard, and the up-to-four things being followed (drawn by ui/tracepanel.js).
const book = new DeviceBook(), traces = new TraceSet();
const follower = new Follower();     // one device singled out; its controls are set up further down ("Follow")
const track = new Track();           // the followed device's packets over time (the Track view)
let trackLayout = null, trackQueued = false;
const watcher = new Watcher();       // flags for interest on the followed device (ui/anomaly.js)
const census = new Census();         // who is in range, who arrived, who left (ui/census.js)
let eventLog = null, logging = false;   // the log of what was followed and flagged (ui/eventlog.js)
const logEvent = (kind, data) => { if (logging && eventLog) { eventLog.add(kind, data); showLog(); } };
const agoText = s => s < 1.5 ? 'just now' : s < 90 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`;
let tracePanel = null;
let selectedFrame = null;         // the selected packet's burst, held here so it outlives the burst memory

const packets = initPackets({
  onHeard: (first, h) => { if (aim.all && follower.active && follower.owns(first)) aimCaught(h.board, h.tc); },      // a second board heard the followed device's packet: was that inside one of its aimed captures?
  log, session,
  bursts: {
    has: seq => bursts.has(seq), keep: seq => bursts.keep(seq), hold: (seq, p) => holdBurst(seq, p), release: () => releaseBurst(),
    save: (seq, p) => saveBurst(seq, p), clear: () => bursts.clear(), held: () => held?.seq ?? null,
  },
  onPacket: (p, passes) => { censusEvents(census.note(p)); tracePanel.onPacket(p); if (follower.active && follower.owns(p)) trackPacket(p); if (passes && !held && !packets.selected()) refreshSelection(); },
  follow: { note: p => noteFollow(p), owns: p => follower.owns(p), active: () => follower.active },
  onSelect: p => { selectedFrame = p ? bursts.get(p.burst) : null; if (!held) refreshSelection(); drawTrack(); },
  traceOf: p => tracePanel.letterOf(p),
  extraActions: p => [followAction(p), ...tracePanel.actionsFor(p)],
  rates: () => [...$('#rate').options].map(o => Number(o.value)),
  boardCount: () => rack.size,
  onResult: ({ seq, interesting, packets: n }) => { recording.onDecode(seq, interesting); if (n) bursts.keep(seq); },
  setFrequency: mhz => { $('#freq').value = mhz; updateBand(); },
  setRate: hz => {
    if (Number($('#rate').value) === hz || ![...$('#rate').options].some(o => Number(o.value) === hz)) return false;
    $('#rate').value = hz; $('#rate').dispatchEvent(new Event('change'));
    return true;
  },
});
tracePanel = initTracePanel({
  book, traces, log,
  frameOf: p => bursts.get(p.burst),
  latestOf: key => packets.latestWhere(p => deviceKey(p) === key),
  hold: (p, frame) => holdBurst(p.burst, p, frame),
  save: (p, frame) => saveBurst(p.burst, p, frame),
  tick: (p, letter, lane) => tickPacket(p, letter, lane),
  follow: key => { const p = packets.latestWhere(x => deviceKey(x) === key); if (p) startFollow(p); else log('[follow] no packet from that device is still kept: wait for its next one, then follow it from the Packets tab'); },
  filter: () => packets.filterText(),       // the Devices tab filters on plain words; an expression is about packets
  showPackets: text => { packets.setFilter(text); setDockTab('packets'); },
  rebuildPackets: () => packets.rebuild(),
  t0: () => packets.t0(),
});

// ---- waterfall ticks: which row a capture landed on ----
// A packet is decoded after its capture has been drawn (or just before), so
// the page remembers which capture each waterfall row is and marks it after.
const wfRows = [], pendingTicks = [];
let wfCount = 0;
function tickPacket(p, letter, lane = 0) {
  const last = wfRows[wfRows.length - 1];
  if (!last || last.seq < p.burst) { pendingTicks.push({ p, letter, lane }); if (pendingTicks.length > 64) pendingTicks.shift(); return; }
  if (wfRows[0].seq > p.burst) return;                       // scrolled out of what is remembered
  const row = wfRows.find(r => r.seq >= p.burst);              // a capture that was not drawn marks the next row that was
  waterfall.tick(wfCount - row.row, TRACE_STYLE[letter].color, lane);
}
function noteRow(seq) {
  if (seq == null) return;
  wfRows.push({ seq, row: ++wfCount }); if (wfRows.length > 1500) wfRows.shift();
  for (const t of pendingTicks.splice(0)) tickPacket(t.p, t.letter, t.lane);
}

/** Draw one capture frame into every view (phase 2 routes recorder + decoder through here too). */
function render({ bins, center, rate, iq, seq }) {
  const d = display();
  // The history views always follow the live captures.
  waterfall.push(bins, d.floor, d.range); noteRow(seq);
  occupancy.push(bins, center, rate);
  // The per-capture views stay on the held burst while one is held.
  if (held) return;
  spectrum.draw(bins, center, rate);
  if (iq) { if (!iqSel()) iqView.draw(iq); if (tdSource() !== 'selected') timeView.draw(iq, rate); }
}

// ---- holding one burst ----
function drawHeld() {
  if (!held) return;
  const f = held.frame;
  spectrum.avg = null;             // this burst alone, not blended into the running average
  spectrum.draw(f.bins, f.center, f.rate);
  timeView.draw(f.iq, f.rate);
  if (!iqSel() || !held.packet || !drawPacketIq(held.packet)) iqView.draw(f.iq);
}
const redrawHeld = () => { if (held) requestAnimationFrame(drawHeld); };

function holdBurst(seq, packet, frame = bursts.keep(seq)) {
  if (!frame) return false;
  held = { seq, frame, packet };
  const what = packet ? [packet.type, packet.addr, packet.channel != null && `channel ${packet.channel}`].filter(Boolean).join(' · ') : '';
  $('#holdText').textContent = `Capture #${seq}${what ? ': ' + what : ''}, ${frame.center} MHz at ${frame.rate / 1e6} MS/s.`;
  $('#holdBar').hidden = false;
  drawHeld();
  log(`[hold] capture #${seq}${what ? ' (' + what + ')' : ''}: the views are frozen on it`);
  return true;
}

function releaseBurst() {
  if (!held) return;
  held = null;
  $('#holdBar').hidden = true;
  spectrum.avg = null;             // do not carry the held burst into the live average
  packets.released();
  refreshSelection();
  log('[hold] back to live');
}

// ---- I/Q scatter: the whole capture, or one packet's own samples ----
// On "Selection" the scatter and the time domain show one packet: the one
// held, else the one selected in the dock, else the newest that passes the
// dock's filter. Filter to one address and they follow that device alone.
const iqMode = () => $('#iqMode').value, tdSource = () => $('#tdSource').value;
const iqSel = () => iqMode() !== 'raw';      // either Selection mode: the packet's samples, or its OFDM subcarriers
const selectionPacket = () => held?.packet || packets.selected() || packets.latestMatching();
const RAW_IQ_NOTE = $('#iqreadout').textContent;
const frameFor = p => p === packets.selected() && selectedFrame ? selectedFrame : bursts.get(p.burst);
function drawPacketIq(p) {
  const frame = frameFor(p);
  const who = [p.type, p.addr && p.addr !== '—' ? p.addr : null].filter(Boolean).join(' · ');
  let why = '';
  if (frame && iqMode() === 'ofdm') {
    const o = ofdmPoints(frame, p);
    if (o) {
      const s = o.sub, legacy = s.format.name.startsWith('legacy');
      iqView.draw(o.iq, o.ideal, trailFor(p, true));
      $('#iqreadout').textContent = `${who} on ${o.mhz} MHz: ${s.modulation} on 48 subcarriers, ${s.symbols.length} of ${s.symbolsInFrame} data symbols in capture #${p.burst}`
        + ` (${s.symbols.length * 48} points). Format: ${s.format.name}. Error ${s.evmDb == null ? 'n/a' : s.evmDb.toFixed(1) + ' dB'} against the circles; frequency offset ${(s.cfoHz / 1e3).toFixed(1)} kHz, removed.`
        + (legacy ? '' : ' Only the header of this frame is legacy: what follows is the newer format\'s own fields and data, laid out differently, so most points are not expected to land on the circles.');
      return true;
    }
    why = p.decoder === 'wifi-ofdm' ? ' Per-subcarrier view: this frame\'s header could not be found again, so its plain samples are shown.' : ' Per-subcarrier view is for Wi‑Fi OFDM frames; this packet\'s plain samples are shown.';
  }
  const r = frame && packetSamples(frame, p);
  if (!r) return false;
  const ghosts = trailFor(p, false);
  iqView.draw(r.iq, null, ghosts);
  $('#iqreadout').textContent = (ghosts ? `Trail: the ${ghosts.length} packet${ghosts.length === 1 ? '' : 's'} before this one, faint. ` : '') + `${who || 'packet'} on ${r.mhz} MHz: ${r.kept} samples at ${r.rate / 1e6} MS/s, ${(r.cutoff * 2 / 1e6).toFixed(1)} MHz wide`
    + (r.gated ? `, the part of capture #${p.burst} where that channel was on the air` : ` (all of capture #${p.burst}: the packet did not stand out from the noise on its channel)`)
    + '. Scaled to fit; not full scale.' + why;
  return true;
}
function refreshPacketIq() {
  if (!iqSel()) { $('#iqreadout').textContent = RAW_IQ_NOTE; redrawHeld(); return; }
  const p = selectionPacket();
  if (p && drawPacketIq(p)) return;
  iqView.draw(new Float32Array(0));
  $('#iqreadout').textContent = $('#decDecoder').value === 'off'
    ? 'Selection: turn a decoder on. The scatter then shows each decoded packet by itself.'
    : 'Selection: waiting for a packet that passes the dock\'s filter.';
}
function refreshSelectionTime() {
  if (tdSource() !== 'selected' || held) return;
  const p = selectionPacket(), frame = p && frameFor(p);
  if (frame) { timeView.draw(frame.iq, frame.rate); return; }
  const c = $('#timedomain'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
  $('#tdreadout').textContent = $('#decDecoder').value === 'off' ? 'Selection: turn a decoder on. This view then shows the capture each packet came from.' : 'Selection: waiting for a packet that passes the dock\'s filter.';
}
function refreshSelection() {
  $('#iq').closest('.viewblock').dataset.source = iqSel() ? 'selected' : 'live';
  $('#timedomain').closest('.viewblock').dataset.source = tdSource() === 'selected' ? 'selected' : 'live';
  if (iqSel()) refreshPacketIq();
  refreshSelectionTime();
}
$('#tdSource').addEventListener('change', refreshSelection);
// Export: every stage of the selected packet's samples, with nothing scaled or corrected away.
let iqExportUrl = null;
$('#iqExport').addEventListener('click', () => {
  const p = selectionPacket(), frame = p && frameFor(p), data = frame && packetExport(frame, p, { version: VERSION });
  if (!data) { log('[export] no packet to export: turn a decoder on and select a packet whose capture is still in memory'); return; }
  if (iqExportUrl) URL.revokeObjectURL(iqExportUrl);
  iqExportUrl = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = iqExportUrl;
  a.download = `ya-esp32-sdr-packet-${String(p.type || 'packet').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-capture${p.burst}-${data.exported.replace(/[:T]/g, '-').slice(0, 19)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  log(`[export] ${a.download}: capture samples, channel samples` + (data.ofdm ? `, ${data.ofdm.symbolsInCapture} OFDM symbols raw and equalized` : '') + ', nothing normalized');
});
$('#iqMode').addEventListener('change', () => { refreshPacketIq(); refreshSelection(); });
$('#pktClear').addEventListener('click', () => { tracePanel.clear(); refreshSelection(); });
$('#decDecoder').addEventListener('change', () => { if (!held) refreshSelection(); });
for (const ev of ['input', 'filterset']) $('#pktFilter').addEventListener(ev, () => tracePanel.renderDevices());

// One burst as a SigMF archive: the same format as a recording, so it replays
// here (Open recording…) and opens in numpy, GNU Radio or inspectrum.
let burstUrl = null;
function saveBurst(seq, packet, frame = bursts.get(seq)) {
  if (!frame) { log('⚠ [hold] that burst is no longer in memory'); return; }
  try {
    const rec = new SigmfRecorder();
    rec.start(); rec.push({ ...frame.meta, iq: frame.iq });
    const slug = packet?.type ? '-' + String(packet.type).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : '';
    const { name, bytes } = rec.toArchive(`ya-esp32-sdr-burst-${seq}${slug}`, {
      'core:description': `yet-another-esp32-sdr: one burst of ${frame.iq.length / 2} samples (capture #${seq})${packet ? ', kept because a packet was decoded from it' : ''}`,
      ...(packet ? { 'espsdr:packet': packet } : {}),
    });
    if (burstUrl) URL.revokeObjectURL(burstUrl);
    burstUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/x-tar' }));
    const a = document.createElement('a'); a.href = burstUrl; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    log(`[hold] saved ${name} (${Math.round(bytes.length / 1024)} kB)`);
  } catch (e) { log('⚠ [hold] ' + e.message); }
}
$('#holdRelease').addEventListener('click', releaseBurst);
$('#holdSave').addEventListener('click', () => { if (held) saveBurst(held.seq, held.packet); });
// A held burst has no next capture to repaint it, so repaint when something it depends on changes.
window.addEventListener('resize', redrawHeld);
document.addEventListener('change', redrawHeld);
document.addEventListener('input', redrawHeld);

function setStatus(text, connected) {
  if (rack.selected) rack.selected.connected = connected;
  recording.refresh();
  diag.refresh(); selfTest?.refresh();
  $('#replayLoad').disabled = connected;
  // One source at a time: the bar shows either the three ways in, or Disconnect.
  for (const id of ['#connect', '#sim', '#replayLoad']) $(id).hidden = connected;
  $('#disconnect').hidden = !connected;
  // The invitation covers the windows only until the first source has run. After a
  // disconnect the last capture and the packet table stay on screen and usable
  // (export, hold, save); the Source bar offers the ways back in.
  if (connected) session.everConnected = true;
  $('#emptyState').hidden = connected || !!session.everConnected;
  $('#capPause').disabled = $('#linkInterrupt').disabled = !connected;
  $('#boardReset').disabled = !(connected && !session.simulated && !session.replay);
  board.refresh(); renderQuick(); renderHealth(); updateBand();
  document.body.classList.toggle('is-idle', !connected);
  updateTakeover();
  $('#status').textContent = text;
  $('#status').title = text;
  $('#status').className = connected ? 'ok' : '';
  $('#connect').disabled = connected;
  $('#sim').disabled = connected;
  $('#disconnect').disabled = !connected;
  $('#holdreset').disabled = $('#hold').value === 'live';
}

// Fill the Span and Analog filter menus from what the board reported.
const BW_STEPS = [62, 50, 40, 30, 24, 20, 16, 14];
function applyLimits(info) {
  const rate = $('#rate'), keep = Number(rate.value);
  const rates = [...info.rates].sort((a, b) => b - a);
  rate.replaceChildren(...rates.map(r => new Option(`${r / 1e6} MHz · ${r / 1e6} MS/s`, r)));
  rate.value = rates.includes(keep) ? keep : rates[0];
  rate.dataset.single = rates.length < 2 ? '1' : '';
  savedSettings?.restore(['rate', 'bw']);   // the options just rebuilt may include what was remembered
  // Sending only captures with a signal needs XW_GATE (the ya-esp32-sdr receiver build); elsewhere the control stays on "every capture".
  fillBands(); boardChipReset();
  const gate = $('#gate'), canGate = !!session.radio?.hasGate, canWhen = !!session.radio?.hasWhen;
  for (const o of gate.options) o.disabled = /^pin-/.test(o.value) ? !canWhen : o.value !== 'all' && !canGate;     // each way of starting a capture needs its own firmware feature
  gate.disabled = !canGate && !canWhen; if (gate.selectedOptions[0]?.disabled) gate.value = 'all';
  $('#trigPinRow').hidden = !/^pin-/.test(gate.value);
  resetGate(); showGate(canGate || session.simulated || session.replay ? '' : 'This firmware sends every capture. The ya-esp32-sdr build of the receiver can wait for a signal.');
  updateTakeover();
  const bw = $('#bw'), keepBw = bw.value, lim = info.bandwidth;
  const steps = lim ? BW_STEPS.filter(m => m >= lim[0] && m <= lim[1]) : [];
  if (lim && !steps.includes(lim[1])) steps.unshift(lim[1]);
  bw.replaceChildren(new Option('Auto (calibrated)', 'auto'), ...steps.map(m => new Option(`${m} MHz${m === lim[1] ? ' (widest)' : ''}`, m)));
  bw.value = [...bw.options].some(o => o.value === keepBw) ? keepBw : 'auto';
  bw.disabled = !lim;
  if (!lim) bw.title = 'This firmware does not report a characterized filter (LIMITS? bandwidth is null).';
}

// ---- main loop ----
// Capture, record and decode run as fast as the link allows and do NOT wait on
// requestAnimationFrame — rAF suspends in a backgrounded tab, which used to
// halt capture and recording the moment the window lost focus. Drawing is the
// only thing throttled to the display: each burst parks its latest frame and
// schedules one rAF draw, so intermediate frames are draw-skipped under load
// (visual only) while the data paths never miss a burst.
let latestFrame = null, drawScheduled = false, captureSeq = 0, lastPeakDbfs = null;
function scheduleDraw() {
  if (drawScheduled) return;
  drawScheduled = true;
  requestAnimationFrame(() => {
    drawScheduled = false;
    if (latestFrame) { render(latestFrame); latestFrame = null; }
  });
}

// Waiting for a signal on the board (the Send control) is measured and tallied per board: see Board in device/rack.js.
function showGate(text) { $('#gateInfo').textContent = text; }
const resetGate = () => { const b = rack.selected; if (b) { b.gateCal.key = null; b.gateTally = new GateTally(); } };

// One loop per board. Everything from "the capture is here" onwards (the views, the recorder, the decoder, the
// burst memory) belongs to the selected board.
// The board's clock is read again now and then between captures: often at first, so a quick exchange is soon among
// them, then every ten seconds, which is enough to follow a crystal.
async function keepClock(board) {
  const radio = board.radio; if (!radio.readClock) return;
  if (!board.clockReads && radio.clock) { board.clock.add(radio.clock); board.clockReads = 1; board.clockRead = performance.now(); return; }
  if (performance.now() - board.clockRead < (board.clockReads < 6 ? 1000 : 10000)) return;
  board.clockRead = performance.now();
  try { const point = await radio.readClock(); if (point) { board.clockReads++; if (!board.clock.add(point)) log(`[boards] ${boardTitle(board)}: its clock started again from zero (the board restarted); timing begins afresh`); } }
  catch { /* a missed reading costs nothing: the next one is ten seconds away */ }
}
async function loop(board) {
  const radio = board.radio, gateCal = board.gateCal;
  while (board.running) {
    // Paused: the connection stays up and the link stays quiet, so the console has it to itself.
    if (board.paused) { await new Promise(r => setTimeout(r, 100)); continue; }
    try {
      const mine = board === rack.selected;
      if (!mine && !board.settings) { await new Promise(r => setTimeout(r, 50)); continue; }   // between being selected and being told what to run with
      const s = mine ? settings() : { ...board.settings }, sweep = board.sweep, want = mine && radio.hasGate && !sweep && !board.probe && !/^pin-/.test($('#gate').value) ? gateFor($('#gate').value, s, gateCal) : {};
      if (sweep) { s.frequency = sweep.centres[sweep.i]; s.rate = sweep.rate; }      // a survey is running: this board is on one of its steps
      const probe = board.probe; if (probe) { Object.assign(s, probe.over); delete s.gate; }   // a measurement wants these captures (see takeCaptures)
      if (want.gate) s.gate = want.gate; else if (want.probe) s.gate = want.probe;
      // XW_WHEN: this capture at a chosen moment. One reason at a time: aimed at the followed device, together with the other boards, or on a pin's edge.
      let sentAt = null, slotK = null;
      if (radio.hasWhen && !sweep && !probe && !s.gate) {
        const due = mine && aim.on ? aimNext(board, s) : null, dueToo = !mine && aim.on && aim.all ? aimNextOther(board, s) : null;
        if (due != null) { sentAt = s.at = due; aim.recent.push({ at: due, window: 16380 / s.rate * 1e6 + 3000 }); if (aim.recent.length > 8) aim.recent.shift(); }
        else if (dueToo != null) { sentAt = s.at = dueToo.at; const a = board.aimed ||= { tried: 0, caught: 0, recent: [] }; a.tried++; a.recent.push({ hostMs: dueToo.hostMs, windowMs: 16380 / s.rate * 1000 }); if (a.recent.length > 8) a.recent.shift(); }
        else if (together.on && board.clock.ready) { const after = together.mode === 'row' ? rowOffsetMs(board, s) : 0, slot = together.next(board.id, hostNow()), us = boardTimeFor(board, slot.hostMs + after); if (us != null) { sentAt = s.at = Math.round(us - together.startLagUs(board.id)); slotK = slot.slot; } }
        else if (mine && /^pin-/.test($('#gate').value)) s.trigger = { pin: Number($('#trigPin').value), edge: $('#gate').value === 'pin-fall' ? 'fall' : 'rise', timeoutMs: 2000 };
      }
      // a board on stock firmware, on the wire: it raises its pin just before this capture and the pulsing board times the edge
      const marked = !radio.hasWhen && wire.ref && wire.stock && radio.hasGpio && board.kind === 'board' && !sweep && !probe && !s.gate ? await armMark(board) : null;
      if (marked) s.mark = { pin: marked.pin };
      let cap; try { cap = await radio.capture(s); } finally { if (marked) await endMark(board, marked); }
      if (!board.running) break;                // Disconnect landed while the capture was in flight
      cap.board = board.id; board.link.note(cap, Date.now() / 1000);
      if (cap.when) {                           // a wait that ended without a capture: said for the selected board, then asked again
        if (mine && cap.when.cmd === 'trig' && performance.now() - board.gateShown > 900) { board.gateShown = performance.now(); showGate(cap.when.result === 'nopin' ? `Pin ${s.trigger.pin} could not be used on this board.` : `Waiting for pin ${s.trigger.pin} to ${s.trigger.edge === 'fall' ? 'fall' : 'rise'}: nothing in the last 2 s.`); }
        continue;
      }
      if (cap.iq) {
        if (sentAt != null && cap.boardUs != null) { const lag = together.learn(board.id, sentAt, cap.boardUs, cap.captureUs); board.timed = { n: (board.timed?.n || 0) + 1, late: (board.timed?.late || 0) + (lag == null ? 1 : 0) }; }
        if (cap.edgeUs != null && mine) showGate(`Captured ${((cap.boardUs - cap.captureUs - cap.edgeUs) / 1000).toFixed(2)} ms after pin ${s.trigger.pin}'s edge.`);
        // when it was taken, on this computer's clock: from the board's own clock where the firmware gives it, else from when it got here
        const when = captureTime(board.clock, { boardUs: cap.boardUs, samples: cap.iq.length / 2, rate: cap.rate }, hostNow());
        cap.tc = when.startMs / 1000; cap.tcUnc = when.uncMs; board.timedBy = when.by;
        // marked on the wire: the pulsing board timed the pin's edge, and the capture began just after it (device/when.js)
        if (marked) { const edgeUs = await marked.edge, ref = rack.get(wire.ref), m = board.marks ||= { timed: 0, missed: 0 };
          if (typeof edgeUs === 'number' && ref?.clock.ready) { const t = markTime(ref.clock.toHostMs(edgeUs)); cap.tc = t.startMs / 1000; cap.tcUnc = t.uncMs; board.timedBy = 'mark'; m.timed++; } else m.missed++; }
        // a board of a replayed recording of several: the time the capture had then, moved to now
        if (cap.replayTc != null) { cap.tc = cap.replayTc; cap.tcUnc = cap.replayUnc; board.timedBy = 'recording'; }
        // tied to another board by a wire: this capture's time is that board's clock's, to a few microseconds
        const viaWire = wireTime(board, cap); if (viaWire) { cap.tc = viaWire.startMs / 1000; cap.tcUnc = viaWire.uncMs; board.timedBy = 'wire'; }
        // this capture's gain in dB against the board's reference index, where its gain has been calibrated: from what the
        // board reported for the capture, else from the manual index that was asked for
        if (board.gainCal) { const g = gainOf(board.gainCal, cap.gainUsed ?? (cap.gain?.mode === 'MANUAL' && Number.isFinite(cap.gain.index) ? { min: cap.gain.index, max: cap.gain.index } : null)); if (g != null) { cap.gainDb = g; cap.gainRef = board.gainCal.refIndex; } }
        cap.timedBy = board.timedBy;
        if (slotK != null && together.mode === 'row' && cap.boardUs != null) rowLog.note(slotK, board.id, { startMs: cap.tc * 1000, durMs: cap.iq.length / 2 / cap.rate * 1000, uncMs: cap.tcUnc, env: envelope(cap.iq) });      // one window of a row (device/when.js)
        if (boardsRec.recording && !probe && !boardsRec.push({ id: board.id, device: board.device, label: board.label, family: radio.family ?? null }, cap)) stopBoardsRec();      // false: the limit was reached
        board.last = { bins: cap.spectrum, center: cap.frequency, rate: cap.rate, t: cap.tc };
      }
      if (sweep && cap.iq && board.sweep === sweep) surveyNote(board, sweep, cap);
      if (probe && cap.iq && board.probe === probe) {
        if (probe.skip) probe.skip = false;                // the first one may have begun before the new frequency or gain took hold
        else probe.got.push({ bins: cap.spectrum, frequency: cap.frequency, rate: cap.rate });
        if (probe.got.length >= probe.n) { board.probe = null; probe.resolve(probe.got); }
      }
      await keepClock(board);
      if (board !== rack.selected || !mine) {
        // not the board the views are on: count it, and let the decoder have it (its packets join the one list)
        if (cap.iq) { cap.t = Date.now() / 1000; board.note({ t: cap.t, frequency: cap.frequency, rate: cap.rate, peakDb: cap.peakDb }); packets.pushOther(cap); }
        continue;
      }
      // automatic gain: a few gates that nothing passes come first; each says how many flagged looks quiet captures hold here
      if (want.probe) { gateCal.bests.push(cap.gate.result === 'hit' ? want.probe.count : cap.gate.hits); showGate(`Measuring the chip's signal flag on this frequency: ${gateCal.bests.length} of ${FLAG_PROBES}…`); continue; }
      if (want.calibrate) { gateCal.ceilings.push(noiseCeiling(cap.iq)); showGate(`Measuring the noise at this gain: ${gateCal.ceilings.length} of ${GATE_CALIBRATION}…`); }
      if (cap.gate) {
        board.gateTally.add(cap.gate, cap.captureUs);
        if (performance.now() - board.gateShown > 500 || !cap.iq) {
          board.gateShown = performance.now(); const t = board.gateTally.summary(); board.gateTally = new GateTally();
          showGate(`${cap.iq ? '' : 'Nothing passed in the last wait. '}${t.attemptsPerHit != null ? `${t.attemptsPerHit} looks per capture sent` : `${t.attempts} looks, none sent`}${t.listening != null ? `, listening ${Math.round(t.listening * 100)} % of the wait` : ''}`
            + (s.gate.test === 'MAG' ? `. Level ${s.gate.level} of 511; largest sample seen ${cap.gate.peak}.` : `. Test: the chip's signal flag, ${s.gate.count} or more flagged looks (its quietest captures here held ${Math.min(...gateCal.bests)}).`));
        }
        if (!cap.iq) continue;                  // the wait ran out with nothing to show: ask again
      }
      cap.seq = captureSeq++;
      cap.t = Date.now() / 1000;
      board.note(cap);
      lastPeakDbfs = cap.peakDb;
      stats.update(cap);            // data cadence + duty cycle, every burst
      $('#gainUsed').textContent = (cap.gainUsed ? (cap.gainUsed.min === cap.gainUsed.max ? String(cap.gainUsed.min) : `${cap.gainUsed.min}–${cap.gainUsed.max}`) : cap.gainDb != null ? `${cap.gain.index} asked` : '—') + (cap.gainDb != null ? ` · ${cap.gainDb >= 0 ? '+' : ''}${cap.gainDb.toFixed(1)} dB` : '');
      recording.push(cap);          // copies into int8/int16
      // The decoder takes over cap.iq's buffer (zero-copy transfer), so the
      // deferred draw gets its own small copy of the samples it needs.
      latestFrame = { bins: cap.spectrum, center: cap.frequency, rate: cap.rate, iq: cap.iq.slice(), seq: cap.seq };
      {
        // Remember it for a while: if the decoder finds a packet in it, the burst can be shown or saved.
        const { iq: _iq, spectrum: _bins, ...meta } = cap;
        bursts.add({ seq: cap.seq, t: cap.t, bins: Float32Array.from(cap.spectrum), center: cap.frequency, rate: cap.rate, iq: latestFrame.iq, meta });
        noteCadence(cap.t);
      }
      scheduleDraw();
      packets.push(cap);            // transfers cap.iq — must be last
    } catch (e) {
      if (e.code === 'INTERRUPTED') continue;    // the Interrupt / Reset buttons report for themselves
      board.link.fail(e.message, Date.now() / 1000);
      log('⚠ ' + (rack.size > 1 ? `[${board.id}] ` : '') + e.message);
      if (radio.failed) { log(`⚠ [boards] ${boardTitle(board)}: the link is gone`); await stop(false, board); if (!rack.selected) setStatus('Disconnected: ' + e.message, false); break; }
      await new Promise(r => setTimeout(r, 300));
    }
    // Yield to the event loop without gating on the display. radio.capture()
    // already awaits real serial I/O (or the simulator's timer), so this loop
    // paces itself and never busy-spins.
    await Promise.resolve();
  }
}

async function start(useSim, player = null) {
  stopFollow(true); census.clear(); releaseBurst(); bursts.clear(); cadence = null; lastCapT = null; wfRows.length = 0; pendingTicks.length = 0;
  while (rack.size) await stop(true, rack.boards[0], { handOver: false });      // a new source replaces every board; "+ Board" is the way to add one
  const radio = player || (useSim ? new SimSdr() : new EspSdr());
  const board = rack.add(radio, player ? 'replay' : useSim ? 'sim' : 'board'); rack.select(board);
  radio.onLog = log;
  try {
    log(useSim ? 'Starting simulator…' : 'Requesting serial port…');
    const info = board.info = await radio.connect();
    useGainCal(board);
    log(`Connected: ${info.device}${info.simulated ? '' : ' · ' + info.identity}`);
    if (info.build) log(`[firmware] build ${(info.build.revision || 'unknown').slice(0, 7)} · ${info.build.build_timestamp || info.build.build_date || 'undated'}${info.build.profile ? ' · ' + info.build.profile : ''}`);
    if (!useSim && info.protocol != null && info.protocol !== PROTOCOL_BASELINE) log(`⚠ [firmware] this board speaks protocol ${info.protocol}; the page is tested against ${PROTOCOL_BASELINE}. Captures may misbehave: see the Board tab and PROTOCOL.md.`);
    applyLimits(info);
    setStatus(info.label ? `${info.device} “${info.label}”` : info.device, true);
    board.running = true; loop(board); drawRack();
  } catch (e) {
    log('✖ ' + e.message); rack.remove(board); setStatus(e.message, false); drawRack();
  }
}

// ---- several boards (device/rack.js) ----
// "+ Board" connects one more and keeps the others. Every board runs its own capture loop; the views, the
// controls, the decoder, the recorder, the console and the self-test belong to the selected one. A board that is
// not selected continues with the settings it had when it was left, and the list shows that it is alive.
const simNote = b => (b.kind === 'sim' && !/simulated/i.test(b.device ?? '') ? ' (simulated)' : '');
const boardTitle = b => b.title + simNote(b);
function applySettings(s) {
  if (!s) return;
  const pick = (id, v) => { const el = $(id); if ([...el.options].some(o => o.value === String(v))) el.value = String(v); };
  $('#freq').value = s.frequency; pick('#rate', s.rate); pick('#bw', s.bandwidth); pick('#bits', s.bits); pick('#fft', s.fft); pick('#win', s.window);
  $('#iqcorrect').checked = !!s.iqCorrect; $('#agc').checked = s.gainMode === 'HARDWARE'; $('#gain').value = s.gain; $('#gainval').textContent = $('#gain').value; $('#gain').disabled = $('#agc').checked;
}
/** Make a board the one the page acts on. What was on screen belonged to the board being left, so the views start again. */
function selectBoard(board) {
  if (!board || board === rack.selected) return;
  const from = rack.selected, keep = from ? settings() : null;
  if (from && recording.recorder.recording) { $('#recStop').click(); log(`[record] stopped: the recording was of board ${from.id}`); }   // one recording, one board
  stopFollow(true); releaseBurst(); bursts.clear(); cadence = null; lastCapT = null; wfRows.length = 0; pendingTicks.length = 0;
  const had = rack.select(board, keep);
  applyLimits(board.info); applySettings(had);            // the menus are this chip's; the values are what this board was running with
  spectrum.reset(); occupancy.reset(); packets.refreshHint();
  $('#capPause').textContent = board.paused ? 'Resume captures' : 'Pause captures'; $('#capPause').setAttribute('aria-pressed', String(board.paused));
  setStatus(board.info.label ? `${board.info.device} “${board.info.label}”` : board.info.device, true);
  if (from) log(`[boards] now on ${boardTitle(board)}; ${boardTitle(from)} continues at ${keep.frequency} MHz`);
  drawRack();
}
async function addBoard(useSim, player = null) {
  if (!rack.size || (session.replay && !player)) return start(useSim, player);
  if (rack.full) { log(`[boards] the page holds at most ${MAX_BOARDS} boards`); return; }
  const radio = player || (useSim ? new SimSdr() : new EspSdr()); radio.onLog = log;
  const board = rack.add(radio, player ? 'replay' : useSim ? 'sim' : 'board');
  board.settings = settings();                              // until it is selected it captures as the page is set now
  try {
    log(useSim ? '[boards] adding a simulated board…' : '[boards] requesting a serial port for one more board…');
    const info = board.info = await radio.connect();
    useGainCal(board);
    board.connected = true;
    log(`[boards] ${boardTitle(board)} connected${info.simulated ? '' : ' · ' + info.identity}`);
    if (!useSim && info.protocol != null && info.protocol !== PROTOCOL_BASELINE) log(`⚠ [firmware] board ${board.id} speaks protocol ${info.protocol}; the page is tested against ${PROTOCOL_BASELINE}.`);
    board.running = true; loop(board);
    selectBoard(board);                                     // the board just added is the one to set up
  } catch (e) {
    rack.remove(board); drawRack();
    log(`✖ [boards] ${e.message}${/not .*ESP-SDR|identif|INFO/i.test(e.message) ? ' Only boards running the SDR receiver can be added here; the signal source, test tone and sniffer are driven from the Firmware page for now.' : ''}`);
  }
}
const mhz = f => (f == null ? '—' : `${Math.round(f * 10) / 10} MHz`);
// How a board's captures are placed in time, for its tooltip in the rack.
function clockNote(b) {
  const c = b.clock.summary();
  if (b.timedBy === 'mark') return `Timing: this board raises a pin before each capture and the pulsing board times it (${b.marks?.timed ?? 0} captures timed, ${b.marks?.missed ?? 0} not). Taken as ±0.5 ms: the delay from the pin to the first sample is an estimate.`;
  if (b.timedBy === 'recording') return 'Timing: as recorded. Each capture has the time it had in the recording against the other boards, moved to now.';
  if (b.timedBy === 'wire') { const w = b.wireLink?.summary(); return `Timing: the pulsing board's clock, carried over a wire${w ? ` (${w.pulses} pulses, fits to ${w.residualUs ?? '?'} µs)` : ''}.`; }
  if (b.timedBy === 'board' && c) return `Timing: the board's own clock, read ${c.points} time${c.points === 1 ? '' : 's'}, known to about ±${(c.bestRoundTripMs / 2).toFixed(1)} ms${c.ratePpm == null ? '' : `; its crystal runs ${Math.abs(c.ratePpm).toFixed(0)} ppm ${c.ratePpm < 0 ? 'fast' : 'slow'} against this computer`}.`;
  return b.timedBy ? `Timing: when each capture reached the page (±${ARRIVAL_UNCERTAINTY_MS} ms)${b.kind === 'board' ? '; this firmware does not report board time' : ''}.` : '';
}
function drawRack() {
  showBoardsRec(); if (boardsRec.recording && !rack.boards.some(b => b.connected)) stopBoardsRec();      // the last board went: the recording ends
  const many = rack.size > 1, canAdd = rack.size >= 1 && !session.replay;
  $('#rack').hidden = !many; $('#rackAdd').hidden = $('#rackAddSim').hidden = !canAdd; $('#rackAdd').disabled = $('#rackAddSim').disabled = rack.full;
  $('#rackAdd').hidden ||= !('serial' in navigator);
  $('#disconnect').textContent = many && rack.selected ? `Disconnect ${rack.selected.id}` : 'Disconnect';
  if (!many) { $('#rackList').replaceChildren(); return; }
  const have = [...$('#rackList').children];
  if (have.length !== rack.size || have.some((el, i) => el.dataset.board !== rack.boards[i].id)) {
    $('#rackList').replaceChildren(...rack.boards.map(b => {
      const item = document.createElement('span'); item.className = 'rackitem'; item.dataset.board = b.id;
      const sel = document.createElement('button'); sel.type = 'button'; sel.className = 'racksel'; sel.addEventListener('click', () => selectBoard(rack.get(b.id)));
      const off = document.createElement('button'); off.type = 'button'; off.className = 'rackx'; off.textContent = '×'; off.addEventListener('click', () => { const x = rack.get(b.id); if (x) stop(false, x); });
      for (const cls of ['rackid', 'rackname', 'rackstate']) { const part = document.createElement('span'); part.className = cls; sel.append(part); }
      item.append(sel, off); return item;
    }));
  }
  for (const [i, b] of rack.boards.entries()) {
    const item = $('#rackList').children[i], [id, name, state] = item.firstChild.children, mine = b === rack.selected, s = b.stats;
    const at = mine ? Number($('#freq').value) : b.settings?.frequency ?? s.frequency;
    id.textContent = b.id; name.textContent = `${b.device ?? 'connecting…'}${b.label ? ` “${b.label}”` : ''}${simNote(b)}`;
    state.textContent = !b.connected ? 'connecting…' : b.paused ? `${mhz(at)} · paused` : `${b.sweep ? 'surveying' : mhz(at)} · ${s.perSecond == null ? '—' : s.perSecond.toFixed(1)} captures/s${s.peakDb == null ? '' : ` · peak ${Math.round(s.peakDb)} dBFS`}`;
    item.firstChild.setAttribute('aria-pressed', String(mine));
    item.firstChild.title = (mine ? 'The views and controls are on this board.' : 'Put the views and controls on this board. It keeps capturing meanwhile, with the settings it was left with.') + ' ' + clockNote(b);
    item.lastChild.title = `Disconnect board ${b.id}`; item.lastChild.setAttribute('aria-label', item.lastChild.title);
  }
}
setInterval(() => { if (rack.size > 1 && !document.hidden) drawRack(); }, 500);
// ---- choosing when captures are taken (device/when.js; XW_WHEN of the receiver build) ----
// together: every board that can captures at the same moments. aim: the selected board's captures are placed where the
// followed device is next due. wire: boards whose clocks are tied to one board's by pulses on a wire.
const together = new Together(); together.on = false; together.mode = 'same';
// In a row: the boards capture one after another, each where the one before ends (device/when.js). rowLog keeps the last rows for the Boards view.
const rowLog = new RowLog();
/** How long after the common moment this board's window begins, ms; the common moments are moved apart when a row needs longer. */
function rowOffsetMs(board, s) {
  const inRow = rack.boards.filter(b => b.connected && !b.paused && b.kind === 'board' && b.radio.hasWhen && b.clock.ready && !b.sweep && !b.probe);
  const plan = rowPlan(inRow.map(b => ({ id: b.id, rate: (b === board ? s : b === rack.selected ? settings() : b.settings)?.rate ?? 16e6 })));
  if (plan.everyMs !== together.everyMs) { together.everyMs = plan.everyMs; together.origin = null; together.taken.clear(); }
  return plan.offsets[board.id] ?? 0;
}
const aim = { on: false, model: null, board: null, recent: [] };
const wire = { ref: null, refPin: 4, pin: 4, timer: null, busy: false, last: null };
/** A moment on the computer's clock as this board's time, by the best tie there is: the wire, the packets shared with the first board, or its own clock readings. */
function boardTimeFor(board, hostMs) {
  const ref = wire.ref && rack.get(wire.ref);
  if (ref && ref !== board && board.wireLink?.ready && ref.clock.ready) return board.wireLink.fromRef(ref.clock.toBoardUs(hostMs));
  const off = packets.pairs().offsets.get(board.id);                    // this board's clock reads later than the first board's by this much
  return board.clock.toBoardUs(hostMs + (off ? off.ms : 0));
}
function wireTime(board, cap) {
  const ref = wire.ref && rack.get(wire.ref); if (!ref || ref === board || !board.wireLink?.ready || !ref.clock.ready || cap.boardUs == null) return null;
  const endMs = ref.clock.toHostMs(board.wireLink.toRef(cap.boardUs)), durMs = cap.iq.length / 2 / cap.rate * 1000, s = board.wireLink.summary();
  return { startMs: endMs - durMs, uncMs: Math.max(0.005, (s.residualUs ?? 20) / 1000 * 3) };        // between wired boards; against the wall clock it is still the reference board's
}
/** Where the followed device is next due, as a board time for the selected board's next capture; null when there is nothing to aim at. */
function aimNext(board, s) {
  if (!aim.model || !follower.active || aim.board !== board.id) return null;
  const nowUs = board.clock.toBoardUs(hostNow()); if (nowUs == null) return null;
  const n = aim.model.next(nowUs, 16380 / s.rate * 1e6, 8000 + together.startLagUs(board.id)); if (!n) return null;
  aim.model.tried++; return Math.round(n.atUs - together.startLagUs(board.id));
}
/**
 * The same for another board: the moment the selected board aims at, carried to this board's clock, plus the delay
 * the user set. { at (this board's time to ask for), hostMs (the moment on the page's clock) } or null.
 * The moment goes from the aiming board's clock to the page's and from there to this board's; where shared packets
 * have lined the clocks up, both boards' offsets against the first board are taken into account.
 */
function aimNextOther(board, s) {
  const ref = rack.get(aim.board); if (!aim.model || !follower.active || !ref || ref === board || !ref.clock.ready || !board.clock.ready) return null;
  const nowUs = ref.clock.toBoardUs(hostNow()); if (nowUs == null) return null;
  const later = Number($('#aimLater').value) || 0, n = aim.model.next(nowUs, 16380 / s.rate * 1e6, 8000 + together.startLagUs(board.id) + Math.max(0, -later) * 1000); if (!n) return null;
  const offs = packets.pairs().offsets, refOff = offs.get(ref.id), hostMs = ref.clock.toHostMs(n.atUs) - (refOff ? refOff.ms : 0) + later, us = boardTimeFor(board, hostMs); if (us == null) return null;
  return { at: Math.round(us - together.startLagUs(board.id)), hostMs };
}
/** A packet of the followed device was heard by this board at this time: was it inside one of that board's aimed captures? */
function aimCaught(boardId, tcS) {
  const a = rack.get(boardId)?.aimed; if (!a || !Number.isFinite(tcS)) return;
  const ms = tcS * 1000, k = a.recent.findIndex(w => ms >= w.hostMs - 3 && ms <= w.hostMs + w.windowMs + 3); if (k >= 0) { a.caught++; a.recent.splice(k, 1); }
}
// ---- a stock board marking its captures on the wire ----
/** Before a marked capture: the stock board's pin goes low, and the pulsing board is told to time the next rise. null when it cannot be done now. */
async function armMark(board) {
  const ref = rack.get(wire.ref); if (!ref || ref === board || !ref.connected || ref.paused || !ref.radio.hasWhen || !ref.clock.ready || wire.busy || wire.pulseDue) return null;
  wire.busy = true;
  try {
    await board.radio.setGpio(wire.pin, '0');
    let armed = false; const edge = ref.radio.edgeTime(wire.refPin, 'rise', 700, () => { armed = true; }).catch(() => null);
    for (let i = 0; i < 80 && !armed; i++) await new Promise(r => setTimeout(r, 5));          // armed once the pulsing board's capture in flight is done
    if (!armed) { edge.then(() => {}); await board.radio.setGpio(wire.pin, 'Z').catch(() => {}); wire.busy = false; return null; }
    return { pin: wire.pin, edge };
  } catch (e) { wire.busy = false; if (!board.markRefused) { board.markRefused = true; log(`⚠ [wire] ${boardTitle(board)} cannot mark its captures on pin ${wire.pin}: ${e.message}`); } return null; }
}
/** After it: the pin is freed again, so the pulsing board's own pulses have the line to themselves. */
async function endMark(board, marked) { try { await board.radio.setGpio(marked.pin, 'Z'); } catch { /* the next mark sets it again */ } wire.busy = false; }
// the followed device's interval, looked at again every few seconds while aiming is on
setInterval(() => {
  const can = !!rack.selected?.radio.hasWhen && follower.active;
  $('#aimOn').disabled = !can; if (!can && aim.on) { aim.on = false; $('#aimOn').checked = false; }
  const others = rack.boards.filter(b => b !== rack.selected && b.connected && b.radio.hasWhen); $('#aimAll').disabled = !aim.on || !others.length; aim.all = aim.on && $('#aimAll').checked && others.length > 0;
  if (!aim.on) { if (!$('#aimState').hidden) $('#aimState').textContent = can ? '' : 'Needs a followed device and the ya-esp32-sdr receiver build on the selected board.'; return; }
  const sel = rack.selected, main = buildDeviceReport({ points: track.points.filter(p => p.packet?.board === sel.id), decoder: $('#decDecoder').value }).timing;
  if (main.intervalMs == null) { aim.model = null; $('#aimState').textContent = 'Aiming needs the device\'s sending interval, which is not known yet. It is worked out from the packets caught so far; leave the board on one channel.'; return; }
  if (!aim.model || aim.board !== sel.id || Math.abs(aim.model.intervalUs / 1000 - main.intervalMs) > 0.05) { const old = aim.model; aim.model = new Aim(main.intervalMs); aim.board = sel.id; if (old && old.last != null && aim.board === sel.id) { aim.model.last = old.last; aim.model.tried = old.tried; aim.model.caught = old.caught; } }
  $('#aimState').textContent = `Aiming at every ${main.intervalMs} ms (jitter ${main.jitterMs} ms). ${aim.model.tried} captures aimed, ${aim.model.caught} caught the device${aim.model.tried > 20 ? ` (${Math.round(100 * aim.model.caught / aim.model.tried)} %)` : ''}.`
    + (aim.all ? ' Other boards: ' + (others.filter(b => b.aimed).map(b => `${b.id} ${b.aimed.tried} aimed, ${b.aimed.caught} caught`).join('; ') || 'none aimed yet (their clocks must be read first)') + '.' : '');
}, 2000);
$('#gate').addEventListener('change', () => { $('#trigPinRow').hidden = !/^pin-/.test($('#gate').value); });
$('#wireStock').addEventListener('change', () => { wire.stock = $('#wireStock').checked; if (wire.stock) used.marks = true; for (const b of rack.boards) { delete b.marks; delete b.markRefused; } if (wire.ref) log(`[wire] boards on stock firmware ${wire.stock ? `raise pin ${wire.pin} before each capture; ${wire.ref} times it` : 'are timed by arrival again'}`); });
$('#aimAll').addEventListener('change', () => { for (const b of rack.boards) delete b.aimed; if ($('#aimAll').checked) used.aimAll = true; log(`[aim] the other boards ${$('#aimAll').checked ? `capture at the same moments, ${Number($('#aimLater').value) || 0} ms later` : 'capture by themselves again'}`); });
$('#aimOn').addEventListener('change', () => { aim.on = $('#aimOn').checked; aim.model = null; log(`[aim] ${aim.on ? 'captures are placed where the followed device is next due' : 'off'}`); });
$('#rackRow').addEventListener('change', () => {
  const on = $('#rackRow').checked; if (on) $('#rackTogether').checked = false;
  together.on = on; together.mode = on ? 'row' : 'same'; together.origin = null; together.taken.clear(); if (!on) together.everyMs = 80; rowLog.clear();
  const able = rack.boards.filter(b => b.connected && b.radio.hasWhen).length;
  log(`[boards] in a row: ${on ? `on. ${able} board${able === 1 ? '' : 's'} with the ya-esp32-sdr receiver build capture one after another${able < 2 ? ' (a row needs two or more)' : ''}; the Boards view's "In a row" shows the windows` : 'off'}`);
  if (on) { setBoardsMode('time'); used.rows = true; }
});
$('#rackTogether').addEventListener('change', () => { if ($('#rackTogether').checked) { $('#rackRow').checked = false; together.mode = 'same'; together.everyMs = 80; together.taken.clear(); rowLog.clear(); } together.on = $('#rackTogether').checked; together.origin = null; log(`[boards] capture together: ${together.on ? `on, every ${together.everyMs} ms, for boards with the ya-esp32-sdr receiver build` : 'off'}`); });
// pulses on a wire: every listening board is told to wait for an edge, then the reference board sends one pulse
async function wirePulse() {
  const ref = rack.get(wire.ref); if (!ref) return null;
  // a stock board may be in the middle of a marked capture: the pulse waits its turn, and no new mark starts meanwhile
  if (wire.busy) { wire.pulseDue = true; for (let i = 0; i < 60 && wire.busy; i++) await new Promise(r => setTimeout(r, 10)); wire.pulseDue = false; if (wire.busy) return null; }
  const others = rack.boards.filter(b => b !== ref && b.connected && !b.paused && b.radio.hasWhen); if (!ref.radio.hasWhen || !others.length) return null;
  wire.busy = true;
  try {
    let armed = 0; const waits = others.map(b => b.radio.edgeTime(wire.pin, 'rise', 800, () => armed++).catch(e => ({ error: e.message })));
    for (let i = 0; i < 100 && armed < others.length; i++) await new Promise(r => setTimeout(r, 5));       // each is armed once its capture in flight is done
    await new Promise(r => setTimeout(r, 4));
    const sent = await ref.radio.pulse(wire.refPin, 200), got = await Promise.all(waits);
    const seen = others.map((b, i) => { const v = got[i]; if (typeof v === 'number') { (b.wireLink ||= new WireLink()).add(sent, v); return `${b.id} ✓`; } return `${b.id} ${v?.error ? 'refused: ' + v.error : 'saw nothing'}`; });
    wire.last = { at: Date.now(), text: `pulse from ${ref.id}: ${seen.join(', ')}` }; return wire.last;
  } catch (e) { wire.last = { at: Date.now(), text: 'pulse failed: ' + e.message }; return wire.last; }
  finally { wire.busy = false; }
}
function setWire(on) {
  clearInterval(wire.timer); wire.timer = null;
  packets.clearPairs();                       // the comparisons so far were timed another way
  if (!on) { wire.ref = null; for (const b of rack.boards) delete b.wireLink; log('[wire] off: boards are timed by their own clocks again'); return; }
  wire.ref = $('#wireRef').value; wire.refPin = Number($('#wireRefPin').value); wire.pin = Number($('#wirePin').value); wire.stock = $('#wireStock').checked;
  log(`[wire] pulses from ${wire.ref} pin ${wire.refPin} to pin ${wire.pin} of the other boards, one every 2 s`);
  wirePulse().then(r => { if (r) log('[wire] ' + r.text); }); wire.timer = setInterval(() => wirePulse(), 2000);
}
$('#wireOn').addEventListener('change', () => setWire($('#wireOn').checked));

// ---- the session report: everything the page is doing, in one file with no device address (ui/sessionreport.js) ----
setInterval(() => { const now = Date.now() / 1000; for (const b of rack.boards) if (b.connected) b.history.note(now, b.paused ? 0 : b.stats.perSecond); }, 1000);
const used = { measurements: new Set(), deviceReports: 0 };          // things done this session that leave no other trace, for the report's list
async function sessionReport(extra = {}) {
  const now = Date.now() / 1000, sel = rack.selected;
  const boards = await Promise.all(rack.boards.map(async b => {
    const r = b.radio, s = (b === sel ? settings() : b.settings) ?? {};
    // the board's own account of itself, where the firmware has one; not asked of a board that is paused (its link is being left alone)
    let health = null; if (r.hasHealth && !b.paused && b.connected) health = await Promise.race([r.boardHealth().catch(() => null), new Promise(res => setTimeout(() => res(null), 1500))]);
    return { id: b.id, selected: b === sel, kind: b.kind, device: b.device, label: b.label, family: r.family ?? null, port: b.kind === 'board' ? r.link ?? null : null,      // port: the chip's own USB, or a USB-to-serial chip and its rate ("link" below is the link's measured timing)
      firmware: b.kind === 'board' ? `protocol ${r.protocol ?? '?'}${r.build?.revision ? `, ${String(r.build.revision).slice(0, 12)}` : ''}${r.build?.profile ? ` (${r.build.profile})` : ''}` : null,
      build: r.build ?? null, caps: r.caps ?? null, info: b.info ? { identity: b.info.identity, rates: b.info.rates, bandwidth: b.info.bandwidth, captureDetails: b.info.capture_details } : null,
      gainRange: [r.gainMin ?? null, r.gainMax ?? null, r.gainStep ?? null],
      settings: { frequency: s.frequency, rate: s.rate, bits: s.bits, fft: s.fft, gainMode: s.gainMode, gain: s.gain, bandwidth: s.bandwidth, window: s.window, iqCorrect: s.iqCorrect },
      paused: b.paused, surveying: !!b.sweep, capturesPerSecond: b.stats.perSecond == null ? null : +b.stats.perSecond.toFixed(1), peakDb: b.stats.peakDb == null ? null : +b.stats.peakDb.toFixed(1),
      rateHistory: { ...b.history.summary(), everySeconds: b.history.everyS, samples: b.history.rows.map(x => x.v) }, link: b.link.summary(now), timing: b.timedBy, clock: b.clock.summary(), health, when: !!r.hasWhen, wire: b.wireLink?.summary() ?? null, timedCaptures: b.timed ?? null, marks: b.marks ?? null, aimed: b.aimed ? { tried: b.aimed.tried, caught: b.aimed.caught } : null, gainTable: b.gainCal ? { from: b.gainCal.from, to: b.gainCal.to, refIndex: b.gainCal.refIndex, rangeDb: b.gainCal.rangeDb, made: b.gainCal.made ?? null } : null };
  }));
  const st = survey.stitch;
  return buildSessionReport({
    build: document.querySelector('[data-build]')?.textContent ?? null, url: location.origin + location.pathname, windows: panes.layout,
    browser: { userAgent: navigator.userAgent, webSerial: 'serial' in navigator, cores: navigator.hardwareConcurrency ?? null, memoryGb: navigator.deviceMemory ?? null, pixelRatio: window.devicePixelRatio, hidden: document.hidden },
    boards, transmitters: transmitters.map(t => ({ id: t.id, kind: t.kind, chip: t.chip, title: t.title, sending: !!t.sending })),
    decoder: { name: $('#decDecoder').selectedOptions[0].textContent, value: $('#decDecoder').value, auto: $('#decAuto').checked, optimizeRate: $('#decOptRate').checked, counters: $('#decCounters').textContent, filterInUse: !!$('#pktFilter').value.trim() },
    coverage: packets.coverage(), comparison: rack.size > 1 || packets.multi() ? comparison() : null,
    survey: st && st.captures ? { lo: st.lo, hi: st.hi, captures: st.captures, boards: [...st.by.keys()].sort(), covered: +st.covered().toFixed(3), floorDb: st.floor(), running: survey.running, quietest: quietestText(st.channelTable()), standsOut: emitters(st), channels: st.channelTable() } : null,
    measurement: bench.last ? { ...bench.last, reference: bench.reference ? { made: bench.reference.made } : null } : null,
    census: (() => { const c = census.summary(); return { addresses: c.addresses, devices: c.devices, here: c.here, arrived: c.arrived, left: c.left }; })(),
    also: sessionAlso(),
    note: $('#dgNote').value.trim(), decoded: packets.kinds(), measurements: [...used.measurements], deviceReports: used.deviceReports, sourcePackets: Bench.catchTable(packets.where(() => true)).reduce((n, r) => n + r.seen, 0), collection: extra.collection ?? null,
    timing: { together: together.on ? together.summary() : null, rows: together.mode === 'row' ? rowLog.summary() : null, wire: wire.ref ? { ref: wire.ref, refPin: wire.refPin, pin: wire.pin, last: wire.last?.text ?? null } : null, aim: aim.on && aim.model ? { intervalMs: aim.model.intervalUs / 1000, tried: aim.model.tried, caught: aim.model.caught } : null, start: $('#gate').value },
    log: logLines(),
  });
}
$('#srDownload').addEventListener('click', async () => {
  $('#srStatus').textContent = 'Gathering…';
  try { const r = await sessionReport(), name = `ya-esp32-sdr-session-${r.made.replace(/[:T]/g, '-').slice(0, 19)}.json`; download(new Blob([JSON.stringify(r, null, 1)], { type: 'application/json' }), name); $('#srStatus').textContent = `${name}: ${r.boards.length} board${r.boards.length === 1 ? '' : 's'}, ${r.log.length} log lines${r.logAddressesReplaced ? `, ${r.logAddressesReplaced} address${r.logAddressesReplaced === 1 ? '' : 'es'} in the log replaced by stand-ins` : ''}.`; }
  catch (e) { $('#srStatus').textContent = 'Could not make the report: ' + e.message; }
});
$('#srCopy').addEventListener('click', async () => {
  try { const text = summaryText(await sessionReport()); $('#srText').value = text; $('#srText').hidden = false; try { await navigator.clipboard.writeText(text); $('#srStatus').textContent = 'Summary copied; it is also in the box below.'; } catch { $('#srStatus').textContent = 'The summary is in the box below (this browser did not allow copying by itself).'; $('#srText').select(); } }
  catch (e) { $('#srStatus').textContent = 'Could not make the summary: ' + e.message; }
});

// ---- the device report: one page on the followed device's transmitter (ui/devreport.js) ----
let deviceReport = null;
function makeDeviceReport() {
  if (!follower.active || !track.size) { $('#drState').textContent = 'Follow a device first (open one of its packets and press Follow this device), and let some packets come in.'; return; }
  const sel = rack.selected, s = sel ? settings() : {}, r = sel?.radio;
  deviceReport = buildDeviceReport({ points: track.points, device: follower.summary(Date.now() / 1000), decoder: track.points.at(-1)?.packet?.decoder ?? $('#decDecoder').value, real: $('#drReal').checked, build: document.querySelector('[data-build]')?.textContent ?? null,
    receiver: sel ? { id: sel.id, device: sel.device, label: sel.label, gainMode: s.gainMode, gain: s.gain, rateHz: s.rate, tunedMHz: s.frequency, firmware: sel.kind === 'board' ? `protocol ${r.protocol ?? '?'}${r.build?.revision ? `, ${String(r.build.revision).slice(0, 12)}` : ''}` : sel.kind } : null });
  $('#drTable').replaceChildren(...reportRows(deviceReport).map(([k, v]) => { const tr = document.createElement('tr'), th = document.createElement('th'), td = document.createElement('td'); th.textContent = k; td.innerHTML = v; tr.append(th, td); return tr; }));   // the values are built by devreport.js, which escapes everything that came off the air
  $('#drNotes').replaceChildren(...deviceReport.notes.map(n => { const li = document.createElement('li'); li.textContent = n; return li; }));
  $('#drOut').hidden = false; $('#drOpen').disabled = $('#drSave').disabled = false; used.deviceReports++;
  $('#drState').textContent = `From ${deviceReport.observed.packets} packets. ${deviceReport.addresses === 'real' ? 'Real address: keep this report private.' : 'The device is named by a stand-in: safe to show.'}`;
}
$('#drMake').addEventListener('click', makeDeviceReport);
$('#drReal').addEventListener('change', () => { if (deviceReport) makeDeviceReport(); });
const drName = ext => `ya-esp32-sdr-device-${deviceReport.addresses === 'real' ? 'real-' : ''}${deviceReport.made.replace(/[:T]/g, '-').slice(0, 19)}.${ext}`;
$('#drSave').addEventListener('click', () => { if (deviceReport) download(new Blob([JSON.stringify(deviceReport, null, 1)], { type: 'application/json' }), drName('json')); });
$('#drOpen').addEventListener('click', () => { if (deviceReport) download(new Blob([reportHtml(deviceReport)], { type: 'text/html' }), drName('html')); });

// ---- the Diagnostics tab: every board as it runs, what the session has put to use, and a timed collection ----
const dgs = { drawn: 0, health: new Map(), healthAt: 0, collecting: null };
async function pollHealth() {
  dgs.healthAt = performance.now();
  for (const b of rack.boards) if (b.connected && !b.paused && b.radio.hasHealth) { const h = await Promise.race([b.radio.boardHealth().catch(() => null), new Promise(res => setTimeout(() => res(null), 1500))]); if (h) dgs.health.set(b.id, h); }
}
function drawDiag(force = false) {
  if ($('#dockDiag').hidden || (!force && performance.now() - dgs.drawn < 950)) return; dgs.drawn = performance.now();
  if (performance.now() - dgs.healthAt > 15000) pollHealth();
  const now = Date.now() / 1000, n1 = v => (v == null ? '—' : (+v).toFixed(1)), cell = (tr, text, title) => { const td = document.createElement('td'); td.textContent = text; if (title) td.title = title; tr.appendChild(td); return td; };
  $('#dgBoards').replaceChildren(...rack.boards.map(b => {
    const tr = document.createElement('tr'), r = b.radio, k = b.link.summary(now), h = b.history.summary(), ck = b.clock.summary(), hl = dgs.health.get(b.id), w = b.wireLink?.summary();
    cell(tr, b.id + (b === rack.selected ? ' *' : '')).style.color = boardColour(b.id);
    cell(tr, `${b.device ?? '—'}${b.label ? ` “${b.label}”` : ''}${b.kind === 'board' ? ` · protocol ${r.protocol ?? '?'}${r.build?.revision ? ` · ${String(r.build.revision).slice(0, 9)}` : ''}` : ` · ${b.kind}`}`);
    cell(tr, b.paused ? 'paused' : `${n1(b.stats.perSecond)} (${n1(h.min)} to ${n1(h.max)}${h.dips ? `, ${h.dips} dips` : ''})`);
    cell(tr, `${n1(k.waitMs)} · ${n1(k.readMs)} · ${n1(k.worstWaitMs)} ms`);
    const bad = cell(tr, `${k.retriedCaptures} · ${k.errors}`, k.lastError ? `Last error ${k.lastErrorSecondsAgo} s ago: ${k.lastError}` : ''); if (k.errors || k.retriedCaptures) bad.style.color = cssVar('--yellow');
    cell(tr, b.timedBy === 'wire' ? `over the wire${w ? `, fits to ${w.residualUs ?? '?'} µs` : ''}` : b.timedBy === 'board' && ck ? `board clock ±${(ck.bestRoundTripMs / 2).toFixed(1)} ms${ck.ratePpm != null ? `, crystal ${signed(-ck.ratePpm)} ppm` : `, ${ck.points} readings`}` : b.timedBy ? 'arrival time' : '—', clockNote(b));
    cell(tr, hl ? `${hl.temp_c ?? '?'} °C · ${hl.heap_free != null ? Math.round(hl.heap_free / 1024) + ' kB' : '?'} · ${Math.round((hl.uptime_ms ?? 0) / 1000)} s` : r.hasHealth ? '…' : 'not reported', hl ? `Last reset: ${hl.reset ?? '?'}. Lowest free memory: ${hl.heap_min ?? '?'}. Captures the board sent: ${hl.captures_sent ?? '?'}, failed to send: ${hl.send_failures ?? '?'}.` : '');
    cell(tr, b.kind !== 'board' ? '—' : [r.xwMeta && 'capture details', r.hasHealth && 'health', r.hasGate && 'wait for a signal', r.hasWhen && 'timed capture'].filter(Boolean).join(', ') || 'stock');
    return tr;
  }));
  if (!rack.size) { const tr = document.createElement('tr'), td = document.createElement('td'); td.colSpan = 8; td.textContent = 'No board connected.'; tr.append(td); $('#dgBoards').replaceChildren(tr); }
  // what has been put to use: the same list the report carries, from what can be told without asking the boards anything
  const list = sessionExercised();
  $('#dgUsed').replaceChildren(...list.map(e => { const s = document.createElement('span'); s.textContent = e.label; s.className = e.done ? 'done' : ''; s.title = e.done ? e.detail || 'Seen in this session' : 'Not seen in this session yet'; return s; }));
  const kinds = Object.entries(packets.kinds()).sort((a, b) => b[1] - a[1]);
  $('#dgDecoded').textContent = kinds.length ? kinds.map(([k, v]) => `${k} ×${v}`).join(' · ') : 'Nothing yet.';
  if (dgs.collecting) { const left = Math.max(0, Math.ceil(dgs.collecting.until - now)); $('#srStatus').textContent = `Collecting: ${left} s to go. Leave the test running.`; }
}
/** The put-to-use list from what the page knows now (the report's own list also has the boards' health replies). */
/** Things done this session that the boards' own entries do not show. */
const sessionAlso = () => ({ rows: rowLog.seen, boardsRecorded: used.boardsRecorded || 0 });
function sessionExercised() {
  const st = survey.stitch;
  return exercisedList({ boards: rack.boards.map(b => ({ id: b.id, kind: b.kind, device: b.device, timing: b.timedBy, when: !!b.radio.hasWhen, clock: b.clock.summary(), health: dgs.health.get(b.id) ?? null, wire: b.wireLink?.summary() ?? null, timedCaptures: b.timed ?? null, marks: b.marks ?? null, aimed: b.aimed ? { tried: b.aimed.tried, caught: b.aimed.caught } : null, gainTable: b.gainCal ? { from: b.gainCal.from, to: b.gainCal.to, refIndex: b.gainCal.refIndex, rangeDb: b.gainCal.rangeDb, made: b.gainCal.made ?? null } : null })),
    decoded: packets.kinds(), comparison: { pairs: packets.pairs().rows.map(r => ({ shared: r.n })) }, survey: st && st.captures ? { lo: st.lo, hi: st.hi, captures: st.captures } : null, measurements: [...used.measurements], deviceReports: used.deviceReports,
    sourcePackets: 0, timing: { aim: aim.model && aim.model.tried ? { tried: aim.model.tried, caught: aim.model.caught } : null }, also: sessionAlso() });
}
setInterval(() => { if (!document.hidden) drawDiag(); }, 1000);
$('#dgCollect').addEventListener('click', () => {
  if (dgs.collecting) { clearTimeout(dgs.collecting.timer); dgs.collecting = null; $('#dgCollect').textContent = 'Collect'; $('#dgCollect').setAttribute('aria-pressed', 'false'); $('#srStatus').textContent = 'Collection stopped; nothing was saved.'; return; }
  if (!rack.size) { $('#srStatus').textContent = 'Connect a board first.'; return; }
  const secs = Number($('#dgSeconds').value), t0 = Date.now() / 1000, before = packets.kinds(), shared0 = packets.coverage().shared;
  for (const b of rack.boards) b.link.startWindow(t0);
  log(`[diagnostics] collecting for ${secs} s`);
  dgs.collecting = { until: t0 + secs, timer: setTimeout(async () => {
    const t1 = Date.now() / 1000, after = packets.kinds(), decoded = {}; for (const [k, v] of Object.entries(after)) if (v - (before[k] || 0) > 0) decoded[k] = v - (before[k] || 0);
    const collection = { seconds: +(t1 - t0).toFixed(1), boards: Object.fromEntries(rack.boards.map(b => [b.id, b.link.windowSummary(t1)]).filter(([, v]) => v)), decoded, shared: packets.coverage().shared - shared0 };
    dgs.collecting = null; $('#dgCollect').textContent = 'Collect'; $('#dgCollect').setAttribute('aria-pressed', 'false');
    try { const r = await sessionReport({ collection }), name = `ya-esp32-sdr-collection-${secs}s-${r.made.replace(/[:T]/g, '-').slice(0, 19)}.json`; download(new Blob([JSON.stringify(r, null, 1)], { type: 'application/json' }), name); $('#srText').value = summaryText(r); $('#srText').hidden = false; $('#srStatus').textContent = `${name} saved. Its summary is in the box below.`; log(`[diagnostics] ${name}`); }
    catch (e) { $('#srStatus').textContent = 'Could not make the report: ' + e.message; }
  }, secs * 1000) };
  $('#dgCollect').textContent = 'Stop collecting'; $('#dgCollect').setAttribute('aria-pressed', 'true'); drawDiag(true);
});

// ---- measurements with a transmitting board (ui/bench.js, device/transmitter.js) ----
/** Have a board take n captures with some settings overridden (frequency, rate, gain); resolves with their spectra. */
function takeCaptures(board, over, n = 4) {
  return new Promise((resolve, reject) => {
    const p = { over, n, got: [], skip: true, resolve }; board.probe = p;
    setTimeout(() => { if (board.probe === p) { board.probe = null; reject(new Error(`board ${board.id} delivered no captures`)); } }, 8000);
  });
}
const transmitters = []; let txCount = 0;
const bench = { running: null, last: null, reference: null };
const benchView = new XYView($('#benchView'));
function drawTransmitters() {
  $('#bnTxNone').hidden = transmitters.length > 0;
  $('#bnTx').replaceChildren(...transmitters.map(t => {
    const item = document.createElement('span'); item.className = 'rackitem';
    const name = document.createElement('span'); name.className = 'name'; name.textContent = `${t.id} · ${t.title}${t.sending ? (t.kind === 'tone' ? ` · tone on at ${t.sending.mhz} MHz` : ' · sending') : ''}`; item.append(name);
    if (t.kind === 'source') for (const [text, fn] of [['Start', () => t.start()], ['Stop', () => t.stop()]]) { const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = text; b.addEventListener('click', async () => { try { await fn(); log(`[measure] ${t.id}: ${text.toLowerCase()} sent`); } catch (e) { log('⚠ [measure] ' + e.message); } drawTransmitters(); }); item.append(b); }
    const off = document.createElement('button'); off.type = 'button'; off.className = 'rackx'; off.textContent = '×'; off.title = `Disconnect ${t.id}${t.kind === 'tone' ? ' (its output is turned off)' : ' (it continues as it was)'}`; off.setAttribute('aria-label', `Disconnect ${t.id}`);
    off.addEventListener('click', async () => { if (bench.running) bench.running.abort = true; await t.close(); dropTransmitter(t); });
    item.append(off); return item;
  }));
  const tone = transmitters.some(t => t.kind === 'tone' && t.open), ready = tone && !bench.running;
  for (const b of document.querySelectorAll('.bnrun')) b.disabled = !ready;
  $('#bnGainForget').disabled = !rack.selected?.gainCal || !!bench.running;
  $('#bnStop').disabled = !bench.running; $('#bnSave').disabled = !bench.last || !!bench.running; $('#bnRef').disabled = !(bench.last?.kind === 'sweep') || !!bench.running;
}
function dropTransmitter(t) { const i = transmitters.indexOf(t); if (i >= 0) { transmitters.splice(i, 1); log(`[measure] ${t.id} (${t.title}) disconnected`); } drawTransmitters(); }
$('#bnAdd').addEventListener('click', async () => {
  if (!('serial' in navigator)) { $('#benchReadout').textContent = 'This browser cannot open serial ports. Use Chrome or Edge on a computer.'; return; }
  const t = new Transmitter('T' + (++txCount), { onClose: x => { if (bench.running) bench.running.abort = true; dropTransmitter(x); } });
  try { await t.connect(); transmitters.push(t); log(`[measure] ${t.id} connected: ${t.title}`); }
  catch (e) { if (!/No port selected/i.test(e.message)) { $('#benchReadout').textContent = e.message; log('⚠ [measure] ' + e.message); } txCount--; }
  drawTransmitters();
});
$('#bnStop').addEventListener('click', () => { if (bench.running) bench.running.abort = true; });
// ---- gain calibration: every gain index of each receiver in dB against one reference index (device/gaincal.js) ----
/** Take up the gain table kept for this board, if there is one. */
function useGainCal(board) {
  board.gainCal = loadCal(calKey({ label: board.label, device: board.device }));
  if (board.gainCal) log(`[measure] ${boardTitle(board)}: gain table from ${String(board.gainCal.made || '').slice(0, 10) || 'earlier'} in use (indices ${board.gainCal.from} to ${board.gainCal.to}, reference index ${board.gainCal.refIndex})`);
}
async function runGainCal(tone, boards) {
  const F = Bench.toneGrid(Number($('#bnMhz').value) || 2440); $('#bnMhz').value = F;
  const run = bench.running = { abort: false }, r = { kind: 'gaincal', toneMHz: F, attens: GAINCAL_ATTENS, boards: {} }, per = new Map();
  for (const b of boards) {
    const rate = surveyRate(b.info?.rates ?? [16e6]), lo = b.radio.gainMin ?? 0, hi = b.radio.gainMax ?? 60, by = b.radio.gainStep ?? 1, xs = []; for (let g = lo; g <= hi; g += by) xs.push(g);
    r.boards[b.id] = { device: b.device, label: b.label, rateHz: rate, walks: [], points: [], note: '' }; per.set(b.id, { rate, xs });
  }
  const most = Math.max(...[...per.values()].map(p => p.xs.length)), total = most * GAINCAL_ATTENS.length; let done = 0;
  drawTransmitters(); log(`[measure] gain calibration: tone at ${F} MHz at ${GAINCAL_ATTENS.join(', ')} dB attenuation, receivers ${boards.map(b => b.id).join(', ')}`);
  try {
    for (const atten of GAINCAL_ATTENS) {
      if (run.abort) break;
      for (const b of boards) { const w = { attenDb: atten, points: [] }; r.boards[b.id].walks.push(w); r.boards[b.id].points = w.points; }
      for (let i = 0; i < most && !run.abort; i++) {
        if (i % 15 === 0) { await tone.tone(F, atten); if (i === 0) await new Promise(res => setTimeout(res, 60)); }     // asked again now and then, so the board's hold time does not run out
        $('#benchReadout').textContent = `Calibrating gain: tone ${atten} dB down, gain index ${i + 1} of ${most} (${Math.round(100 * done++ / total)} %)…`;
        await Promise.all(boards.map(async b => {
          const p = per.get(b.id), x = p.xs[i]; if (x === undefined) return;
          let m; try { const caps = await takeCaptures(b, { rate: p.rate, gainMode: 'MANUAL', gain: x, frequency: F + Bench.TUNE_OFF_MHZ }, 3); m = Bench.settle(caps.map(c => Bench.tonePeak(c.bins, c.frequency, c.rate, F))); } catch (e) { m = { found: false, error: e.message }; }
          r.boards[b.id].walks.at(-1).points.push({ x, ...m });
        }));
        if (i % 4 === 0) showBench(r);
      }
    }
  } catch (e) { log('⚠ [measure] ' + e.message); $('#benchReadout').textContent = e.message; }
  await tone.off().catch(() => {});
  for (const b of rack.boards) if (b.probe) b.probe = null;
  r.made = new Date().toISOString(); r.stopped = run.abort; let kept = 0;
  for (const b of boards) {
    const e = r.boards[b.id], cal = run.abort ? null : stitchGain(e.walks);
    if (!cal) { e.note = run.abort ? 'stopped before the walks were complete: nothing kept.' : 'no gain step could be measured: the tone was not found clear of the floor, or was overloading, at every attenuation. Move the boards (closer if the tone was never found, apart if it always overloaded) and try again.'; continue; }
    e.summary = cal; e.note = cal.note;
    const key = calKey({ label: b.label, device: b.device }), full = { ...cal, made: r.made, toneMHz: F, rateHz: e.rateHz, device: b.device, label: b.label };
    b.gainCal = full; kept++;
    if (!saveCal(key, full)) e.note += ' It could not be stored in this browser: it holds until the page is closed.';
    else if (!b.label) e.note += ` Kept under the board's model (${b.device}), since it has no label: another board of the same model would take up this table. Give the board a label (Settings) and calibrate again to keep them apart.`;
  }
  bench.last = r; bench.running = null; used.measurements.add('gaincal');
  showBench(r, true);
  $('#benchReadout').textContent = run.abort ? 'Gain calibration stopped early: nothing was kept. The tone is off again.' : `Gain calibration: ${kept} of ${boards.length} receiver${boards.length === 1 ? '' : 's'} now ${kept === 1 ? 'has' : 'have'} a gain table. The tone is off again. The plot shows each gain index in dB against the board's reference index; the tables are relative to that board only, not dBm.`;
  log(`[measure] gain calibration ${run.abort ? 'stopped' : 'done'}`); drawTransmitters();
}
$('#bnGainForget').addEventListener('click', () => { const b = rack.selected; if (!b?.gainCal) return; forgetCal(calKey({ label: b.label, device: b.device })); b.gainCal = null; log(`[measure] ${boardTitle(b)}: gain table forgotten`); $('#benchReadout').textContent = 'The selected board\'s gain table is forgotten: levels are as measured again.'; drawTransmitters(); });
const benchSeries = (r, y = 'levelDb') => Object.entries(r.boards).map(([id, b]) => ({ id, colour: boardColour(id), points: b.points.filter(p => p.found).map(p => ({ x: p.x, y: p[y] })) }));
function showBench(r, done = false) {
  const labels = { level: ['receiver', 'tone level, dBFS'], gain: ['gain index', 'tone level, dBFS'], passband: ['tone offset from the receiver\'s center, MHz', 'dB against the middle'], sweep: ['tone frequency, MHz', 'tone level, dBFS'] }[r.kind];
  if (r.kind === 'gaincal') {          // while it runs: the walk in hand, tone level against index. afterwards: the table
    const series = done ? Object.entries(r.boards).filter(([, b]) => b.summary).map(([id, b]) => ({ id, colour: boardColour(id), points: b.summary.indices.map((x, i) => ({ x, y: b.summary.relDb[i] })) })) : benchSeries(r);
    benchView.set({ series, xLabel: 'gain index', yLabel: done ? 'dB against the reference index' : 'tone level, dBFS', empty: done ? 'No gain table could be made.' : 'The tone has not been found yet.' });
    if (done) $('#bnNotes').replaceChildren(...Object.entries(r.boards).map(([id, b]) => { const li = document.createElement('li'); li.textContent = `${id} (${b.device ?? 'board'}, ${b.rateHz / 1e6} MS/s): ${b.note}`; return li; }));
    return;
  }
  let series = benchSeries(r);
  if (r.kind === 'passband' && done) series = Object.entries(r.boards).map(([id, b]) => ({ id, colour: boardColour(id), points: (b.summary?.rows || []).map(q => ({ x: q.offsetMHz, y: q.relDb })) }));
  if (r.kind === 'sweep' && done && bench.reference) { labels[1] = 'against the reference, dB'; series = Object.entries(r.boards).map(([id, b]) => ({ id, colour: boardColour(id), points: (b.delta || []).map(q => ({ x: q.x, y: q.deltaDb })) })); }
  if (r.kind === 'level') series = Object.entries(r.boards).map(([id, b], i) => ({ id, colour: boardColour(id), points: b.points.filter(p => p.found).map(p => ({ x: i + 1, y: p.levelDb })) }));
  benchView.set({ series, xLabel: labels[0], yLabel: labels[1], empty: 'The tone was not found by any receiver.' });
  if (!done) return;
  $('#bnNotes').replaceChildren(...Object.entries(r.boards).map(([id, b]) => { const li = document.createElement('li'); li.textContent = `${id} (${b.device ?? 'board'}, ${b.rateHz / 1e6} MS/s${r.kind === 'gain' ? '' : `, gain index ${b.gain}`}): ${b.note}`; return li; }));
}
async function runBench(kind) {
  const tone = transmitters.find(t => t.kind === 'tone' && t.open), boards = rack.boards.filter(b => b.connected && !b.paused && b.kind !== 'replay');
  if (!tone || bench.running) return;
  if (!boards.length) { $('#benchReadout').textContent = 'Connect a receiver first: the measurement is of the receivers.'; return; }
  if (survey.running) stopSurvey('a measurement started');
  if (kind === 'gaincal') return runGainCal(tone, boards);
  const F = Bench.toneGrid(Number($('#bnMhz').value) || 2440), A = Math.min(Bench.TONE_MAX_ATTEN_DB, Math.max(0, Number($('#bnAtten').value) || 0)); $('#bnMhz').value = F; $('#bnAtten').value = A;
  const run = bench.running = { abort: false }, sel = rack.selected, what = { level: 'level and frequency', gain: 'gain steps', passband: 'passband', sweep: 'sweep' }[kind];
  // each receiver at a rate of 16 MS/s or less (the spur 7 to 8 MHz off center stays clear) and at a fixed gain: its own slider's index
  const r = { kind, toneMHz: F, attenDb: A, boards: {} }, per = new Map();
  for (const b of boards) {
    const now = (b === sel ? settings() : b.settings) ?? {}, rate = surveyRate(b.info?.rates ?? [16e6]), gain = Number.isFinite(Number(now.gain)) ? Number(now.gain) : 40;
    r.boards[b.id] = { device: b.device, label: b.label, rateHz: rate, gain, points: [], note: '' };
    per.set(b.id, { rate, gain, xs: kind === 'gain' ? Bench.gainSteps(b.radio.gainMin ?? 0, b.radio.gainMax ?? 60, b.radio.gainStep ?? 1) : kind === 'passband' ? [...new Set(Bench.passbandOffsets(rate).map(x => Math.round(x)))].filter(x => x !== 0) : null });
  }
  const steps = kind === 'level' ? 1 : kind === 'sweep' ? Bench.sweepFrequencies().length : Math.max(...[...per.values()].map(p => p.xs.length));
  drawTransmitters(); log(`[measure] ${what}: tone at ${F} MHz, ${A} dB attenuation, receivers ${boards.map(b => b.id).join(', ')}`);
  try {
    for (let i = 0; i < steps && !run.abort; i++) {
      const f = kind === 'sweep' ? Bench.sweepFrequencies()[i] : F;
      if (i === 0 || kind === 'sweep') { await tone.tone(f, A); await new Promise(res => setTimeout(res, 60)); }
      else if (i % 20 === 0) await tone.tone(f, A);                    // asked again now and then, so the board's hold time does not run out mid-measurement
      $('#benchReadout').textContent = `Measuring ${what}: step ${i + 1} of ${steps}…`; drawTransmitters();
      await Promise.all(boards.map(async b => {
        const p = per.get(b.id), x = kind === 'gain' || kind === 'passband' ? p.xs[i] : f; if (x === undefined) return;
        const over = { rate: p.rate, gainMode: 'MANUAL', gain: kind === 'gain' ? x : p.gain, frequency: kind === 'passband' ? f - x : f + Bench.TUNE_OFF_MHZ };
        let m; try { const caps = await takeCaptures(b, over); m = Bench.settle(caps.map(c => Bench.tonePeak(c.bins, c.frequency, c.rate, f))); } catch (e) { m = { found: false, error: e.message }; }
        r.boards[b.id].points.push({ x, ...m });
      }));
      showBench(r);
    }
  } catch (e) { log('⚠ [measure] ' + e.message); $('#benchReadout').textContent = e.message; }
  await tone.off().catch(() => {});
  for (const b of rack.boards) if (b.probe) b.probe = null;
  // what each receiver's points say
  const first = Object.values(r.boards)[0];
  for (const [id, b] of Object.entries(r.boards)) {
    if (kind === 'gain') { b.summary = Bench.gainTable(b.points); b.note = b.summary.note; }
    else if (kind === 'passband') { b.summary = Bench.passband(b.points, b.rateHz); b.note = b.summary.note; }
    else if (kind === 'sweep') { const ref = bench.reference?.boards[id]; b.delta = ref ? Bench.sweepAgainst(b.points, ref.points) : null; b.note = Bench.sweepNote(b.points, b.delta); }
    else { const p = b.points[0];
      b.note = !p?.found ? `the tone was not found${p?.error ? ` (${p.error})` : p?.floorDb != null ? `; the floor here is ${p.floorDb} dBFS` : ''}. Lower the attenuation, raise the gain, or bring the boards closer.`
        : `tone at ${p.levelDb} dBFS, ${p.snrDb} dB over the floor, ${p.offsetKHz >= 0 ? '+' : ''}${p.offsetKHz} kHz from ${F} MHz (${(p.offsetKHz / F * 1000).toFixed(1)} ppm between this board's crystal and the tone board's)`
        + (b !== first && first.points[0]?.found ? `; ${(p.levelDb - first.points[0].levelDb >= 0 ? '+' : '')}${(p.levelDb - first.points[0].levelDb).toFixed(1)} dB against ${Object.keys(r.boards)[0]}` : '') + '.'; }
  }
  r.made = new Date().toISOString(); r.stopped = run.abort; bench.last = r; bench.running = null; used.measurements.add(kind);
  showBench(r, true);
  $('#benchReadout').textContent = `${what[0].toUpperCase() + what.slice(1)}${run.abort ? ', stopped early' : ''}: tone at ${kind === 'sweep' ? '2402 to 2480' : F} MHz with ${A} dB attenuation. The tone is off again. Levels are each board's own dBFS at a fixed gain.` + (kind === 'sweep' && bench.reference ? ' Shown against the kept reference.' : '');
  log(`[measure] ${what} done`); drawTransmitters();
}
for (const b of document.querySelectorAll('.bnrun')) b.addEventListener('click', () => runBench(b.dataset.run));
$('#bnRef').addEventListener('click', () => { if (bench.last?.kind === 'sweep') { bench.reference = bench.last; log('[measure] sweep kept as the reference'); $('#benchReadout').textContent = 'Kept. Put the part to measure between the boards and sweep again: the plot will show the difference.'; } });
$('#bnSave').addEventListener('click', () => { if (bench.last) download(new Blob([JSON.stringify({ kind: 'ya-esp32-sdr-measurement', format: 1, addresses: 'none', page: document.querySelector('[data-build]')?.textContent ?? null, ...bench.last, reference: bench.last.kind === 'sweep' && bench.reference ? { made: bench.reference.made, attenDb: bench.reference.attenDb } : null }, null, 1)], { type: 'application/json' }), `ya-esp32-sdr-${bench.last.kind}-${bench.last.made.replace(/[:T]/g, '-').slice(0, 19)}.json`); });
let catchDrawn = 0;
function drawCatch() {
  if (!$('#bnCatch').closest('.viewblock').clientWidth || performance.now() - catchDrawn < 1900) return; catchDrawn = performance.now();
  const rows = Bench.catchTable(packets.where(() => true)); $('#bnCatchNone').hidden = rows.length > 0; $('#bnCatchTable').hidden = !rows.length;
  $('#bnCatch').replaceChildren(...rows.map(r => { const tr = document.createElement('tr'); for (const v of [`#${r.source}`, r.kind === 'z154' ? '802.15.4' : r.kind === 'ble' ? 'BLE' : 'Wi-Fi', r.board ?? '—', r.seen, r.sent, r.share == null ? '—' : `${(r.share * 100).toFixed(1)} %`, r.levelDb == null ? '—' : Cal.format(r.levelDb), r.againstBest == null ? '—' : r.againstBest === 0 ? 'best' : `${r.againstBest} dB`]) { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); } return tr; }));
}
setInterval(() => { if (!document.hidden) { drawCatch(); if (benchView.data) benchView.draw(); $('#bnGainForget').disabled = !rack.selected?.gainCal || !!bench.running; } }, 1000);
drawTransmitters();

// ---- survey: the boards stepped across a wide range, and one spectrum stitched from it (ui/survey.js) ----
const SURVEY_DWELL = 3;                 // captures used at each step; the one right after a retune is not used
const survey = { running: false, stitch: null, log: new OccupancyLog(), range: null, found: [], started: 0 };
const surveyView = new SurveyView($('#surveyView'), mhz => { if (!survey.running && session.connected) tuneTo(mhz); });
$('#svRange').append(...SURVEY_RANGES.map(r => new Option(r.label, r.id)));
try { const r = localStorage.getItem('ya-esp32-sdr.surveyrange'); if (SURVEY_RANGES.some(x => x.id === r)) $('#svRange').value = r; } catch { /* starts on the first */ }
const surveyRangeNow = () => {
  const r = SURVEY_RANGES.find(x => x.id === $('#svRange').value);
  if (r.id === 'custom') return { lo: Number($('#svLo').value), hi: Number($('#svHi').value) };
  if (r.id === 'chip') return chipRange(rack.selected?.kind === 'board' ? rack.selected.radio.family : null);
  return { lo: r.lo, hi: r.hi };
};
$('#svRange').addEventListener('change', () => { $('#svCustom').hidden = $('#svRange').value !== 'custom'; try { localStorage.setItem('ya-esp32-sdr.surveyrange', $('#svRange').value); } catch { /* not remembered */ } });
$('#svCustom').hidden = $('#svRange').value !== 'custom';
function surveyNote(board, sweep, cap) {
  if (sweep.skip) sweep.skip = false;                     // the first capture on a new frequency may have begun before the radio settled
  else if (survey.stitch) survey.stitch.add(cap.spectrum, cap.frequency, cap.rate, board.id);
  if (--sweep.left > 0) return;
  sweep.i = (sweep.i + 1) % sweep.centres.length; if (sweep.i === 0) sweep.passes++;
  sweep.left = SURVEY_DWELL + 1; sweep.skip = sweep.centres.length > 1;
}
function startSurvey() {
  const range = surveyRangeNow(), boards = rack.boards.filter(b => b.connected && b.kind !== 'replay' && !b.paused);
  const made = planSurvey(range, boards.map(b => ({ id: b.id, family: b.kind === 'board' ? b.radio.family ?? null : null, rates: b.info?.rates ?? [] })));
  if (!made.ok) { $('#surveyReadout').textContent = boards.length ? made.why : 'Connect a board (or the simulator) first.'; return; }
  if (!survey.stitch || survey.range?.lo !== Math.round(range.lo) || survey.range?.hi !== Math.round(range.hi)) { survey.range = { lo: Math.round(range.lo), hi: Math.round(range.hi) }; survey.stitch = new Stitch(survey.range.lo, survey.range.hi); survey.log = new OccupancyLog(); survey.found = []; }
  for (const b of boards) { const st = made.steps[b.id]; if (st) b.sweep = { rate: st.rate, centres: st.centres, i: 0, left: SURVEY_DWELL + 1, skip: true, passes: 0 }; }
  survey.running = true; survey.started = performance.now();
  $('#svStart').textContent = 'Stop survey'; $('#svStart').setAttribute('aria-pressed', 'true');
  log(`[survey] ${survey.range.lo} to ${survey.range.hi} MHz: ${Object.entries(made.steps).map(([id, st]) => `${id} ${st.centres.length} steps at ${st.rate / 1e6} MS/s`).join(' · ')}`);
  for (const n of made.notes) log(`[survey] ${n}`);
}
function stopSurvey(why) {
  if (!survey.running) return;
  for (const b of rack.boards) delete b.sweep;
  survey.running = false; $('#svStart').textContent = 'Start survey'; $('#svStart').setAttribute('aria-pressed', 'false');
  log(`[survey] stopped${why ? ': ' + why : ''}; the boards are back where they were`); drawSurvey(true);
}
$('#svStart').addEventListener('click', () => (survey.running ? stopSurvey() : startSurvey()));
$('#svClear').addEventListener('click', () => { if (survey.range) { survey.stitch = new Stitch(survey.range.lo, survey.range.hi); survey.log = new OccupancyLog(); survey.found = []; } drawSurvey(true); });
$('#svCsv').addEventListener('click', () => { if (survey.stitch) download(new Blob([survey.stitch.csv()], { type: 'text/csv' }), `ya-esp32-sdr-survey-${survey.range.lo}-${survey.range.hi}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.csv`); });
$('#svLog').addEventListener('click', () => download(new Blob([survey.log.csv()], { type: 'text/csv' }), `ya-esp32-sdr-busy-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.csv`));
let surveyDrawn = 0;
function drawSurvey(force = false) {
  const st = survey.stitch, sweeping = rack.boards.filter(b => b.sweep);
  if (survey.running && !sweeping.length) { stopSurvey('no board is left to step'); return; }
  if (survey.running && st) survey.log.note(st, Date.now() / 1000);
  if (!$('#surveyView').clientWidth || (!force && performance.now() - surveyDrawn < 400)) return; surveyDrawn = performance.now();
  if (st && st.captures) survey.found = emitters(st);
  surveyView.set(st, survey.found);
  surveyView.draw({ boards: sweeping.map(b => ({ mhz: b.sweep.centres[b.sweep.i], span: b.sweep.rate / 1e6 * SURVEY_USABLE, colour: boardColour(b.id) })) });
  $('#svCsv').disabled = !(st && st.captures); $('#svLog').disabled = !survey.log.rows.length;
  if (!st || !st.captures) { $('#svFound').replaceChildren(); $('#svChannels').replaceChildren(); $('#svQuiet').textContent = ''; return; }
  const passes = sweeping.length ? Math.min(...sweeping.map(b => b.sweep.passes)) : null, table = st.channelTable();
  $('#surveyReadout').textContent = `${survey.range.lo} to ${survey.range.hi} MHz · ${st.captures} captures from ${[...st.by.keys()].sort().join(', ')}${Math.round(st.covered() * 100) < 100 ? ` · ${Math.round(st.covered() * 100)} % of the range looked at so far` : ''}`
    + (survey.running ? ` · running${passes != null ? `, ${passes} full pass${passes === 1 ? '' : 'es'}` : ''}. The other views follow the selected board as it steps.` : ' · stopped.') + ' Filled: mean. Line: highest seen. Levels are each board\'s own dBFS.';
  $('#svQuiet').textContent = quietestText(table);
  $('#svFound').replaceChildren(...survey.found.map(e => { const li = document.createElement('li'); li.textContent = `${e.lo.toFixed(1)} to ${e.hi.toFixed(1)} MHz (${e.width} MHz wide), up to ${e.peakDb} dBFS, ${e.steady ? 'there on most looks' : 'comes and goes'}: looks like ${e.looksLike}`; return li; }));
  if ($('#svChannels').closest('details').open) $('#svChannels').replaceChildren(...table.map(r => { const tr = document.createElement('tr'); for (const v of [r.name, r.mhz, r.looks, `${Math.round(r.busy * 100)} %`, `${r.meanDb} dBFS`, `${r.maxDb} dBFS`]) { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); } return tr; }));
}
setInterval(() => { if (!document.hidden) drawSurvey(); }, 500);

// ---- every board at once: the Boards view, and setting the boards up in one step ----
const boardsView = new BoardsView($('#boardsView'),
  () => rack.boards.map(b => ({ id: b.id, name: `${b.device ?? ''}${b.label ? ` “${b.label}”` : ''}${simNote(b)}`, selected: b === rack.selected, paused: b.paused, last: b.last, note: b.stats.perSecond == null ? '' : `${b.stats.perSecond.toFixed(0)} captures/s` })),
  id => selectBoard(rack.get(id)), text => { if (text) $('#boardsReadout').textContent = text; });
setInterval(() => { if (!document.hidden && rack.size) boardsView.draw(); }, 150);
const BOARDS_MODE_KEY = 'ya-esp32-sdr.boardsview';
function setBoardsMode(mode) {
  boardsView.setMode(mode); $('#bdRows').setAttribute('aria-pressed', String(mode === 'rows')); $('#bdMerged').setAttribute('aria-pressed', String(mode === 'merged')); $('#bdTime').setAttribute('aria-pressed', String(mode === 'time'));
  try { localStorage.setItem(BOARDS_MODE_KEY, mode); } catch { /* not remembered, still works */ }
}
$('#bdRows').addEventListener('click', () => setBoardsMode('rows')); $('#bdMerged').addEventListener('click', () => setBoardsMode('merged')); $('#bdTime').addEventListener('click', () => setBoardsMode('time'));
boardsView.rowSource = () => rowLog.latest();
try { if (localStorage.getItem(BOARDS_MODE_KEY) === 'merged') setBoardsMode('merged'); } catch { /* starts with a row each */ }
$('#rackShow').addEventListener('click', () => { if (!$('#traceSpace').hidden) setWorkspace('windows'); panes.ensure('boards'); });
$('#rackPreset').append(...BOARD_PRESETS.map(p => { const o = new Option(p.label, p.id); o.title = p.help; return o; }));
$('#rackPreset').addEventListener('change', () => { const id = $('#rackPreset').value; $('#rackPreset').value = ''; if (id) applyBoardPreset(id); });
/** Tune every board for one of the presets (ui/boardpresets.js works out where each goes). */
function applyBoardPreset(id) {
  const preset = BOARD_PRESETS.find(p => p.id === id), sel = rack.selected; if (!preset || !sel) return;
  const now = b => (b === sel ? settings() : b.settings) ?? {};
  const made = boardPlan(id, rack.boards.filter(b => b.connected).map(b => ({ id: b.id, family: b.kind === 'board' ? b.radio.family ?? null : null, rates: b.info?.rates ?? [], frequency: now(b).frequency, rate: now(b).rate, fixed: b.kind === 'replay' })), sel.id,
    { rateFor: preferredRate, offsetFor: hopOffset });
  if (!made.ok) { log(`[boards] ${preset.label}: ${made.why}`); return; }
  if (made.decoder) {
    // a fixed channel per board: the selected board must not hop away from its own, and each board gets the rate the plan chose for it
    for (const box of ['#decAuto', '#decOptRate']) if ($(box).checked) { $(box).checked = false; $(box).dispatchEvent(new Event('change')); }
    if ($('#decDecoder').value !== made.decoder) { $('#decDecoder').value = made.decoder; $('#decDecoder').dispatchEvent(new Event('change')); }
  }
  for (const want of made.boards) {
    const b = rack.get(want.id); if (!b) continue;
    if (b === sel) { if (Number($('#rate').value) !== want.rate && [...$('#rate').options].some(o => Number(o.value) === want.rate)) { $('#rate').value = want.rate; $('#rate').dispatchEvent(new Event('change')); } tuneTo(want.frequency); }
    else if (b.settings) b.settings = { ...b.settings, frequency: want.frequency, rate: want.rate };
  }
  log(`[boards] ${preset.label}: ${made.boards.map(w => `${w.id} ${w.frequency} MHz at ${w.rate / 1e6} MS/s`).join(' · ')}${made.decoder ? `; decoder ${$('#decDecoder').selectedOptions[0].textContent}, auto tune and optimize rate off` : ''}`);
  for (const n of made.notes) log(`[boards] ${n}`);
  drawRack();
}
// ---- recording every board at once (record/session.js) ----
const boardsRec = new SessionRecorder();
function showBoardsRec() {
  const on = boardsRec.recording, el = $('#rackRecState'), btn = $('#rackRec');
  btn.textContent = on ? '■ Stop recording' : '● Record all boards'; btn.setAttribute('aria-pressed', String(on)); btn.classList.toggle('on', on);
  btn.disabled = !on && (!rack.boards.some(b => b.connected) || session.replay);
  el.hidden = !on && !boardsRec.count;
  if (on) el.textContent = `recording ${boardsRec.tally.map(t => `${t.id}: ${t.captures}`).join(' · ') || 'waiting for captures'} · ${(boardsRec.bytes / 1e6).toFixed(1)} MB`;
}
let boardsRecShown = 0;
boardsRec.onChange = () => { const now = performance.now(); if (!boardsRec.recording || now - boardsRecShown > 400) { boardsRecShown = now; showBoardsRec(); } };
async function stopBoardsRec() {
  if (!boardsRec.recording && boardsRec.stoppedBy !== 'limit') return;
  boardsRec.stop(boardsRec.stoppedBy); const n = boardsRec.count, tally = boardsRec.tally;
  log(`[record] all boards: stopped${boardsRec.stoppedBy === 'limit' ? ' by itself at ' + Math.round(boardsRec.limit / 1e6) + ' MB' : ''}, ${n} bursts (${tally.map(t => `${t.id}: ${t.captures}`).join(', ')})`);
  if (!n) { $('#rackRecState').textContent = 'Nothing was recorded.'; return; }
  const saved = await recordings.stopped(() => boardsRec.toBundle(recordings.extraMeta()));
  $('#rackRecState').textContent = saved ? `${saved.name}: ${saved.where === 'folder' ? 'written to the recordings folder' : 'kept in this tab (Recordings tab to download)'}. It holds what was on the air: keep it private.` : 'The recording could not be made.';
  $('#rackRecState').hidden = false; used.boardsRecorded = (used.boardsRecorded || 0) + 1;
}
$('#rackRec').addEventListener('click', () => {
  if (boardsRec.recording) { stopBoardsRec(); return; }
  if (session.replay) return;
  boardsRec.start(); log(`[record] all boards: recording ${rack.boards.filter(b => b.connected).map(b => b.id).join(', ')} (up to ${Math.round(boardsRec.limit / 1e6)} MB of samples)`);
});
$('#rackAdd').addEventListener('click', () => addBoard(false));
$('#rackAddSim').addEventListener('click', () => addBoard(true));
$('#rackOff').addEventListener('click', async () => { while (rack.size) await stop(true, rack.boards[rack.size - 1], { handOver: false }); setStatus('Not connected', false); log('[boards] all disconnected'); drawRack(); });

function startReplay(files) {
  // a recording of several boards: one replayed board each, paced together (record/session.js)
  if (files.length === 1 && (isSessionBundle(files[0].name) || /\.tar$/i.test(files[0].name))) {
    let made = null; try { made = parseSession(files[0].bytes); } catch (e) { log(`✖ [replay] ${files[0].name}: ${e.message}`); return; }
    if (made) return startBoardsReplay(made, files[0].name);
    if (/\.tar$/i.test(files[0].name)) { log(`✖ [replay] ${files[0].name} is not a recording of several boards (a self-test bundle holds separate recordings: unpack it and replay one)`); return; }
  }
  start(true, new SigmfPlayer(files, files[0].name.replace(/\.sigmf.*$/, '')));
}
async function startBoardsReplay(made, name) {
  const shared = { t0: made.t0, span: made.span, now: hostNow, startedAt: null, hold: true }, members = made.boards.slice(0, MAX_BOARDS);
  if (made.boards.length > members.length) log(`[replay] the recording has ${made.boards.length} boards; the page holds ${MAX_BOARDS}, so the first ${MAX_BOARDS} are replayed`);
  log(`[replay] ${name}: ${members.length} boards, ${made.span.toFixed(1)} s, recorded ${String(made.manifest.made || '').slice(0, 19).replace('T', ' ')}. The boards are replayed together, each capture at the time it had against the others.`);
  await start(true, new SessionPlayer(members[0], shared));
  const first = rack.selected;
  for (const m of members.slice(1)) await addBoard(true, new SessionPlayer(m, shared));
  shared.hold = false;                             // the pace starts when every board is in place
  if (first && rack.selected !== first) selectBoard(first);
}

async function stop(silent, board = rack.selected, { handOver = true } = {}) {
  if (!board) { if (!silent) setStatus('Not connected', false); return; }
  board.running = false;
  if (board === rack.selected) setPaused(false, true);
  await new Promise(r => setTimeout(r, 60));
  try { await board.radio.disconnect(); } catch {}
  board.connected = false;
  const wasSelected = board === rack.selected, next = rack.remove(board);
  packets.dropBoard(board.id);
  if (!wasSelected) { if (!silent) log(`[boards] ${boardTitle(board)} disconnected`); drawRack(); return; }
  spectrum.reset();
  occupancy.reset();
  if (next && handOver) { log(`[boards] ${boardTitle(board)} disconnected`); selectBoard(next); return; }   // others are still connected: the page moves to the neighbor
  if (!silent) { setStatus('Not connected', false); log('Disconnected.'); }
  drawRack();
}

// ---- wire up controls ----
$('#connect').addEventListener('click', () => start(false));
$('#sim').addEventListener('click', () => start(true));
$('#disconnect').addEventListener('click', () => stop(false));
$('#emptyConnect').addEventListener('click', () => start(false));
$('#emptySim').addEventListener('click', () => start(true));

// ---- tuning helpers: ±5 MHz steps and a channel picker ----
function tuneTo(mhz) {
  const f = Math.min(6000, Math.max(100, Math.round(mhz)));
  if (f === Number($('#freq').value)) return;
  $('#freq').value = f;
  $('#freq').dispatchEvent(new Event('change'));
  log(`tune → ${f} MHz`);
}
$('#freqDown').addEventListener('click', () => tuneTo(Number($('#freq').value) - 5));
$('#freqUp').addEventListener('click', () => tuneTo(Number($('#freq').value) + 5));
{
  const jump = $('#chanJump');
  const group = (label, band, pick = () => true) => {
    const g = document.createElement('optgroup'); g.label = label;
    for (const c of BANDS[band].channels.filter(pick)) g.appendChild(new Option(`${BANDS[band].prefix}${c.ch} · ${c.mhz} MHz`, c.mhz));
    jump.appendChild(g);
    return g;
  };
  group('Wi‑Fi 2.4 GHz', 'wifi');
  group('Wi‑Fi 5 GHz', 'wifi5').dataset.band5 = '1';
  group('BLE advertising', 'ble', c => c.key);
  group('802.15.4 (Zigbee / Thread)', 'z154');
  jump.addEventListener('change', () => { if (jump.value) tuneTo(Number(jump.value)); jump.value = ''; });
}

// ---- presets: one click sets decoder, overlay and occupancy band together ----
// `in` is the band the preset belongs to and `home` where it tunes when the
// radio is somewhere else: a 2.4 GHz preset leaves a 2.4 GHz tuning alone, but
// brings the radio back from 5 GHz, and the other way round.
const BAND_24 = [2400, 2500], BAND_5 = [5150, 5850];
const PRESETS = {
  scan: { decoder: 'off', band: 'wifi', widest: true, in: BAND_24, home: 2442 },
  scan5: { decoder: 'off', band: 'wifi', occ: 'wifi5', widest: true, in: BAND_5, home: 5210, needs5: true },   // 5210: channels 36 to 48 in an 80 MHz span
  ble: { decoder: 'ble-adv', band: 'ble', in: BAND_24, home: 2442 },
  z154: { decoder: 'ieee802154', band: 'z154', in: BAND_24, home: 2442 },
  wifi: { decoder: 'wifi-dsss', band: 'wifi', in: BAND_24, home: 2442 },
  wifi5: { decoder: 'wifi-ofdm', band: 'wifi', occ: 'wifi5', in: BAND_5, home: 5180, needs5: true },
};
const at5GHz = () => Number($('#freq').value) >= 4900;
const presetFor = decoder => decoder === 'off' ? (at5GHz() ? 'scan5' : 'scan')
  : decoder === 'wifi-ofdm' ? (at5GHz() ? 'wifi5' : 'wifi')
  : ({ 'ble-adv': 'ble', 'ieee802154': 'z154', 'wifi-dsss': 'wifi' })[decoder] || 'scan';
const presetButtons = [...document.querySelectorAll('.preset')];
const markPreset = name => { for (const b of presetButtons) b.setAttribute('aria-pressed', String(b.dataset.preset === name)); };

// Which family is connected, for everything that depends on where a chip can receive.
// Recordings are not retuned, so they make no claim; the simulator simulates an S3.
const boardFamily = () => session.connected && !session.replay ? session.radio?.family ?? null : null;

/** The 5 GHz presets and channel list are offered only to a board that receives there. */
function updateBand() {
  const family = boardFamily(), has5 = supports5GHz(family);
  const why = has5 ? '' : family ? `The ${session.radio.deviceName || family} does not receive 5 GHz. An ESP32-C5 does.` : 'Needs a board that receives 5 GHz (the ESP32-C5). Connect one to use this.';
  for (const b of presetButtons) if (PRESETS[b.dataset.preset]?.needs5) {
    b.disabled = !has5;
    b.title = has5 ? (b.dataset.preset === 'scan5' ? 'Decoder off, widest span over channels 36 to 48, Wi-Fi overlay and 5 GHz occupancy' : 'OFDM airtime decoder stepping the 5 GHz channels, Wi-Fi overlay and 5 GHz occupancy') : why;
  }
  for (const g of $('#chanJump').querySelectorAll('optgroup[data-band5]')) { g.disabled = !has5; g.label = has5 ? 'Wi‑Fi 5 GHz' : 'Wi‑Fi 5 GHz (needs an ESP32-C5)'; }

  // Tuned somewhere this chip was not seen to receive: say so, since the firmware will not.
  const mhz = Number($('#freq').value), ok = family ? receives(family, mhz) : null, note = $('#tuneRange');
  note.hidden = ok !== false;
  if (ok === false) note.textContent = `${mhz} MHz is outside where the ${session.radio.deviceName || family} has been measured to receive (${rangeText(family)}). The firmware accepts any frequency and cannot tell whether it locked, so what you see here may be noise only.`;
  if (!held) markPreset(presetFor($('#decDecoder').value));
}
$('#freq').addEventListener('change', updateBand);
setInterval(updateBand, 1000);       // the decoder's hop moves the frequency without an event

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  if (p.needs5 && !supports5GHz(boardFamily())) return;
  $('#bands').value = p.band;
  $('#occband').value = p.occ || p.band; occupancy.reset();
  const now = Number($('#freq').value);
  if (now < p.in[0] || now > p.in[1]) tuneTo(p.home);
  if (p.widest) {
    const rate = $('#rate'), top = String(Math.max(...[...rate.options].map(o => Number(o.value))));
    if (rate.value !== top) { rate.value = top; rate.dispatchEvent(new Event('change')); }
  }
  if ($('#decDecoder').value !== p.decoder) { $('#decDecoder').value = p.decoder; $('#decDecoder').dispatchEvent(new Event('change')); }
  markPreset(name);
  savedSettings?.save();                    // the overlay and band were set without firing events
  log(`[preset] ${name}`);
}
for (const b of presetButtons) b.addEventListener('click', () => applyPreset(b.dataset.preset));

// ---- "the decoder is tuning for you" ----
// Auto tune + hop and Optimize rate overwrite the frequency and span on a live
// board. Say so next to those controls and lock them, instead of letting the
// values change under the user's hands.
function updateTakeover() {
  const dec = $('#decDecoder').value;
  const live = session.connected && !session.simulated && !session.replay;
  const hopping = live && dec !== 'off' && $('#decAuto').checked;
  const rateLocked = live && dec !== 'off' && $('#decOptRate').checked;
  for (const id of ['#freq', '#freqDown', '#freqUp', '#chanJump']) $(id).disabled = hopping;
  $('#rate').disabled = rateLocked || $('#rate').dataset.single === '1';
  // With a decoder on, the note is always there: either the decoder is tuning, or you are, and each offers the way to the other.
  const byHand = live && dec !== 'off' && !hopping && !rateLocked, partly = live && dec !== 'off' && hopping !== rateLocked;
  $('#tuneAuto').hidden = !(hopping || rateLocked || byHand);
  $('#tuneAutoHead').textContent = byHand ? 'You are tuning by hand' : 'The decoder is tuning for you';
  $('#tuneManual').hidden = byHand; $('#tuneBack').hidden = !(byHand || partly);
  $('#tuneAutoText').textContent = byHand ? 'The decoder reads whatever frequency and span you set, and does not hop between its channels.' : [
    hopping && 'It steps across its channels every 3 s, so the frequency is locked.',
    rateLocked && 'The span is held at the lowest rate the decoder can use.',
  ].filter(Boolean).join(' ');
}
$('#decDecoder').addEventListener('change', () => { markPreset(presetFor($('#decDecoder').value)); updateTakeover(); });
$('#decAuto').addEventListener('change', updateTakeover);
$('#decOptRate').addEventListener('change', updateTakeover);
$('#tuneManual').addEventListener('click', () => {
  for (const id of ['#decAuto', '#decOptRate']) if ($(id).checked) { $(id).checked = false; $(id).dispatchEvent(new Event('change')); }
  log('[decode] manual tuning: auto tune + hop and optimize rate are off');
});
$('#tuneBack').addEventListener('click', () => {
  for (const id of ['#decAuto', '#decOptRate']) if (!$(id).checked) { $(id).checked = true; $(id).dispatchEvent(new Event('change')); }
  log('[decode] the decoder is tuning again: auto tune + hop and optimize rate are on');
});

// ---- theme: dark by default, light on request ----
// The plots read their colors from the CSS variables on every draw, so they
// follow the theme at the next capture without being told.
initTheme($('#themeToggle'));

// ---- the plot area: 1, 2 or 4 windows ----
// Each window shows one view; the choice and the layout are remembered.
const winButtons = [...document.querySelectorAll('[data-layout]')];
const panes = createPanes($('#panes'), $('#viewStore'), {
  key: 'ya-esp32-sdr.windows2',
  defaults: ['time', 'iq', 'occ', 'level'], layout: 2,
  onChange: layout => { for (const b of winButtons) b.setAttribute('aria-pressed', String(Number(b.dataset.layout) === layout)); redrawHeld(); requestAnimationFrame(() => { if (!held) refreshSelection(); tracePanel?.redraw(); }); },
});
for (const b of winButtons) b.addEventListener('click', () => panes.setLayout(Number(b.dataset.layout)));

// ---- two workspaces over the same dock ----
// Windows: the general views in 1, 2 or 4 windows. Trace: up to four traced
// packets side by side with the two comparison plots. Traces, the selection
// and the dock carry across; the comparison plots have one canvas each, so
// they move to whichever workspace is showing.
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* not remembered, still works */ } };
const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };
function setWorkspace(ws) {
  const trace = ws === 'trace';
  $('#wsWindows').setAttribute('aria-selected', String(!trace)); $('#wsWindows').tabIndex = trace ? -1 : 0;
  $('#wsTrace').setAttribute('aria-selected', String(trace)); $('#wsTrace').tabIndex = trace ? 0 : -1;
  $('#panesWrap').hidden = trace; $('#traceSpace').hidden = !trace; $('#winSel').hidden = trace;
  $('#workHint').innerHTML = trace
    ? 'Each trace shows one packet by itself. A trace follows a device\'s newest packet, or stays on one; several traces can be on the same device.'
    : 'Each window shows one view; on <em>Selection</em> a view follows the packet selected in the dock.';
  if (trace) { panes.park(); $('#traceCompare').append(panes.block('level'), panes.block('heard')); }
  else panes.refresh();
  remember('ya-esp32-sdr.workspace', trace ? 'trace' : 'windows');
  requestAnimationFrame(() => { tracePanel.redraw(); if (!held) refreshSelection(); redrawHeld(); });
}
$('#wsWindows').addEventListener('click', () => setWorkspace('windows'));
$('#wsTrace').addEventListener('click', () => setWorkspace('trace'));

// ---- the packet dock: Packets and Devices tabs, collapsible ----
function setDockTab(tab) {
  if (!['packets', 'devices', 'census', 'compare', 'diag'].includes(tab) || (tab === 'compare' && $('#dockTabCompare').hidden)) tab = 'packets';
  for (const [name, tabId, paneId] of [['packets', '#dockTabPackets', '#dockPackets'], ['devices', '#dockTabDevices', '#dockDevices'], ['census', '#dockTabCensus', '#dockCensus'], ['compare', '#dockTabCompare', '#dockCompare'], ['diag', '#dockTabDiag', '#dockDiag']]) {
    $(tabId).setAttribute('aria-selected', String(name === tab)); $(tabId).tabIndex = name === tab ? 0 : -1; $(paneId).hidden = name !== tab;
  }
  remember('ya-esp32-sdr.docktab', tab);
  tracePanel.renderDevices(); drawCensus(); drawCompare(true); drawDiag(true);
}
$('#dockTabCensus').addEventListener('click', () => setDockTab('census'));
$('#dockTabCompare').addEventListener('click', () => setDockTab('compare'));
$('#dockTabDiag').addEventListener('click', () => setDockTab('diag'));

// ---- several boards compared on the packets they share (ui/correlate.js) ----
const signed = (v, digits = 1) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(digits));
const tunedOf = b => (b === rack.selected ? Number($('#freq').value) : b.settings?.frequency ?? b.stats.frequency ?? null);
/** What the Compare tab shows, as plain data: also what the downloaded file holds. No device address is in it. */
function comparison() {
  const { rows, offsets } = packets.pairs(), cov = packets.coverage(), ref = [...offsets.keys()].find(k => offsets.get(k).ms === 0 && !offsets.get(k).via.length) ?? null;
  return {
    reference: ref,
    boards: rack.boards.map(b => { const c = cov.boards.find(x => x.id === b.id), o = offsets.get(b.id), ck = b.clock.summary();
      return { id: b.id, device: b.device, label: b.label, kind: b.kind, tunedMHz: tunedOf(b), rateHz: (b === rack.selected ? settings().rate : b.settings?.rate) ?? null, decoded: c?.heard ?? 0, onlyHere: c?.only ?? 0,
        timing: b.timedBy, clock: ck, offsetMs: o ? +o.ms.toFixed(3) : null, offsetSpreadMs: o ? +o.spread.toFixed(3) : null, offsetVia: o?.via ?? null }; }),
    pairs: rows.map(r => { const carrier = tunedOf(rack.get(r.a) ?? {}) || null, f = r.freq.mid;
      const round = m => ({ n: m.n, mid: m.mid == null ? null : +m.mid.toFixed(3), spread: m.spread == null ? null : +m.spread.toFixed(3) });
      return { a: r.a, b: r.b, shared: r.n, levelDb: round(r.level), timeMs: round(r.time), clocksAllowMs: r.clocksAllowMs == null ? null : +r.clocksAllowMs.toFixed(2), frequencyKHz: round(r.freq), frequencyPpm: f == null || !carrier ? null : +pairPpm(f, carrier).toFixed(2), reading: levelReading(r) }; }),
    shared: cov.shared, unique: cov.unique, estimate: cov.estimate,
  };
}
let compareDrawn = 0;
function drawCompare(force = false) {
  const many = rack.size > 1 || packets.multi(); $('#dockTabCompare').hidden = !many;
  if (!many && !$('#dockCompare').hidden) { setDockTab('packets'); return; }
  if ($('#dockCompare').hidden || (!force && performance.now() - compareDrawn < 900)) return; compareDrawn = performance.now();
  const c = comparison(), cell = (tr, text, title) => { const td = document.createElement('td'); td.textContent = text; if (title) td.title = title; tr.appendChild(td); return td; };
  $('#cmpBoards').replaceChildren(...c.boards.map(b => {
    const tr = document.createElement('tr');
    cell(tr, b.id).style.color = boardColour(b.id); cell(tr, `${b.device ?? '—'}${b.label ? ` “${b.label}”` : ''}`); cell(tr, b.tunedMHz ? `${b.tunedMHz} MHz` : '—'); cell(tr, String(b.decoded)); cell(tr, String(b.onlyHere));
    cell(tr, b.timing === 'wire' ? 'the pulsing board\'s clock, over the wire' : b.timing === 'board' ? `board clock, ±${b.clock ? (b.clock.bestRoundTripMs / 2).toFixed(1) : '?'} ms` : b.timing ? `arrival, ±${ARRIVAL_UNCERTAINTY_MS} ms` : '—', clockNote(rack.get(b.id)));
    cell(tr, b.offsetMs == null ? 'not enough shared packets yet' : b.id === c.reference ? 'the reference' : `${signed(b.offsetMs, 2)} ms, steady to ±${b.offsetSpreadMs.toFixed(2)} ms${b.offsetVia.length > 1 ? ` (through ${b.offsetVia.slice(1).join(', ')})` : ''}`);
    const bd = rack.get(b.id), w = bd?.wireLink?.summary();
    cell(tr, wire.ref === b.id ? 'sends the pulses' : w ? `${signed(w.offsetUs / 1000, 3)} ms${w.residualUs != null ? `, fits to ${w.residualUs} µs` : ''}${w.ppm != null ? `, ${signed(w.ppm)} ppm` : ''} (${w.pulses} pulses)` : wire.ref ? 'no pulse seen' : '—');
    cell(tr, bd?.timed ? `${bd.timed.n}, starts ${Math.round(together.startLagUs(b.id))} µs after${bd.timed.late ? `, ${bd.timed.late} late` : ''}` : bd?.radio.hasWhen ? 'none yet' : 'firmware cannot');
    return tr;
  }));
  $('#cmpPairs').replaceChildren(...c.pairs.map(p => {
    const tr = document.createElement('tr'), pm = (m, unit, d = 1) => (m.mid == null ? '—' : `${signed(m.mid, d)} ${unit} ±${m.spread.toFixed(d)}`);
    cell(tr, `${p.b} against ${p.a}`); cell(tr, String(p.shared)); cell(tr, pm(p.levelDb, 'dB'));
    cell(tr, pm(p.timeMs, 'ms', 2), p.clocksAllowMs == null ? '' : `The two clocks by themselves allow ±${p.clocksAllowMs} ms.`);
    cell(tr, p.frequencyKHz.mid == null ? '—' : `${pm(p.frequencyKHz, 'kHz')}${p.frequencyPpm == null ? '' : ` (${signed(p.frequencyPpm)} ppm)`}`); cell(tr, p.reading).style.whiteSpace = 'normal';
    return tr;
  }));
  // the wire controls: boards that can pulse, and what the last pulse did
  const can = rack.boards.filter(b => b.connected && b.radio.hasWhen), ids = can.map(b => b.id).join(',');
  if ($('#wireRef').dataset.ids !== ids) { const keep = $('#wireRef').value; $('#wireRef').replaceChildren(...can.map(b => new Option(`${b.id} · ${b.device}`, b.id))); $('#wireRef').dataset.ids = ids; if (can.some(b => b.id === keep)) $('#wireRef').value = keep; }
  const stockable = rack.boards.filter(b => b.connected && b.kind === 'board' && !b.radio.hasWhen && b.radio.hasGpio);
  $('#wireStock').disabled = !can.length || !stockable.length;
  $('#wireOn').disabled = can.length < 2 && !(can.length === 1 && stockable.length && $('#wireStock').checked); if (wire.ref && !rack.get(wire.ref)) { $('#wireOn').checked = false; setWire(false); }
  $('#wireState').textContent = $('#wireOn').disabled ? (can.length === 1 && stockable.length ? 'One board can time a pulse here: check the box for the stock boards to use the wire with it.' : 'Needs two boards with the ya-esp32-sdr receiver build, or one and a board on stock firmware.') : wire.last ? wire.last.text : '';
  $('#cmpState').textContent = c.pairs.length ? `${c.shared} packets decoded by more than one board, of ${c.unique}.` : rack.size > 1 ? 'No packet has been decoded by two boards yet. Put two boards on one channel with a decoder on.' : 'One board connected.';
  $('#cmpReport').disabled = !c.pairs.length;
}
setInterval(() => { if (!document.hidden) drawCompare(); }, 1000);
$('#cmpClear').addEventListener('click', () => { packets.clearPairs(); log('[boards] comparisons started again'); drawCompare(true); });
$('#cmpReport').addEventListener('click', () => {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19), name = `ya-esp32-sdr-boards-${stamp}.json`;
  download(new Blob([JSON.stringify({ kind: 'ya-esp32-sdr-board-comparison', format: 1, addresses: 'none', made: new Date().toISOString(), page: document.querySelector('[data-build]')?.textContent ?? null, decoder: $('#decDecoder').value, ...comparison() }, null, 1)], { type: 'application/json' }), name);
  log(`[boards] ${name}: counts and differences between boards, no device address`);
});

// ---- census (ui/census.js): who is in range, who arrived, who left ----
census.join = recall('ya-esp32-sdr.censusJoin') === '1'; $('#censusJoin').checked = census.join;
{ const w = recall('ya-esp32-sdr.censusWindow'); if ([...$('#censusWindow').options].some(o => o.value === w)) $('#censusWindow').value = w; census.windowS = Number($('#censusWindow').value); }
const clock = t => new Date(t * 1000).toLocaleTimeString();
function censusEvents(events) {
  for (const e of events) logEvent('census', { event: e.kind, device: e.key, from: e.from, to: e.to, why: e.why, after_s: e.after_s, stayed_s: e.stayed_s });
  if (events.length) drawCensus();
}
let censusDrawn = 0;
function drawCensus(force = false) {
  if ($('#dockCensus').hidden || (!force && performance.now() - censusDrawn < 900)) return; censusDrawn = performance.now();
  const s = census.summary(), now = Date.now() / 1000;
  $('#censusLine').textContent = !s.addresses ? 'Nothing heard yet. Turn a decoder on.'
    : `${s.here} here now · ${census.join ? `${s.devices} device${s.devices === 1 ? '' : 's'} after joining, ${s.addresses} address${s.addresses === 1 ? '' : 'es'} in all (${s.joins} joined${s.waiting ? `, ${s.waiting} waiting to be judged` : ''})` : `${s.addresses} address${s.addresses === 1 ? '' : 'es'} heard, each counted as a device`} · ${s.arrived} arrived, ${s.left} left`;
  $('#censusBody').replaceChildren(...census.list().slice(0, 150).map(t => {
    const tr = document.createElement('tr'), cell = (...kids) => { const td = document.createElement('td'); td.append(...kids); tr.appendChild(td); return td; };
    if (!t.here) tr.className = 'gone';
    cell('#' + t.id);
    const addrs = document.createElement('div'); addrs.className = 'censusaddrs';
    t.keys.forEach((k, i) => { const row = document.createElement('div'); row.append(k); if (i > 0) { const u = document.createElement('button'); u.type = 'button'; u.className = 'small'; u.textContent = 'Unjoin'; u.title = 'These are not the same device: count this address as its own, and do not join it to this one again'; u.addEventListener('click', () => { const e = census.unjoin(k); if (e) { log(`[census] ${k} unjoined from device #${t.id}: counted as its own device, and not joined to it again`); censusEvents([e]); drawCensus(true); } }); row.append(' ', u); } addrs.append(row); });
    cell(addrs); cell(t.name || '—'); cell(t.type || '—'); cell(t.here ? 'yes' : 'gone'); cell(clock(t.first)); cell(agoText(now - t.last)); cell(String(t.count)); cell(String(t.visits));
    return tr;
  }));
  $('#censusEvents').replaceChildren(...census.events.slice(-60).reverse().map(e => {
    const li = document.createElement('li'); li.className = 'census-' + e.kind;
    li.textContent = `${clock(e.t)}  ` + (e.kind === 'arrived' ? `#${e.id} ${e.key} arrived` : e.kind === 'returned' ? `#${e.id} ${e.key} is back` : e.kind === 'left' ? `#${e.id} ${e.key} left: not heard for ${e.after_s} s` : e.kind === 'joined' ? `#${e.id} changed address, ${e.from} to ${e.to}: ${e.why}` : `${e.key} unjoined: now #${e.id}`);
    return li;
  }));
}
$('#censusJoin').addEventListener('change', () => { census.join = $('#censusJoin').checked; remember('ya-esp32-sdr.censusJoin', census.join ? '1' : '0'); log(`[census] joining changed addresses: ${census.join ? 'on, from now on' : 'off'}`); drawCensus(true); });
$('#censusWindow').addEventListener('change', () => { census.windowS = Number($('#censusWindow').value); remember('ya-esp32-sdr.censusWindow', $('#censusWindow').value); drawCensus(true); });
$('#censusClear').addEventListener('click', () => { census.clear(); census.refused.clear(); drawCensus(true); log('[census] started again'); });
// Nobody leaves while the page is not listening: paused or disconnected, the count stands still, and after a pause every device
// gets a full window to be heard again before it can be counted as gone.
let censusGrace = 0;
setInterval(() => { const now = Date.now() / 1000; if (session.connected && !session.paused && now >= censusGrace) censusEvents(census.tick(now)); drawCensus(); }, 1000);
$('#dockTabPackets').addEventListener('click', () => setDockTab('packets'));
$('#dockTabDevices').addEventListener('click', () => setDockTab('devices'));
function setDockOpen(open) {
  $('#dockBody').hidden = !open;
  $('#dockCollapse').textContent = open ? 'Collapse' : 'Expand'; $('#dockCollapse').setAttribute('aria-expanded', String(open));
  remember('ya-esp32-sdr.dock', open ? 'open' : 'closed');
}
$('#dockCollapse').addEventListener('click', () => setDockOpen($('#dockBody').hidden));
setDockTab(recall('ya-esp32-sdr.docktab') || 'packets');
setDockOpen(recall('ya-esp32-sdr.dock') !== 'closed');
setWorkspace(recall('ya-esp32-sdr.workspace') === 'trace' ? 'trace' : 'windows');
$('#rate').addEventListener('change', () => { spectrum.reset(); packets.refreshHint(); log(`span → ${Number($('#rate').value) / 1e6} MHz`); });
$('#bw').addEventListener('change', () => log(`analog filter → ${$('#bw').value === 'auto' ? 'auto' : $('#bw').value + ' MHz'}`));
$('#win').addEventListener('change', () => { spectrum.reset(); log(`FFT window → ${$('#win').selectedOptions[0].textContent}`); });
$('#iqcorrect').addEventListener('change', () => { spectrum.reset(); log(`I/Q imbalance correction ${$('#iqcorrect').checked ? 'on (spectrum only; scatter stays raw)' : 'off'}`); });

// ---- spectrum export ----
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
$('#specCsv').addEventListener('click', () => {
  const csv = spectrum.traceCsv();
  if (!csv) { log('⚠ no trace yet'); return; }
  download(new Blob([csv], { type: 'text/csv' }), `ya-esp32-sdr-spectrum-${stamp()}.csv`);
  log('[export] spectrum CSV');
});
$('#specPng').addEventListener('click', () => {
  const src = $('#spectrum');
  // Compose on a solid background so the transparent plot is legible on its own.
  const out = document.createElement('canvas'); out.width = src.width; out.height = src.height;
  const c = out.getContext('2d');
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim() || '#0b0e13';
  c.fillRect(0, 0, out.width, out.height); c.drawImage(src, 0, 0);
  out.toBlob(b => { download(b, `ya-esp32-sdr-spectrum-${stamp()}.png`); log('[export] spectrum PNG'); });
});

// ---- amplitude calibration ----
$('#levelUnit').addEventListener('change', () => { Cal.dbm = $('#levelUnit').value === 'dbm'; log(`level units → ${Cal.unit()}${Cal.dbm ? ` (offset ${Cal.offset.toFixed(1)} dB)` : ''}`); });
$('#calOffset').addEventListener('change', () => { Cal.offset = Number($('#calOffset').value) || 0; });
$('#calFromPeak').addEventListener('click', () => {
  if (lastPeakDbfs == null) { log('⚠ no peak yet — connect and let it run, then calibrate'); return; }
  const off = Cal.calibrate(lastPeakDbfs, Number($('#calKnown').value));
  $('#calOffset').value = off.toFixed(1); $('#levelUnit').value = 'dbm';
  log(`calibrated: peak ${lastPeakDbfs.toFixed(1)} dBFS = ${Number($('#calKnown').value)} dBm → offset ${off.toFixed(1)} dB`);
});
$('#gain').addEventListener('input', () => { $('#gainval').textContent = $('#gain').value; });
$('#agc').addEventListener('change', () => { $('#gain').disabled = $('#agc').checked; });
// ---- the control strip folds to one line ----
let stripAuto = false;       // folded by a follow, not by hand: unfolds again when the follow ends
const stripFolded = () => $('#stripBody').hidden;
function stripLine() {
  const s = settings(), dec = $('#decDecoder'), gateSel = $('#gate');
  return [`${s.frequency} MHz`, `${s.rate / 1e6} MS/s`, s.gainMode === 'HARDWARE' ? 'hardware AGC' : `gain ${s.gain}`,
    gateSel.value !== 'all' ? 'send: ' + gateSel.selectedOptions[0].textContent : null, dec.value !== 'off' ? dec.selectedOptions[0].textContent + ($('#decAuto').checked ? ', hopping' : '') : 'decoder off'].filter(Boolean).join(' · ');
}
function foldStrip(fold) {
  $('#stripBody').hidden = fold; $('#stripSummary').hidden = !fold; $('#stripToggle').setAttribute('aria-label', fold ? 'Show the sidebar' : 'Hide the sidebar'); $('#stripToggle').setAttribute('aria-expanded', String(!fold));
  if (fold) $('#stripSummary').textContent = stripLine();
  dispatchEvent(new Event('resize'));
}
$('#stripToggle').addEventListener('click', () => { stripAuto = false; foldStrip(!stripFolded()); remember('ya-esp32-sdr.stripFolded', stripFolded() ? '1' : '0'); });
if (recall('ya-esp32-sdr.stripFolded') === '1') foldStrip(true);

// ---- jump to a band: the presets, and the bands added under Check hardware on the Firmware page ----
function fillBands() {
  let mine = []; try { const v = JSON.parse(recall('ya-esp32-sdr.hwbands')); if (Array.isArray(v)) mine = v.filter(b => b && Number.isInteger(b.first) && Number.isInteger(b.last) && b.last > b.first); } catch { /* none */ }
  const seen = new Set(), family = session.radio?.family, all = [...mine, ...BAND_PRESETS].filter(b => { const k = `${b.first}-${b.last}`; if (seen.has(k)) return false; seen.add(k); return true; });
  $('#bandJump').replaceChildren(new Option('Choose a band…', ''), ...all.map(b => {
    const mid = Math.round((b.first + b.last) / 2), known = family ? receives(family, mid) : null;
    const o = new Option(`${String(b.name || 'band').slice(0, 44)} · ${b.first} to ${b.last} MHz${known === false ? ' (outside this chip\'s measured range)' : ''}`, mid); return o;
  }));
}
$('#bandJump').addEventListener('change', () => {
  const mhz = Number($('#bandJump').value); $('#bandJump').value = ''; if (!mhz) return;
  if ($('#decAuto').checked && $('#decDecoder').value !== 'off') { $('#decAuto').checked = false; $('#decAuto').dispatchEvent(new Event('change')); log('[tune] channel hopping stopped: a band was chosen by hand'); }
  tuneTo(mhz);
});
fillBands();

// ---- board health, in the top bar (XW_HEALTH? of the ya-esp32-sdr receiver build) ----
// Read when asked. "Keep reading" asks every 30 s; it is off until checked, because each reading uses the chip's temperature sensor.
let healthTimer = null, healthBusy = false;
function boardChipReset() {
  const can = !!session.radio?.hasHealth; clearInterval(healthTimer); healthTimer = null;
  $('#boardChip').hidden = !can; $('#boardChip').textContent = 'Board health'; $('#boardChip').className = 'small boardchip'; $('#boardHealth').hidden = true; $('#boardChip').setAttribute('aria-expanded', 'false');
  $('#boardHealthPoll').checked = recall('ya-esp32-sdr.healthPoll') === '1';
  if (can && $('#boardHealthPoll').checked) { readBoardHealth(); healthTimer = setInterval(readBoardHealth, 30000); }
}
async function readBoardHealth() {
  const radio = session.radio; if (!radio?.hasHealth || healthBusy || !session.connected) return;
  healthBusy = true;
  try {
    const h = await radio.boardHealth(), f = healthFindings(h), worst = f.some(x => x.level === 'fail') ? 'fail' : f.some(x => x.level === 'warn') ? 'warn' : 'ok';
    $('#boardChip').textContent = `${typeof h.temp_c === 'number' ? h.temp_c.toFixed(0) + ' °C' : 'board'} · ${worst === 'ok' ? 'ok' : worst === 'warn' ? 'look' : 'problem'}`; $('#boardChip').className = 'small boardchip chip-' + worst;
    $('#boardHealthList').replaceChildren(...f.map(x => { const li = document.createElement('li'); li.className = 'diag-' + x.level; const m = document.createElement('span'); m.className = 'mark'; m.textContent = { ok: '✔', warn: '!', fail: '✖', info: '·' }[x.level]; li.append(m, ' ' + x.text); return li; }));
  } catch (e) { if (e.code !== 'INTERRUPTED') { $('#boardChip').textContent = 'health: no answer'; $('#boardChip').className = 'small boardchip chip-warn'; log('⚠ board health: ' + e.message); } }
  healthBusy = false;
}
$('#boardChip').addEventListener('click', () => { const open = $('#boardHealth').hidden; $('#boardHealth').hidden = !open; $('#boardChip').setAttribute('aria-expanded', String(open)); if (open) readBoardHealth(); });
$('#boardHealthRead').addEventListener('click', readBoardHealth);
$('#boardHealthClose').addEventListener('click', () => { $('#boardHealth').hidden = true; $('#boardChip').setAttribute('aria-expanded', 'false'); });
$('#boardHealthPoll').addEventListener('change', () => {
  const on = $('#boardHealthPoll').checked; remember('ya-esp32-sdr.healthPoll', on ? '1' : '0'); clearInterval(healthTimer); healthTimer = on ? setInterval(readBoardHealth, 30000) : null; if (on) readBoardHealth();
});

// ---- one line that says what the page is doing ----
function activityText() {
  if (!session.connected || !session.radio) return '';
  const s = settings(), parts = [];
  if (session.paused) parts.push('Paused: the connection is open and nothing is being captured');
  else if (held) parts.push('Holding one capture: the spectrum, time domain and I/Q are frozen on it, the rest is live');
  else {
    const mode = $('#gate').value, gating = !!session.radio.hasGate && mode !== 'all' && !/^pin-/.test(mode);
    parts.push(session.replay ? 'Replaying a recording' : session.simulated ? 'Simulated board' : gating && (s.gainMode !== 'HARDWARE' ? (session.board?.gateCal ?? { ceilings: [], bests: [] }).ceilings.length < GATE_CALIBRATION : (session.board?.gateCal ?? { ceilings: [], bests: [] }).bests.length < FLAG_PROBES) ? `Measuring the quiet air on ${s.frequency} MHz before waiting for a signal`
      : gating ? `Waiting on the board for ${mode === 'rise' ? 'a signal that starts' : 'a signal'} on ${s.frequency} MHz` : `Capturing on ${s.frequency} MHz at ${s.rate / 1e6} MS/s`);
  }
  if ($('#decDecoder').value !== 'off') parts.push(`decoding ${$('#decDecoder').selectedOptions[0].textContent}${$('#decAuto').checked && !session.replay && !session.simulated ? ', hopping channels' : ''}`);
  if (follower.active) parts.push(`following ${follower.key}`);
  if ($('#pktFilter').value.trim()) parts.push('filter on');
  if (rack.size > 1) parts.push(`${rack.size} boards connected, the views on ${rack.selected.id}`);
  return parts.join(' · ');
}
setInterval(() => { const t = activityText(); if ($('#activity').textContent !== t) $('#activity').textContent = t; if (stripFolded()) { const l = stripLine(); if ($('#stripSummary').textContent !== l) $('#stripSummary').textContent = l; } }, 500);

// ---- keys ----
// Only when nothing that takes typing or its own keys has the focus.
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  const el = e.target, busy = el instanceof Element && el.closest('input, textarea, select, button, a, summary, [role="tab"], [contenteditable], canvas[tabindex], tr[tabindex]');
  if (e.key === '/' && !(el instanceof Element && el.closest('input, textarea, [contenteditable]'))) { e.preventDefault(); setDockTab('packets'); $('#pktFilter').focus(); $('#pktFilter').select(); return; }
  if (busy) return;
  if (e.key === ' ' && session.connected) { e.preventDefault(); setPaused(!session.paused); }
  else if (e.key === 'f' || e.key === 'F') { if (follower.active) stopFollow(); else { const p = selectionPacket(); if (p) startFollow(p); else log('[follow] nothing to follow yet: no packet is selected or decoded'); } }
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && follower.active && track.size) { e.preventDefault(); const pt = track.step(packets.selected(), e.key === 'ArrowLeft' ? -1 : 1); if (pt) packets.select(pt.packet); }
  else if (e.key === 'Escape' && packets.selected()) packets.select(null);
});

initMinimise(document, () => { dispatchEvent(new Event('resize')); redrawHeld(); drawTrack(); });

// ---- Track: the followed device over time (ui/track.js) ----
// What can be measured from a packet is measured when it arrives, while its capture is still in memory.
function measurePacket(p) {
  const frame = bursts.get(p.burst); let offsetKHz = null, errDb = null, trail = null, ofdm = false, more = { devKHz: null, riseUs: null, fallUs: null };
  if (frame) {
    const o = p.decoder === 'wifi-ofdm' ? ofdmPoints(frame, p) : null;
    if (o) { ofdm = true; offsetKHz = o.sub.cfoHz != null ? o.sub.cfoHz / 1000 : null; errDb = o.sub.evmDb; trail = thin(o.iq); }
    else if (p.phy && p.phy !== '1M') { /* the sample views and measurements are for 1 Msym/s; a faster packet has its level only */ }
    else { const r = packetSamples(frame, p); if (r) { ({ offsetKHz, errDb } = measure(r, p.crcOk === true)); trail = thin(r.iq); const nom = nominalFor(p.decoder); more = packetShape(r, { fsk: nom.fsk, symbolRate: nom.symbolRate }); } }   // deviation and power ramp, for the device report
  }
  return { t: p.t, level: p.rssiDbfs ?? null, offsetKHz, errDb, ...more, packet: p, trail, ofdm };
}
function trackPacket(p) {
  // aiming: every packet of the followed device moves the mark, and one that fell inside an aimed capture counts as caught
  if (aim.all && p.board !== aim.board) aimCaught(p.board, p.tc);
  if (aim.model && p.boardUs != null && p.board === aim.board) { aim.model.note(p.boardUs); const k = aim.recent.findIndex(w => p.boardUs >= w.at && p.boardUs <= w.at + w.window); if (k >= 0) { aim.model.caught++; aim.recent.splice(k, 1); } }       // the decoder answers after the next capture has been asked for, so the last few aimed captures are remembered
  watch(track.add(measurePacket(p)), false); drawTrack();
}

// ---- possible causes (ui/hints.js): what else was going on when a flag was raised ----
// The receiver's own settings are the first suspect, so the last change made by hand is remembered.
let lastSetting = null;
for (const [id, what] of [['#freq', 'frequency'], ['#rate', 'sample rate'], ['#bw', 'filter'], ['#gain', 'gain'], ['#agc', 'gain mode'], ['#gate', 'Send mode']]) $(id).addEventListener('change', () => { lastSetting = { t: Date.now() / 1000, what }; });
function causeOf(f) {
  if (!follower.active) return null;
  const now = Date.now() / 1000, i = f.point ? track.indexOf(f.point.packet) : -1, n = f.n || 5;
  const began = f.kind === 'quiet' ? (track.points.at(-1)?.t ?? now) : i >= 0 ? track.points[Math.max(0, i - n + 1)].t : f.t, span = Math.min(30, Math.max(5, now - began));
  const lv = (a, b) => { const v = track.points.slice(Math.max(0, a), Math.max(0, b)).map(p => p.level).filter(x => x != null).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
  const before = i >= 0 ? lv(i - n + 1 - 15, i - n + 1) : null, after = i >= 0 ? lv(i - n + 1, i + 1) : null;
  // a silence is judged by its most recent part: packets still in the decoder's queue arrive for a moment after the last one that counted
  let others = othersAround(book.list(), follower.target.keys, began, span), recentS = null;
  if (f.kind === 'quiet') { recentS = Math.max(3, Math.min(10, (now - began) / 2)); const late = othersAround(book.list(), follower.target.keys, now - recentS, recentS); others = { ...others, after: late.before }; }
  return explain(f, { others, paused: session.paused, recentS, settingsAgoS: lastSetting ? began - lastSetting.t >= -1 ? Math.max(0, began - lastSetting.t) : null : null, settingsWhat: lastSetting?.what,
    levelDelta: before != null && after != null ? after - before : null, newAddress: follower.target.pending.size > 0 });
}
/** A first answer at once, and a better one a little later, when there is something on the far side of the change to compare with. */
function hint(f) {
  const set = late => { const h = causeOf(f); if (!h || h.cause === f.cause) return; f.cause = h.cause; drawFlags(); if (late || f.kind === 'quiet' || !/^Not enough/.test(h.cause)) { log('[flag] possible cause: ' + h.cause); logEvent('cause', { device: follower.key, lane: f.lane, flag: f.kind, cause: h.cause, evidence: h.evidence }); } };
  set(false);
  // only a change has a far side worth waiting for; a silence is explained by the moment it was noticed
  if (f.kind === 'step' || f.kind === 'away') setTimeout(() => { if (follower.active && watcher.flags.includes(f)) set(true); }, 15000);
}

// ---- the log (ui/eventlog.js): what was followed and flagged, one line per event ----
const logFlag = f => logEvent('flag', { device: follower.key, lane: f.lane, flag: f.kind, from: f.from, to: f.to, delta: f.delta, spreads: f.spreads, baseline: f.baseline, packets: f.n, text: f.text });
function showLog() {
  $('#evlogDownload').disabled = !eventLog; $('#evlogReal').disabled = logging;
  $('#evlogState').textContent = !eventLog ? '' : eventLog.failed ? `The file could not be written (${eventLog.failed}). The log is still in memory: download it.`
    : `${eventLog.count} event${eventLog.count === 1 ? '' : 's'}${logging ? '' : ', stopped'} · ${eventLog.real ? 'real addresses: keep it private' : 'addresses as stand-ins'} · ${eventLog.sink ? 'added to ' + eventLog.sink.name : 'in memory until downloaded'}`;
}
$('#evlogOn').addEventListener('change', async () => {
  if (!$('#evlogOn').checked) { logEvent('log-stop', {}); logging = false; await eventLog?.flush(); showLog(); log('[log] stopped'); return; }
  const s = settings();
  eventLog = new EventLog({ real: $('#evlogReal').checked, meta: { page: VERSION, board: session.radio?.deviceName || null, board_label: session.radio?.label || null, source: session.replay ? 'recording' : session.simulated ? 'simulator' : session.connected ? 'board' : 'none',
    frequency_mhz: s.frequency, rate_hz: s.rate, decoder: $('#decDecoder').value, flags: $('#anomSens').value } });
  logging = true;
  { const d = new Date(), pad = n => String(n).padStart(2, '0'); eventLog.stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`; }
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: `ya-esp32-sdr-log-${eventLog.stamp}.jsonl`, types: [{ description: 'Event log (JSON Lines)', accept: { 'application/x-ndjson': ['.jsonl'] } }] });
      await eventLog.toFile(handle);
    } catch (e) { if (e.name !== 'AbortError') log('⚠ [log] ' + e.message); log('[log] no file chosen: the log is kept in memory, download it before closing the page'); }
  }
  if (follower.active) { const f = follower.summary(Date.now() / 1000); logEvent('follow', { device: f.key, name: f.name, type: f.type, carry: follower.carry, already: true }); }
  log(`[log] started, ${eventLog.real ? 'with real addresses' : 'addresses as stand-ins'}${eventLog.sink ? ', into ' + eventLog.sink.name : ''}`); showLog();
});
$('#evlogDownload').addEventListener('click', () => {
  if (!eventLog) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([eventLog.text()], { type: 'application/x-ndjson' }));
  a.download = `ya-esp32-sdr-log-${eventLog.stamp}.jsonl`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
setInterval(() => { if (eventLog?.sink) eventLog.flush().then(() => { if (eventLog.failed) showLog(); }); }, 5000);
addEventListener('pagehide', () => { eventLog?.flush(); });

// ---- flags for interest (ui/anomaly.js): the followed device against its own recent past, and against a frozen baseline ----
const anomOn = () => $('#anomSens').value !== 'off';
/** Give a track point to the watcher. learn: history being filled in, so nothing is flagged. */
function watch(pt, learn) {
  if (!anomOn()) return;
  const raised = watcher.add({ t: pt.t, level: pt.level, offsetKHz: pt.offsetKHz, errDb: pt.errDb, gapS: pt.gapS, seq: PACKET_FIELDS.seq.get(pt.packet) }, learn);
  for (const f of raised) { f.point = pt; if (!learn) { log('[flag] ' + f.text); logFlag(f); hint(f); } }
  if (raised.length && !learn) drawFlags();
}
/** Start the watcher afresh on whatever the track holds: nothing in it is flagged, it is what "normal" starts from. */
function rewatch() { watcher.reset(); for (const pt of track.points) watch(pt, true); drawFlags(); }
function drawFlags() {
  const flags = watcher.flags;
  $('#anomHead').hidden = !flags.length; $('#anomCount').textContent = `${flags.length} flag${flags.length === 1 ? '' : 's'} for interest`;
  $('#anomList').replaceChildren(...flags.slice(-40).reverse().map(f => {
    const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button'; b.className = 'linklike';
    b.textContent = `${new Date(f.t * 1000).toLocaleTimeString()}  ${f.text}`; b.disabled = !f.point; b.addEventListener('click', () => trackSelect(f.point));
    li.append(b); if (f.cause) { const c = document.createElement('div'); c.className = 'anomcause'; c.textContent = 'Possible cause: ' + f.cause; li.append(c); }
    return li;
  }));
  drawTrack();
}
function fillBaselines() {
  $('#anomBase').replaceChildren(new Option('recent only', ''), ...watcher.baselines.map(b => new Option(b.name, b.name)));
  $('#anomBase').value = watcher.inUse?.name || ''; $('#anomExport').disabled = !watcher.inUse;
  remember('ya-esp32-sdr.baselines', JSON.stringify(watcher.baselines));
}
try { for (const b of JSON.parse(recall('ya-esp32-sdr.baselines') || '[]')) watcher.load(b); } catch { /* none kept, or not readable */ }
{ const s = recall('ya-esp32-sdr.anomSens'); if (['off', 'low', 'medium', 'high'].includes(s)) $('#anomSens').value = s; if (anomOn()) watcher.sensitivity = $('#anomSens').value; }
fillBaselines();
$('#anomSens').addEventListener('change', () => { remember('ya-esp32-sdr.anomSens', $('#anomSens').value); if (anomOn()) { watcher.sensitivity = $('#anomSens').value; if (!watcher.points.length) rewatch(); } else { watcher.reset(); drawFlags(); } log(`[flag] flags for interest: ${$('#anomSens').value}`); });
$('#anomFreeze').addEventListener('click', () => {
  if (!follower.active || !anomOn()) { log('[flag] follow a device, with Flags on, before freezing a baseline'); return; }
  const name = (prompt('A name for this baseline (what is normal for this device right now):', `baseline ${watcher.baselines.length + 1}`) || '').trim(); if (!name) return;
  const b = watcher.freeze(name, { device_type: follower.summary(Date.now() / 1000)?.type || '' });
  if (!b) { log('[flag] not enough packets yet for a baseline: 15 are needed'); return; }
  fillBaselines(); log(`[flag] baseline "${b.name}" frozen from the last ${b.packets} packets, and in use`); logEvent('baseline', { action: 'frozen', baseline: b.name, device: follower.key, lanes: b.lanes });
});
$('#anomBase').addEventListener('change', () => { watcher.use($('#anomBase').value || null); fillBaselines(); logEvent('baseline', { action: 'in use', baseline: watcher.inUse?.name || null }); log(`[flag] comparing against ${watcher.inUse ? `the baseline "${watcher.inUse.name}" as well as the recent past` : 'the recent past only'}`); });
$('#anomExport').addEventListener('click', () => {
  const b = watcher.inUse; if (!b) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(b, null, 1) + '\n'], { type: 'application/json' }));
  a.download = `ya-esp32-sdr-baseline-${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'baseline'}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#anomImport').addEventListener('click', () => $('#anomFile').click());
$('#anomFile').addEventListener('change', async () => {
  const file = $('#anomFile').files[0]; $('#anomFile').value = ''; if (!file) return;
  try { const b = watcher.load(JSON.parse(await file.text())); fillBaselines(); log(`[flag] baseline "${b.name}" added; choose it under "against" to use it`); } catch (e) { log('⚠ ' + (e instanceof SyntaxError ? 'That file is not JSON.' : e.message)); }
});
$('#anomClear').addEventListener('click', () => { watcher.flags = []; drawFlags(); });
/** The scatter's trail: earlier packets of the followed device, when asked for and comparable (OFDM subcarriers and plain samples are not mixed). */
function trailFor(p, ofdm) {
  if (!follower.active || !$('#iqTrail').checked || track.indexOf(p) < 0) return null;
  const i = track.indexOf(p), g = track.points.slice(Math.max(0, i - 30), i).filter(x => x.trail && x.ofdm === ofdm).map(x => x.trail);
  return g.length ? g : null;
}
function drawTrack() {
  if (trackQueued) return; trackQueued = true;
  requestAnimationFrame(() => {
    trackQueued = false;
    const canvas = $('#trackView'); if (!canvas.clientWidth || !canvas.clientHeight) return;          // the view is not in a window
    const ctx = canvas.getContext('2d'), { W, H } = fit(canvas, ctx), sel = packets.selected();
    trackLayout = track.draw(ctx, W, H, { now: Date.now() / 1000, windowS: Number($('#trackWindow').value), selected: sel, flags: watcher.flags,
      colors: { text: cssVar('--text'), muted: cssVar('--muted'), grid: cssVar('--grid'), accent: cssVar('--accent'), panel: cssVar('--panel'), band: cssVar('--accent-dim'), flag: cssVar('--yellow') || '#d39a1c' } });
    const pt = track.points[track.indexOf(sel)] || null, shown = trackLayout.points.length;
    const val = (l, x) => x[l.key] == null ? null : `${l.label} ${x[l.key].toFixed(l.digits)} ${l.key === 'level' ? ($('#peakUnit').textContent.replace('peak ', '') || 'dB') : l.unit}`;
    $('#trackreadout').textContent = !follower.active ? 'Follow a device (open a packet and press Follow this device) to see each of its packets here over time.'
      : pt ? `Selected: packet ${track.indexOf(sel) + 1} of ${track.size}, ${agoText(Date.now() / 1000 - pt.t)}. ${LANES.map(l => val(l, pt)).filter(Boolean).join(' · ')}.${bursts.has(pt.packet.burst) ? '' : ' Its capture is no longer in memory, so the other views cannot show it.'} Esc or Newest goes back to following the newest.`
      : `${follower.key}: ${shown} of ${track.size} packet${track.size === 1 ? '' : 's'} in this window. Click a point to look at that packet; left and right arrows step.`
        + (track.size && !track.points.some(x => x.offsetKHz != null) ? ' Offset and I/Q error need the packet to stand out from the noise on its channel; none has yet.' : '');
  });
}
function trackSelect(pt) { if (!pt) return; packets.select(pt.packet); $('#trackView').focus({ preventScroll: true }); }
$('#trackView').addEventListener('click', e => { if (!trackLayout) return; const r = $('#trackView').getBoundingClientRect(); trackSelect(Track.pick(trackLayout, e.clientX - r.left)); });
$('#trackView').addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); trackSelect(track.step(packets.selected(), e.key === 'ArrowLeft' ? -1 : 1)); }
  else if (e.key === 'Escape') packets.select(null);
});
$('#trackPrev').addEventListener('click', () => trackSelect(track.step(packets.selected(), -1)));
$('#trackNext').addEventListener('click', () => trackSelect(track.step(packets.selected(), 1)));
$('#trackNewest').addEventListener('click', () => packets.select(null));
$('#trackWindow').addEventListener('change', drawTrack);
$('#iqTrail').addEventListener('change', () => refreshSelection());
new ResizeObserver(drawTrack).observe($('#trackView'));

// ---- Follow: one device singled out (ui/follow.js) ----
// The packet table and the Selection views then show only its packets. The spectrum, the waterfall and the live views of
// every capture are not touched: Follow adds a way of looking, it does not take one away.
follower.carry = recall('ya-esp32-sdr.followCarry') === '1';
$('#followCarry').checked = follower.carry;
function drawFollow() {
  const s = follower.summary(Date.now() / 1000);
  $('#followBar').hidden = !s; if (!s) return;
  $('#followText').textContent = [s.key + (s.name ? ` “${s.name}”` : ''), s.type, s.channels.length ? 'ch ' + s.channels.join(' ') : null, `${s.count} packet${s.count === 1 ? '' : 's'}`,
    'last ' + agoText(s.agoS), s.gapS != null ? `usually every ${s.gapS < 10 ? s.gapS.toFixed(1) : Math.round(s.gapS)} s or less` : null,
    s.carried ? `address changed ${s.carried} time${s.carried === 1 ? '' : 's'} (${s.keys.length} addresses)` : null].filter(Boolean).join(' · ');
  const quiet = s.count > 1 && s.agoS > Math.max(10, 5 * (s.gapS ?? 0));
  $('#followCarry').disabled = !s.canCarry; $('#followCarryLabel').classList.toggle('off', !s.canCarry);
  $('#followTune').disabled = s.mhz == null || session.replay || session.simulated;
  $('#followNote').textContent = (quiet ? 'Quiet for a while: it may be out of range, on another channel, or using a new address. ' : '')
    + (!s.canCarry ? `Carry over is not offered: ${s.whyNotCarry}.` : quiet && !follower.carry ? 'Check "carry over" to let the follow move to a changed address.' : '');
}
function noteFollow(p) {
  if (!follower.active) return;
  const r = follower.note(p, key => book.get(key)?.last ?? null);          // the device list has not seen this packet yet: "last" is before it
  if (r.carried) { log(`[follow] carried over from ${r.carried.from} to ${r.carried.to}: ${r.carried.why}`); logEvent('carry', { from: r.carried.from, to: r.carried.to, why: r.carried.why }); queueMicrotask(() => { packets.rebuild(); drawFollow(); track.clear(); for (const q of packets.where(x => follower.owns(x))) track.add(measurePacket(q)); rewatch(); drawTrack(); }); }
}
function startFollow(p) {
  follower.start(p); packets.select(null); packets.rebuild(); drawFollow();
  if (!stripFolded()) { foldStrip(true); stripAuto = true; }                // more room for the views while one device is watched
  track.clear(); for (const q of packets.where(x => follower.owns(x))) track.add(measurePacket(q));      // what is already known of it
  rewatch(); drawTrack(); refreshSelection();
  log(`[follow] ${follower.key}: the packet table and the Selection views show only this device. The live views are unchanged.`);
  logEvent('follow', { device: follower.key, name: p.fields?.name || null, type: p.type || '', channel: p.channel ?? null, carry: follower.carry });
}
function stopFollow(silent) {
  if (!follower.active) return;
  { const f = follower.summary(Date.now() / 1000); logEvent('follow-stop', { device: f.key, addresses: f.keys, packets: f.count, flags: watcher.flags.length }); }
  follower.stop(); track.clear(); watcher.reset(); drawFlags(); drawTrack(); drawFollow(); packets.rebuild(); refreshSelection();
  if (stripAuto) { foldStrip(false); stripAuto = false; } if (!silent) log('[follow] stopped: every device is shown again');
}
function followAction(p) {
  const mine = follower.active && follower.owns(p);
  return mine ? { text: 'Stop following', run: () => stopFollow(), title: 'Show every device again' }
    : { text: 'Follow this device', run: () => startFollow(p), title: 'Show only this device in the packet table and the Selection views. The live views stay as they are.' };
}
$('#followStop').addEventListener('click', () => stopFollow());
$('#followCarry').addEventListener('change', () => { follower.carry = $('#followCarry').checked; remember('ya-esp32-sdr.followCarry', follower.carry ? '1' : '0'); log(`[follow] carry over when the address changes: ${follower.carry ? 'on' : 'off'}`); drawFollow(); });
$('#followTune').addEventListener('click', () => {
  const s = follower.summary(Date.now() / 1000); if (!s || s.mhz == null) return;
  if ($('#decAuto').checked) { $('#decAuto').checked = false; $('#decAuto').dispatchEvent(new Event('change')); }
  tuneTo(s.mhz);
  if (session.radio?.hasGate && $('#gate').value === 'all') { $('#gate').value = 'rise'; $('#gate').dispatchEvent(new Event('change')); }
  log(`[follow] tuned to ${s.mhz} MHz and staying there${session.radio?.hasGate ? '; sending only captures where a signal starts' : ''}`);
});
$('#followViews').addEventListener('click', () => {
  for (const [id, v] of [['#iqMode', 'packet'], ['#tdSource', 'selected']]) if ($(id).value !== v && !($(id).value === 'ofdm' && id === '#iqMode')) { $(id).value = v; $(id).dispatchEvent(new Event('change')); }
  log('[follow] the I/Q scatter and the time domain now show this device\'s packets (Selection). Set them back to Live in each view.');
});
setInterval(() => { if (follower.active) { drawFollow(); drawTrack(); if (anomOn()) { const f = watcher.tick(Date.now() / 1000); if (f) { f.point = track.points.at(-1) || null; log('[flag] ' + f.text); logFlag(f); hint(f); drawFlags(); } } } }, 1000);

$('#gate').addEventListener('change', () => { resetGate(); showGate($('#gate').value === 'all' ? '' : 'Waiting for a signal…'); });
$('#hold').addEventListener('change', () => { spectrum.resetHold(); $('#holdreset').disabled = $('#hold').value === 'live'; });
$('#holdreset').addEventListener('click', () => spectrum.resetHold());

// ---- console: commands, pause, interrupt, reset ----
// Commands queue behind the capture in flight (radio.send is exclusive with
// capture), so the reply printed is this command's, not a capture header.
// Returns true when the command went out, which clears the box.
async function sendCommand(cmd) {
  const radio = session.radio;
  if (!radio) { log('(connect a board first)'); return false; }
  if (session.simulated) { log('(simulator: commands are not sent)'); return false; }
  log('→ ' + cmd);
  try {
    const { lines, reapplied } = await radio.send(cmd);
    for (const l of lines) log('← ' + l);
    if (reapplied) log('(the page re-applies its own controls on the next capture)');
    return true;
  } catch (e) { log(e.code === 'INTERRUPTED' ? `(${cmd}: abandoned by Interrupt, no reply)` : '⚠ ' + e.message); return false; }
}

// Header of the downloaded console log: enough to read the file on its own.
function describeSession() {
  const radio = session.radio;
  return [
    `yet-another-esp32-sdr v${VERSION} console log`,
    `saved: ${new Date().toISOString()}`,
    `browser: ${navigator.userAgent}`,
    `source: ${!session.connected ? 'not connected' : session.replay ? 'recording' : session.simulated ? 'simulator' : 'board'} (${$('#status').textContent})`,
    ...(radio?.identity ? [`firmware: ${radio.identity}`] : []),
    `captures: ${session.paused ? 'paused' : 'running'}`,
    `settings: ${JSON.stringify(settings())}`,
  ];
}

function setPaused(paused, quiet = false) {
  if (session.paused === paused) return;
  session.paused = paused;
  if (!paused) censusGrace = Date.now() / 1000 + census.windowS;
  $('#capPause').textContent = paused ? 'Resume captures' : 'Pause captures';
  $('#capPause').setAttribute('aria-pressed', String(paused));
  if (!quiet) log(paused ? '[link] captures paused: the connection stays open and the link is quiet' : '[link] captures resumed');
}
$('#capPause').addEventListener('click', () => setPaused(!session.paused));

const liveBoard = () => session.connected && !session.simulated && !session.replay;
async function linkLost(radio, e) {
  if (!radio.failed) return false;
  const lost = rack.of(radio); if (lost) await stop(true, lost);
  if (!rack.selected) setStatus('Disconnected: ' + e.message, false);      // with other boards connected the page has moved to one of them
  return true;
}

// ---- hardware self-test (Diagnostics tab) ----
// The page's loop is paused while the test owns the radio, except for the one
// step that measures the loop itself. Afterwards the board's limits are read
// again (the test resets it) and captures continue with the page's settings.
selfTest = initSelfTest({
  log, session,
  run: async (options, progress, cancelled) => {
    const radio = session.radio, wasPaused = session.paused;
    const others = rack.boards.filter(b => b !== rack.selected && !b.paused); for (const b of others) b.paused = true;   // the test times the link: the other boards stay off it meanwhile
    setPaused(true, true);
    try {
      return await runSelfTest({
        radio, session, settings, options, progress, cancelled, version: VERSION,
        pageRate: async seconds => {
          const from = captureSeq, t0 = performance.now();
          setPaused(false, true); await new Promise(r => setTimeout(r, seconds * 1000)); setPaused(true, true);
          return { captures: captureSeq - from, seconds: +((performance.now() - t0) / 1000).toFixed(2), decoder: $('#decDecoder').value, windows: panes.layout };
        },
      });
    } finally {
      for (const b of others) b.paused = false;
      if (radio.failed) await linkLost(radio, radio.failed);
      else if (session.radio === radio) { board.refresh(); renderQuick(); setPaused(wasPaused, true); }
    }
  },
});

// Interrupt: the soft way out of a stuck exchange. Leaves captures paused, the
// way an interrupted program leaves you at a prompt.
$('#linkInterrupt').addEventListener('click', async () => {
  const radio = session.radio;
  if (!radio) return;
  const wasPaused = session.paused;
  setPaused(true, true);
  if (!liveBoard()) { log('[link] interrupt: captures paused (the simulator and recordings have no link to resync)'); return; }
  log('[link] interrupt: abandoning the exchange in flight and resyncing…');
  try {
    await radio.interrupt();
    log(`[link] resynced. Captures ${wasPaused ? 'stay' : 'are'} paused; send commands, then Resume captures.`);
  } catch (e) {
    log('⚠ [link] interrupt failed: ' + e.message);
    if (!(await linkLost(radio, e))) log('[link] the firmware is not answering; try Reset board');
  }
});

// Reset: the hard way. Reboots the chip, then starts over as after Connect.
$('#boardReset').addEventListener('click', async () => {
  const radio = session.radio;
  if (!radio || !liveBoard()) return;
  setPaused(true, true);
  log('[link] reset: rebooting the board through the serial control lines…');
  try {
    const info = await radio.reset();
    applyLimits(info);
    board.refresh(); renderQuick();
    log(`[link] board is back: ${info.identity}`);
    setPaused(false, true); log('[link] captures resumed');
  } catch (e) {
    log('⚠ [link] reset failed: ' + e.message);
    if (await linkLost(radio, e)) log('[link] the port went away with the reboot; click Connect board again');
  }
});

// ---- waterfall: how much of the window it gets, and how thick a capture is ----
// A capture is one row. Seeing more of it is either more room (tall / only) or
// thicker rows; seeing further back is thinner rows and more room.
let cadence = null, lastCapT = null;          // smoothed seconds between captures
function noteCadence(t) {
  if (lastCapT != null && t > lastCapT) { const dt = Math.min(5, t - lastCapT); cadence = cadence == null ? dt : cadence * 0.9 + dt * 0.1; }
  lastCapT = t;
}
function renderWaterfallInfo() {
  const rows = waterfall.rows, el = $('#wfreadout');
  if (!session.connected || !cadence || $('#waterfall').clientHeight < 4) { el.textContent = ''; return; }
  const secs = rows * cadence;
  el.textContent = `waterfall: ${rows} captures on screen, about ${secs >= 90 ? (secs / 60).toFixed(1) + ' min' : Math.round(secs) + ' s'} of history at ${(1 / cadence).toFixed(1)} captures/s`;
}
let wfBeforeMin = 'normal';        // the waterfall's size to go back to from minimized
function applyWaterfall() {
  const wrap = $('#waterfall').closest('.specwrap');
  wrap.dataset.wf = $('#wfSize').value; wrap.dataset.size = $('#specSize').value;
  const min = $('#wfSize').value === 'min'; if (!min) wfBeforeMin = $('#wfSize').value;
  $('#wfMin').textContent = min ? 'Restore waterfall' : 'Minimize waterfall'; $('#wfMin').setAttribute('aria-pressed', String(min));
  waterfall.rowPx = Number($('#wfRow').value) || 1;
  renderWaterfallInfo(); redrawHeld();
}
$('#wfSize').addEventListener('change', applyWaterfall);
// minimized: the waterfall is a thin strip under the spectrum, still running; the select remembers it like any other size
$('#wfMin').addEventListener('click', () => { $('#wfSize').value = $('#wfSize').value === 'min' ? wfBeforeMin : 'min'; $('#wfSize').dispatchEvent(new Event('change', { bubbles: true })); });
$('#wfRow').addEventListener('change', applyWaterfall);
$('#specSize').addEventListener('change', applyWaterfall);
applyWaterfall();
setInterval(renderWaterfallInfo, 1000);

// ---- quick commands: read-only queries the connected firmware says it answers ----
function renderQuick() {
  const radio = session.radio, bar = $('#quickCmds');
  const caps = liveBoard() && radio ? radio.caps || [] : null;
  const cmds = !caps ? [] : ['INFO', 'CAPS', ...(caps.includes('RXLIMITS') ? ['LIMITS?'] : []), ...(caps.includes('GAIN') ? ['GAIN?'] : []), ...(caps.includes('GPIO') ? ['GPIO?'] : [])];
  bar.hidden = !cmds.length;
  bar.replaceChildren(...cmds.map(c => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = c;
    b.addEventListener('click', () => sendCommand(c));
    return b;
  }));
}

// ---- link health: what has gone wrong on the serial link since Connect ----
function renderHealth() {
  const radio = session.radio, el = $('#linkHealth');
  if (!session.connected || !radio) { el.textContent = 'link: not connected'; return; }
  if (!liveBoard()) { el.textContent = `link: ${session.replay ? 'recording' : 'simulator'} (no serial link)${session.paused ? ' · captures paused' : ''}`; return; }
  const h = radio.health || {}, n = (k, one, many = one + 's') => `${h[k] || 0} ${h[k] === 1 ? one : many}`;
  const ago = h.lastErrorAt ? Math.round((Date.now() - h.lastErrorAt) / 1000) : null;
  el.textContent = [
    `link: ${session.paused ? 'captures paused' : 'capturing'}`,
    n('timeouts', 'timeout'), n('damaged', 'damaged capture'), n('resyncs', 'resync'), n('interrupts', 'interrupt'), n('resets', 'reset'),
    h.lastError ? `last error ${ago < 90 ? ago + ' s' : Math.round(ago / 60) + ' min'} ago: ${h.lastError}` : 'no errors',
  ].join(' · ');
}
setInterval(renderHealth, 1000);

// ---- settings tabs: Advanced / Recording options / Board / Settings / Diagnostics ----
for (const list of document.querySelectorAll('.stabs')) {
  const stabs = [...list.querySelectorAll('.stab')];
  const pick = tab => {
    for (const t of stabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      document.getElementById(t.dataset.panel).hidden = !on;
    }
  };
  stabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t));
    t.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const next = stabs[(i + (e.key === 'ArrowRight' ? 1 : stabs.length - 1)) % stabs.length];
      pick(next); next.focus();
    });
  });
}

// The page's frame: main tabs, sidebar cards. After every panel has its listeners, so that choosing a tab can use them.
initShell({
  openView: view => { if (!$('#traceSpace').hidden) setWorkspace('windows'); panes.ensure(view); },
  setDockTab: name => setDockTab(name),
  onLayout: () => { dispatchEvent(new Event('resize')); },
});

// Remembered settings are applied last, once every control has its listeners.
savedSettings = initSettings({ log, version: VERSION });
// Settings, General: saved setups, the tab to open on, addresses by default, and what this browser keeps.
initGeneral({ settings: savedSettings, log, forgetFolder: async () => { await recordings.folder.forget(); recordings.draw(); }, onLook: () => dispatchEvent(new Event('resize')) });
addEventListener('ya-look', () => dispatchEvent(new Event('resize')));   // the plots read their colors from the page: draw again

// Browser capability hint
if (!navigator.serial) $('#nowebserial').hidden = false;

setStatus('Not connected', false);
log('Ready. Click "Try simulator" for the simulator, "Open recording…" for a .sigmf file, or "Connect board" with a board running ESP-SDR burst firmware (XIAO ESP32-S3 is the tested default; C5 and C3 also work).');
