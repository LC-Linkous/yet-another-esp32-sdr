// SPDX-License-Identifier: GPL-3.0-only
/**
 * A serial port that speaks one command per line and one reply line each:
 * the shape of this project's own firmware images. Lines that start with a
 * given prefix (a stream of events between replies) go to a handler instead.
 */
export class LinePort {
  /** @param o.onEvent(line) for lines matching o.eventPrefix; o.onStray(line) for a line nobody asked for (boot text); o.onClose() when the port goes away by itself */
  constructor({ eventPrefix = null, onEvent = null, onStray = null, onClose = null, timeoutMs = 3000 } = {}) {
    Object.assign(this, { eventPrefix, onEvent, onStray, onClose, timeoutMs });
    this.port = this.reader = this.writer = null; this.buffer = ''; this.waiting = null; this.open = false; this.chain = Promise.resolve();
    this.baud = 115200;      // this project's own images talk on the chip's USB, where the rate means nothing; a receiver behind a USB-to-serial chip needs its own (openAt)
    this.enc = new TextEncoder(); this.dec = new TextDecoder();
  }
  async connect() {
    this.port = this.last = await navigator.serial.requestPort(); await this._open();
  }
  /** Open the port chosen last time again, without asking. Throws when there is none, or it cannot be opened (unplugged, or in use elsewhere). */
  /** Forget the port chosen last time (the board was unplugged, or another is wanted). */
  forget() { this.last = null; }
  async reopen() {
    if (this.open) return; if (!this.last) throw new Error('no port chosen yet');
    this.port = this.last; await this._open();
  }
  /** Which USB device the port is: { usbVendorId, usbProductId }, or {} when it does not say. */
  get usb() { try { return (this.port || this.last)?.getInfo?.() || {}; } catch { return {}; } }
  /** Close and open again at another rate; the rate is kept for reopen(). */
  async openAt(baud) { if (this.open) await this.close(); this.baud = baud; this.port = this.last; await this._open(); }
  async _open() {
    await this.port.open({ baudRate: this.baud });
    this.reader = this.port.readable.getReader(); this.writer = this.port.writable.getWriter(); this.buffer = ''; this.open = true;
    this._pump();
  }
  async _pump() {
    try {
      for (;;) {
        const { value, done } = await this.reader.read(); if (done) break;
        this.buffer += this.dec.decode(value, { stream: true });
        let k; while ((k = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, k).replace(/\r/g, '').trim(); this.buffer = this.buffer.slice(k + 1);
          if (!line) continue;
          if (this.eventPrefix && line.startsWith(this.eventPrefix)) this.onEvent?.(line);
          else if (this.waiting) { const w = this.waiting; this.waiting = null; w(line); }
          else this.onStray?.(line);
        }
      }
    } catch { /* closed or lost */ }
    // the board was unplugged or the port was lost: say so first, then clean up (closing a port that has gone can hang)
    if (this.open) { this.open = false; this.onClose?.(); this.close(); }
  }
  /** Send a command and wait for its reply line. Commands queue: one at a time. */
  ask(cmd, timeoutMs = this.timeoutMs) {
    return (this.chain = this.chain.catch(() => {}).then(async () => {
      if (!this.writer) throw new Error('not connected');
      const reply = new Promise((res, rej) => { this.waiting = res; setTimeout(() => { if (this.waiting === res) { this.waiting = null; rej(new Error(`no answer to ${cmd}`)); } }, timeoutMs); });
      await this.writer.write(this.enc.encode(cmd + '\n'));
      return reply;
    }));
  }
  /** @param last a command to send without waiting, on the way out (e.g. OFF) */
  async close(last = null) {
    this.open = false;
    const { port, reader, writer } = this; this.port = this.reader = this.writer = null;
    // every step is given a second: a port whose board has been unplugged may never answer
    const soon = p => Promise.race([Promise.resolve(p).catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
    if (last && writer) await soon(writer.write(this.enc.encode(last + '\n')));
    if (reader) await soon(reader.cancel());
    try { reader?.releaseLock(); } catch { /* already gone */ }
    try { writer?.releaseLock(); } catch { /* already gone */ }
    if (port) await soon(port.close());
  }
}
