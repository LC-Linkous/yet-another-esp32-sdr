// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware page's diagnostics panel: one button that connects to a board,
 * runs ./fwdiag.js against it and shows what it found, with every exchange
 * and a box for typing commands. The report can be downloaded; it holds
 * commands, replies and counts, and no device addresses.
 */
import { LinePort } from '../device/lineport.js';
import { runDiagnostics, judge } from './fwdiag.js';
import { variantFor } from './firmware.js';

const byId = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MARK = { ok: '✔', warn: '!', fail: '✖', info: '·' };

/** @param o.loadPublished() -> Promise<(imageId, target) => { version, git_revision, build_timestamp } | null> */
export function initDiagPanel({ canSerial, loadPublished }) {
  const ui = Object.fromEntries(['Run', 'Again', 'Disconnect', 'State', 'Findings', 'Steps', 'StepsWrap', 'Log', 'Cmd', 'Send', 'Download'].map(k => [k, byId('diag' + k)]));
  let frames = 0, stray = [], report = null, busy = false;
  const log = t => { ui.Log.textContent = (ui.Log.textContent + t + '\n').split('\n').slice(-300).join('\n'); ui.Log.scrollTop = ui.Log.scrollHeight; };
  const port = new LinePort({ eventPrefix: 'F ', onEvent: () => { frames++; }, onStray: l => { stray.push(l); log('← ' + l); },
    onClose: () => { setOn(false); ui.State.textContent = 'The port closed.'; } });
  function setOn(on) { ui.Run.hidden = on; ui.Again.hidden = ui.Disconnect.hidden = !on; ui.Cmd.disabled = ui.Send.disabled = !on || busy; ui.Again.disabled = busy; }

  async function run() {
    busy = true; setOn(true); ui.Findings.replaceChildren(); ui.Steps.replaceChildren(); ui.StepsWrap.hidden = false; ui.Download.disabled = true;
    ui.State.textContent = 'Asking the board… (a few seconds; up to fifteen for a board that is restarting or silent)';
    const result = await runDiagnostics(port, { frames: () => frames, stray, onStep: s => {
      log(`→ ${s.cmd}\n${s.reply == null ? '✖ ' + s.error : '← ' + s.reply}`);
      const tr = el('tr', s.reply == null ? 'bad' : null);
      for (const t of [s.cmd, s.reply == null ? 'no answer' : `${s.ms} ms`, s.reply == null ? '' : `${s.bytes} bytes`, s.reply == null ? '' : s.reply.length > 110 ? s.reply.slice(0, 110) + '…' : s.reply]) tr.append(el('td', null, t));
      ui.Steps.append(tr);
    } });
    let published = () => null;
    try { published = await loadPublished(); } catch { /* no published builds to compare with: judge() says so */ }
    const verdict = judge(result, published);
    ui.Findings.replaceChildren(...verdict.findings.map(x => { const li = el('li', 'diag-' + x.level); li.append(el('span', 'mark', MARK[x.level]), ' ' + x.text); return li; }));
    const fails = verdict.findings.filter(x => x.level === 'fail').length, warns = verdict.findings.filter(x => x.level === 'warn').length;
    ui.State.textContent = fails ? `${fails} problem${fails > 1 ? 's' : ''} found.` : warns ? `Working, with ${warns} thing${warns > 1 ? 's' : ''} to look at.` : 'Everything asked was answered as expected.';
    report = { tool: 'espsdr-web', kind: 'firmware-diagnostics', generated: new Date().toISOString(), page: location.href.split('?')[0], browser: navigator.userAgent, ...result, image: verdict.image, findings: verdict.findings };
    ui.Download.disabled = false; busy = false; setOn(true);
  }
  ui.Run.addEventListener('click', async () => {
    try { frames = 0; stray = []; ui.Log.textContent = ''; await port.connect(); await new Promise(r => setTimeout(r, 400)); await run(); }   // a moment for boot text, if opening the port restarted the board
    catch (e) { busy = false; setOn(false); ui.State.textContent = /No port selected/i.test(e.message) ? 'No port chosen.' : 'Could not open the port: ' + e.message + (/open/i.test(e.message) ? ' (is the tool, another panel on this page, or another program holding it?)' : ''); await port.close(); }
  });
  ui.Again.addEventListener('click', () => { stray = []; run(); });
  ui.Disconnect.addEventListener('click', async () => { await port.close(); setOn(false); ui.State.textContent = 'Disconnected.'; });
  const send = async () => { const c = ui.Cmd.value.trim(); if (!c) return; ui.Cmd.value = ''; try { log(`→ ${c}`); log('← ' + await port.ask(c, 3000)); } catch (e) { log('✖ ' + e.message); } };
  ui.Send.addEventListener('click', send); ui.Cmd.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
  ui.Download.addEventListener('click', () => {
    const a = el('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1) + '\n'], { type: 'application/json' }));
    a.download = `espsdr-firmware-diagnostics-${report.identity.target || 'board'}-${report.image || 'unknown'}-${report.generated.replace(/[:T]/g, '-').slice(0, 19)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  ui.Run.disabled = !canSerial; setOn(false);
}

/** Builds the lookup judge() wants from the site's firmware index and manifests. */
export function publishedFrom(index, manifests) {
  return (imageId, target) => {
    const image = index.images.find(i => i.id === imageId), m = image && manifests[imageId], v = m && variantFor(m, target);
    return v ? { version: v.version ?? m.version ?? null, git_revision: v.git_revision ?? null, build_timestamp: v.build_timestamp ?? null } : null;
  };
}
