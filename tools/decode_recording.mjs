#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * Run the page's decoders over recordings, without a browser.
 *
 *   node tools/decode_recording.mjs captures/board-ant.sigmf [more.sigmf …]
 *   node tools/decode_recording.mjs rec.sigmf --decoder bt-classic
 *   node tools/decode_recording.mjs rec.sigmf --json out.json --keep trimmed.sigmf
 *
 * Which decoder: a recording made by tools/hw_collect.py says for each capture
 * what it was taken for, and that decides. For any other recording give
 * --decoder (ant, bt-classic, lte, ble-adv, ble-coded, ieee802154, wifi-dsss,
 * wifi-ofdm, nrf24).
 *
 * What it prints is counts: how many captures, how many held something, how
 * many packets of which kind, from how many different senders. It names no
 * sender, so the summary (and the --json file) is safe to keep in the
 * repository. LTE cells are named: they are masts, not people's devices.
 *
 *   --show        also print every packet with its sender. Those are other
 *                 people's devices: for your own eyes, not for a public place.
 *   --search-khz N  LTE: how far either side of each tuning to look for a carrier (default 500; a scan uses
 *                 the whole span)
 *   --keep FILE   write a smaller recording holding only the captures in which
 *                 a decoder found something (and a few in which none did, for
 *                 the noise level). It still holds whatever was on the air.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseRecording, tar, untar } from '../web/js/record/sigmf.js';
import { decodeFrame, DECODERS } from '../web/js/decode/pipeline.js';
import { packetKind } from '../web/js/ui/sessionreport.js';
import { forgetLteLocks } from '../web/js/decode/lte.js';

export const SUMMARY_FORMAT = 1;
/** What a capture was taken for -> the decoder and its options. */
export const PURPOSES = {
  'ant': { decoder: 'ant', name: 'ANT+' },
  'bt-classic': { decoder: 'bt-classic', name: 'Bluetooth Classic' },
  'ble-coded': { decoder: 'ble-adv', options: { coded: true }, name: 'BLE long range (coded PHY)' },
  'lte': { decoder: 'lte', name: 'LTE cell search' },
};
const median = v => { const s = v.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b); return s.length ? +s[s.length >> 1].toFixed(2) : null; };
const count = (map, key, by = 1) => { map[key] = (map[key] || 0) + by; };

/**
 * Decode every capture of a parsed recording. purposeOf(index) -> a key of PURPOSES, a decoder id, or null to skip. extraOptions: handed to every decoder.
 * Returns { summary (counts only), packets (with senders: private), interesting (indices of captures with a detection) }.
 */
