// SPDX-License-Identifier: GPL-3.0-only
// The General part of the Settings tab: saved setups, the tab the page opens
// on, real or stand-in addresses by default, and the list of what this browser
// keeps for the page.
import { SETUPS_KEY, parseSetups, putSetup, dropSetup, summarise, exportSetups, importSetups } from './setups.js';
import { listStored, forgetAll } from './stored.js';
import { fmtSize } from '../record/folder.js';
import { setColormap, COLORMAPS } from '../plot/waterfall.js';

export const KEY_START = 'ya-esp32-sdr.startTab', KEY_REAL = 'ya-esp32-sdr.realAddresses', KEY_MAP = 'ya-esp32-sdr.wfmap';

/**
 * @param o.settings   the settings store: read() -> { id: value }, use(settings) -> number changed
 * @param o.forgetFolder()  drop the choice of recordings folder
 * @param o.onLook()        colours or sizes changed: redraw the plots
 */
export function initGeneral({ settings, log = () => {}, forgetFolder = async () => {}, onLook = () => {}, doc = document, env = globalThis } = {}) {
  const $ = s => doc.querySelector(s), ls = env.localStorage;
  const read = (k, d = null) => { try { const v = ls.getItem(k); return v == null ? d : v; } catch { return d; } };
  const write = (k, v) => { try { ls.setItem(k, v); } catch { /* nothing remembered */ } };
  const whenLocal = iso => { const d = new Date(iso); if (!iso || isNaN(d)) return ''; const two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---- saved setups ----
  let setups = parseSetups(read(SETUPS_KEY, '[]'));
  const say = t => { $('#setupStatus').textContent = t; };
  function drawSetups() {
    $('#setupBody').replaceChildren(...setups.map(s => {
      const tr = el('tr'), act = el('td', 'recact');
      const use = el('button', 'small', 'Use'); use.type = 'button'; use.addEventListener('click', () => { const n = settings.use(s.settings); say(`"${s.name}": ${n} control${n === 1 ? '' : 's'} changed.`); log(`[settings] setup "${s.name}" applied (${n} changed)`); });
      const del = el('button', 'small', 'Delete'); del.type = 'button'; del.addEventListener('click', () => { setups = dropSetup(setups, s.name); write(SETUPS_KEY, JSON.stringify(setups)); drawSetups(); drawStored(); say(`"${s.name}" deleted.`); });
      act.append(use, del);
      tr.append(el('td', 'recname', s.name), el('td', null, summarise(s.settings)), el('td', null, whenLocal(s.saved)), act);
      return tr;
    }));
    $('#setupWrap').hidden = !setups.length; $('#setupEmpty').hidden = !!setups.length; $('#setupExport').disabled = !setups.length;
  }
  // as a file: every setup out, or a file's setups in
  $('#setupExport').addEventListener('click', () => {
    const d = new Date(), two = n => String(n).padStart(2, '0'), name = `ya-esp32-sdr-setups-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`;
    const url = env.URL.createObjectURL(new env.Blob([exportSetups(setups, d)], { type: 'application/json' }));
    const a = doc.createElement('a'); a.href = url; a.download = name; doc.body.appendChild(a); a.click(); a.remove(); env.setTimeout(() => env.URL.revokeObjectURL(url), 10000);
    say(`${setups.length} setup${setups.length === 1 ? '' : 's'} saved as the file ${name}.`);
  });
  $('#setupImport').addEventListener('click', () => $('#setupFile').click());
  $('#setupFile').addEventListener('change', async () => {
    const file = $('#setupFile').files?.[0]; $('#setupFile').value = ''; if (!file) return;
    if (file.size > 2e6) { say('That file is too large to be a setups file.'); return; }
    const r = importSetups(setups, await file.text());
    if (r.error) { say(r.error); return; }
    setups = r.list; write(SETUPS_KEY, JSON.stringify(setups)); drawSetups(); drawStored();
    say(`From ${file.name}: ${r.added} added, ${r.replaced} replaced` + (r.skipped ? `, ${r.skipped} left out (not a setup, or the list is full)` : '') + '. They are now kept in this browser.');
    log(`[settings] setups imported from ${file.name}: ${r.added} added, ${r.replaced} replaced, ${r.skipped} left out`);
  });
  $('#setupSave').addEventListener('click', () => {
    const r = putSetup(setups, $('#setupName').value, settings.read());
    if (r.error) { say(r.error); return; }
    setups = r.list; write(SETUPS_KEY, JSON.stringify(setups)); drawSetups(); drawStored();
    say(`"${setups[0].name}" ${r.replaced ? 'replaced' : 'saved'} in this browser.`); $('#setupName').value = '';
  });
  $('#setupName').addEventListener('input', () => say(''));
  $('#setupName').addEventListener('keydown', e => { if (e.key === 'Enter') $('#setupSave').click(); });

  // ---- look: tone, contrast, text size, font, motion (js/look.js), and the waterfall's colours ----
  const look = env.yaLook;
  if (look && $('#lookTone')) {
    const fields = [['#lookTone', 'theme'], ['#lookContrast', 'contrast'], ['#lookText', 'textSize'], ['#lookFont', 'font']];
    const showLook = () => {
      const c = look.chosen(), r = look.resolved();
      for (const [sel, k] of fields) $(sel).value = c[k];
      $('#lookMotion').checked = c.motion === 'reduce';
      $('#lookNow').textContent = `Now: ${r.theme}, ${r.contrast} contrast` + (c.theme === 'system' || c.contrast === 'system' ? ' (from this computer\'s settings)' : '') + '.';
    };
    for (const [sel, k] of fields) $(sel).addEventListener('change', () => { look.set(k, $(sel).value); showLook(); drawStored(); onLook(); });
    $('#lookMotion').addEventListener('change', () => { look.set('motion', $('#lookMotion').checked ? 'reduce' : 'system'); drawStored(); });
    env.addEventListener?.('ya-look', showLook);
    $('#lookMap').value = COLORMAPS.includes(read(KEY_MAP)) ? read(KEY_MAP) : 'classic';
    setColormap($('#lookMap').value);
    $('#lookMap').addEventListener('change', () => { if (setColormap($('#lookMap').value)) { write(KEY_MAP, $('#lookMap').value); drawStored(); onLook(); } });
    showLook();
  }

  // ---- the tab the page opens on (read by the frame at start-up) ----
  $('#setStartTab').value = read(KEY_START, '');
  $('#setStartTab').addEventListener('change', () => { write(KEY_START, $('#setStartTab').value); drawStored(); });

  // ---- real or stand-in addresses by default ----
  const setReal = on => { for (const id of ['#evlogReal', '#drReal']) { const box = $(id); if (!box || box.disabled || box.checked === on) continue; box.checked = on; box.dispatchEvent(new env.Event('change', { bubbles: true })); } };
  $('#setRealAddr').checked = read(KEY_REAL, '0') === '1';
  if ($('#setRealAddr').checked) setReal(true);
  $('#setRealAddr').addEventListener('change', () => { write(KEY_REAL, $('#setRealAddr').checked ? '1' : '0'); setReal($('#setRealAddr').checked); drawStored(); });

  // ---- what this browser keeps ----
  function drawStored() {
    let rows = []; try { rows = listStored(ls); } catch { /* storage is off */ }
    $('#storedBody').replaceChildren(...(rows.length ? rows : [{ what: 'Nothing is stored.', bytes: 0, none: true }]).map(r => {
      const tr = el('tr'), act = el('td', 'recact');
      if (!r.none) { const b = el('button', 'small', 'Forget'); b.type = 'button'; b.title = r.key; b.addEventListener('click', () => { try { ls.removeItem(r.key); } catch { /* gone already */ } drawStored(); $('#storedStatus').textContent = 'Forgotten. It takes effect when the page is next opened.'; }); act.append(b); }
      tr.append(el('td', null, r.what + (r.personal ? ' — may hold something you typed' : '')), el('td', null, r.none ? '' : fmtSize(r.bytes)), act);
      return tr;
    }));
  }
  $('#storedRefresh').addEventListener('click', drawStored);
  let armed = 0;
  $('#storedForgetAll').addEventListener('click', async () => {
    const b = $('#storedForgetAll');
    if (Date.now() - armed > 6000) { armed = Date.now(); b.textContent = 'Press again to forget everything'; $('#storedStatus').textContent = 'This removes every entry above and the choice of recordings folder. Files on your computer are not touched.'; return; }
    armed = 0; b.textContent = 'Forget everything…';
    let n = 0; try { n = forgetAll(ls); } catch { /* storage is off */ }
    await forgetFolder();
    setups = []; drawSetups(); drawStored();
    $('#storedStatus').textContent = `${n} entr${n === 1 ? 'y' : 'ies'} removed. Reload the page to start as new; until then it may store some again as you use it.`;
    log(`[settings] everything this browser kept for the page was removed (${n} entries)`);
  });

  drawSetups(); drawStored();
  return { drawStored, setups: () => setups };
}
