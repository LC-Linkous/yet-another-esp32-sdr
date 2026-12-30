// SPDX-License-Identifier: GPL-3.0-only
// Made-up signals for the decoder tests: noise, and GFSK bursts of any bits at any rate and place in the span.
// What a test proves with these is that a decoder and this generator agree with each other and with the published
// format; it does not prove the decoder reads a real device. hardware-log/ says which decoders have met one.
import { rng } from './synth_track.mjs';
export { rng };

/** n samples of noise at `level` (rms of I and of Q), as interleaved I/Q. */
export function noise(n, level, seed = 1) { const g = rng(seed), iq = new Float32Array(n * 2); for (let k = 0; k < n * 2; k++) iq[k] = level * g.g(); return iq; }

/**
 * Add a GFSK burst to iq (interleaved, sample rate `rate`).
 * bits: in the order sent. at: sample where it begins. offsetHz: its carrier against the capture's center.
 * symbolRate, dev (peak deviation in Hz), bt (filter), amp.
 */
export function addGfsk(iq, rate, bits, { at = 0, offsetHz = 0, symbolRate = 1e6, dev = 250e3, bt = 0.5, amp = 0.25, ramp = 8 } = {}) {
  const sps = rate / symbolRate, len = Math.round(bits.length * sps), nrz = new Float32Array(len);
  for (let k = 0; k < len; k++) nrz[k] = bits[Math.min(bits.length - 1, Math.floor(k / sps))] ? 1 : -1;
  const sig = Math.sqrt(Math.log(2)) / (2 * Math.PI * bt) * sps, half = Math.ceil(3 * sig), ker = []; for (let k = -half; k <= half; k++) ker.push(Math.exp(-k * k / (2 * sig * sig)));
  const ks = ker.reduce((a, b) => a + b, 0); let ph = 0;
  for (let k = 0; k < len && at + k < iq.length / 2; k++) {
    let f = 0; for (let j = 0; j < ker.length; j++) { const x = k + j - half; f += (x < 0 ? nrz[0] : x >= len ? nrz[len - 1] : nrz[x]) * ker[j]; }
    ph += 2 * Math.PI * (f / ks * dev + offsetHz) / rate;
    const a = amp * Math.min(1, (k + 1) / ramp, (len - k) / ramp);
    if (at + k >= 0) { iq[2 * (at + k)] += a * Math.cos(ph); iq[2 * (at + k) + 1] += a * Math.sin(ph); }
  }
  return iq;
}

/** Noise level that gives snrDb in a 1 MHz channel for a signal of amplitude amp, at sample rate `rate`. */
export const noiseFor = (snrDb, rate, amp = 0.25) => amp * 10 ** (-snrDb / 20) / Math.SQRT2 * Math.sqrt(rate / 1e6);