export function decodeRecording({ meta, bursts }, purposeOf, extraOptions = {}) {
  const groups = new Map(), packets = [], interesting = [];
  forgetLteLocks();
  bursts.forEach((b, index) => {
    const purpose = purposeOf(index); if (!purpose) return;
    const how = PURPOSES[purpose] || (DECODERS[purpose] ? { decoder: purpose, name: DECODERS[purpose].name } : null); if (!how) throw new Error(`no decoder for "${purpose}"`);
    const key = `${purpose} @ ${b.centerHz / 1e6} MHz, ${b.rate / 1e6} MS/s`;
    let g = groups.get(key); if (!g) groups.set(key, g = { purpose, name: how.name, mhz: b.centerHz / 1e6, rateMsps: b.rate / 1e6, windowMs: +(b.iq.length / 2 / b.rate * 1e3).toFixed(2), captures: 0, withSomething: 0, detections: 0, failedChecks: 0, packets: 0, kinds: {}, senders: new Map(), rssi: [], snr: [], ms: 0, extra: {} });
    const t0 = performance.now(), r = decodeFrame({ iq: b.iq, rateHz: b.rate, centerHz: b.centerHz, t: index }, how.decoder, { ...(how.options || {}), ...extraOptions }); g.ms += performance.now() - t0;
    g.captures++; g.detections += r.detections; g.failedChecks += r.crcFails; if (r.detections) { g.withSomething++; interesting.push(index); }
    for (const p of r.packets) {
      p._capture = index; packets.push(p); g.packets++; count(g.kinds, packetKind(p));
      if (p.addr) g.senders.set(p.addr, (g.senders.get(p.addr) || 0) + 1);
      if (p.rssiDbfs != null) g.rssi.push(p.rssiDbfs); if (p.snrDb != null) g.snr.push(p.snrDb);
      const f = p.fields || {}, x = g.extra;
      if (p.decoder === 'ant') { count(x.bitOrders ||= {}, f.variant); count(x.deviceTypes ||= {}, f.kind); }
      if (p.decoder === 'bt-classic') { count(x.byKind ||= {}, f.kind); count(x.syncErrors ||= {}, String(f.syncErrors)); count(x.channels ||= {}, String(p.mhz)); }
      if (p.decoder === 'ble-adv' && p.phy) { count(x.phy ||= {}, p.phy + (p.truncated ? ', cut off' : p.crcOk ? ', read whole' : '')); (x.fit ||= []).push(f.codedFit); }
      if (p.decoder === 'lte' && p.crcOk) { const c = ((x.cells ||= {})[f.pci] ||= { pci: f.pci, duplex: f.duplex, prefix: f.prefix, carrierMHz: f.carrierMHz, seen: 0, halves: {}, err: [], pss: [], sss: [] }); c.seen++; count(c.halves, String(f.halfFrame)); c.err.push(f.boardErrorKHz); c.pss.push(f.pssFit); c.sss.push(f.sssFit); }
      if (p.decoder === 'lte' && !p.crcOk) count(x, 'syncOnly');
    }
  });
  const out = [...groups.values()].map(g => {
    const senders = [...g.senders.values()], x = g.extra;
    if (x.fit) x.fit = median(x.fit);
    if (x.cells) x.cells = Object.values(x.cells).map(c => ({ pci: c.pci, duplex: c.duplex, prefix: c.prefix, carrierMHz: c.carrierMHz, seen: c.seen, halfFrames: c.halves, boardErrorKHz: median(c.err), boardPpm: c.err.length ? +(-median(c.err) * 1e3 / (c.carrierMHz * 1e6) * 1e6).toFixed(2) : null, pssFit: median(c.pss), sssFit: median(c.sss) }));
    // LTE cells are public masts and are named above; every other sender is only counted
    return { purpose: g.purpose, decoder: g.name, tunedMHz: g.mhz, rateMsps: g.rateMsps, windowMs: g.windowMs, captures: g.captures, capturesWithSomething: g.withSomething, found: g.detections, failedChecks: g.failedChecks, packets: g.packets,
      kinds: g.kinds, differentSenders: g.purpose === 'lte' ? undefined : senders.length, sendersSeenMoreThanOnce: g.purpose === 'lte' ? undefined : senders.filter(n => n > 1).length,
      medianLevelDbfs: median(g.rssi), medianSnrDb: median(g.snr), decodeMsPerCapture: +(g.ms / Math.max(1, g.captures)).toFixed(1), ...x };
  });
  return { summary: { kind: 'ya-esp32-sdr-decoder-summary', format: SUMMARY_FORMAT, addresses: 'none', note: 'Counts only: no sender is named. LTE cells are named; they are masts.', sampleRate: meta.global['core:sample_rate'], groups: out }, packets, interesting };
}

/** One line a group, for a terminal. */
export function summaryLines(summary) {
  const lines = [];
  for (const g of summary.groups) {
    lines.push(`${g.decoder} @ ${g.tunedMHz} MHz, ${g.rateMsps} MS/s (${g.windowMs} ms a capture): ${g.captures} captures, ${g.capturesWithSomething} with something, ${g.packets} packets, ${g.failedChecks} failed checks${g.differentSenders != null ? `, ${g.differentSenders} different senders (${g.sendersSeenMoreThanOnce} seen more than once)` : ''}${g.medianSnrDb != null ? `, median ${g.medianSnrDb} dB over the noise` : ''}; ${g.decodeMsPerCapture} ms to decode each`);
    for (const [k, n] of Object.entries(g.kinds)) lines.push(`    ${n} × ${k}`);
    for (const c of g.cells || []) lines.push(`    cell ${c.pci}: ${c.duplex}, ${c.prefix} prefix, carrier ${c.carrierMHz} MHz, seen ${c.seen} times; this board reads it ${c.boardErrorKHz} kHz off (${c.boardPpm} ppm); fits ${c.pssFit} and ${c.sssFit}`);
    if (g.bitOrders) lines.push(`    bit order that fitted: ${Object.entries(g.bitOrders).map(([k, n]) => `${k} (${n})`).join('; ')}`);
  }
  if (!summary.groups.length) lines.push('no captures to decode');
  return lines;
}

