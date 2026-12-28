// SPDX-License-Identifier: GPL-3.0-only
/**
 * Census: who is in range, who arrived and who left.
 *
 * Counting devices by radio is not exact, and this says so instead of
 * pretending:
 *   - "addresses" is every address heard. A device that changes its address
 *     (most phones, many BLE gadgets) is counted once per address: too many.
 *   - "devices" is what is left after joining addresses that look like one
 *     device moving to a new address. It uses the same strict rule as Follow
 *     (./follow.js): identical advertising data, the old address silent and
 *     staying silent, the new one never heard before, about as strong, and
 *     no second candidate. Devices that change their data along with their
 *     address cannot be joined, so this is still too many for those; and
 *     identical devices cannot be told apart, so it can be too few.
 *   - "here" means heard within the presence window. A burst receiver misses
 *     most packets, so a device that is quiet is not necessarily gone.
 *
 * Joining is off unless asked for. A join can be undone by hand when two
 * devices are known not to be the same; that pair is then never joined again
 * for as long as this census lives.
 */
import { deviceKey } from './devices.js';
import { payloadOf, CARRY_MIN_BYTES, CARRY_MIN_SILENCE_S, CARRY_GAPS, CARRY_MAX_LEVEL_DB, CARRY_MIN_PACKETS } from './follow.js';

const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const isBle = p => (p._decoder || p.decoder) === 'ble-adv' || (!(p._decoder || p.decoder) && /^(ADV_|SCAN_)/.test(p.type || ''));

export class Census {
  /** @param o.join join changed addresses; @param o.windowS how long without a packet before a device counts as gone */
  constructor({ join = false, windowS = 60 } = {}) { this.join = join; this.windowS = windowS; this.clear(); this.refused = new Set(); }
  clear() { this.byKey = new Map(); this.things = []; this.events = []; this.nextId = 1; this.joins = 0; }
  static pair(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

  _thing(key, p) {
    const t = { id: this.nextId++, keys: [key], name: null, type: p.type || '', ble: isBle(p), random: p.txAdd === 1, payload: payloadOf(p), first: p.t, last: p.t, count: 0, level: null, gaps: [], here: false, visits: 0, pending: new Map() };
    this.things.push(t); this.byKey.set(key, t); return t;
  }
  _event(kind, t, at, extra = {}) { const e = { t: at, kind, id: t.id, key: t.keys.at(-1), ...extra }; this.events.push(e); if (this.events.length > 500) this.events.shift(); return e; }
  _heard(t, key, p, out) {
    if (key === t.keys.at(-1) && t.count) { t.gaps.push(p.t - t.last); if (t.gaps.length > 40) t.gaps.shift(); for (const k of t.pending.keys()) this.refused.add(Census.pair(key, k)); t.pending.clear(); }
    t.count++; t.last = Math.max(t.last, p.t); if (p.rssiDbfs != null) t.level = p.rssiDbfs; if (p.fields?.name) t.name = p.fields.name; if (payloadOf(p)) t.payload = payloadOf(p);
    if (!t.here) { t.here = true; t.visits++; out.push(this._event(t.visits === 1 ? 'arrived' : 'returned', t, p.t)); }
  }

  /**
   * Every decoded packet, in order.
   * @returns the events it caused: [{ t, kind: 'arrived' | 'returned' | 'joined', id, key, ... }]
   */
  note(p) {
    const key = deviceKey(p), out = [], known = this.byKey.get(key);
    if (known) { this._heard(known, key, p, out); return out; }
    // a new address: is it a known device under a new one?
    const payload = payloadOf(p);
    if (this.join && isBle(p) && p.txAdd === 1 && p.crcOk && payload && payload.length >= CARRY_MIN_BYTES * 2) {
      const olds = this.things.filter(t => t.ble && t.random && t.payload === payload && t.type === (p.type || '') && t.last < p.t && !this.refused.has(Census.pair(t.keys.at(-1), key)));
      // one device to continue, and it must be the only one this address could be
      if (olds.length === 1) {
        const t = olds[0]; let c = t.pending.get(key); if (!c) { c = { first: p.t, n: 0 }; t.pending.set(key, c); }
        c.n++; if (p.rssiDbfs != null) c.level = p.rssiDbfs;
        const gap = t.gaps.length >= 2 ? median(t.gaps) : 0, silence = p.t - t.last, need = Math.max(CARRY_MIN_SILENCE_S, CARRY_GAPS * gap), far = t.level != null && c.level != null && Math.abs(t.level - c.level) > CARRY_MAX_LEVEL_DB;
        if (t.pending.size === 1 && c.n >= CARRY_MIN_PACKETS && silence >= need && !far) {
          const from = t.keys.at(-1); t.keys.push(key); this.byKey.set(key, t); t.pending.clear(); t.gaps = []; this.joins++;
          out.push(this._event('joined', t, p.t, { from, to: key, why: `same advertising data (${payload.length / 2} bytes), ${from} silent for ${silence.toFixed(1)} s, ${key} never heard before` }));
          this._heard(t, key, p, out); return out;
        }
        return out;            // waiting to see: not counted as a device of its own yet
      }
    }
    this._heard(this._thing(key, p), key, p, out);
    return out;
  }

  /** Call now and then: devices not heard within the window have left. @returns [{ kind: 'left', ... }] */
  tick(now) {
    const out = [];
    for (const t of this.things) if (t.here && now - t.last > this.windowS) { t.here = false; out.push(this._event('left', t, now, { after_s: Math.round(now - t.last), stayed_s: Math.round(t.last - t.first) })); }
    // an address that was waiting to be joined and never was becomes a device of its own once the wait is clearly over
    for (const t of this.things) for (const [k, c] of [...t.pending]) if (now - c.first > Math.max(30, this.windowS)) { t.pending.delete(k); this.refused.add(Census.pair(t.keys.at(-1), k)); }   // its next packet makes it a device of its own
    return out;
  }

  /** Undo a join: `key` becomes a device of its own again, and is never joined to that device again. */
  unjoin(key) {
    const t = this.byKey.get(key); if (!t || t.keys.length < 2 || !t.keys.includes(key)) return null;
    for (const other of t.keys) if (other !== key) this.refused.add(Census.pair(other, key));
    t.keys = t.keys.filter(k => k !== key); this.joins = Math.max(0, this.joins - 1);
    const n = { id: this.nextId++, keys: [key], name: t.name, type: t.type, ble: t.ble, random: t.random, payload: t.payload, first: t.last, last: t.last, count: 0, level: t.level, gaps: [], here: t.here, visits: 1, pending: new Map() };
    this.things.push(n); this.byKey.set(key, n);
    return this._event('unjoined', n, n.last, { from: t.keys.at(-1) });
  }

  /** The numbers for the top of the tab. */
  summary() {
    const addresses = this.byKey.size, devices = this.things.length, here = this.things.filter(t => t.here).length;
    return { addresses, devices, here, joins: this.joins, arrived: this.events.filter(e => e.kind === 'arrived').length, left: this.events.filter(e => e.kind === 'left').length,
      waiting: this.things.reduce((n, t) => n + t.pending.size, 0) };
  }
  /** Devices, those here first, most recently heard first. */
  list() { return [...this.things].sort((a, b) => (b.here - a.here) || (b.last - a.last)); }
}
