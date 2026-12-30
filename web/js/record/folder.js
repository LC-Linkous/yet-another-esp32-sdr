// SPDX-License-Identifier: GPL-3.0-only
// A folder on this computer for recordings, chosen once by the user.
//
// Chrome and Edge (the browsers that can also reach a board) let a page write
// into a folder the user picks. The choice is kept in the browser's own
// database (IndexedDB), as the browser's handle to that folder; nothing of the
// recordings themselves is stored in the browser. After a restart the browser
// may ask the user to allow the folder again, which needs a click.
//
// Also here, and needing no browser: what a file holds, judged by the names
// this page gives its files, so a list can say which are safe to share.

/** What a file made by this page holds. 'addresses': other people's device addresses, keep private. 'safe': counts,
 *  levels and replies only. 'depends': an event log, which says in its first line which it is. 'unknown': not one of ours. */
export function holds(name) {
  const n = String(name || '').toLowerCase();
  if (/\.sigmf(-meta|-data)?$/.test(n) || /\.(pcap|pcapng|tar)$/.test(n)) return 'addresses';
  if (!n.startsWith('ya-esp32-sdr-') && !n.startsWith('espsdr-web-')) return 'unknown';
  const rest = n.replace(/^(ya-esp32-sdr|espsdr-web)-/, '');
  if (/^log-.*\.jsonl$/.test(rest)) return 'depends';
  if (/^(burst|packet|sniffer-frames|console)-/.test(rest)) return 'addresses';
  if (/^device-/.test(rest)) return /real/.test(rest) ? 'addresses' : 'safe';
  if (/^\d{4}-\d{2}-\d{2}/.test(rest)) return 'addresses';                 // a packet export is named by its time alone
  if (/^(session|collection|boards|board-comparison|measurement|survey|baseline|hardware-check|firmware-diagnostics|diag|selftest|sniffer-summary|markers|spectrum|busy|settings|setups|level|frequency|gaincal|gain|passband|sweep)\b/.test(rest)) return 'safe';
  return 'unknown';
}
/** An event log's own first line says whether its addresses are real. */
export function holdsFromHead(text) {
  const m = /"addresses"\s*:\s*"([^"]+)"/.exec(String(text || '').slice(0, 600));
  return !m ? 'unknown' : m[1] === 'stand-ins' ? 'safe' : 'addresses';
}
export const HOLDS_TEXT = { addresses: 'addresses: keep private', safe: 'safe to share', depends: 'an event log', unknown: 'not made by this page' };
export const isRecording = name => /\.sigmf$|-boards-recording-.*\.tar$/i.test(String(name || ''));      // one board's recording, or several boards' (record/session.js)

/** A name that is not taken: "a.sigmf", then "a-2.sigmf", "a-3.sigmf"… */
export function freeName(name, taken) {
  const has = new Set([...taken].map(t => t.toLowerCase()));
  if (!has.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) { const next = `${stem}-${i}${ext}`; if (!has.has(next.toLowerCase())) return next; }
}
export const fmtSize = b => b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' kB' : b + ' B';

// ---- the browser side ----
const DB = 'ya-esp32-sdr', STORE = 'handles', KEY = 'recordings';
const openDb = idb => new Promise((ok, fail) => { const r = idb.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(STORE); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
const tx = async (idb, mode, fn) => { const db = await openDb(idb); try { return await new Promise((ok, fail) => { const t = db.transaction(STORE, mode), q = fn(t.objectStore(STORE)); t.oncomplete = () => ok(q?.result); t.onerror = () => fail(t.error); }); } finally { db.close(); } };

/**
 * The chosen folder. `env` stands in for the browser in tests: { showDirectoryPicker, indexedDB }.
 * State: 'unsupported' | 'none' | 'ask' (chosen before; the browser wants a click to allow it again) | 'ready'.
 */
export function recordingsFolder(env = globalThis) {
  let dir = null, state = typeof env.showDirectoryPicker === 'function' ? 'none' : 'unsupported';
  const remember = async h => { try { if (env.indexedDB) await tx(env.indexedDB, 'readwrite', s => h ? s.put(h, KEY) : s.delete(KEY)); } catch { /* private window: the choice lasts for this visit only */ } };
  const allowed = async (h, ask) => { const opt = { mode: 'readwrite' }; if (!h.queryPermission) return true; let p = await h.queryPermission(opt); if (p !== 'granted' && ask) p = await h.requestPermission(opt); return p === 'granted'; };
  return {
    get state() { return state; },
    get name() { return dir ? dir.name : ''; },
    /** Look for a folder chosen on an earlier visit. No prompt. */
    async restore() {
      if (state === 'unsupported' || !env.indexedDB) return state;
      try { const h = await tx(env.indexedDB, 'readonly', s => s.get(KEY)); if (h) { dir = h; state = await allowed(h, false) ? 'ready' : 'ask'; } } catch { /* nothing kept */ }
      return state;
    },
    /** Ask the user for a folder. Must be called from a click. Returns the state; 'none' if they closed the dialog. */
    async choose() {
      if (state === 'unsupported') return state;
      let h; try { h = await env.showDirectoryPicker({ id: 'ya-esp32-sdr-recordings', mode: 'readwrite' }); } catch (e) { if (e?.name === 'AbortError') return state; throw e; }
      if (!await allowed(h, true)) return state;
      dir = h; state = 'ready'; await remember(h); return state;
    },
    /** Ask the browser to allow the folder chosen earlier. Must be called from a click. */
    async allow() { if (dir && await allowed(dir, true)) state = 'ready'; return state; },
    async forget() { dir = null; if (state !== 'unsupported') state = 'none'; await remember(null); },
    /** Every file in the folder (not in folders inside it), newest first: { name, size, modified }. */
    async list() {
      if (state !== 'ready') return [];
      const out = [];
      for await (const [name, h] of dir.entries()) { if (h.kind !== 'file') continue; const f = await h.getFile(); out.push({ name, size: f.size, modified: f.lastModified }); }
      return out.sort((a, b) => b.modified - a.modified);
    },
    /** Write a new file; never over an existing one. Returns the name it got. */
    async write(name, bytes) {
      if (state !== 'ready') throw new Error('no folder to save to');
      const taken = []; for await (const [n] of dir.entries()) taken.push(n);
      const free = freeName(name, taken);
      const w = await (await dir.getFileHandle(free, { create: true })).createWritable();
      try { await w.write(bytes); } finally { await w.close(); }
      return free;
    },
    async read(name, maxBytes = Infinity) {
      if (state !== 'ready') throw new Error('no folder to read from');
      const f = await (await dir.getFileHandle(name)).getFile();
      return new Uint8Array(await (maxBytes < f.size ? f.slice(0, maxBytes) : f).arrayBuffer());
    },
  };
}
