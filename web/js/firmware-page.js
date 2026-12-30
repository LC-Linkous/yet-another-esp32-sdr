// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware tab of the tool: one card per image in firmware/index.json, and flashing
 * the image's build for whatever chip is on the chosen port.
 */
import { variantFor, chipNames, manifestProblems, missingBuilds, linkOf, loadParts, sourceLinks } from './ui/firmware.js';
import { flash } from '../flasher/flasher.js';
import { settingsPart, DEFAULT_SETTINGS, WIFI5_ALLOWED } from './decode/xwsource.js';
import { initSnifferPanel } from './ui/snifferpanel.js';
import { initTonePanel, toneSettingsPart, TONE_DEFAULTS, TONE_RATES } from './ui/tonepanel.js';
import { initDiagPanel, publishedFrom } from './ui/fwdiagpanel.js';
import { initToolTabs } from './ui/tooltabs.js';
import { initHwPanel } from './ui/hwcheckpanel.js';
import { initPortDesk, registerHolder, takePort, portChanged } from './ui/portdesk.js';
import { EspSdr } from './device/espsdr.js';
import { SimSdr } from './device/sim.js';

const byId = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const link = (text, href) => { const a = el('a', null, text); a.href = href; return a; };
const BASE = new URL('../firmware/', import.meta.url);          // web/firmware/, filled in when the site is deployed
const getJson = async url => { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${r.status}`); return r.json(); };

const canFlash = 'serial' in navigator;
byId('fwNoSerial').hidden = canFlash;

function facts(rows) {
  const dl = el('dl', 'fwfacts');
  for (const [k, v] of rows) { if (v == null || v === '') continue; dl.append(el('dt', null, k)); const dd = el('dd'); dd.append(...(Array.isArray(v) ? v : [v])); dl.append(dd); }
  return dl;
}

let LINKS = null;      // firmware/index.json's table of which build goes on a board reached through a USB-to-serial chip
async function card(image) {
  const root = el('div', 'toolpane fwcard'); root.dataset.image = image.id; root.dataset.name = image.name;
  root.append(el('p', null, image.summary));
  let manifest = null, build = null, problems = [];
  const dir = new URL(image.path + '/', BASE);
  try { manifest = await getJson(new URL('manifest.json', dir)); problems = manifestProblems(manifest, image); } catch { /* not built yet */ }
  try { build = await getJson(new URL('build.json', dir)); } catch { /* optional */ }
  const src = sourceLinks(image, build).flatMap((l, i) => [i ? ', ' : '', link(l.text, l.href)]);
  const first = manifest && Object.values(manifest.variants)[0];
  const more = el('details', 'fwmore'); more.append(el('summary', null, `For ${chipNames(image.profiles)} · ${image.licence}`)); root.append(more);
  more.append(facts([
    ['For', chipNames(image.profiles)],
    ['License', image.licence],
    ['Source', src.length ? src : null],
    ['Changes from that source', image.source?.commit ? (image.source.modified ? 'listed change by change in CHANGES.md beside the source, linked above' : 'none: built as it is') : null],
    ['Built', first ? `${first.build_timestamp || first.build_date || 'date not recorded'}` : null],
  ]));
  const state = el('p', 'fwstate'); root.append(state);
  if (!manifest || problems.length) root.dataset.unready = '1';
  if (!manifest) { state.textContent = 'Not built yet: nothing to flash. Run the "Build firmware" workflow in the repository\'s Actions tab, then deploy the site.'; state.classList.add('warn'); return root; }
  if (problems.length) { state.textContent = 'This build does not pass its checks, so it is not offered: ' + problems.join('; ') + '.'; state.classList.add('warn'); return root; }
  const missing = missingBuilds(manifest, image);
  state.textContent = `Ready${first?.build_timestamp || first?.build_date ? ', built ' + String(first.build_timestamp || first.build_date).slice(0, 10) : ''}. The chip on the port you choose is detected, and its build is the one written.` + (missing.length ? ` Not built yet for ${chipNames(missing)}: run the "Build firmware" workflow.` : '');

  const settings = image.settings?.format === 'xwt1' ? toneSettingsForm() : image.settings ? settingsForm(image) : null;
  if (settings) root.append(settings.root);
  const row = el('div', 'logrow');
  const erase = el('input'); erase.type = 'checkbox'; erase.checked = true; erase.id = `fwErase-${image.id}`;
  const eraseLabel = el('label', 'inline check'); eraseLabel.title = 'Erase the whole flash first. Leave this on when the board ran something else before (CircuitPython, Arduino).'; eraseLabel.append(erase, ' erase the whole flash first');
  const go = el('button', 'small primary', 'Flash a board…'); go.type = 'button'; go.disabled = !canFlash;
  const bar = el('progress', 'fwbar'); bar.max = 1; bar.value = 0; bar.hidden = true; bar.setAttribute('aria-label', 'Writing');
  row.append(go, eraseLabel, bar);
  const logBox = el('details', 'fwlog'), logText = el('pre'); logBox.append(el('summary', null, 'Flasher log'), logText); logBox.hidden = true;
  const done = el('p', 'fwdone'); done.hidden = true;
  const group = el('fieldset', 'fwgroup'); group.append(el('legend', null, 'Flash'), row, done, logBox);   // one bordered group, as on the tabs below
  root.append(group);

  go.addEventListener('click', async () => {
    go.disabled = true; done.hidden = true; bar.hidden = false; bar.value = 0; logBox.hidden = false; logText.textContent = '';
    const log = t => { logText.textContent += String(t).replace(/\r/g, '') + (String(t).endsWith('\n') ? '' : '\n'); logText.scrollTop = logText.scrollHeight; };
    try {
      await takePort();   // a tab below that is still connected lets go, or the flash could not open the port
      const f = await flash(async (target, facts) => {
        // a board whose socket goes through a USB-to-serial chip gets the build whose serial link starts at a rate that chip can do
        const link = linkOf(facts?.usb_vendor), v = variantFor(manifest, target, { link, links: LINKS }), wanted = link === 'bridge' ? LINKS?.bridge?.[target] : null;
        if (!v) throw new Error(`this image is built for ${chipNames(image.profiles)}; the board on that port is an ${chipNames([target])}. Nothing was erased or written.`);
        if (wanted && image.profiles.includes(wanted) && v.id !== wanted) throw new Error(`this board's USB socket goes through a serial chip, and the build for that (${chipNames([wanted])}) has not been made yet: run the "Build firmware" workflow. The plain ${chipNames([target])} build talks at 2 Mbaud, which such a chip may not manage, so it was not written. Nothing was erased or written.`);
        if (link === 'bridge') log(v.id === wanted ? `The port is a USB-to-serial chip (USB vendor ${Number(facts.usb_vendor).toString(16)}): writing the build whose serial link starts at ${LINKS?.bridge_baud ?? 921600} baud.` : `The port is a USB-to-serial chip (USB vendor ${Number(facts.usb_vendor).toString(16)}). This image has one build for this chip, with its serial link at the usual rate.`);
        state.textContent = `Fetching and checking the ${chipNames([v.id])} build…`;
        const parts = await loadParts(v, async name => { const r = await fetch(new URL(`${v.id}/${name}`, dir)); if (!r.ok) throw new Error(`${name}: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); });
        // the settings chosen on the card go into their own partition, written with the firmware
        if (settings) parts.push({ name: 'settings', address: image.settings.offset, data: (image.settings.format === 'xwt1' ? toneSettingsPart : settingsPart)(settings.read(target), image.settings.size) });
        return parts.sort((a, b) => a.address - b.address);
      }, { eraseAll: erase.checked, onLog: log, onPhase: t => { state.textContent = t + '…'; log('— ' + t); }, onProgress: (frac, name) => { bar.value = frac; state.textContent = `Writing ${name} (${Math.round(frac * 100)} %)…`; } });
      bar.value = 1;
      state.textContent = `Done in ${f.seconds} s: ${image.name} is on the ${f.chip.split(' (')[0]}${f.mac ? ' ' + f.mac : ''}.`;
      done.replaceChildren('The board has restarted. ', link('Go to Plots and connect', '#plots'), '. If it does not answer, tap RESET once.'); done.hidden = false;
    } catch (e) {
      const wrote = e.facts?.erase_ok === 'yes' && e.facts?.flash_ok !== 'yes';
      state.textContent = 'Not flashed: ' + (e.message || e) + (wrote ? ' The flash was erased before this failed, so the board is empty: flash again.' : '');
      state.classList.add('warn'); log('✖ ' + (e.message || e));
      if (/already open|Failed to open/i.test(String(e.message))) state.textContent += ' The port is in use: disconnect the tool (or close the other tab) and try again.';
    }
    bar.hidden = true; go.disabled = !canFlash;
  });
  return root;
}

/** The signal source's start-up settings, chosen before flashing. They can be changed later over serial (and kept with SAVE). */
function settingsForm(image) {
  const root = el('fieldset', 'fwsettings'); root.append(el('legend', null, 'Settings written with the firmware'));
  const box = (key, text, title, checked) => { const i = el('input'); i.type = 'checkbox'; i.checked = checked; const l = el('label', 'inline check'); l.title = title; l.append(i, ' ' + text); root.append(l); return i; };
  const num = (text, title, value, min, max) => { const i = el('input'); i.type = 'number'; i.value = value; i.min = min; i.max = max; const l = el('label', 'inline'); l.title = title; l.append(text + ' ', i); root.append(l); return i; };
  const d = DEFAULT_SETTINGS;
  const autostart = box('autostart', 'transmit from power-up', 'On: the board starts sending as soon as it has power, with no computer needed. Off: it stays silent until it is sent START, for tests that need to control the timing.', d.autostart);
  const ble = box('ble', 'BLE advertisements', 'On channels 37, 38 and 39, every 100 ms.', d.ble);
  const z154 = box('z154', '802.15.4 frames (ESP32-C5 and C6)', 'On channels 15, 20, 25 and 26, every 50 ms. Ignored on chips without that radio.', d.z154);
  const wifi = box('wifi', 'Wi‑Fi frames (experimental)', 'Raw frames on channels 1, 6 and 11 at 1 Mbit/s. Untested on real hardware: off unless you are testing it.', d.wifi);
  const cycle = box('cycle', 'one signal type at a time', 'On: each enabled signal type takes a 2 s turn. Off: all of them run at once and the radio arbitrates. Try on if the counters in STATUS? show failures.', d.cycle);
  const id = num('source ID', 'A number carried in every packet, to tell several sources apart.', d.id, 0, 65535);
  const power = num('power (dBm)', 'Transmit power for 802.15.4 and Wi‑Fi, -24 to 20. BLE uses the radio\'s default. Keep it low with the boards close together: a receiver a few centimeters away clips.', d.powerDbm, -24, 20);
  const cc = el('input'); cc.type = 'text'; cc.value = d.country; cc.size = 3; cc.maxLength = 2;
  const ccl = el('label', 'inline'); ccl.title = 'Two-letter country code for Wi‑Fi channel and power rules (US, DE, JP…). "01" is the world-safe default. You are responsible for transmitting within your local rules.'; ccl.append('Wi‑Fi country ', cc); root.append(ccl);
  root.append(el('p', 'hint', 'This image transmits. It uses short packets at a low rate, marks every packet as a test, and never uses 5 GHz channels that require radar detection (only ' + WIFI5_ALLOWED.join(', ') + ').'));
  return { root, read: () => ({ autostart: autostart.checked, ble: ble.checked, z154: z154.checked, wifi: wifi.checked, cycle: cycle.checked, id: Number(id.value), powerDbm: Number(power.value), country: cc.value.trim().toUpperCase() }) };
}

/** The test tone's power-up settings, chosen before flashing. The Test tone panel can change them later (Save to the board). */
function toneSettingsForm() {
  const root = el('fieldset', 'fwsettings'); root.append(el('legend', null, 'Settings written with the firmware'));
  const d = TONE_DEFAULTS;
  const auto = el('input'); auto.type = 'checkbox';
  const al = el('label', 'inline check'); al.title = 'Off (the default): the board is silent until the Test tone panel tells it. On: it starts the output below whenever it gets power, with no computer, for use from a USB power supply.'; al.append(auto, ' start by itself at power-up'); root.append(al);
  const sel = (text, title, options, value) => { const s = el('select'); for (const [v, t] of options) { const o = el('option', null, t); o.value = v; s.append(o); } s.value = value; const l = el('label', 'inline'); l.title = title; l.append(text + ' ', s); root.append(l); return s; };
  const num = (text, title, value, min, max, step) => { const i = el('input'); i.type = 'number'; i.value = value; i.min = min; i.max = max; if (step) i.step = step; const l = el('label', 'inline'); l.title = title; l.append(text + ' ', i); root.append(l); return i; };
  const output = sel('send', 'What it sends by itself.', [['carrier', 'a carrier'], ['wifi-packets', 'Wi‑Fi test packets']], 'carrier');
  const mhz = sel('carrier at', 'Carrier frequency.', Array.from({ length: 40 }, (_, k) => [2402 + 2 * k, `${2402 + 2 * k} MHz`]), d.mhz);
  const channel = sel('packets on channel', 'Wi‑Fi channel for test packets.', Array.from({ length: 13 }, (_, k) => [k + 1, String(k + 1)]), d.channel);
  const rate = sel('at', 'Wi‑Fi rate for test packets.', TONE_RATES.map(r => [r, /^MCS/.test(r) ? r : r + ' Mbit/s']), d.rate);
  const atten = num('attenuation (dB)', 'How far below the chip\'s full power. Use 20 dB or more with the receiver nearby.', d.attenDb, 0, 40, 0.25);
  const hold = num('on for (s)', 'Each run lasts this long (1 to 600 s).', d.holdS, 1, 600);
  const repeat = num('then off for (s)', 'After each run, wait this long and start again. 0: run once after power-up and stay off.', 5, 0, 3600);
  const sync = () => { const on = auto.checked, pk = output.value === 'wifi-packets'; for (const x of [output, atten, hold, repeat]) x.disabled = !on; mhz.disabled = !on || pk; channel.disabled = rate.disabled = !on || !pk; };
  auto.addEventListener('change', sync); output.addEventListener('change', sync); sync();
  root.append(el('p', 'hint', 'With the box checked this board transmits whenever it has power. A carrier blocks its frequency completely while it is on: keep it attenuated, off your own network\'s channels, and unplug it when you are done.'));
  return { root, read: () => ({ autostart: auto.checked, output: auto.checked ? output.value : 'off', mhz: Number(mhz.value), channel: Number(channel.value), rate: rate.value, attenDb: Number(atten.value), holdS: Number(hold.value), repeatS: auto.checked ? Number(repeat.value) : 0 }) };
}

function planned(p) {
  const root = el('div', 'toolpane fwcard planned'); root.dataset.image = 'planned-' + p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'); root.dataset.name = p.name + ' (planned)'; root.dataset.unready = '1';
  root.append(el('p', null, p.summary), facts([['License', p.licence], ['Status', 'planned, not built yet']]));
  return root;
}

try {
  const index = await getJson(new URL('index.json', BASE));
  LINKS = index.links || null;
  const cards = await Promise.all(index.images.map(card));
  // one tab per image; a tab is marked while its image is being written, and dimmed when there is nothing to flash
  const panes = [...cards, ...(index.planned || []).map(planned)];
  byId('fwTabs').replaceChildren(...panes.map((pane, k) => {
    pane.id = 'img-' + pane.dataset.image; pane.setAttribute('role', 'tabpanel'); pane.hidden = k > 0;
    const tab = el('button', pane.dataset.unready ? 'unready' : null, pane.dataset.name); tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.id = 'tab-' + pane.id; tab.dataset.pane = pane.id;
    tab.setAttribute('aria-controls', pane.id); tab.setAttribute('aria-selected', String(k === 0)); if (k) tab.tabIndex = -1;
    if (pane.dataset.unready) tab.title = 'Nothing to flash yet: open the tab for why';
    const dot = el('span', 'dot'); dot.hidden = true; dot.title = 'writing'; tab.append(dot); pane.setAttribute('aria-labelledby', tab.id);
    return tab;
  }));
  byId('fwCards').replaceChildren(...panes);
  initToolTabs(byId('flash'), { key: 'ya-esp32-sdr.fwimage', busy: 'progress.fwbar' });
  byId('fwStatus').textContent = `${index.images.length} image${index.images.length === 1 ? '' : 's'} available, ${(index.planned || []).length} planned.`;
} catch (e) {
  byId('fwStatus').textContent = 'The list of images is not on this copy of the site (firmware/index.json did not load). On a local copy, run "node tools/firmware_fetch.mjs" once; on the published site it is added when the site is deployed.';
  byId('fwStatus').classList.add('warn');
}

// ---- signal source control: talk to a board running the source image ----
// One command per line, one reply line each (STATUS? replies with JSON).
{
  const ui = { connect: byId('srcConnect'), disconnect: byId('srcDisconnect'), state: byId('srcState'), status: byId('srcStatus'), log: byId('srcLog'), cmd: byId('srcCmd'), send: byId('srcSend'), buttons: byId('srcButtons') };
  let port = null, reader = null, writer = null, buffer = '', waiting = null, timer = null, alive = false;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const log = t => { ui.log.textContent = (ui.log.textContent + t + '\n').split('\n').slice(-200).join('\n'); ui.log.scrollTop = ui.log.scrollHeight; };
  let chip = null;
  const setOn = on => { alive = on; ui.connect.hidden = on; ui.disconnect.hidden = !on; for (const b of [ui.send, ui.cmd, ...ui.buttons.querySelectorAll('button')]) b.disabled = !on; portChanged(); };
  async function pump() {
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += dec.decode(value, { stream: true });
        let k; while ((k = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, k).replace(/\r/g, '').trim(); buffer = buffer.slice(k + 1); if (!line) continue; if (waiting) { const w = waiting; waiting = null; w(line); } else log('← ' + line); }
      }
    } catch { /* port closed or lost */ }
    if (alive) { ui.state.textContent = 'The port closed.'; await close(); }
  }
  // commands go one at a time: each waits for its single reply line
  let chain = Promise.resolve();
  const ask = (cmd, quiet = false) => (chain = chain.catch(() => {}).then(async () => {
    if (!writer) throw new Error('not connected');
    const reply = new Promise((res, rej) => { waiting = res; setTimeout(() => { if (waiting === res) { waiting = null; rej(new Error(`no answer to ${cmd}`)); } }, 2000); });
    await writer.write(enc.encode(cmd + '\n'));
    const line = await reply; if (!quiet) log(`→ ${cmd}\n← ${line}`);
    return line;
  }));
  function show(st) {
    const one = (name, r, extra) => `${name}: ${!r.on ? 'off' : !r.ready ? 'on, not ready' : 'on'}${r.on ? `, every ${r.interval} ms${extra}, ${r.sent} sent, ${r.failed} failed${r.failed ? ` (last error ${r.err})` : ''}` : ''}`;
    ui.status.replaceChildren(...[
      `${st.running ? 'Transmitting' : 'Silent (send START)'} · source ID ${st.id} · ${st.cycle ? `one type at a time, ${st.dwell_ms / 1000} s each, now ${st.now}` : 'all enabled types at once'} · power ${st.power} dBm · starts ${st.autostart ? 'at power-up' : 'on command'}`,
      one('BLE', st.ble, ', channels 37 38 39'),
      st.z154.supported ? one('802.15.4', st.z154, `, channels ${st.z154.channels.join(' ')}`) : '802.15.4: this chip has no 802.15.4 radio',
      one('Wi‑Fi', st.wifi, `, ${st.wifi.rate === 'CYCLE' ? 'every rate in turn' : st.wifi.rate + ' Mbit/s'}, channels ${[...st.wifi.channels, ...st.wifi.channels5.filter(Boolean)].join(' ')}, country ${st.country}`),
    ].map(t => el('li', null, t)));
  }
  async function refresh() { try { const line = await ask('STATUS?', true); if (line.startsWith('STATUS ')) show(JSON.parse(line.slice(7))); } catch (e) { ui.state.textContent = 'No answer: ' + e.message; } }
  async function close() {
    setOn(false); clearInterval(timer);
    try { await reader?.cancel(); } catch {} try { writer?.releaseLock(); } catch {} try { await port?.close(); } catch {}
    port = reader = writer = null;
  }
  ui.connect.addEventListener('click', async () => {
    try {
      await takePort(holder); chip = null;
      port = await navigator.serial.requestPort(); await port.open({ baudRate: 115200 });
      reader = port.readable.getReader(); writer = port.writable.getWriter(); buffer = ''; setOn(true); pump();
      const info = await ask('INFO');
      if (!/^XWSRC\b/.test(info)) { ui.state.textContent = `That board is not running the signal source (it answered "${info.slice(0, 40)}"). Flash the Signal source image first.`; await close(); return; }
      const [, proto, chipName, id] = info.split(' '); chip = chipName; portChanged();
      ui.state.textContent = `Connected: signal source on ${chipName}, ID ${id}, protocol ${proto}. ${(await ask('VERSION?', true)).replace(/^VERSION /, '')}`;
      await refresh(); timer = setInterval(refresh, 2000);
    } catch (e) { ui.state.textContent = /No port selected/i.test(e.message) ? 'No port chosen.' : 'Could not connect: ' + e.message + (/open/i.test(e.message) ? ' (is the tool or another tab holding the port?)' : ''); await close(); }
  });
  ui.disconnect.addEventListener('click', async () => { await close(); ui.state.textContent = 'Disconnected.'; });
  const holder = registerHolder({ tab: 'Signal source', holding: () => alive, board: () => chip, release: async why => { await close(); ui.state.textContent = 'Disconnected' + why; } });
  const run = async cmd => { try { await ask(cmd); await refresh(); } catch (e) { log('✖ ' + e.message); } };
  // a button sends its command; one with several (data-cmds, separated by ;) sends them in order
  ui.buttons.addEventListener('click', async e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.cmd) run(b.dataset.cmd); else if (b.dataset.cmds) for (const c of b.dataset.cmds.split(';')) await run(c.trim()); });
  const sendTyped = () => { const c = ui.cmd.value.trim(); if (c) { ui.cmd.value = ''; run(c); } };
  ui.send.addEventListener('click', sendTyped); ui.cmd.addEventListener('keydown', e => { if (e.key === 'Enter') sendTyped(); });
  ui.connect.disabled = !canFlash; setOn(false);
}

initPortDesk(byId('fwLink'));
initSnifferPanel({ canSerial: canFlash });
initTonePanel({ canSerial: canFlash });
// ?sim=1 in the page's address puts the simulated receiver behind "Check hardware", to try the tab with no board
const simulated = new URLSearchParams(location.search).has('sim');
initHwPanel({ canSerial: canFlash || simulated, open: () => simulated ? new SimSdr({ paced: false }) : new EspSdr() });
// Diagnostics compares a board's build with what the site publishes: the index and each image's manifest, fetched when first needed.
let publishedOnce = null;
initDiagPanel({ canSerial: canFlash, loadPublished: () => (publishedOnce ??= (async () => {
  const index = await getJson(new URL('index.json', BASE)), manifests = {};
  await Promise.all(index.images.map(async i => { try { manifests[i.id] = await getJson(new URL(`${i.path}/manifest.json`, BASE)); } catch { /* not published yet */ } }));
  return publishedFrom(index, manifests);
})()) });

initToolTabs(byId('tools'), { key: 'ya-esp32-sdr.fwtool', busy: 'button[id$="Disconnect"]' });
