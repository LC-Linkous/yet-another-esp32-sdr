// SPDX-License-Identifier: GPL-3.0-only
/**
 * A recording of several boards at once, and reading one back.
 *
 * The file is a tar holding one ordinary .sigmf archive per board (two or more for a board whose sample rate or
 * bit depth changed on the way: a SigMF file holds one of each) and boards.json, which says which archive is
 * which board. Every capture in the archives carries when it was taken on this computer's clock
 * (espsdr:host_time, the capture's first sample, in seconds) and how well that is known (espsdr:time_unc_ms), so
 * the boards' captures can be put back on one time line. Each archive is also an ordinary recording of one board
 * and replays by itself.
 *
 * Like every recording it holds whatever was on the air, other people's device addresses included.
 *
 *   SessionRecorder        push(board, capture) for every board while recording; toBundle() when stopped
 *   isSessionBundle(name)  by its file name
 *   parseSession(bytes)    { manifest, boards: [{ id, device, label, family, bursts }], t0, span } or null
 */
import { SigmfRecorder, parseRecording, tar, untar } from './sigmf.js';

export const SESSION_REC_FORMAT = 1;
export const SESSION_REC_LIMIT = 400e6;          // bytes of samples held in the tab before the recording stops itself
export const SESSION_MANIFEST = 'boards.json';
export const isSessionBundle = name => /-boards-recording-.*\.tar$/i.test(String(name || ''));
const enc = new TextEncoder(), dec = new TextDecoder();
const safe = s => String(s ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

export class SessionRecorder {
  constructor({ limit = SESSION_REC_LIMIT } = {}) { this.limit = limit; this.recording = false; this.boards = new Map(); this.started = null; this.stoppedBy = null; this.onChange = () => {}; }
  start() { this.boards = new Map(); this.recording = true; this.started = Date.now(); this.stoppedBy = null; this.onChange(this); }
  stop(why = null) { if (!this.recording) return; this.recording = false; this.stoppedBy = why; for (const b of this.boards.values()) for (const s of b.parts) s.stop(); this.onChange(this); }
  get bytes() { let n = 0; for (const b of this.boards.values()) for (const s of b.parts) n += s.bytes; return n; }
  get count() { let n = 0; for (const b of this.boards.values()) for (const s of b.parts) n += s.count; return n; }
  /** Captures per board so far: [{ id, captures }]. */
  get tally() { return [...this.boards.values()].map(b => ({ id: b.id, captures: b.parts.reduce((n, s) => n + s.count, 0) })); }
  /**
   * One capture of one board ({ id, device, label, family }). The capture needs tc (its time on this computer's
   * clock); one without is not kept, since it could not be placed against the other boards'.
   * Returns false when the recording has stopped itself because the limit was reached.
   */
  push(board, cap) {
    if (!this.recording) return false;
    if (!cap?.iq || !Number.isFinite(cap.tc)) return true;
    if (this.bytes + cap.iq.length * (cap.bits === 8 ? 1 : 2) > this.limit) { this.stop('limit'); return false; }
    let b = this.boards.get(board.id);
    if (!b) this.boards.set(board.id, b = { id: board.id, device: board.device ?? null, label: board.label ?? null, family: board.family ?? null, parts: [], timedBy: new Set() });
    let part = b.parts.at(-1);
    if (!part || !part.recording) { part = new SigmfRecorder(); part.start(); b.parts.push(part); }
    if (!part.push(cap)) { part = new SigmfRecorder(); part.start(); b.parts.push(part); part.push(cap); }       // the rate or bit depth changed: a new archive for this board
    if (cap.timedBy) b.timedBy.add(cap.timedBy);
    this.onChange(this);
    return true;
  }
  /** → { name, bytes }: the bundle. `extra` is added to every archive's metadata (the note, for one). */
  toBundle(extra = {}) {
    if (!this.count) throw new Error('nothing recorded');
    const stamp = new Date(this.started ?? Date.now()).toISOString().replace(/[:T]/g, '-').slice(0, 19), base = `ya-esp32-sdr-boards-recording-${stamp}`, files = [], boards = [];
    for (const b of this.boards.values()) {
      const parts = b.parts.filter(s => s.count), names = [];
      parts.forEach((s, i) => {
        const a = s.toArchive(`${base}-board-${safe(b.id)}${parts.length > 1 ? `-part${i + 1}` : ''}`, { ...extra, 'espsdr:session_board': b.id, 'espsdr:board': b.device, 'espsdr:label': b.label, 'core:description': `yet-another-esp32-sdr: board ${b.id} of a recording of several boards (${s.count} bursts); boards.json beside it lists the others` });
        files.push(a); names.push({ file: a.name, captures: s.count, rateHz: s.rate, bits: s.bits });
      });
      if (names.length) boards.push({ id: b.id, device: b.device, label: b.label, family: b.family, timedBy: [...b.timedBy], files: names });
    }
    const manifest = { kind: 'ya-esp32-sdr-boards-recording', format: SESSION_REC_FORMAT, addresses: 'real', made: new Date(this.started ?? Date.now()).toISOString(), stoppedBy: this.stoppedBy, boards,
      note: 'One .sigmf archive per board. Each capture carries espsdr:host_time: when its first sample was taken, in seconds on the recording computer\'s clock, the same clock for every board.' };
    return { name: base + '.tar', bytes: tar([{ name: SESSION_MANIFEST, bytes: enc.encode(JSON.stringify(manifest, null, 1)) }, ...files]) };
  }
}

/**
 * Read a bundle. null when the bytes are not one (no boards.json in a tar): the caller then tries it as an
 * ordinary recording. Throws when it is one and is damaged.
 * boards[].bursts are parseRecording's, each with hostTime; boards with no timed capture are left out.
 * t0: the earliest capture's time; span: from there to the end of the last capture, in seconds.
 */
export function parseSession(bytes) {
  let files; try { files = untar(bytes); } catch { return null; }
  const m = files.find(f => f.name === SESSION_MANIFEST); if (!m) return null;
  let manifest; try { manifest = JSON.parse(dec.decode(m.bytes)); } catch { throw new Error('boards.json in this recording cannot be read'); }
  if (manifest.kind !== 'ya-esp32-sdr-boards-recording' || !Array.isArray(manifest.boards)) return null;
  if (manifest.format > SESSION_REC_FORMAT) throw new Error(`this recording of several boards is format ${manifest.format}; this page reads up to ${SESSION_REC_FORMAT}`);
  const boards = []; let t0 = Infinity, end = -Infinity;
  for (const b of manifest.boards) {
    const bursts = [];
    for (const part of b.files || []) {
      const f = files.find(x => x.name === part.file); if (!f) throw new Error(`${part.file} is listed in boards.json but is not in the recording`);
      for (const burst of parseRecording([f]).bursts) if (Number.isFinite(burst.hostTime)) bursts.push(burst);
    }
    bursts.sort((x, y) => x.hostTime - y.hostTime);
    if (!bursts.length) continue;
    t0 = Math.min(t0, bursts[0].hostTime); const last = bursts.at(-1); end = Math.max(end, last.hostTime + last.iq.length / 2 / last.rate);
    boards.push({ id: String(b.id), device: b.device ?? null, label: b.label ?? null, family: b.family ?? null, bursts });
  }
  if (!boards.length) throw new Error('this recording of several boards holds no captures');
  return { manifest, boards, t0, span: end - t0 };
}
