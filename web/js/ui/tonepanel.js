// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware page's panel for a board running the test tone image: a steady
 * carrier at a chosen frequency and attenuation, or a run of test packets.
 * The board stops any output by itself after its hold time; the panel shows
 * the countdown and turns the output off when it disconnects.
 */
import { registerHolder, takePort, portChanged } from './portdesk.js';
import { LinePort } from '../device/lineport.js';
import { crc32 } from '../decode/xwsource.js';

const byId = id => document.getElementById(id);
/** The command for a carrier: frequency in MHz (even, 2402 to 2480) and attenuation in dB (quarter-dB steps). */
export const toneCommand = (mhz, attenDb) => `TONE MHZ ${mhz} ${Math.round(attenDb * 4)}`;
/** The command for Wi-Fi test packets. */
export const packetCommand = (channel, rate, attenDb, bytes) => `PKT WIFI ${channel} ${rate} ${Math.round(attenDb * 4)} ${bytes}`;

// ---- settings: the 24 bytes the firmware keeps in its xwcfg partition (firmware/tone/main/main.c, cfg_encode) ----
/** The Wi-Fi rate names in the order the firmware indexes them. Add at the end only. */
export const TONE_RATES = ['1', '2', '5.5', '11', '6', '9', '12', '18', '24', '36', '48', '54', 'MCS0', 'MCS1', 'MCS2', 'MCS3', 'MCS4', 'MCS5', 'MCS6', 'MCS7'];
export const TONE_DEFAULTS = { autostart: false, output: 'off', mhz: 2440, channel: 6, attenDb: 20, rate: '54', holdS: 60, repeatS: 0, bytes: 100, gapUs: 1000 };
/**
 * @param s.output 'off' | 'carrier' (at s.mhz, even 2402..2480) | 'wifi-packets' (s.channel 1..14 at s.rate)
 * @param s.autostart start it at power-up; s.holdS seconds on (1..600); s.repeatS seconds off before it comes back (0: once)
 * Values out of range are clamped, as the firmware would refuse the whole block otherwise.
 */
export function encodeToneSettings(settings = {}) {
  const s = { ...TONE_DEFAULTS, ...settings }, clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  const b = new Uint8Array(24); b.set([0x58, 0x57, 0x54, 0x31]);                    // "XWT1"
  const kind = s.output === 'carrier' ? 2 : s.output === 'wifi-packets' ? 3 : 0;      // 2 = carrier on the 2 MHz grid, 3 = Wi-Fi packets
  b[4] = s.autostart && kind ? 1 : 0; b[5] = kind;
  if (kind === 2) b[6] = (clamp(s.mhz, 2402, 2480) - 2402) >> 1;
  if (kind === 3) { b[6] = clamp(s.channel, 1, 14); b[8] = Math.max(0, TONE_RATES.indexOf(String(s.rate))); }
  if (kind) b[7] = clamp(s.attenDb * 4, 0, 160);
  const put16 = (o, v) => { b[o] = v & 255; b[o + 1] = v >> 8; };
  put16(10, clamp(s.holdS, 1, 600)); put16(12, clamp(s.repeatS, 0, 3600));
  if (kind) { put16(14, clamp(s.bytes, 24, 1500)); put16(16, clamp(s.gapUs, 0, 65535)); }
  const c = crc32(b.subarray(0, 20)); b[20] = c & 255; b[21] = (c >>> 8) & 255; b[22] = (c >>> 16) & 255; b[23] = c >>> 24;
  return b;
}
/** The settings partition's contents: the block, then erased flash. */
export function toneSettingsPart(settings, size = 4096) { const out = new Uint8Array(size).fill(0xff); out.set(encodeToneSettings(settings)); return out; }

/** One line for a STATUS reply. */
export function describeTone(st) {
  const radio = st.rf === 'starting' ? ' The radio is still being set up.' : '', own = st.autostart ? ` At power-up it starts ${st.saved.output === 'off' ? 'nothing' : `${st.saved.output.startsWith('tone') ? 'a carrier' : 'packets'} on ${st.saved.mhz} MHz`} by itself.` : '';
  if (st.output === 'off') return (st.back_in_s ? `Off for now: the output comes back in ${st.back_in_s} s (repeat every ${st.repeat_s} s after a stop).` : `Nothing on the air. ${st.starts} started so far, ${st.auto_stops} stopped by the timer.`) + radio + own;
  const what = st.output.startsWith('tone') ? 'Carrier' : st.output === 'pkt-wifi' ? `Wi‑Fi test packets at ${st.rate}${/^MCS/.test(st.rate) ? '' : ' Mbit/s'}` : 'BLE test packets';
  return `${what} on ${st.mhz} MHz` + (st.output === 'pkt-ble' ? '' : `, ${st.atten_qdb / 4} dB below full power`) + `; stops by itself in ${st.left_s} s` + (st.repeat_s ? `, then comes back after ${st.repeat_s} s.` : '.') + own;
}

