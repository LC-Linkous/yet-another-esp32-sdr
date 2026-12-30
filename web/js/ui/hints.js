// SPDX-License-Identifier: GPL-3.0-only
/**
 * Possible causes for a flag (./anomaly.js). A flag says what changed; this
 * looks at what else was going on at that moment and offers the likeliest
 * reason, with the evidence it rests on.
 *
 * It only knows the causes written here, and it can be wrong. Its strongest
 * tool is comparison: a change that every other device shows at the same
 * moment is on the receiver's side; a change that only the followed device
 * shows is about that device.
 *
 * explain() returns { cause, evidence } or null when nothing can be said.
 */
export const OTHERS_MIN = 2;             // how many other devices are needed before "everyone" or "only this one" can be said
export const SAME_DB = 2;                // other devices moving by less than this are steady
export const SETTINGS_S = 8;             // a change of the receiver's settings this recently explains a flag

const med = xs => { const s = xs.filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };

/**
 * How the other devices changed around a moment.
 * @param devices [{ key, hist: [{ t, rssi }] }] every device heard (the page's device list)
 * @param except the followed device's addresses
 * @param t the moment, s; @param windowS how far to look either side
 * @returns { compared, levelDelta (median over devices of after minus before, dB), before, after (packets from all of them in each window) }
 */
export function othersAround(devices, except, t, windowS = 30) {
  const deltas = []; let before = 0, after = 0;
  for (const d of devices) {
    if (except.includes(d.key)) continue;
    const b = d.hist.filter(h => h.t >= t - windowS && h.t < t), a = d.hist.filter(h => h.t >= t && h.t <= t + windowS);
    before += b.length; after += a.length;
    const mb = med(b.map(h => h.rssi)), ma = med(a.map(h => h.rssi));
    if (b.length >= 2 && a.length >= 2 && mb != null && ma != null) deltas.push(ma - mb);
  }
  return { compared: deltas.length, levelDelta: med(deltas), before, after };
}

const dB = x => `${Math.abs(x).toFixed(1)} dB`;

/**
 * @param flag a flag from the watcher: { lane, kind, delta, ... }
 * @param ctx {
 *   others            what othersAround() gave for the moment the change began, or null
 *   settingsAgoS      seconds since the receiver's frequency, rate, gain or filter was last changed (null: not since connecting)
 *   settingsWhat      which setting that was, in words
 *   levelDelta        how the followed device's own level moved across the flag, dB (for flags on other lanes)
 *   newAddress        a new address with the same advertising data has turned up while this one is quiet
 *   paused            captures are paused on the page
 *   recentS           for a 'quiet' flag: the length of the stretch `others.after` was counted over
 *   boardTempDelta    change in the board's temperature since the baseline was frozen, °C, when both are known
 * }
 */