/** A recording holding only some captures of another (the same bytes, so what is decoded from it is the same). */
export function keepCaptures(file, indices) {
  const entries = untar(file), metaE = entries.find(e => e.name.endsWith('.sigmf-meta')), dataE = entries.find(e => e.name.endsWith('.sigmf-data')), meta = JSON.parse(new TextDecoder().decode(metaE.bytes));
  const per = meta.global['core:datatype'] === 'ci8' ? 2 : 4, total = dataE.bytes.length / per, caps = meta.captures, parts = [], kept = []; let at = 0;
  for (const i of [...new Set(indices)].sort((a, b) => a - b)) { const s0 = caps[i]['core:sample_start'], s1 = i + 1 < caps.length ? caps[i + 1]['core:sample_start'] : total; parts.push(dataE.bytes.subarray(s0 * per, s1 * per)); kept.push({ ...caps[i], 'core:sample_start': at }); at += s1 - s0; }
  const data = new Uint8Array(at * per); let o = 0; for (const p of parts) { data.set(p, o); o += p.length; }
  meta.captures = kept; meta.global['core:description'] = `${meta.global['core:description'] || ''} (${kept.length} of ${caps.length} captures kept)`.trim();
  return tar([{ name: metaE.name, bytes: new TextEncoder().encode(JSON.stringify(meta, null, 1)) }, { name: dataE.name, bytes: data }]);
}

function main(argv) {
  const files = [], opt = { decoder: null, json: null, keep: null, show: false, options: {} };
  for (let k = 0; k < argv.length; k++) { const a = argv[k]; if (a === '--decoder') opt.decoder = argv[++k]; else if (a === '--json') opt.json = argv[++k]; else if (a === '--keep') opt.keep = argv[++k]; else if (a === '--show') opt.show = true; else if (a === '--search-khz') opt.options.searchKHz = Number(argv[++k]); else if (a === '--help' || a === '-h') { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].split('\n').slice(3).map(l => l.replace(/^ \* ?/, '')).join('\n')); return 0; } else files.push(a); }
  if (!files.length) { console.error('usage: node tools/decode_recording.mjs <recording.sigmf>… [--decoder ID] [--json FILE] [--keep FILE] [--show] [--search-khz N]'); return 2; }
  if (opt.keep && files.length > 1) { console.error('--keep takes one recording at a time'); return 2; }
  const all = { kind: 'ya-esp32-sdr-decoder-summary', format: SUMMARY_FORMAT, addresses: 'none', note: 'Counts only: no sender is named. LTE cells are named; they are masts.', recordings: [] };
  for (const path of files) {
    const bytes = new Uint8Array(readFileSync(path)), rec = parseRecording([{ name: basename(path), bytes }]), caps = rec.meta.captures.filter((c, i, a) => (i + 1 < a.length ? a[i + 1]['core:sample_start'] : Infinity) > c['core:sample_start']);
    const tagged = caps.some(c => c['espsdr:purpose']);
    if (!tagged && !opt.decoder) { console.error(`${path}: its captures do not say what they were taken for; give --decoder (one of ${[...Object.keys(PURPOSES), ...Object.keys(DECODERS)].join(', ')})`); return 2; }
    const { summary, packets, interesting } = decodeRecording(rec, i => opt.decoder || caps[i]?.['espsdr:purpose'] || null, opt.options);
    console.log(basename(path)); for (const l of summaryLines(summary)) console.log('  ' + l);
    if (opt.show) for (const p of packets) console.log(`    #${p._capture} ${p.mhz ?? ''} MHz  ${p.type}  ${p.addr ?? '-'}  ${p.fields?.summary ?? ''}`);
    all.recordings.push({ file: basename(path), label: rec.meta.global['espsdr:label'] ?? null, board: rec.meta.global['espsdr:board'] ?? null, ...summary });
    if (opt.keep) {
      const quiet = []; for (let i = 0; i < rec.bursts.length && quiet.length < 4; i += Math.max(1, Math.floor(rec.bursts.length / 4))) if (!interesting.includes(i)) quiet.push(i);
      const out = keepCaptures(bytes, [...interesting, ...quiet]); writeFileSync(opt.keep, out);
      console.log(`  kept ${new Set([...interesting, ...quiet]).size} of ${rec.bursts.length} captures in ${opt.keep} (${(out.length / 1e6).toFixed(1)} MB). It holds what was on the air: send it privately, do not commit it.`);
    }
  }
  if (opt.json) { writeFileSync(opt.json, JSON.stringify(all, null, 1) + '\n'); console.log(`summary (counts only) saved to ${opt.json}`); }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exit(main(process.argv.slice(2)));