export function initTonePanel({ canSerial }) {
  const ui = Object.fromEntries(['Connect', 'Disconnect', 'State', 'Status', 'Controls', 'Mhz', 'Atten', 'Hold', 'Repeat', 'Start', 'Off', 'PktCh', 'PktRate', 'PktStart', 'Auto', 'Save'].map(k => [k, byId('tone' + k)]));
  let timer = null;
  let chip = null;
  const setOn = on => { portChanged(); ui.Connect.hidden = on; ui.Disconnect.hidden = !on; for (const b of [...ui.Controls.querySelectorAll('button, select, input'), ui.Auto, ui.Save]) b.disabled = !on; };
  const port = new LinePort({ onClose: () => { clearInterval(timer); setOn(false); ui.State.textContent = 'The port closed. The board stops its output by itself when the hold time runs out.'; } });
  async function refresh() { try { const line = await port.ask('STATUS?'); if (line.startsWith('STATUS ')) { const st = JSON.parse(line.slice(7)); standalone = !!st.autostart; ui.Status.textContent = st.saved ? describeTone(st) : 'This board has an older build of the test tone: flash the current one.'; } } catch (e) { ui.State.textContent = 'No answer: ' + e.message; } }
  async function send(cmd) {
    try {
      const hold = await port.ask('HOLD ' + ui.Hold.value); if (!hold.startsWith('OK')) { ui.State.textContent = 'The board refused the hold time: ' + hold; return; }
      const rep = await port.ask('REPEAT ' + (Number(ui.Repeat.value) || 0)); if (!rep.startsWith('OK')) { ui.State.textContent = /^ERR command/.test(rep) ? 'This board has an older build of the test tone without repeat: flash the current one.' : 'The board refused the repeat time: ' + rep; return; }
      const line = await port.ask(cmd);
      ui.State.textContent = line.startsWith('OK') ? line.slice(3) + '.' : `The board refused ${cmd}: ${line}`;
      await refresh();
    } catch (e) { ui.State.textContent = e.message; }
  }
  ui.Connect.addEventListener('click', async () => {
    try {
      await takePort(holder); chip = null;
      await port.connect(); setOn(true);
      const info = await port.ask('INFO');
      if (/^XWTONE\b/.test(info)) { chip = info.split(' ')[2] || null; portChanged(); }
      if (!/^XWTONE\b/.test(info)) { ui.State.textContent = `That board is not running the test tone image (it answered "${info.slice(0, 40)}"). Flash the Test tone image first.`; await port.close(); setOn(false); return; }
      ui.State.textContent = `Connected: test tone on ${info.split(' ')[2]}.`;
      await refresh(); timer = setInterval(refresh, 1000);
    } catch (e) { ui.State.textContent = /No port selected/i.test(e.message) ? 'No port chosen.' : 'Could not connect: ' + e.message; await port.close(); setOn(false); }
  });
  // Disconnecting turns the output off, unless the board has been set to run by itself: then it is left as it is.
  let standalone = false;
  ui.Disconnect.addEventListener('click', async () => { clearInterval(timer); await port.close(standalone ? null : 'OFF'); setOn(false); ui.State.textContent = standalone ? 'Disconnected; the board carries on by itself.' : 'Disconnected; the output was turned off.'; ui.Status.textContent = ''; });
  const holder = registerHolder({ tab: 'Test tone', holding: () => port.open, board: () => chip, release: async why => { clearInterval(timer); await port.close(standalone ? null : 'OFF'); setOn(false); ui.Status.textContent = '';
    ui.State.textContent = 'Disconnected' + why + (standalone ? ' The board carries on by itself.' : ' Its output was turned off.'); } });
  ui.Start.addEventListener('click', () => send(toneCommand(Number(ui.Mhz.value), Number(ui.Atten.value))));
  ui.PktStart.addEventListener('click', () => send(packetCommand(Number(ui.PktCh.value), ui.PktRate.value, Number(ui.Atten.value), 100)));
  ui.Off.addEventListener('click', async () => { try { await port.ask('OFF'); ui.State.textContent = 'Off.'; await refresh(); } catch (e) { ui.State.textContent = e.message; } });
  // Keep what is on the air now (or was last) for power-up, with or without starting by itself.
  ui.Save.addEventListener('click', async () => {
    try {
      const auto = await port.ask('AUTOSTART ' + (ui.Auto.checked ? 'ON' : 'OFF'));
      if (!auto.startsWith('OK')) { ui.State.textContent = /start an output first/.test(auto) ? 'Start a carrier or packets first: that is what the board will repeat at power-up.' : 'The board refused: ' + auto; return; }
      const line = await port.ask('SAVE');
      ui.State.textContent = line.startsWith('OK') ? (ui.Auto.checked ? 'Saved. From now on this board starts this output whenever it gets power, with no computer: on for the hold time' + (Number(ui.Repeat.value) ? ', off for the repeat time, and again.' : ', once.') : 'Saved. The board stays silent at power-up.') : 'The board could not save: ' + line;
      await refresh();
    } catch (e) { ui.State.textContent = e.message; }
  });
  ui.Connect.disabled = !canSerial; setOn(false);
}
