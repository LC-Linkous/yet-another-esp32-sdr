'use strict';

/*
 * espsdr.js — Web Serial client for ESP-SDR burst firmware. Talks the
 * ESP-SDR burst protocol:
 *   https://github.com/ESPARGOS/esp-sdr/blob/main/docs/protocol.md
 *
 * It negotiates with whatever family answers INFO (S3, C5 and C3 are the
 * supported boards; the rate list and filter range come from LIMITS?) and
 * does: connect + SYNC, INFO/CAPS/GAIN/LIMITS negotiation, FREQ tuning, raw
 * CAP16/CAP20 captures with CRC32 check, IQ unpacking, BANDWIDTH (analog
 * filter), and a JS FFT for the spectrum. We use raw captures (not the SPEC
 * stream) because one CAP16 gives both the spectrum and the raw I/Q that the
 * other views — and later the decoders — need.
 *
 * No network, no server. Everything runs against the serial port.
 *
 * License note (LICENSES.md): this file came to yet-another-esp32-sdr from espsdr-demo's
 * radio.js and contains portions adapted from ESPARGOS/esp-web-sdr,
 * GPL-3.0-or-later; it keeps that license whatever the rest of the repo uses.
 */

// ---- CRC32 (zlib polynomial 0xEDB88320), matches the firmware ----
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
import { gateCommand, parseGateLine, listeningShare } from './gate.js';
import { markCommand, atCommand, trigCommand, edgeCommand, pulseCommand, parseWhenLine, AT_MAX_AHEAD_MS } from './when.js';

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---- in-place radix-2 FFT (same structure as the ESPARGOS viewer) ----
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len *= 2) {
    const a = -2 * Math.PI / len, cr = Math.cos(a), ci = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const k = i + j, l = k + len / 2;
        const tr = re[l] * wr - im[l] * wi, ti = re[l] * wi + im[l] * wr;
        re[l] = re[k] - tr; im[l] = im[k] - ti;
        re[k] += tr; im[k] += ti;
        const next = wr * cr - wi * ci;
        wi = wr * ci + wi * cr; wr = next;
      }
    }
  }
}

// Power spectrum in dBFS-ish units from interleaved I/Q (Float32, -1..1).
// DC-removed, Hann-windowed, FFT-shifted so bin 0 is the lowest frequency.
let _ws;
// FFT window coefficients, by name. Hann is the default (good general
// resolution/leakage balance); Blackman-Harris trades resolution for far
// lower side lobes (dynamic range); flat-top is for amplitude accuracy; a
// rectangular window is the sharpest resolution with the worst leakage.
const WINDOWS = {
  hann: (i, N) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)),
  blackmanharris: (i, N) => { const x = 2 * Math.PI * i / (N - 1); return 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x); },
  flattop: (i, N) => { const x = 2 * Math.PI * i / (N - 1); return 0.21557895 - 0.41663158 * Math.cos(x) + 0.277263158 * Math.cos(2 * x) - 0.083578947 * Math.cos(3 * x) + 0.006947368 * Math.cos(4 * x); },
  rect: () => 1,
};

/**
 * Welch power spectrum in dBFS (uncalibrated).
 * @param {Float32Array} iq interleaved I/Q
 * @param {number} n FFT size
 * @param {{window?:string, iqCorrect?:boolean}} [opts]
 *   window: a key of WINDOWS (default 'hann').
 *   iqCorrect: blind I/Q-imbalance correction for image rejection — estimated
 *     over the whole burst (orthogonalize Q against I, equalize power). Opt-in;
 *     the raw scatter view is left uncorrected so the imbalance stays visible.
 */
export function spectrum(iq, n, { window: winName = 'hann', iqCorrect = false } = {}) {
  const key = n + '|' + winName;
  if (!_ws || _ws.key !== key) {
    const wf = WINDOWS[winName] || WINDOWS.hann;
    const window = Float64Array.from({ length: n }, (_, i) => wf(i, n));
    _ws = { key, n, window, norm: window.reduce((a, b) => a + b, 0) ** 2, re: new Float64Array(n), im: new Float64Array(n), sums: new Float64Array(n) };
  }
  const { window, norm, re, im, sums } = _ws;
  const blocks = Math.floor(iq.length / 2 / n);
  sums.fill(0);

  // I/Q imbalance correction coefficients, estimated once over the burst.
  let mi = 0, mq = 0, k = 0, s = 1;
  if (iqCorrect) {
    const N = iq.length / 2;
    for (let j = 0; j < N; j++) { mi += iq[2 * j]; mq += iq[2 * j + 1]; }
    mi /= N; mq /= N;
    let eii = 0, eiq = 0, eqq = 0;
    for (let j = 0; j < N; j++) { const I = iq[2 * j] - mi, Q = iq[2 * j + 1] - mq; eii += I * I; eiq += I * Q; eqq += Q * Q; }
    k = eii > 0 ? eiq / eii : 0;                       // phase skew
    const eqc = eqq - 2 * k * eiq + k * k * eii;        // power of Q after orthogonalizing
    s = eqc > 0 ? Math.sqrt(eii / eqc) : 1;             // amplitude balance
  }

  for (let b = 0; b < blocks; b++) {
    if (iqCorrect) {
      for (let j = 0; j < n; j++) {
        const I = iq[2 * (b * n + j)] - mi, Q = iq[2 * (b * n + j) + 1] - mq;
        re[j] = I * window[j];
        im[j] = s * (Q - k * I) * window[j];
      }
    } else {
      let bi = 0, bq = 0;
      for (let j = 0; j < n; j++) { bi += iq[2 * (b * n + j)]; bq += iq[2 * (b * n + j) + 1]; }
      bi /= n; bq /= n;
      for (let j = 0; j < n; j++) {
        re[j] = (iq[2 * (b * n + j)] - bi) * window[j];
        im[j] = (iq[2 * (b * n + j) + 1] - bq) * window[j];
      }
    }
    fft(re, im);
    for (let j = 0; j < n; j++) sums[j] += re[j] ** 2 + im[j] ** 2;
  }
  return Array.from({ length: n }, (_, j) =>
    10 * Math.log10(Math.max(1e-14, blocks ? sums[(j + n / 2) % n] / norm / blocks : 0)));
}

