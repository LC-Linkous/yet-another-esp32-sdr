// SPDX-License-Identifier: GPL-3.0-only
/**
 * Follow: one device singled out. While a follow is on, the packet table and
 * the Selection views show only that device's packets; the live views of
 * every capture are untouched.
 *
 * A device is its address (see ./devices.js deviceKey). Some devices change
 * their address on purpose: BLE "random" addresses rotate every few minutes
 * so that the device cannot be tracked. With `carry` on, the follow moves to a
 * new address when the evidence is strong, and says so each time. With it off
 * (the default) the follow simply goes quiet when the address changes.
 *
 * The carry-over rule is deliberately strict, because a wrong one silently
 * mixes two devices. ALL of these must hold:
 *   - both addresses are BLE random addresses, and the packet type is the same;
 *   - the new address was never heard before the followed one fell silent;
 *   - its advertising data is byte for byte the followed device's, and is at
 *     least CARRY_MIN_BYTES long (a short or empty payload proves nothing);
 *   - the followed address has been silent for at least three of its usual
 *     gaps (and CARRY_MIN_SILENCE_S), and stays silent: one more packet from
 *     it and every candidate is dropped for good;
 *   - the new address has been heard at least twice;
 *   - the level is within CARRY_MAX_LEVEL_DB of the followed device's last;
 *   - it is the only new address with that data: two of them means a fleet
 *     of identical devices, and none is carried.
 */
import { deviceKey } from './devices.js';

export const CARRY_MIN_BYTES = 8, CARRY_MIN_SILENCE_S = 2, CARRY_GAPS = 3, CARRY_MAX_LEVEL_DB = 15, CARRY_MIN_PACKETS = 2;

const isBle = p => (p._decoder || p.decoder) === 'ble-adv' || (!(p._decoder || p.decoder) && /^(ADV_|SCAN_)/.test(p.type || ''));
/** The advertising data of a BLE packet: its bytes after the 2-byte header and the 6-byte address, as hex. null when there is none to compare. */
export const payloadOf = p => isBle(p) && typeof p.raw === 'string' && p.raw.length > 16 ? p.raw.slice(16).toLowerCase() : null;
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

export class Follower {
  constructor({ carry = false } = {}) { this.carry = carry; this.target = null; }
  get active() { return !!this.target; }

  /** Start following the device that sent `p`. */
  start(p) {
    const key = deviceKey(p);
    this.target = { keys: [key], ble: isBle(p), random: p.txAdd === 1, type: p.type || '', name: p.fields?.name || null, payload: payloadOf(p), channels: new Set(), mhz: p.mhz ?? null,
      count: 1 /* the packet it was started from counts */, first: p.t, last: p.t, level: p.rssiDbfs ?? null, gaps: [], carried: [], pending: new Map(), refused: new Set() };
    if (p.channel != null) this.target.channels.add(p.channel);
    return this.target;
  }
  stop() { this.target = null; }

  /** Is this packet from the followed device? Everything passes when nothing is followed. */
  owns(p) { return !this.target || this.target.keys.includes(deviceKey(p)); }
  /** The address in use now. */
  get key() { return this.target ? this.target.keys.at(-1) : null; }
  /** Seconds between its packets, as heard (an upper bound on the real interval: a burst receiver misses most). */
  get gap() { return this.target && this.target.gaps.length >= 2 ? median(this.target.gaps) : null; }

  /**
   * Every decoded packet goes through here, in order, before it is shown.
   * @param heardBefore key -> the time that address was last heard before this packet, or null if never
   * @returns { mine, carried } carried = { from, to, why } when this packet moved the follow to a new address
   */
  note(p, heardBefore = () => null) {
    const t = this.target; if (!t) return { mine: true, carried: null };
    const key = deviceKey(p);
    if (t.keys.includes(key)) {
      if (key === this.key) {
        if (t.count) t.gaps.push(p.t - t.last); if (t.gaps.length > 60) t.gaps.shift();
        for (const k of t.pending.keys()) t.refused.add(k); t.pending.clear();           // still there: whoever turned up meanwhile is someone else
      }
      t.count++; t.last = Math.max(t.last, p.t); if (p.rssiDbfs != null) t.level = p.rssiDbfs; if (p.channel != null) t.channels.add(p.channel); if (p.mhz != null) t.mhz = p.mhz;
      if (p.fields?.name) t.name = p.fields.name; if (payloadOf(p)) t.payload = payloadOf(p);
      return { mine: true, carried: null };
    }
    if (!this.carry || !t.ble || !t.random || !isBle(p) || p.txAdd !== 1 || !p.crcOk || t.refused.has(key)) return { mine: false, carried: null };
    const payload = payloadOf(p);
    if (!t.payload || payload !== t.payload || payload.length < CARRY_MIN_BYTES * 2 || (p.type || '') !== t.type) return { mine: false, carried: null };
    let c = t.pending.get(key);
    if (!c) {
      const before = heardBefore(key);
      if (before != null) { t.refused.add(key); return { mine: false, carried: null }; }   // it was around while the followed address still was
      c = { first: p.t, n: 0 }; t.pending.set(key, c);
    }
    c.n++; c.level = p.rssiDbfs ?? c.level;
    const silence = p.t - t.last, need = Math.max(CARRY_MIN_SILENCE_S, CARRY_GAPS * (this.gap ?? 0));
    const levelGap = t.level != null && c.level != null ? Math.abs(t.level - c.level) : null;
    if (t.pending.size !== 1 || c.n < CARRY_MIN_PACKETS || silence < need || (levelGap != null && levelGap > CARRY_MAX_LEVEL_DB)) return { mine: false, carried: null };
    const from = this.key, why = `same advertising data (${payload.length / 2} bytes)${t.name && p.fields?.name === t.name ? ', same name' : ''}`
      + `${levelGap != null ? `, level within ${Math.ceil(levelGap)} dB` : ''}, ${from} silent for ${silence.toFixed(1)} s, ${key} never heard before that`;
    t.keys.push(key); t.pending.clear(); t.gaps = []; t.count++; t.last = p.t; if (c.level != null) t.level = c.level; if (p.channel != null) t.channels.add(p.channel); if (p.mhz != null) t.mhz = p.mhz;
    const carried = { from, to: key, why, at: p.t }; t.carried.push(carried);
    return { mine: true, carried };
  }

  /** For the bar. `now` in the packets' clock (seconds). */
  summary(now) {
    const t = this.target; if (!t) return null;
    return { key: this.key, keys: [...t.keys], name: t.name, type: t.type, count: t.count, agoS: Math.max(0, now - t.last), gapS: this.gap, level: t.level, channels: [...t.channels].sort((a, b) => a - b), mhz: t.mhz,
      carried: t.carried.length, canCarry: t.ble && t.random && !!t.payload && t.payload.length >= CARRY_MIN_BYTES * 2,
      whyNotCarry: !t.ble ? 'only BLE devices change address this way' : !t.random ? 'this device uses a fixed (public) address' : !t.payload || t.payload.length < CARRY_MIN_BYTES * 2 ? 'its advertising data is too short to recognize it by' : null };
  }
}
