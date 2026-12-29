// SPDX-License-Identifier: GPL-3.0-only
/**
 * One board connection for the whole Firmware tab (the tool's own connection, in the top bar, is separate).
 *
 * Every tab that can open a serial port registers here as a holder. A tab
 * that is about to open a port calls takePort() first, and any other tab
 * that still holds one lets go: a port can be held by one connection only,
 * so a tab left connected would otherwise make the next one fail. The strip
 * at the top of the page says what the page holds right now, on which board,
 * and offers the one Disconnect that always applies.
 *
 * A holder is { tab, holding(), board(), release() }:
 *   tab        the tab's name, as the reader sees it
 *   holding()  true while the tab has a port open
 *   board()    what is known of the board ("ESP32-S3"), or null
 *   release(why)  close the port and put the tab's own controls back; `why` ends the sentence
 *                 "Disconnected" (": the Sniffer tab took the board.", or "." for the strip's own button)
 */
const holders = [];
let strip = null;

export function registerHolder(holder) { holders.push(holder); return holder; }

/** What the strip says: pure, so it can be tested without a page. */
export function deskState(list = holders) {
  const h = list.find(x => x.holding());
  return h ? { connected: true, tab: h.tab, board: h.board() || null } : { connected: false, tab: null, board: null };
}

/** Called by a tab before it opens a port (and by the flasher, with no argument): the others let go. */
export async function takePort(me = null, why = me ? `: the "${me.tab}" tab took the board.` : ': a flash needs the port.') {
  const let_go = [];
  for (const h of holders) if (h !== me && h.holding()) { try { await h.release(why); let_go.push(h.tab); } catch { /* it was already gone */ } }
  portChanged();
  return let_go;
}

/** Called by a tab whenever its connection changes. */
export function portChanged() {
  if (!strip) return;
  const s = deskState(), make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  strip.classList.toggle('on', s.connected);
  const parts = [make('span', 'linkstate', s.connected ? 'Connected' : 'Not connected')];
  if (s.connected) {
    parts.push(make('span', 'linkboard', s.board || 'board not identified yet'), make('span', 'linktab', `in the "${s.tab}" tab`));
    const off = make('button', 'small', 'Disconnect'); off.type = 'button';
    off.addEventListener('click', async () => { off.disabled = true; await takePort(null, '.'); });
    parts.push(off);
  } else parts.push(make('span', 'linktab', 'These tabs hold no port, so a flash or the tool can use the board.'));
  strip.replaceChildren(...parts);
}

export function initPortDesk(element) { strip = element; portChanged(); }
