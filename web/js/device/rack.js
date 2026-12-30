// SPDX-License-Identifier: GPL-3.0-only
/**
 * The boards the page holds, and which one its controls act on.
 *
 * Until the end of 2026 the page had one "session": one radio, running or
 * not. A Board is that session made into an object, so that there can be
 * more than one, and a Rack is the list of them with one selected. The views,
 * the controls, the console, the self-test and the recorder all act on the
 * selected board; with one board connected nothing is different from before.
 *
 *   board.id        'A' … 'J': a letter for the session, the lowest one free
 *   board.kind      'board' (a real one), 'sim' (the simulator) or 'replay' (a recording being played)
 *   board.radio     the client (EspSdr, SimSdr or SigmfPlayer)
 *   board.info      what connect() returned: device, identity, label, build …
 *   board.running   its capture loop is alive
 *   board.paused    the loop is alive and asking for nothing
 *   board.settings  null while it is the selected board (it follows the page's controls);
 *                   otherwise the capture settings it keeps running with
 *   board.stats     captures counted, their rate, the last frequency and peak level: what the rack shows
 */
import { GateTally } from './gate.js';
import { BoardClock } from './clock.js';
import { LinkStats, History } from '../ui/sessionreport.js';

export const MAX_BOARDS = 10;
const LETTERS = 'ABCDEFGHIJ';

export class Board {
  constructor({ id, radio, kind = 'board' }) {
    if (!['board', 'sim', 'replay'].includes(kind)) throw new Error(`unknown kind of board: ${kind}`);
    this.id = id; this.radio = radio; this.kind = kind;
    this.info = null; this.connected = false; this.running = false; this.paused = false;
    this.settings = null;
    // waiting for a signal on the board (the Send control): what the fixed-gain level was measured for, and how the waits are going
    this.gateCal = { key: null, ceilings: [], bests: [] }; this.gateTally = new GateTally(); this.gateShown = 0;
    this.stats = { captures: 0, perSecond: null, lastT: null, frequency: null, rate: null, peakDb: null };
    // this board's clock on the computer's (device/clock.js): what lets packets from several boards share one time line
    this.clock = new BoardClock(); this.clockRead = 0; this.clockReads = 0; this.timedBy = null;
    this.link = new LinkStats(); this.history = new History();    // for the session report: where the link's time goes, and captures a second over the last quarter hour
    this.last = null;        // the newest spectrum { bins, center, rate, t }: a window showing this board draws from it
  }
  get simulated() { return this.kind !== 'board'; }      // as the page has always meant it: no real board behind this
  get replay() { return this.kind === 'replay'; }
  get live() { return this.connected && this.kind === 'board'; }
  /** What the firmware is for. Only receivers can be in the rack so far. */
  get role() { return this.kind === 'replay' ? 'recording' : 'receiver'; }
  get device() { return this.info?.device ?? null; }
  get label() { return this.radio?.label || this.info?.label || null; }
  /** "A · ESP32-S3 “window”": how the board is named wherever it has to be told from another. */
  get title() { return `${this.id}${this.device ? ' · ' + this.device : ''}${this.label ? ` “${this.label}”` : ''}`; }
  /** Count a capture (t in seconds). The rate is smoothed, so one slow capture does not make the number jump. */
  note({ t, frequency = null, rate = null, peakDb = null }) {
    const s = this.stats;
    if (s.lastT != null && t > s.lastT) { const now = 1 / (t - s.lastT); s.perSecond = s.perSecond == null ? now : s.perSecond + 0.15 * (now - s.perSecond); }
    s.lastT = t; s.captures++; s.frequency = frequency; s.rate = rate; s.peakDb = peakDb;
  }
}

export class Rack {
  constructor({ onChange = () => {} } = {}) { this.boards = []; this.selected = null; this.onChange = onChange; }
  get full() { return this.boards.length >= MAX_BOARDS; }
  get size() { return this.boards.length; }
  /** The lowest letter no board has. A board keeps its letter for as long as it is in the rack. */
  nextId() { const free = [...LETTERS].find(l => !this.boards.some(b => b.id === l)); if (!free) throw new Error(`The page holds at most ${MAX_BOARDS} boards.`); return free; }
  get(id) { return this.boards.find(b => b.id === id) ?? null; }
  of(radio) { return this.boards.find(b => b.radio === radio) ?? null; }
  /** Make a board for a radio and put it in the rack. It is not selected by this. */
  add(radio, kind) { const board = new Board({ id: this.nextId(), radio, kind }); this.boards.push(board); this.boards.sort((x, y) => x.id.localeCompare(y.id)); this.onChange('add', board); return board; }   // kept in letter order, so the list does not shuffle
  /**
   * Take a board out. If it was the selected one, nothing is selected afterwards and the board to select next is
   * returned (the one before it in the rack, or the first left): selecting is left to the page, which has to set
   * its controls to what that board has been running with. Otherwise null.
   */
  remove(board) {
    const i = this.boards.indexOf(board); if (i < 0) return null;
    this.boards.splice(i, 1);
    let next = null;
    if (this.selected === board) { this.selected = null; next = this.boards[Math.max(0, i - 1)] ?? null; }
    this.onChange('remove', board);
    return next;
  }
  /**
   * Make a board the one the page acts on. `keep` is what the board being left should continue with
   * (the page's capture settings as they stand); the board being selected goes back to following the controls,
   * and what it had been running with is returned so that the controls can be set to it.
   */
  select(board, keep = null) {
    if (board && !this.boards.includes(board)) throw new Error('that board is not in the rack');
    if (board === this.selected) return null;
    if (this.selected) this.selected.settings = keep;
    const had = board?.settings ?? null;
    this.selected = board; if (board) board.settings = null;
    this.onChange('select', board);
    return had;
  }
}
