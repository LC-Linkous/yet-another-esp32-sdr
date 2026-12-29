// SPDX-License-Identifier: GPL-3.0-only
// The Recordings tab: a folder on this computer that recordings are written
// into as they stop, a list of what is in it, and replay from the list. With no
// folder (or a browser without them) the recordings of this visit are listed
// instead, held in the tab until downloaded.
import { recordingsFolder, holds, holdsFromHead, HOLDS_TEXT, isRecording, freeName, fmtSize } from '../record/folder.js';

const KEY_AUTO = 'ya-esp32-sdr.recAutoSave', KEY_NOTE = 'ya-esp32-sdr.recNote';
export const SESSION_LIMIT = 256e6;   // bytes of recordings kept in the tab when there is no folder

/** Rows for the list: folder files first as they are, then the tab's own. */
export function listRows(folderFiles, sessionFiles) {
  const rows = folderFiles.map(f => ({ name: f.name, size: f.size, when: f.modified, where: 'folder', holds: f.holds || holds(f.name), replay: isRecording(f.name) }));
  for (const s of sessionFiles) rows.push({ name: s.name, size: s.bytes.length, when: s.when, where: 'tab', holds: holds(s.name), replay: isRecording(s.name) });
  return rows;
}
/** Keep the tab's recordings under the limit, dropping the oldest. Returns the names dropped. */
export function trimSession(list, limit = SESSION_LIMIT) {
  const dropped = []; let total = list.reduce((a, s) => a + s.bytes.length, 0);
  while (list.length > 1 && total > limit) { const s = list.shift(); total -= s.bytes.length; dropped.push(s.name); }
  return dropped;
}
/** The extra SigMF fields for the note the user typed, or none. */
export const noteMeta = note => { const t = String(note || '').trim().slice(0, 200); return t ? { 'espsdr:note': t } : {}; };

/**
 * @param o.log(text)
 * @param o.canReplay()            false while a board or the simulator is running
 * @param o.replay(files)          start replaying [{ name, bytes }]
 * @param o.env                    the browser (a stand-in in tests)
 */
