'use strict';

/*
 * worker.js — the decoder Web Worker. Keeps demodulation off the main
 * thread so the spectrum keeps drawing. One frame in (iq transferred, not
 * copied), one result out. If frames arrive faster than it decodes, the
 * main thread only ever keeps the newest one waiting (see decoder-client).
 */

import { decodeFrame } from './pipeline.js';

let decoder = 'off', options = {};

self.onmessage = ev => {
  const m = ev.data;
  if (m.type === 'config') { decoder = m.decoder; options = m.options || {}; return; }
  if (m.type === 'frame') {
    let r;
    try {
      r = decodeFrame({ iq: m.iq, rateHz: m.rateHz, centerHz: m.centerHz, t: m.t }, decoder, options);
    } catch (e) {
      r = { packets: [], detections: 0, crcFails: 0, interesting: false, error: String(e.message || e) };
    }
    self.postMessage({ type: 'result', seq: m.seq, meta: m.meta, ...r });   // meta: which board and when, handed back untouched
  }
};
