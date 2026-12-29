// SPDX-License-Identifier: GPL-3.0-only
/**
 * A board that transmits, connected to the tool page beside the receivers:
 * the test tone image or the signal source image (firmware/tone,
 * firmware/sigsrc). It takes no captures; the page tells it what to send
 * while the receivers measure.
 *
 * The tone board turns its output off by itself when its hold time runs
 * out, so a page that crashes or is closed does not leave a carrier on.
 */
import { LinePort } from './lineport.js';
import { identify, toneCommand } from '../ui/bench.js';

export const HOLD_S = 120;       // asked for with every tone: a measurement step is far shorter, and the tone ends by itself if the page stops asking

export class Transmitter {
  constructor(id, { onClose = () => {} } = {}) {
    this.id = id; this.kind = null; this.chip = null; this.sourceId = null; this.sending = null;
    this.port = new LinePort({ onClose: () => { this.sending = null; onClose(this); } });
  }
  get open() { return this.port.open; }
  get title() { return this.kind === 'tone' ? `test tone on ${this.chip}` : this.kind === 'source' ? `signal source${this.sourceId != null ? ` #${this.sourceId}` : ''} on ${this.chip}` : 'transmitter'; }
  /** Ask for a port and find out what is on it. Throws (and closes) when it is neither transmitting image. */
  async connect() {
    await this.port.connect();
    let info = ''; try { info = await this.port.ask('INFO', 2000); } catch { /* said below */ }
    const who = identify(info);
    if (!who) { await this.port.close(); throw new Error(info ? `That board is not running the test tone or the signal source image (it answered "${info.slice(0, 40)}"). Flash one from the Firmware page.` : 'That board did not answer. It may be running another image, or still starting.'); }
    this.kind = who.kind; this.chip = who.chip; this.sourceId = who.id;
    return this;
  }
  async _ok(cmd) { const r = await this.port.ask(cmd); if (!r.startsWith('OK')) throw new Error(`the ${this.kind === 'tone' ? 'tone' : 'source'} board refused ${cmd}: ${r}`); return r; }
  /** A carrier at mhz (even, 2402 to 2480) with attenDb of attenuation. */
  async tone(mhz, attenDb) { await this._ok('HOLD ' + HOLD_S); await this._ok(toneCommand(mhz, attenDb)); this.sending = { mhz, attenDb }; }
  async off() { this.sending = null; if (this.open && this.kind === 'tone') await this.port.ask('OFF').catch(() => {}); }
  /** The signal source: begin or end sending its test packets. */
  async start() { await this._ok('START'); this.sending = true; }
  async stop() { await this._ok('STOP'); this.sending = null; }
  /** The board's own account of itself (STATUS?), or null when it gives none. */
  async status() { try { const line = await this.port.ask('STATUS?'); return line.startsWith('STATUS ') ? JSON.parse(line.slice(7)) : null; } catch { return null; } }
  /** A tone is turned off on the way out; a signal source is left as it is, since it may be meant to run by itself. */
  async close() { await this.port.close(this.kind === 'tone' ? 'OFF' : null); this.sending = null; }
}
