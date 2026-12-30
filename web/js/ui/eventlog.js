// SPDX-License-Identifier: GPL-3.0-only
/**
 * A log of what was followed and flagged, for looking at afterwards.
 *
 * One JSON object per line (JSON Lines). The first line says what the file
 * is. Every later line is one event: { t, at, kind, device?, ... }.
 *
 * Other people's devices have addresses, and an address identifies a device.
 * So by default every address is written as a stand-in ("device-1",
 * "device-2", ...): the same address gets the same stand-in throughout one
 * log, and the stand-in means nothing outside it. Names that devices
 * advertise are left out in that mode too. A log made that way can be shown
 * or shared. For your own devices, the log can be started with real
 * addresses instead; its first line then says so.
 *
 * Where the browser can write to a file you choose (Chrome and Edge on a
 * computer), lines are added to that file every few seconds, so a long run
 * survives a closed tab. Elsewhere the lines are kept in memory and
 * downloaded when you ask.
 */
export const LOG_FORMAT = 1;
const MAC = /\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/gi, SHORT = /\b0x[0-9a-f]{4}\b/gi;
// the other forms the decoders write a sender in: nRF24 addresses, Bluetooth Classic address halves, ANT+ device numbers
const NAMED = /\b(?:nrf-[0-9a-f]{6,10}|bt-[0-9a-f]{6}|ant-\d{1,5})\b/gi;

/** Address -> stand-in, stable for as long as this object lives. */
export class StandIns {
  constructor() { this.map = new Map(); }
  of(address) { const k = String(address).toLowerCase(); if (!this.map.has(k)) this.map.set(k, `device-${this.map.size + 1}`); return this.map.get(k); }
  get size() { return this.map.size; }
  /** Replaces every address found in a piece of text: full addresses, 802.15.4 short ones, and the nrf-, bt- and ant- forms. */
  scrub(text) { return String(text).replace(MAC, m => this.of(m)).replace(NAMED, m => this.of(m)).replace(SHORT, m => this.of(m)); }
}

/** Everything in an event that could hold an address, made safe. Works on nested objects and arrays. */
export function standIn(value, ids, key = '') {
  if (value == null) return value;
  if (typeof value === 'string') return ids.scrub(value);
  if (Array.isArray(value)) return value.map(v => standIn(v, ids, key));
  if (typeof value === 'object') { const out = {}; for (const [k, v] of Object.entries(value)) { if (k === 'name') continue; out[k] = standIn(v, ids, k); } return out; }   // advertised names identify a device as well as its address does
  return value;
}

export class EventLog {
  /** @param o.real true to write addresses and names as they are; @param o.meta extra fields for the first line */
  constructor({ real = false, meta = {}, now = () => Date.now() } = {}) {
    this.real = real; this.now = now; this.ids = new StandIns(); this.lines = []; this.pending = []; this.count = 0; this.sink = null; this.failed = null;
    this._line({ tool: 'yet-another-esp32-sdr', kind: 'ya-esp32-sdr-event-log', format: LOG_FORMAT, started: new Date(now()).toISOString(),
      addresses: real ? 'real' : 'stand-ins', note: real ? 'This log holds real device addresses and names: keep it private.' : 'Addresses are stand-ins, the same one for the same device within this log only; advertised names are left out.', ...meta });
  }
  _line(obj) { const s = JSON.stringify(obj); this.lines.push(s); this.pending.push(s); return s; }

  /** Add an event. `data` may hold addresses anywhere; they are replaced unless this log was started with real ones. */
  add(kind, data = {}) {
    const t = this.now(), body = this.real ? data : standIn(data, this.ids);
    this.count++; if (this.lines.length > 20000) this.lines.splice(1, 1000);        // memory is not a file: the oldest go, the first line stays
    return this._line({ t: Math.round(t) / 1000, at: new Date(t).toISOString(), kind, ...body });
  }
  /** The whole log as text (what Download gives). */
  text() { return this.lines.join('\n') + '\n'; }

  /**
   * Write to a file from now on. `handle` is a FileSystemFileHandle (from showSaveFilePicker).
   * Lines so far go in first. Each flush opens the file, adds to its end and closes it, because
   * the browser only puts the data on disk when the file is closed.
   */
  async toFile(handle) { this.sink = handle; this.pending = this.lines.slice(); this.written = 0; await this.flush(true); }
  async flush(fresh = false) {
    if (!this.sink || this.failed || (!this.pending.length && !fresh) || this._busy) return;
    this._busy = true; const batch = this.pending; this.pending = [];
    try {
      const w = await this.sink.createWritable({ keepExistingData: !fresh });
      if (!fresh) await w.seek(this.written);
      const text = batch.map(l => l + '\n').join(''); await w.write(text); await w.close();
      this.written = (fresh ? 0 : this.written) + new TextEncoder().encode(text).length;
    } catch (e) { this.failed = e.message || String(e); this.pending = batch.concat(this.pending); }
    this._busy = false;
  }
}
