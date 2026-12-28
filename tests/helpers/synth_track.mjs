// SPDX-License-Identifier: GPL-3.0-only
// Made-up packet histories for one device, with known things planted in them, to measure the anomaly watcher against.
// The noise is modelled on what the Track view shows for a steady device; nothing here was recorded off the air.
export function rng(seed) { let s = seed >>> 0 || 1; const u = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; const g = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u()); return { u, g }; }

/**
 * @param o.packets how many
 * @param o.interval the device's own interval, s
 * @param o.heard the share of its packets the receiver catches (a burst receiver: a few percent; with gated capture, more)
 * @param o.events planted things, each from packet index `at` on:
 *    { at, kind: 'step', lane, by }        the lane jumps by `by` and stays
 *    { at, kind: 'drift', lane, per }      the lane moves by `per` each packet from then on
 *    { at, kind: 'silence', for }          nothing for `for` seconds
 *    { at, kind: 'restart' }               the sequence number starts again from 0
 *    { at, kind: 'interval', times }       the device's interval is multiplied
 *    { at, kind: 'spike', lane, by }       one packet only is off by `by`
 * @returns { points: [{ t, level, offsetKHz, errDb, gapS, seq }], truth: the events, with the time each began }
 */
export function synth({ packets = 300, interval = 1, heard = 0.3, seed = 1, level = -45, offset = 20, err = -18, noise = { level: 1.2, offsetKHz: 2.5, errDb: 1.0 }, events = [] } = {}) {
  const R = rng(seed), points = [], add = { level: 0, offsetKHz: 0, errDb: 0 }, drift = { level: 0, offsetKHz: 0, errDb: 0 }, truth = [];
  let t = 1000, seq = 5000, every = interval, last = null;
  for (let i = 0; i < packets; i++) {
    let missed = 0; while (R.u() > heard) missed++;                   // packets sent and not caught
    t += (missed + 1) * every; seq += missed + 1;
    let spike = null;
    for (const e of events) if (e.at === i) {
      truth.push({ ...e, t });
      if (e.kind === 'step') add[e.lane] += e.by; else if (e.kind === 'drift') drift[e.lane] += e.per; else if (e.kind === 'silence') t += e.for;
      else if (e.kind === 'restart') seq = 0; else if (e.kind === 'interval') every *= e.times; else if (e.kind === 'spike') spike = e;
    }
    for (const k in drift) add[k] += drift[k];
    const p = { t, level: level + add.level + noise.level * R.g(), offsetKHz: offset + add.offsetKHz + noise.offsetKHz * R.g(), errDb: err + add.errDb + noise.errDb * R.g(), gapS: last == null ? null : t - last, seq };
    if (spike) p[spike.lane] += spike.by;
    points.push(p); last = t;
  }
  return { points, truth };
}
