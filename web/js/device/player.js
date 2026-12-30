'use strict';

/*
 * player.js — replay a SigMF recording as if it were a connected board.
 * Same connect()/capture()/disconnect() shape as EspSdr and SimSdr, so the
 * views, the stats and the decoder all run unchanged. Loops when it reaches
 * the end. Tuning and gain requests are ignored (the recording decides);
 * the FFT size still comes from the controls.
 */

import { spectrum } from './espsdr.js';
import { parseRecording } from '../record/sigmf.js';

export class SigmfPlayer {
  /** @param {{name:string, bytes:Uint8Array}[]} files  one .sigmf, or -meta + -data */
  constructor(files, label) {
    this.files = files; this.label = label || files[0].name;
    this.i = 0; this.onLog = () => {};
  }

  async connect() {
    const { meta, bursts } = parseRecording(this.files);
    if (!bursts.length) throw new Error('no bursts in this recording');
    this.bursts = bursts;
    const rate = meta.global['core:sample_rate'];
    this.onLog(`← ${this.label}: ${bursts.length} bursts at ${rate / 1e6} MS/s (${meta.global['core:datatype']})`);
    return {
      identity: `SigMF ${this.label}`, family: 'replay', device: `Replaying ${this.label}`,
      rates: [rate], bandwidth: null, gpio: [], simulated: true, replay: true,
    };
  }
  async disconnect() {}
  async tune() {}

  async capture({ fft: nfft = 2048, window: win = 'hann', iqCorrect = false } = {}) {
    const b = this.bursts[this.i];
    this.i = (this.i + 1) % this.bursts.length;
    if (this.i === 0 && this.bursts.length > 1) this.onLog('[replay] looping');
    const ps = spectrum(b.iq, nfft, { window: win, iqCorrect });
    let pk = 0; for (let j = 1; j < ps.length; j++) if (ps[j] > ps[pk]) pk = j;
    await new Promise(r => setTimeout(r, 45));   // ~20 bursts/s, like a live board
    return {
      iq: b.iq.slice(),                          // a copy: the decoder may take the buffer
      spectrum: ps, fft: nfft, rate: b.rate, bits: 8,
      frequency: b.centerHz / 1e6,
      gain: { mode: b.gainMode || 'replay', index: null }, bandwidth: null,
      peakHz: b.centerHz + (pk - nfft / 2) * b.rate / nfft, peakDb: ps[pk],
      captureUs: b.captureUs, samples: b.iq.length / 2, retries: 0,
      elapsedMs: 45, simulated: true, replay: true,
    };
  }
}

/**
 * One board of a recording of several (record/session.js). Every board's player shares one `shared` object, so
 * the captures come back in the order and at the pace they were taken, and each carries the time it had in the
 * recording, moved to now: the boards' captures line up against each other as they did when recorded.
 *
 * shared: { t0, span (seconds, from parseSession), now: () => ms on the page's clock, startedAt: null, hold }
 * While shared.hold is true no capture is handed over: the page sets it until every board's player is in place.
 * The recording loops; a pause of LOOP_GAP_S separates one pass from the next.
 */
export const LOOP_GAP_S = 0.5;
export class SessionPlayer {
  constructor(member, shared) { this.member = member; this.shared = shared; this.bursts = member.bursts; this.label = member.label || null; this.i = 0; this.pass = 0; this.onLog = () => {}; }
  async connect() {
    if (!this.bursts.length) throw new Error(`board ${this.member.id} has no captures in this recording`);
    const rates = [...new Set(this.bursts.map(b => b.rate))];
    this.onLog(`← board ${this.member.id}${this.member.device ? ` (${this.member.device})` : ''}: ${this.bursts.length} bursts at ${rates.map(r => r / 1e6).join(', ')} MS/s`);
    return { identity: `SigMF board ${this.member.id}`, family: 'replay', device: `Replaying ${this.member.device || 'board ' + this.member.id}`, label: this.label, rates, bandwidth: null, gpio: [], simulated: true, replay: true, recordedAs: this.member.id };
  }
  async disconnect() {}
  async tune() {}
  /** Where this capture falls, in seconds from the start of the replay. */
  _offset(b) { return b.hostTime - this.shared.t0 + this.pass * (this.shared.span + LOOP_GAP_S); }
  async capture({ fft: nfft = 2048, window: win = 'hann', iqCorrect = false } = {}) {
    const sh = this.shared, b = this.bursts[this.i], dur = b.iq.length / 2 / b.rate;
    while (sh.hold) await new Promise(r => setTimeout(r, 20));
    if (sh.startedAt == null) sh.startedAt = sh.now() + 100;
    const off = this._offset(b), dueMs = sh.startedAt + (off + dur) * 1000, wait = dueMs - sh.now();      // handed over when its last sample would have been taken
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    if (++this.i >= this.bursts.length) { this.i = 0; this.pass++; }
    const ps = spectrum(b.iq, nfft, { window: win, iqCorrect });
    let pk = 0; for (let j = 1; j < ps.length; j++) if (ps[j] > ps[pk]) pk = j;
    return {
      iq: b.iq.slice(), spectrum: ps, fft: nfft, rate: b.rate, bits: 8, frequency: b.centerHz / 1e6,
      gain: { mode: b.gainMode || 'replay', index: b.gainIndex ?? null }, gainUsed: b.gainUsed ?? null, bandwidth: null,
      peakHz: b.centerHz + (pk - nfft / 2) * b.rate / nfft, peakDb: ps[pk],
      captureUs: b.captureUs, samples: b.iq.length / 2, retries: 0, elapsedMs: Math.max(0, wait), simulated: true, replay: true,
      // the time this capture had in the recording, moved to now, and how well it was known then
      replayTc: sh.startedAt / 1000 + off, replayUnc: b.timeUncMs ?? 25, recordedBy: b.timedBy ?? null,
    };
  }
}