// The protocol version this page was written and tested against: the number in
// the INFO reply (`S3SDR 6 burst 16380`). PROTOCOL.md records the upstream
// commit the baseline was taken from; fixtures/protocol_baseline.json is the
// conversation the tests replay.
export const PROTOCOL_BASELINE = 6;
/** What XW_LABEL accepts (firmware/sdr-xw). */
export const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/;

// Rate code table from the firmware protocol doc.
/** Espressif's USB vendor number: a port with it is the chip's own USB, with no serial chip between. */
export const ESPRESSIF_USB_VENDOR = 0x303a;
/** Rates tried on a port that is a USB-to-serial chip: ESP-SDR's own, this project's builds for slow serial chips, and the one ESP-SDR's viewer can switch a board to. */
export const LINK_BAUDS = [2000000, 921600, 1000000];
/** The rates in the order to try them: the one that worked last time on this kind of serial chip first. */
export const linkRates = remembered => (LINK_BAUDS.includes(remembered) ? [remembered, ...LINK_BAUDS.filter(b => b !== remembered)] : [...LINK_BAUDS]);
const BAUD_KEY = 'ya-esp32-sdr.linkbaud';
function rememberedBaud(key) { try { return JSON.parse(globalThis.localStorage?.getItem(BAUD_KEY) || '{}')[key] ?? null; } catch { return null; } }
function rememberBaud(key, baud) { try { const all = JSON.parse(globalThis.localStorage?.getItem(BAUD_KEY) || '{}'); all[key] = baud; globalThis.localStorage?.setItem(BAUD_KEY, JSON.stringify(all)); } catch { /* storage off: asked again next time */ } }
export const RATE_CODES = [80000000, 40000000, 20000000, 10000000, 8000000, 4000000, 16000000, 32000000, 10666667, 6400000];

/**
 * The gain part of an extended DATA line. Bits 20..26 of each sample are the gain index; bit 27 is a flag the
 * chip sets on some samples while a signal arrives. Version 2 of the line reports them apart. Version 1 reported
 * the whole byte, so its values are 128 too high wherever the flag was set: the index is recovered by dropping
 * that bit, the flag is known only as seen or not, and `changes` also counted the flag turning on and off.
 */
export function gainFromHeader(version, [first, min, max, changes, flagged]) {
  if (version >= 2) return { first, min, max, changes, flagged };
  const seen = first >= 128 || max >= 128;
  // v1 min/max were taken over the whole byte: with the flag in play the true lowest index is still min (flagged
  // values are larger), but the true highest is only known to be at most max & 127.
  return { first: first & 127, min: min & 127, max: max & 127, changes, flagged: null, flagSeen: seen, approximate: seen };
}

export class EspSdr {
  constructor() {
    this.port = null; this.reader = null; this.writer = null;
    this.queue = []; this.queued = 0; this.wake = null; this.failed = null;
    this.pumping = null;
    this._busy = Promise.resolve();   // see _exclusive()
    this._interrupted = false;        // see interrupt()
    this.caps = [];                   // capability words from CAPS, as the board sent them
    this.protocol = null;             // protocol version from INFO (compare with PROTOCOL_BASELINE)
    this.build = null;                // { revision, build_date, build_timestamp, profile } from VERSION?, or null
    // What has gone wrong on the link since Connect, for the console's health line.
    this.health = { timeouts: 0, damaged: 0, resyncs: 0, interrupts: 0, resets: 0, lastError: null, lastErrorAt: null };
    this.family = null; this.maxSamples = 16380;
    this.rxRates = [80000000];
    this.bwLimits = null;          // [min, max, step, default] MHz from LIMITS?, or null
    this.bwSetting = null;         // last filter setting sent: 'auto', 0 (widest) or MHz; null = untouched
    this.gainMin = 0; this.gainMax = 60; this.gainStep = 1;
    this.sampleBits = [8, 10];
    this.frequency = null; this.gainSetting = null;
    this.hasGpio = false; this.gpioPins = [];
    this.onLog = () => {};
    this.link = null;                                  // how the port reaches the chip: { kind: 'usb' | 'bridge', baud, usbVendor, usbProduct }
    this.linkSyncMs = 1500;                            // connect(): how long to wait for an answer at each rate tried on a USB-to-serial chip
    this.resetPulseMs = 120; this.bootWaitMs = 1500;   // reset(): EN low time, then time for the firmware to boot
  }