export function initRecordings({ log = () => {}, canReplay = () => true, replay = () => {}, doc = document, env = globalThis } = {}) {
  const $ = s => doc.querySelector(s);
  const ui = { state: $('#recFolderState'), pick: $('#recFolderPick'), allow: $('#recFolderAllow'), forget: $('#recFolderForget'), refresh: $('#recFolderRefresh'), auto: $('#recAutoSave'), note: $('#recNote'), list: $('#recList'), body: $('#recListBody'), empty: $('#recListEmpty') };
  const folder = recordingsFolder(env), session = [];
  const read = (k, d) => { try { const v = env.localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
  const write = (k, v) => { try { env.localStorage.setItem(k, v); } catch { /* nothing remembered */ } };
  ui.auto.checked = read(KEY_AUTO, '1') !== '0'; ui.note.value = read(KEY_NOTE, '');
  ui.auto.addEventListener('change', () => write(KEY_AUTO, ui.auto.checked ? '1' : '0'));
  ui.note.addEventListener('change', () => write(KEY_NOTE, ui.note.value));

  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const when = t => { const d = new Date(t), two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

  async function draw() {
    const st = folder.state;
    ui.state.textContent = st === 'unsupported' ? 'This browser cannot write into a folder (Chrome and Edge can). Recordings stay in this tab until you download them.'
      : st === 'none' ? 'No folder chosen. Recordings stay in this tab until you download them, and are gone when it closes.'
      : st === 'ask' ? `The folder "${folder.name}" was chosen before. The browser wants your permission again.`
      : `Saving to the folder "${folder.name}".`;
    ui.pick.hidden = st === 'unsupported'; ui.pick.textContent = st === 'ready' || st === 'ask' ? 'Change folder…' : 'Choose a folder…';
    ui.allow.hidden = st !== 'ask'; ui.forget.hidden = st !== 'ready' && st !== 'ask'; ui.refresh.hidden = st !== 'ready'; ui.auto.disabled = st !== 'ready';
    let files = [];
    if (st === 'ready') {
      try {
        files = await folder.list();
        for (const f of files) if (holds(f.name) === 'depends') { try { f.holds = holdsFromHead(new TextDecoder().decode(await folder.read(f.name, 600))); } catch { f.holds = 'unknown'; } }
      } catch (e) { ui.state.textContent = `The folder "${folder.name}" cannot be read: ${e.message || e}. Choose it again.`; }
    }
    const rows = listRows(files, session);
    ui.body.replaceChildren(...rows.map(r => {
      const tr = el('tr');
      const badge = el('span', 'recholds recholds-' + r.holds, HOLDS_TEXT[r.holds]);
      const act = el('td', 'recact');
      if (r.replay) { const b = el('button', 'small', 'Replay'); b.type = 'button'; b.title = 'Play this recording through the views and decoders. Disconnect a board first.'; b.addEventListener('click', () => play(r)); act.append(b); }
      if (r.where === 'tab') { const b = el('button', 'small', 'Download'); b.type = 'button'; b.addEventListener('click', () => download(r.name)); act.append(b); }
      tr.append(el('td', 'recname', r.name), el('td', null, fmtSize(r.size)), el('td', null, when(r.when)), el('td', null, r.where === 'folder' ? 'folder' : 'this tab only'));
      const h = el('td'); h.append(badge); tr.append(h, act);
      return tr;
    }));
    ui.list.hidden = !rows.length; ui.empty.hidden = !!rows.length;
    ui.empty.textContent = st === 'ready' ? 'The folder is empty. Press Record in the top bar; the recording is written here when you press Stop.' : 'Nothing recorded yet. Press Record in the top bar, then Stop.';
  }

  async function play(row) {
    if (!canReplay()) { log('[recordings] disconnect first: a recording replays in place of a board'); ui.state.textContent = 'Disconnect the board or the simulator first: a recording replays in its place.'; return; }
    try {
      const bytes = row.where === 'tab' ? session.find(s => s.name === row.name).bytes : await folder.read(row.name);
      replay([{ name: row.name, bytes }]);
    } catch (e) { log(`⚠ [recordings] ${row.name}: ${e.message || e}`); }
  }
  function download(name) {
    const s = session.find(x => x.name === name); if (!s) return;
    const url = env.URL.createObjectURL(new env.Blob([s.bytes], { type: 'application/x-tar' }));
    const a = doc.createElement('a'); a.href = url; a.download = name; doc.body.appendChild(a); a.click(); a.remove(); env.setTimeout(() => env.URL.revokeObjectURL(url), 10000);
  }

  ui.pick.addEventListener('click', async () => { try { await folder.choose(); if (folder.state === 'ready') log(`[recordings] saving to the folder "${folder.name}"`); } catch (e) { log(`⚠ [recordings] ${e.message || e}`); } draw(); });
  ui.allow.addEventListener('click', async () => { try { await folder.allow(); } catch (e) { log(`⚠ [recordings] ${e.message || e}`); } draw(); });
  ui.forget.addEventListener('click', async () => { const n = folder.name; await folder.forget(); log(`[recordings] no longer saving to "${n}"; the files in it are untouched`); draw(); });
  ui.refresh.addEventListener('click', draw);

  const ready = folder.restore().then(draw, draw);
  return {
    ready, folder, draw,
    /** The fields the note adds to a recording's metadata. */
    extraMeta: () => noteMeta(ui.note.value),
    /** A recording has stopped: write it to the folder, or keep it in the tab. `make()` returns { name, bytes }. */
    async stopped(make) {
      let rec; try { rec = make(); } catch { return null; }     // nothing was recorded
      if (folder.state === 'ready' && ui.auto.checked) {
        try { const name = await folder.write(rec.name, rec.bytes); log(`[recordings] ${name} (${fmtSize(rec.bytes.length)}) written to "${folder.name}"`); await draw(); return { name, where: 'folder' }; }
        catch (e) { log(`⚠ [recordings] could not write to "${folder.name}" (${e.message || e}); kept in this tab instead`); }
      }
      const name = freeName(rec.name, session.map(s => s.name));
      session.push({ name, bytes: rec.bytes, when: Date.now() });
      for (const d of trimSession(session)) log(`[recordings] ${d} dropped from this tab to make room; download recordings you want to keep, or choose a folder`);
      await draw(); return { name, where: 'tab' };
    },
  };
}