export function explain(flag, ctx = {}) {
  const o = ctx.others, enough = o && o.compared >= OTHERS_MIN;
  if (ctx.settingsAgoS != null && ctx.settingsAgoS <= SETTINGS_S && ['step', 'away'].includes(flag.kind))
    return { cause: `The receiver's ${ctx.settingsWhat || 'settings'} changed ${Math.max(1, Math.round(ctx.settingsAgoS))} s before: that, not the device, is the likeliest reason.`, evidence: { settings: ctx.settingsWhat || 'changed', seconds_before: Math.round(ctx.settingsAgoS) } };
  if (flag.kind === 'restart') return { cause: 'The board lost power or was reset.', evidence: { packet_number: 'went back' } };

  if (flag.lane === 'level' && ['step', 'away'].includes(flag.kind) && flag.delta != null) {
    if (enough && Math.sign(o.levelDelta) === Math.sign(flag.delta) && Math.abs(o.levelDelta) >= Math.abs(flag.delta) / 2)
      return { cause: `The receiver's side: ${o.compared} other devices ${flag.delta < 0 ? 'fell' : 'rose'} by about ${dB(o.levelDelta)} at the same moment. Look at the antenna, its cable, the gain, or something close to the board.`, evidence: { other_devices: o.compared, their_change_db: +o.levelDelta.toFixed(1) } };
    if (enough && Math.abs(o.levelDelta) < SAME_DB)
      return { cause: `This device only: ${o.compared} other devices stayed where they were (within ${dB(o.levelDelta)}). It moved, turned, or something came between it and the antenna${flag.delta > 0 ? ' and went away again' : ''}.`, evidence: { other_devices: o.compared, their_change_db: +o.levelDelta.toFixed(1) } };
    return { cause: 'Not enough other devices were heard before and after to tell the device from the receiver.', evidence: { other_devices: o ? o.compared : 0 } };
  }
  if (flag.lane === 'errDb' && ['step', 'away'].includes(flag.kind) && flag.delta != null) {
    if (flag.delta > 0 && ctx.levelDelta != null && ctx.levelDelta <= -3) return { cause: `A weaker signal: its level fell by ${dB(ctx.levelDelta)} at the same time, and the error follows the level.`, evidence: { own_level_change_db: +ctx.levelDelta.toFixed(1) } };
    if (flag.delta > 0 && ctx.levelDelta != null && Math.abs(ctx.levelDelta) < SAME_DB) return { cause: 'Interference, or the device\'s own signal got worse: its level did not change, so it is not simply further away.', evidence: { own_level_change_db: +ctx.levelDelta.toFixed(1) } };
    if (flag.delta < 0 && ctx.levelDelta != null && ctx.levelDelta >= 3) return { cause: `A stronger signal: its level rose by ${dB(ctx.levelDelta)} at the same time.`, evidence: { own_level_change_db: +ctx.levelDelta.toFixed(1) } };
    return null;
  }
  if (flag.lane === 'offsetKHz') {
    if (flag.kind === 'away') return { cause: `Drift against the baseline: an oscillator warming up or cooling, in the device or in this board${ctx.boardTempDelta != null && Math.abs(ctx.boardTempDelta) >= 3 ? ` (the board is ${Math.abs(ctx.boardTempDelta).toFixed(0)} °C ${ctx.boardTempDelta > 0 ? 'warmer' : 'cooler'} than then)` : ''}. Offset from another device would tell which; this view follows only one.`,
      evidence: ctx.boardTempDelta != null ? { board_temperature_change_c: +ctx.boardTempDelta.toFixed(1) } : {} };
    if (flag.kind === 'step') return { cause: 'A sudden jump in frequency: the device restarted or changed channel plan, or the receiver retuned.', evidence: {} };
    return null;
  }
  if (flag.lane === 'gapS' && flag.kind === 'step' && flag.delta != null) {
    // fewer packets from everyone means the receiver is catching less, not that this device changed
    if (o && o.before >= 10 && flag.delta > 0 && o.after < o.before / 2) return { cause: `The receiver is catching less of everything: ${o.after} packets from other devices after, ${o.before} before. Look at the Send mode, the sample rate, and whether the computer is busy.`, evidence: { others_before: o.before, others_after: o.after } };
    if (o && o.before >= 10 && flag.delta < 0 && o.after > o.before * 2) return { cause: `The receiver is catching more of everything: ${o.after} packets from other devices after, ${o.before} before.`, evidence: { others_before: o.before, others_after: o.after } };
    if (o && o.before >= 10) return { cause: `This device changed how often it sends (other devices were heard as often as before: ${o.before} packets, then ${o.after}).`, evidence: { others_before: o.before, others_after: o.after } };
    return null;
  }
  if (flag.kind === 'quiet') {
    // for a silence, `others.after` is what was heard from everyone else in its most recent part (ctx.recentS seconds), not since it began
    if (ctx.paused) return { cause: 'Captures are paused on this page, so nothing is being received from anyone.', evidence: { paused: true } };
    if (ctx.newAddress) return { cause: 'It may have changed its address: a new address with the same advertising data has appeared. Check "carry over" on the follow bar to let the follow move to it.', evidence: { new_address_with_same_data: true } };
    if (o && o.before >= 10 && o.after === 0) return { cause: 'Nothing at all is being heard: the receiver stopped, or was paused or retuned.', evidence: { others_before: o.before, others_after: 0 } };
    if (o && o.after >= 3) return { cause: `Other devices are still heard (${o.after} packets in the last ${Math.round(ctx.recentS ?? 0) || 'few'} s): this one is out of range, switched off, or on another channel.`, evidence: { others_recent: o.after, seconds: Math.round(ctx.recentS ?? 0) } };
    return null;
  }
  return null;
}
