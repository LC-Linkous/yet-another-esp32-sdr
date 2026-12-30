// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware page's diagnostics panel: one button that connects to a board,
 * runs ./fwdiag.js against it and shows what it found, with every exchange
 * and a box for typing commands. The report can be downloaded; it holds
 * commands, replies and counts, and no device addresses.
 */
import { registerHolder, takePort, portChanged } from './portdesk.js';
import { LinePort } from '../device/lineport.js';
import { runDiagnostics, judge } from './fwdiag.js';
import { variantFor } from './firmware.js';

const byId = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MARK = { ok: '✔', warn: '!', fail: '✖', info: '·' };

/** @param o.loadPublished() -> Promise<(imageId, target) => { version, git_revision, build_timestamp } | null> */
export function initDiagPanel({ canSerial, loadPublished }) {
  const ui = Object.fromEntries(['Run', 'Again', 'Disconnect', 'State', 'Findings', 'Steps', 'StepsWrap', 'Log', 'Cmd', 'Send', 'Download'].map(k => [k, byId(k === 'Download' ? 'fwDiagDownload' : 'diag' + k)]));   // the tool has a diagDownload of its own
  let frames = 0, stray = [], report = null, busy = false, chosen = false, idle = null, chip = null;
  const RELEASED = ' The port is released, so the main tool and the other tabs can use this board.';
  const log = t => { ui.Log.textContent = (ui.Log.textContent + t + '\n').split('\n').slice(-300).join('\n'); ui.Log.scrollTop = ui.Log.scrollHeight; };
  const port = new LinePort({ eventPrefix: 'F ', onEvent: () => { frames++; }, onStray: l => { stray.push(l); log('← ' + l); },
    onClose: () => { chosen = false; busy = false; port.forget(); setOn(false); ui.State.textContent = 'The board went away (unplugged, or restarted into another mode). Choose it again to check it.'; } });
  // The port is held only while it is being used: during a check, and for a few seconds after a typed command.
  // `on` here means "a board has been chosen": Check again and the command box open it again by themselves.
  // The first button is always there: with a board chosen it becomes "Check another board…", for the next one on the bench.
  function setOn(on) { ui.Run.hidden = false; ui.Run.disabled = !canSerial || busy; ui.Run.textContent = on ? 'Check another board…' : 'Connect and check a board…'; ui.Run.classList.toggle('primary', !on); ui.Again.classList.toggle('primary', on);
    ui.Again.hidden = !on; ui.Disconnect.hidden = !port.open; portChanged(); ui.Cmd.disabled = ui.Send.disabled = !on || busy; ui.Again.disabled = busy; }
  async function release(note = true) { clearTimeout(idle); idle = null; if (port.open) await port.close(); setOn(chosen); if (note && chosen && !/released/.test(ui.State.textContent)) ui.State.textContent += RELEASED; }
  async function claim() { clearTimeout(idle); if (!port.open) { await takePort(holder); await port.reopen(); await new Promise(r => setTimeout(r, 400)); } setOn(true); }

  async function run() {
    busy = true; setOn(true); ui.Findings.replaceChildren(); ui.Steps.replaceChildren(); ui.StepsWrap.hidden = false; ui.Download.disabled = true;
    ui.State.textContent = 'Asking the board… (a few seconds; up to fifteen for a board that is restarting or silent, and up to twenty-five through a USB-to-serial chip, where four rates are tried)';
    const result = await runDiagnostics(port, { frames: () => frames, stray, onStep: s => {
      log(`→ ${s.cmd}\n${s.reply == null ? '✖ ' + s.error : '← ' + s.reply}`);
      const tr = el('tr', s.reply == null ? 'bad' : null);
      for (const t of [s.cmd, s.reply == null ? 'no answer' : `${s.ms} ms`, s.reply == null ? '' : `${s.bytes} bytes`, s.reply == null ? '' : s.reply.length > 110 ? s.reply.slice(0, 110) + '…' : s.reply]) tr.append(el('td', null, t));
      ui.Steps.append(tr);
    } });
    let published = () => null;
    try { published = await loadPublished(); } catch { /* no published builds to compare with: judge() says so */ }
    const verdict = judge(result, published); chip = result.identity?.chip || null;
    ui.Findings.replaceChildren(...verdict.findings.map(x => { const li = el('li', 'diag-' + x.level); li.append(el('span', 'mark', MARK[x.level]), ' ' + x.text); return li; }));
    const fails = verdict.findings.filter(x => x.level === 'fail').length, warns = verdict.findings.filter(x => x.level === 'warn').length;
    ui.State.textContent = fails ? `${fails} problem${fails > 1 ? 's' : ''} found.` : warns ? `Working, with ${warns} thing${warns > 1 ? 's' : ''} to look at.` : 'Everything asked was answered as expected.';
    report = { tool: 'yet-another-esp32-sdr', kind: 'firmware-diagnostics', generated: new Date().toISOString(), page: location.href.split('?')[0], browser: navigator.userAgent, ...result, image: verdict.image, findings: verdict.findings };
    ui.Download.disabled = false; busy = false; await release();
  }
  ui.Run.addEventListener('click', async () => {
    try { await release(false); await takePort(holder); chip = null; frames = 0; stray = []; ui.Log.textContent = ''; ui.Findings.replaceChildren(); await port.connect(); chosen = true; await new Promise(r => setTimeout(r, 400)); await run(); }   // a moment for boot text, if opening the port restarted the board
    catch (e) { busy = false; if (!/No port selected/i.test(e.message)) { chosen = false; port.forget(); } await release(false); setOn(chosen); ui.State.textContent = /No port selected/i.test(e.message) ? 'No port chosen.' : 'Could not open the port: ' + e.message + (/open/i.test(e.message) ? ' (is the tool, another panel on this page, or another program holding it?)' : ''); await port.close(); }
  });
  // the board chosen before cannot be opened: it is forgotten, so the panel goes back to offering a choice
  const cannot = e => { chosen = false; port.forget(); setOn(false); ui.State.textContent = `That board cannot be opened again (${e.message}). If it was unplugged or swapped for another, choose the board again; if the main tool or another tab is connected to it, disconnect there first.`; };
  ui.Again.addEventListener('click', async () => { try { await claim(); } catch (e) { cannot(e); return; } stray = []; run(); });
  ui.Disconnect.addEventListener('click', async () => { await release(false); ui.State.textContent = 'Port released.'; });
  const holder = registerHolder({ tab: 'Check a board', holding: () => port.open, board: () => chip, release: async why => { await release(false); ui.State.textContent = 'Port released' + why; } });
  // a typed command opens the port, and it is let go again after ten quiet seconds
  const send = async () => {
    const c = ui.Cmd.value.trim(); if (!c) return; ui.Cmd.value = '';
    try { await claim(); } catch (e) { cannot(e); return; }
    try { log(`→ ${c}`); log('← ' + await port.ask(c, 3000)); } catch (e) { log('✖ ' + e.message); }
    ui.State.textContent = 'Holding the port for typed commands; it is released after ten quiet seconds.'; idle = setTimeout(() => release(false).then(() => { ui.State.textContent = 'Port released.'; }), 10000);
  };
  ui.Send.addEventListener('click', send); ui.Cmd.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
  ui.Download.addEventListener('click', () => {
    const a = el('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1) + '\n'], { type: 'application/json' }));
    a.download = `ya-esp32-sdr-firmware-diagnostics-${report.identity.target || 'board'}-${report.image || 'unknown'}-${report.generated.replace(/[:T]/g, '-').slice(0, 19)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  setOn(false);
}

/** Builds the lookup judge() wants from the site's firmware index and manifests. */
export function publishedFrom(index, manifests) {
  return (imageId, target, profile = null) => {
    const image = index.images.find(i => i.id === imageId), m = image && manifests[imageId], v = m && (profile && m.variants?.[profile]?.target === target ? { id: profile, ...m.variants[profile] } : variantFor(m, target));
    return v ? { version: v.version ?? m.version ?? null, git_revision: v.git_revision ?? null, build_timestamp: v.build_timestamp ?? null } : null;
  };
}