  // ---- low-level serial plumbing ----
  async _pump() {
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          this.queue.push(value); this.queued += value.length;
          if (this.queued > 4 * 1024 * 1024) throw new Error('Receive queue overflow');
          if (this.wake) this.wake();
        }
      }
    } catch (e) { this.failed = e; }
    finally { this.failed ||= new Error('Serial disconnected'); if (this.wake) this.wake(); }
  }

  async _read(n, deadline = performance.now() + 5000, idleMs = Infinity) {
    let idle = performance.now() + idleMs;
    const out = new Uint8Array(n); let off = 0;
    while (off < n) {
      if (this._interrupted) throw Object.assign(new Error('Interrupted'), { code: 'INTERRUPTED' });
      if (this.queued) {
        const b = this.queue[0], k = Math.min(n - off, b.length);
        out.set(b.subarray(0, k), off); off += k; this.queued -= k;
        idle = performance.now() + idleMs;
        if (k === b.length) this.queue.shift(); else this.queue[0] = b.subarray(k);
        continue;
      }
      if (this.failed) throw this.failed;
      const ms = Math.min(deadline, idle) - performance.now();
      if (ms <= 0) throw Object.assign(new Error('Serial read timed out'), { code: 'TIMEOUT' });
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => { this.wake = null; reject(Object.assign(new Error('Serial read timed out'), { code: 'TIMEOUT' })); }, ms);
        this.wake = () => { clearTimeout(t); this.wake = null; resolve(); };
      });
    }
    return out;
  }

  async _line(prefix = '', limit = 512, waitMs = 5000) {
    let s = '', end = performance.now() + waitMs;
    for (let j = 0; j < limit; j++) {
      const b = (await this._read(1, end))[0];
      if (b === 10) { s = s.trim(); if (prefix && !s.startsWith(prefix)) throw new Error(s || 'Empty response'); return s; }
      s += String.fromCharCode(b);
    }
    throw new Error('Response line too long');
  }

  async _cmd(s) { await this.writer.write(new TextEncoder().encode(s + '\n')); }

  /**
   * The board's clock once more, between captures: { boardUs, hostMs (the middle of the exchange, epoch ms),
   * roundTripMs }, or null on firmware without capture details. See device/clock.js for what is made of it.
   */
  readClock() {
    if (!this.xwMeta) return Promise.resolve(null);
    return this._exclusive(async () => {
      const t0 = performance.now(); await this._cmd('XW_TIME?');
      const m = /^XW_TIME (\d+)$/.exec(await this._line()), t1 = performance.now();
      return m ? { boardUs: Number(m[1]), hostMs: performance.timeOrigin + (t0 + t1) / 2, roundTripMs: +(t1 - t0).toFixed(2) } : null;
    });
  }

  // One conversation with the board at a time. The capture loop, the Beacon
  // button (GPIO) and the serial log's send box all run on the same port; if
  // two of them write before reading, each can read the other's reply.
  _exclusive(fn) {
    const run = this._busy.then(fn, fn);
    this._busy = run.catch(() => {});
    return run;
  }

  // Wait up to ms for any byte to arrive; true if something is waiting.
  async _waitData(ms) {
    if (this.queued) return true;
    if (this.failed) throw this.failed;
    await new Promise(resolve => {
      const t = setTimeout(() => { this.wake = null; resolve(); }, ms);
      this.wake = () => { clearTimeout(t); this.wake = null; resolve(); };
    });
    return this.queued > 0;
  }

  /**
   * The serial log's send box: send one text command, return its reply lines.
   * Waits up to 5 s for the first line, then collects any further lines that
   * follow within 150 ms (LIMITS?, CAPS and friends are one line; a few
   * diagnostics print more). Commands that answer with binary data are
   * refused, since the capture loop owns that framing.
   *
   * A command that changes something the page also sets (FREQ, GAIN,
   * BANDWIDTH, LPF) makes the page forget what it last sent, so the page's own
   * controls are re-applied on the next capture and the display stays honest.
   * GPIO updates the pin state the Beacon button reads.
   */
  send(cmd) {
    cmd = String(cmd).trim();
    if (!cmd) return Promise.resolve({ lines: [], reapplied: false });
    if (/^(CAP\d*|IQS|SPEC)\b/i.test(cmd)) {
      return Promise.reject(new Error(`${cmd.split(/\s/)[0].toUpperCase()} answers with binary data; the capture loop already does that`));
    }
    return this._exclusive(async () => {
      if (!this.writer) throw new Error('Connect the board first.');
      await this._cmd(cmd);
      const lines = [await this._line()];
      while (lines.length < 64 && await this._waitData(150)) lines.push(await this._line());
      const word = cmd.split(/\s/)[0].toUpperCase();
      let reapplied = false;
      if (word === 'FREQ') { this.frequency = null; reapplied = true; }
      else if (word === 'GAIN' && !cmd.includes('?')) { this.gainSetting = null; reapplied = true; }
      else if (word === 'BANDWIDTH' || word === 'LPF') { if (this.bwSetting != null) this.bwSetting = 'unknown'; reapplied = !!this.bwLimits; }
      else if (word === 'GPIO') {
        const m = /^GPIO\s+(\d+)\s+([Z01])$/i.exec(cmd);
        if (m && lines[0] === `OK GPIO ${m[1]} ${m[2].toUpperCase()}`) {
          const entry = this.gpioPins.find(p => p.pin === Number(m[1]));
          if (entry) entry.state = m[2].toUpperCase();
        }
      }
      return { lines, reapplied };
    });
  }

  // Resync after a port open (which may reset the board) by sending a unique
  // marker and discarding everything up to its echo.
  async _sync(attempts = 3, waitMs = 2000) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const marker = 'SYNC ' + Date.now(), deadline = performance.now() + waitMs;
      await this._cmd('\n' + marker);
      let w = '';
      try {
        for (let j = 0; j < 70000; j++) {
          w += String.fromCharCode((await this._read(1, deadline))[0]);
          if (w.length > marker.length + 1) w = w.slice(-marker.length - 1);
          if (w === marker + '\n') return;
        }
      } catch (e) { if (this.failed) throw e; }
    }
    throw new Error('Could not sync with the board. Unplug the XIAO and plug it back in, make sure ESP-SDR firmware is installed, and close any other SDR page or serial monitor.');
  }

  // ---- interrupt / reset: the console's two ways out of a stuck link ----

  // Everything waiting on the port gives up: the exchange in flight and any
  // queued behind it reject with code INTERRUPTED the next time they read.
  _abortPending() {
    this._interrupted = true;
    if (this.wake) this.wake();
  }

  /**
   * Soft: abandon whatever the page was waiting for, drop the unread bytes
   * and resync with the firmware. The board keeps running and the port stays
   * open. The page's cached tuning is forgotten, so its controls are
   * re-applied on the next capture.
   */
  interrupt() {
    if (!this.port && !this.writer) return Promise.reject(new Error('Connect the board first.'));
    this._abortPending();
    this.health.interrupts++;
    return this._exclusive(async () => {
      this._interrupted = false;
      this.queue = []; this.queued = 0;
      await this._sync();
      this.frequency = null; this.gainSetting = null;
      if (this.bwSetting != null) this.bwSetting = 'unknown';
    });
  }

  /**
   * Hard: reboot the chip by pulsing its reset line through the serial
   * control signals (RTS drives EN on ESP32 boards, the same pulse flashing
   * tools end with), then sync and negotiate again as after a fresh connect.
   * On boards whose USB port is the chip itself the port can disappear with
   * the reboot; the pump then reports the disconnect and this rejects.
   */
  reset() {
    if (!this.port) return Promise.reject(new Error('Connect the board first.'));
    if (typeof this.port.setSignals !== 'function') return Promise.reject(new Error('This browser cannot drive the serial control lines.'));
    this._abortPending();
    this.health.resets++;
    return this._exclusive(async () => {
      this._interrupted = false;
      await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
      await new Promise(r => setTimeout(r, this.resetPulseMs));
      await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
      await new Promise(r => setTimeout(r, this.bootWaitMs));
      if (this.failed) throw this.failed;
      this.queue = []; this.queued = 0;
      this.frequency = null; this.gainSetting = null; this.bwSetting = null;
      await this._sync();
      return this._negotiate();
    });
  }

  // ---- connect / negotiate ----
  async connect() {
    if (!navigator.serial) throw new Error('This browser has no Web Serial. Use Chrome or Edge on a laptop or desktop.');
    if (!isSecureContext) throw new Error('Serve this page over HTTPS or localhost.');
    const port = await navigator.serial.requestPort();
    // What the port is. Espressif's own USB is the chip itself, where the baud rate means nothing. Anything else is a
    // USB-to-serial chip in front of the chip's UART, and then both ends must agree on a rate: ESP-SDR starts at
    // 2 Mbaud, builds for slow serial chips (this project's "bridge" builds) at 921600, and 1 Mbaud is what ESP-SDR's
    // own viewer can switch to. Each is tried until the board answers; the one that worked is tried first next time.
    let usb = {}; try { usb = port.getInfo?.() || {}; } catch { /* a port that does not say */ }
    const bridge = usb.usbVendorId != null && usb.usbVendorId !== ESPRESSIF_USB_VENDOR, key = `${usb.usbVendorId}:${usb.usbProductId}`;
    const rates = bridge ? linkRates(rememberedBaud(key)) : [LINK_BAUDS[0]];
    let lastError = null;
    for (const [i, baudRate] of rates.entries()) {
      try {
        await port.open({ baudRate, bufferSize: 131072, flowControl: 'none' });
      } catch (e) {
        if (!bridge || /already open|in use/i.test(String(e.message))) throw e;      // a rate the serial chip refuses is one more to pass over; a port that is taken is not
        lastError = e; this.onLog(`[link] ${baudRate} baud: the port would not open at that rate`); continue;
      }
      this.port = port;
      this.reader = port.readable.getReader();
      this.writer = port.writable.getWriter();
      this.queue = []; this.queued = 0; this.failed = null;
      this.pumping = this._pump();
      try {
        await this._sync(bridge ? 2 : 3, bridge ? this.linkSyncMs : 2000);      // a board behind a serial chip may be restarting (opening the port can reset it): two tries of 1.5 s cover that
        this.link = { kind: bridge ? 'bridge' : 'usb', baud: bridge ? baudRate : null, usbVendor: usb.usbVendorId ?? null, usbProduct: usb.usbProductId ?? null };
        if (bridge) { rememberBaud(key, baudRate); this.onLog(`[link] through a USB-to-serial chip at ${baudRate} baud${baudRate < 2000000 ? `: a full capture takes about ${(32760 * 10 / baudRate).toFixed(2)} s to arrive` : ''}`); }
        return await this._negotiate();
      } catch (e) {
        lastError = e;
        if (!bridge || i === rates.length - 1 || !/Could not sync/.test(String(e.message))) { if (bridge && /Could not sync/.test(String(e.message))) e.message = `The board did not answer at ${rates.join(', ')} baud. ` + e.message.replace('Unplug the XIAO and plug it back in', 'Tap its RESET button, or unplug it and plug it back in'); throw e; }
        this.onLog(`[link] no answer at ${baudRate} baud, trying ${rates[i + 1]}`);
        // let go of the port to open it again at the next rate
        try { await this.reader.cancel(); } catch {} try { await this.pumping; } catch {} try { this.reader.releaseLock(); } catch {} this.reader = null;
        try { this.writer.releaseLock(); } catch {} this.writer = null;
        try { await port.close(); } catch {} this.port = null;
      }
    }
    throw lastError || new Error('Could not open the port.');
  }

  async _negotiate() {
    await this._cmd('INFO');
    const info = await this._line();
    const m = /^(ESP32|C2|C3|C5|C6|C61|H2|S2|S3|S31)SDR (\d+) burst (\d+)$/.exec(info);
    if (/^XWSRC\b/.test(info)) throw new Error('This board is running the signal source firmware: it transmits test packets and cannot receive. Control it, or put the receiver firmware back, from the Firmware page (link at the top).');
    if (/^XWTONE\b/.test(info)) throw new Error('This board is running the test tone firmware: it transmits a carrier on command and cannot receive. Control it, or put the receiver firmware back, from the Firmware page (link at the top).');
    if (/^XWSNF\b/.test(info)) throw new Error('This board is running the sniffer firmware: it reports frames from the chip\'s own radio and does not capture samples. Use it, or put the receiver firmware back, from the Firmware page (link at the top).');
    if (!m) throw new Error('This board is not running ESP-SDR burst firmware (got: "' + info + '"). The About page (link at the top) has the setup steps.');
    this.family = m[1];
    this.protocol = Number(m[2]);
    this.maxSamples = Number(m[3]);
    this.identity = info;
    this.onLog('← ' + info);

    await this._cmd('CAPS');
    const caps = (await this._line()).split(' ');
    this.caps = caps.filter((c, i) => c && !(i === 0 && c === 'CAPS'));   // the reply line starts with the word CAPS
    this.hasGain = caps.includes('GAIN');
    this.hasHwAgc = caps.includes('HWAGC');
    this.hasGpio = caps.includes('GPIO');
    this.hasLpfAuto = caps.includes('LPFANA');   // C3: `LPF AUTO` restores the calibrated filter

    // Gain range: prefer LIMITS?, fall back to GAIN?
    if (caps.includes('RXLIMITS')) {
      await this._cmd('LIMITS?');
      const lim = JSON.parse((await this._line('LIMITS ')).slice(7));
      if (Array.isArray(lim.gain)) [this.gainMin, this.gainMax, this.gainStep] = lim.gain;
      if (Array.isArray(lim.rates) && lim.rates.length) this.rxRates = lim.rates.filter(r => RATE_CODES.includes(r));
      if (Array.isArray(lim.bits) && lim.bits.length) this.sampleBits = lim.bits;
      if (Array.isArray(lim.bandwidth) && lim.bandwidth.length >= 2) this.bwLimits = lim.bandwidth;
    } else {
      // Older builds without LIMITS?: the RX40 / RX16 flags say which slower rates exist.
      this.rxRates = [80000000, ...(caps.includes('RX40') ? [40000000] : []), ...(caps.includes('RX16') ? [16000000] : [])];
      if (this.hasGain) {
        await this._cmd('GAIN?');
        const g = (await this._line('GAIN ')).split(' ');
        this.gainMin = Number(g[3]); this.gainMax = Number(g[4]);
      }
    }
    // Fallback when the board lists nothing: every chip has 80 MS/s.
    if (!this.rxRates.length) this.rxRates = [80000000];

    if (this.hasGpio) {
      await this._cmd('GPIO?');
      const line = await this._line('', 512);
      const pins = line.slice(4).trim();
      this.gpioPins = pins ? pins.split(' ').map(e => { const [p, s] = e.split(':'); return { pin: Number(p), state: s }; }) : [];
    }
    // Which build is this? Informational: a board that cannot say still works.
    this.build = null;
    if (caps.includes('VERSION')) {
      await this._cmd('VERSION?');
      const line = await this._line();
      try {
        const v = JSON.parse(line.replace(/^VERSION\s+/, ''));
        if (v && typeof v === 'object') {
          const text = k => typeof v[k] === 'string' ? v[k].slice(0, 80) : null;
          this.build = { revision: text('revision'), build_date: text('build_date'), build_timestamp: text('build_timestamp'), profile: text('profile') };
        }
      } catch { /* an unreadable VERSION reply is not a reason to refuse the board */ }
    }
    this.deviceName = this.family === 'ESP32' ? 'ESP32' : 'ESP32-' + this.family;
    // The ya-esp32-sdr build of the receiver lists XW_META in CAPS: it can report, with each capture, when it
    // finished and which gain indices it was taken at. Stock ESP-SDR does not list it and is never asked.
    this.xwMeta = false; this.clock = null;
    if (caps.includes('XW_META')) {
      try {
        await this._cmd('XW_META ON');
        this.xwMeta = (await this._line()) === 'OK';
        if (this.xwMeta) {
          // the board's clock against this computer's, good to about the USB round trip (a few ms)
          const t0 = performance.now(); await this._cmd('XW_TIME?');
          const m = /^XW_TIME (\d+)$/.exec(await this._line()), t1 = performance.now();
          if (m) this.clock = { boardUs: Number(m[1]), hostMs: performance.timeOrigin + (t0 + t1) / 2, roundTripMs: +(t1 - t0).toFixed(2) };
          this.onLog('← capture details on (XW_META): gain used and board time come with each capture');
        }
      } catch { /* capture details are optional: the board still works without them */ }
    }
    // Also from the ya-esp32-sdr build: a name kept on the board, and XW_HEALTH? (asked only when something wants it,
    // because it reads the chip's temperature sensor).
    this.hasWhen = caps.includes('XW_WHEN');       // XW_WHEN: capture at a set board time or on a pin's edge; edge times and pulses (./when.js)
    this.hasGate = caps.includes('XW_GATE');       // XW_GATE: the board sends only a capture that holds a signal (./gate.js)
    this.hasHealth = caps.includes('XW_HEALTH'); this.hasLabel = caps.includes('XW_LABEL'); this.label = null;
    if (this.hasLabel) {
      try { await this._cmd('XW_LABEL?'); const m = /^XW_LABEL (\S+)$/.exec(await this._line()); this.label = m && m[1] !== '-' ? m[1] : null; if (this.label) this.onLog('← this board is labeled ' + this.label); }
      catch { /* a label is optional */ }
    }
    return { link: this.link, identity: info, label: this.label, capture_details: this.xwMeta, protocol: this.protocol, build: this.build, family: this.family, device: this.deviceName, rates: this.rxRates, bandwidth: this.bwLimits, gpio: this.gpioPins };
  }

  async disconnect() {
    try {
      if (this.writer && !this.failed) { try { await this._cmd('RELEASE'); } catch {} }
    } finally {
      if (this.reader) { try { await this.reader.cancel(); } catch {} ; try { await this.pumping; } catch {} ; try { this.reader.releaseLock(); } catch {} ; this.reader = null; }
      if (this.writer) { try { this.writer.releaseLock(); } catch {} ; this.writer = null; }
      if (this.port) { try { await this.port.close(); } catch {} ; this.port = null; }
      this.frequency = null; this.gainSetting = null; this.bwSetting = null;
    }
  }

  // ---- radio controls ----
  async tune(freqMHz) {
    if (!Number.isInteger(freqMHz)) throw new Error('Frequency must be a whole number of MHz.');
    if (this.frequency === freqMHz) return;
    this.frequency = null;
    await this._cmd('FREQ ' + freqMHz);
    await this._line('OK');
    this.frequency = freqMHz;
  }

  async setGain(mode = 'HARDWARE', index = 40) {
    if (!this.hasGain) return { mode: 'none', index: null };
    const setting = mode === 'MANUAL' ? 'MANUAL ' + index : 'HARDWARE';
    if (setting !== this.gainSetting) {
      await this._cmd('GAIN ' + setting);
      await this._line('OK');
      this.gainSetting = setting;
    }
    return { mode, index: mode === 'MANUAL' ? index : null };
  }

  // Analog receive filter. 'auto' leaves the chip's calibrated filter alone
  // (what the firmware does after boot); a number is approximate MHz, 0 =
  // widest. Takes effect from the next capture.
  // bwSetting 'unknown' = someone typed BANDWIDTH/LPF in the send box:
  // whatever the page asks for next is sent.
  async setBandwidth(mhz = 'auto') {
    if (!this.bwLimits) return null;
    if (mhz === 'auto') {
      if (this.bwSetting != null && this.bwSetting !== 'auto') {
        await this._cmd(this.hasLpfAuto ? 'LPF AUTO' : 'BANDWIDTH 0');
        await this._line('OK');
      }
      this.bwSetting = 'auto';
      return 'auto';
    }
    const [lo, hi] = this.bwLimits;
    mhz = Math.round(mhz);
    if (mhz && (mhz < lo || mhz > hi)) throw new Error(`Bandwidth must be 0 (open) or ${lo}–${hi} MHz.`);
    if (mhz !== this.bwSetting) {
      await this._cmd('BANDWIDTH ' + mhz);
      await this._line('OK');
      this.bwSetting = mhz;
    }
    return mhz;
  }

  setGpio(pin, state) { return this._exclusive(() => this._setGpio(pin, state)); }

  /** ya-esp32-sdr build only: the board's own state (see PROTOCOL.md, XW_HEALTH?). null when the firmware has no such command. */
  boardHealth() {
    if (!this.hasHealth) return Promise.resolve(null);
    return this._exclusive(async () => {
      await this._cmd('XW_HEALTH?');
      const line = await this._line('', 512);
      if (!line.startsWith('XW_HEALTH ')) throw new Error('Unexpected XW_HEALTH reply: ' + line.slice(0, 60));
      return JSON.parse(line.slice(10));
    });
  }

  /** ya-esp32-sdr build only: store a name on the board ('' removes it). */
  setLabel(text) {
    if (!this.hasLabel) return Promise.reject(new Error('This firmware cannot store a label: the ya-esp32-sdr build of the receiver can.'));
    if (text && !LABEL_RE.test(text)) return Promise.reject(new Error('A label is 1 to 24 letters, digits, dots, dashes or underscores, starting with a letter or digit.'));
    return this._exclusive(async () => {
      await this._cmd('XW_LABEL ' + (text || '-'));
      const r = await this._line();
      if (r !== 'OK') throw new Error(r === 'ERR xw_label_store' ? 'The board could not write its flash.' : r);
      this.label = text || null;
    });
  }

  /**
   * XW_WHEN: the board's clock at the next edge on a pin (µs), or null on a timeout. `armed` is called once the
   * board has been told to wait, so a pulse can be sent from another board.
   */
  edgeTime(pin, edge = 'rise', timeoutMs = 1000, armed = () => {}) {
    if (!this.hasWhen) return Promise.reject(new Error('This firmware cannot time an edge.'));
    return this._exclusive(async () => {
      await this._cmd(edgeCommand(pin, edge, timeoutMs)); armed();
      const line = await this._line('', 512, timeoutMs + 3000); if (line.startsWith('ERR')) throw new Error(`${line}: pin ${pin} is not free on this board`);
      const w = parseWhenLine(line); if (!w) throw new Error('Unexpected reply to XW_EDGE: ' + line);
      return w.result === 'edge' ? w.us : null;
    });
  }
  /** XW_WHEN: put a pulse on a pin; resolves with the board's clock just before the pin went high (µs). */
  pulse(pin, widthUs = 200) {
    if (!this.hasWhen) return Promise.reject(new Error('This firmware cannot send a pulse.'));
    return this._exclusive(async () => {
      await this._cmd(pulseCommand(pin, widthUs));
      const line = await this._line(); if (line.startsWith('ERR')) throw new Error(`${line}: pin ${pin} is not free on this board`);
      const w = parseWhenLine(line); if (w?.result !== 'sent') throw new Error('Unexpected reply to XW_PULSE: ' + line);
      return w.us;
    });
  }

  async _setGpio(pin, state) {
    if (!this.hasGpio) throw new Error('This firmware has no spare GPIO.');
    await this._cmd(`GPIO ${pin} ${state}`);
    const r = await this._line();
    if (r !== `OK GPIO ${pin} ${state}`) throw new Error(r.startsWith('ERR') ? r : 'Unexpected GPIO reply');
    const entry = this.gpioPins.find(p => p.pin === pin);
    if (entry) entry.state = state;
  }

  // ---- one raw capture -> {iq, spectrum, peak} ----
  // bits: 8 or 10 ; fft: power of two <= samples ; rate in Hz
  // samples: leave out for a full capture; a shorter one (256 or more) is quicker to fetch, for sweeps that want many looks
  capture(opts) { return this._exclusive(() => this._capture(opts)); }

  async _capture({ frequency, rate = 80000000, bits = 8, fft: nfft = 2048, gainMode = 'HARDWARE', gain = 40, bandwidth = null, window: win = 'hann', iqCorrect = false, samples = null, gate = null, at = null, trigger = null, mark = null } = {}) {
    if ((at != null || trigger) && !this.hasWhen) throw new Error('This firmware cannot choose when to capture: the ya-esp32-sdr build of the receiver can.');
    if (gate && !this.hasGate) throw new Error('This firmware cannot wait for a signal: the ya-esp32-sdr build of the receiver can.');
    // mark: { pin }. The pin is raised just before the capture, in the same write as the capture command, so the board
    // goes from one to the other without waiting for the page: another board that times the edge (XW_EDGE) then knows
    // when this capture began. Needs only the GPIO commands, so it works on stock ESP-SDR. The caller sets the pin low
    // beforehand and frees it afterwards.
    if (mark && (gate || at != null || trigger)) throw new Error('A marked capture cannot also wait for something.');
    if (mark && !this.hasGpio) throw new Error('This firmware has no spare GPIO to mark a capture with.');
    if (!this.port) throw new Error('Connect the board first.');
    const divider = RATE_CODES.indexOf(rate);
    if (divider < 0) throw new Error('Unsupported sample rate.');
    const start = performance.now();
    if (frequency != null) await this.tune(frequency);
    const g = await this.setGain(gainMode, gain);
    const bw = bandwidth == null ? this.bwSetting : await this.setBandwidth(bandwidth);

    const n = Math.max(nfft, 256, Math.min(this.maxSamples, 16380, samples ?? 16380));
    let bytes, captureUs, retries = 0, details = null, gated = null, edgeUs = null;
    const when = at != null || !!trigger;
    // Where the time of one capture goes (ms), for the self-test: applying the controls, waiting
    // for the board to capture and answer, reading the samples off the link, and the page's own DSP.
    const timing = { setupMs: performance.now() - start, waitMs: 0, readMs: 0, dspMs: 0 };
    for (let attempt = 0; ; attempt++) {
      const sent = performance.now();
      await this._cmd((mark ? markCommand(mark.pin) + '\n' : '') + (gate ? gateCommand(n, divider, bits, gate) : at != null ? atCommand(at, n, divider, bits) : trigger ? trigCommand(trigger.pin, trigger.edge, trigger.timeoutMs, n, divider, bits) : `CAP${bits * 2} ${n} ${divider}`));
      try {
        if (mark) { const ok = await this._line(); if (ok !== `OK GPIO ${mark.pin} 1`) throw new Error(ok.startsWith('ERR') ? `${ok}: pin ${mark.pin} cannot be used to mark a capture` : 'Unexpected reply to the mark: ' + ok); }
        let header = await this._line('', 512, gate ? gate.timeoutMs + 3000 : at != null ? AT_MAX_AHEAD_MS + 5000 : trigger ? trigger.timeoutMs + 5000 : 5000);
        if (header.startsWith('ERR')) throw new Error(header);
        if (when) {
          // a wait that ended without a capture says so in one line
          const w = parseWhenLine(header);
          if (w) return { when: w, iq: null, frequency: this.frequency, rate, bits, gain: g, bandwidth: bw, retries: attempt, elapsedMs: performance.now() - start };
        }
        if (gate) {
          // first the board says how the wait ended; samples follow only after a hit
          gated = parseGateLine(header);
          if (!gated) throw Object.assign(new Error('Bad gate reply'), { code: 'DAMAGED' });
          if (gated.result !== 'hit') return { gate: gated, iq: null, frequency: this.frequency, rate, bits, gain: g, bandwidth: bw, retries: attempt, elapsedMs: performance.now() - start };
          header = await this._line();
        }
        const answered = performance.now();
        if (header.startsWith('ERR')) throw new Error(header);
        const h = /^DATA (\d+) ([0-9a-fA-F]{1,8}) (\d+)(?: XW([12]) (\d+) (\d+) (\d+) (\d+) (\d+)(?: (\d+))?)?$/.exec(header);
        if (!h || Number(h[1]) !== n) throw Object.assign(new Error('Bad capture header'), { code: 'DAMAGED' });
        const need = Math.ceil(n * bits * 2 / 8);
        bytes = await this._read(need, performance.now() + 5000, 500);
        if (trigger) { const w = parseWhenLine(await this._line()); if (w?.result === 'edge') edgeUs = w.us; }      // after a triggered capture: the board's clock at the edge
        if (crc32(bytes) !== parseInt(h[2], 16)) throw Object.assign(new Error('Capture CRC mismatch'), { code: 'DAMAGED' });
        captureUs = Number(h[3]); retries = attempt;
        details = h[4] ? { boardUs: Number(h[5]), gainUsed: gainFromHeader(Number(h[4]), h.slice(6, 11).map(x => x == null ? null : Number(x))) } : null;
        timing.waitMs = answered - sent; timing.readMs = performance.now() - answered;
        break;
      } catch (e) {
        if (this.failed || !['TIMEOUT', 'DAMAGED'].includes(e.code)) throw e;
        if (when || mark) { try { await this._sync(); } catch { /* the caller hears of the first error */ } throw e; }   // its moment has passed: asking again would be another capture, so the caller decides
        this.health[e.code === 'TIMEOUT' ? 'timeouts' : 'damaged']++;
        this.health.lastError = e.message; this.health.lastErrorAt = Date.now();
        try { await this._sync(); } catch (se) { throw new Error(`${e.message}; resync failed: ${se.message}`); }
        this.health.resyncs++;
        if (attempt >= 5) throw new Error(`Capture failed after 6 tries: ${e.message}`);
      }
    }

    // Unpack to Float32 interleaved I/Q in -1..1. Q is negated to match the
    // ESPARGOS convention (spectrum orientation).
    const dspStart = performance.now();
    const iq = new Float32Array(n * 2);
    if (bits === 8) {
      for (let j = 0; j < n; j++) {
        let i = bytes[j * 2], q = bytes[j * 2 + 1];
        if (i >= 128) i -= 256; if (q >= 128) q -= 256;
        iq[2 * j] = (i * 4) / 512; iq[2 * j + 1] = -(q * 4) / 512;
      }
    } else { // 10-bit packed, 20 bits per pair, LSB first
      let acc = 0, nbits = 0, k = 0;
      for (let j = 0; j < n; j++) {
        while (nbits < 20) { acc |= bytes[k++] << nbits; nbits += 8; }
        const w = acc & 0xfffff; acc >>>= 20; nbits -= 20;
        let i = w & 1023, q = w >>> 10;
        if (i >= 512) i -= 1024; if (q >= 512) q -= 1024;
        iq[2 * j] = i / 512; iq[2 * j + 1] = -q / 512;
      }
    }

    // An INFO (from the serial log or the self-test) or a board reset turns capture details off: turn them back on.
    if (this.xwMeta && !details) { try { await this._cmd('XW_META ON'); if ((await this._line()) !== 'OK') this.xwMeta = false; } catch { /* the next capture will say */ } }

    const ps = spectrum(iq, nfft, { window: win, iqCorrect });
    let peak = 0;
    for (let j = 1; j < ps.length; j++) if (ps[j] > ps[peak]) peak = j;
    timing.dspMs = performance.now() - dspStart;
    return {
      timing,
      iq, spectrum: ps, fft: nfft, rate, bits,
      frequency: this.frequency, gain: g, bandwidth: bw,
      peakHz: this.frequency * 1e6 + (peak - nfft / 2) * rate / nfft,
      peakDb: ps[peak],
      captureUs, samples: n, retries,
      // gated captures only: how the board's wait went ({ result: 'hit', attempts, waitedUs, hits, peak }) and the share of it spent capturing
      gate: gated && { ...gated, listening: listeningShare(gated, captureUs) },
      askedUs: at, edgeUs,                       // XW_WHEN: the board time asked for, and the board time of the edge that started it
      // ya-esp32-sdr receiver build only: gain indices the capture was taken at, and the board's clock when it finished
      gainUsed: details?.gainUsed ?? null, boardUs: details?.boardUs ?? null,
      elapsedMs: performance.now() - start,
    };
  }
}
