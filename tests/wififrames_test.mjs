// SPDX-License-Identifier: GPL-3.0-only
// Wi-Fi OFDM past the first header, on a fixture written by an independent Python synthesiser (tools/synth_80211_frames.py):
// 6 Mbit/s frames with real contents, 802.11n HT-SIG and 802.11ac VHT-SIG-A.
//   node tests/wififrames_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRecording } from '../web/js/record/sigmf.js';
import { decodeFrame } from '../web/js/decode/pipeline.js';
import { crc8Sig } from '../web/js/decode/ieee80211g.js';
import { compile } from '../web/js/ui/pktfilter.js';

// the CRC of the signal fields, on the example the standard gives (IEEE 802.11-2016, 21.3.10.3)
assert.equal(crc8Sig([...'10011000000000000000011'].map(Number)), 0b00011100);

const base = new URL('../fixtures/wifiofdm_frames_15db', import.meta.url);
const { bursts } = parseRecording([{ name: 'f.sigmf', bytes: new Uint8Array(readFileSync(base.pathname + '.sigmf')) }]);
const expected = JSON.parse(readFileSync(base.pathname + '.expected.json')).packets;
assert.equal(bursts.length, expected.length);
const got = { legacy: 0, ht: 0, vht: 0 }, of = { legacy: 0, ht: 0, vht: 0 }; let wrong = 0;
bursts.forEach((b, k) => {
  const e = expected[k], r = decodeFrame({ iq: b.iq, rateHz: b.rate, centerHz: b.centerHz, t: k }, 'wifi-ofdm'), p = r.packets.find(x => x.channel === e.channel);
  of[e.kind]++; if (!p) return;
  if (e.kind === 'legacy') {
    if (p.fields.contents !== 'read') return;               // header only: the payload did not check, and nothing was claimed
    got.legacy++;
    if (p.raw !== e.raw || p.fcs !== e.fcs || p.type !== `OFDM 6M ${e.sub}` || !p.addr.startsWith(e.addr2) || (e.ssid != null && p.fields.ssid !== e.ssid) || p.len !== e.length) { wrong++; console.log('legacy', k, p.type, p.addr, p.fields.ssid, 'wanted', e.sub, e.addr2, e.ssid); }
    if (e.ssid != null) assert.match(p.fields.summary, new RegExp(`^SSID “${e.ssid}” · 6 Mbit/s · ${e.length} B`));
  } else if (e.kind === 'ht') {
    const h = p.fields.ht; if (!h) return; got.ht++;
    if (h.mcs !== e.mcs || h.width !== e.width || h.length !== e.ht_length || h.shortGi !== e.short_gi || h.aggregation !== e.aggregation || h.ldpc !== e.ldpc || h.stbc !== e.stbc || h.streams !== e.streams || p.type !== `OFDM HT MCS ${e.mcs}` || p.len !== e.ht_length) { wrong++; console.log('ht', k, JSON.stringify(h), 'wanted', JSON.stringify(e)); }
  } else {
    const v = p.fields.vht; if (!v) return; got.vht++;
    if (v.mcs !== e.mcs || v.width !== e.width || v.streams !== e.streams || v.shortGi !== e.short_gi || v.ldpc !== e.ldpc || v.beamformed !== e.beamformed || v.multiUser || p.type !== `OFDM VHT MCS ${e.mcs}`) { wrong++; console.log('vht', k, JSON.stringify(v), 'wanted', JSON.stringify(e)); }
  }
});
console.log(`read: ${got.legacy}/${of.legacy} payloads, ${got.ht}/${of.ht} HT-SIG, ${got.vht}/${of.vht} VHT-SIG-A; wrong: ${wrong}`);
assert.equal(wrong, 0, 'whatever is shown is right');
assert.ok(got.legacy >= of.legacy * 0.9 && got.ht >= of.ht * 0.85 && got.vht >= of.vht * 0.85, 'and nearly all of it is read at 15 dB');

// what the table and the filter make of them
const one = decodeFrame({ iq: bursts[0].iq, rateHz: bursts[0].rate, centerHz: bursts[0].centerHz, t: 0 }, 'wifi-ofdm').packets[0];
assert.equal(one.crcOk, true); assert.match(one.addr, /^02:11:22:33:44:00 → ff:ff:ff:ff:ff:ff$/);
for (const [text, want] of [['type == ofdm', true], ['type ~ beacon', true], ['info ~ "ya-test"', true], ['type == "ofdm 6m"', true], ['type ~ ht', false]]) assert.equal(compile(text).test({ ...one, _decoder: 'wifi-ofdm' }, [], {}), want, text);

// the earlier fixture (random payloads, every rate) reads exactly as before: nothing is claimed about contents that do not check
{ const old = parseRecording([{ name: 'f.sigmf', bytes: new Uint8Array(readFileSync(new URL('../fixtures/wifiofdm_12db.sigmf', import.meta.url).pathname)) }]).bursts; let n = 0;
  old.forEach((b, k) => { for (const p of decodeFrame({ iq: b.iq, rateHz: b.rate, centerHz: b.centerHz, t: k }, 'wifi-ofdm').packets) { n++; assert.match(p.type, /^OFDM \d+M$/, `burst ${k}: ${p.type}`); assert.equal(p.raw, null); assert.equal(p.fields.ht ?? p.fields.vht ?? p.fields.contents, undefined); } });
  assert.ok(n >= 50); }
// ---- every legacy rate, on a second fixture from the same independent synthesiser (26 dB: 64-QAM needs it) ----
{ const b2 = new URL('../fixtures/wifiofdm_rates_26db', import.meta.url), rec = parseRecording([{ name: 'f.sigmf', bytes: new Uint8Array(readFileSync(b2.pathname + '.sigmf')) }]).bursts, exp = JSON.parse(readFileSync(b2.pathname + '.expected.json')).packets;
  const read = {}, total = {}; let bad = 0;
  rec.forEach((b, k) => { const e = exp[k], p = decodeFrame({ iq: b.iq, rateHz: b.rate, centerHz: b.centerHz, t: k }, 'wifi-ofdm').packets.find(x => x.channel === e.channel); total[e.rate] = (total[e.rate] || 0) + 1;
    if (!p || p.fields.contents !== 'read') return; read[e.rate] = (read[e.rate] || 0) + 1;
    if (p.raw !== e.raw || p.fcs !== e.fcs || p.type !== `OFDM ${e.rate}M ${e.sub}` || p.rateMbps !== e.rate || !p.addr.startsWith(e.addr2) || (e.ssid != null && p.fields.ssid !== e.ssid)) { bad++; console.log('rate', e.rate, k, p.type, p.addr, 'wanted', e.sub, e.addr2); } });
  console.log('read whole, by rate: ' + Object.keys(total).map(r => `${r}M ${read[r] || 0}/${total[r]}`).join(' · '));
  assert.equal(bad, 0, 'whatever is shown is right'); for (const r of Object.keys(total)) assert.equal(read[r], total[r], `every ${r} Mbit/s frame is read at 26 dB`); }
// the decoder's own pieces
{ const { decodePayload } = await import('../web/js/decode/ieee80211g.js'); assert.equal(decodePayload([], 100, 54), null, 'not all of the frame is there'); assert.equal(decodePayload([], 100, 7), null); assert.equal(decodePayload([], 2, 6), null); }
console.log('wififrames: ok');
