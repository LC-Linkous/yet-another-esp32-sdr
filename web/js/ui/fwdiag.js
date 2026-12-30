// SPDX-License-Identifier: GPL-3.0-only
/**
 * Firmware diagnostics for the Firmware page: connect to a board, work out
 * which of this project's images (or stock ESP-SDR) it is running, ask it the
 * questions that image answers, and say in plain words what is right and
 * what is not. Read-only apart from one case, named where it happens: a
 * sniffer that is idle is asked to listen for BLE for three seconds.
 *
 * Split in two so the judging can be tested without a board: runDiagnostics()
 * talks (through anything with ask(cmd, timeoutMs)), judge() only reads what
 * came back. The report holds commands, replies and counts: no addresses.
 */
import { healthFindings } from './hwcheck.js';

export const DIAG_FORMAT = 3;        // 2: SYNC is tried for several seconds; crash text is recognised; the test tone's radio state is read. 3: the link is recorded (the chip's USB, or a USB-to-serial chip and the rate found)
/** Espressif's USB vendor number: a port with it is the chip's own USB. */
const ESPRESSIF_USB = 0x303a;
/** Rates tried on a port that is a USB-to-serial chip, in order: this project's own images' console, then the receiver's (ESP-SDR's, this project's builds for slow serial chips, and the one ESP-SDR's viewer switches to). */
export const DIAG_BAUDS = [115200, 2000000, 921600, 1000000];
const IMAGES = { sdr: 'ESP-SDR receiver', sigsrc: 'Signal source', sniffer: 'Sniffer', tone: 'Test tone' };
const chipOf = t => (t || '').replace(/^esp32/, 'ESP32-').replace(/-$/, '').toUpperCase();

/** What an INFO reply says the board is running. */
export function identify(info) {
  let m;
  if (!info) return { kind: 'silent' };
  if ((m = /^(ESP32|C2|C3|C5|C6|C61|H2|S2|S3|S31)SDR (\d+) burst (\d+)$/.exec(info))) return { kind: 'sdr', chip: m[1] === 'ESP32' ? 'ESP32' : 'ESP32-' + m[1], target: m[1] === 'ESP32' ? 'esp32' : 'esp32' + m[1].toLowerCase(), protocol: Number(m[2]) };
  if ((m = /^XWSRC (\d+) (\S+) (\d+)$/.exec(info))) return { kind: 'sigsrc', chip: chipOf(m[2]), target: m[2], protocol: Number(m[1]), sourceId: Number(m[3]) };
  if ((m = /^XWSNF (\d+) (\S+)$/.exec(info))) return { kind: 'sniffer', chip: chipOf(m[2]), target: m[2], protocol: Number(m[1]) };
  if ((m = /^XWTONE (\d+) (\S+)$/.exec(info))) return { kind: 'tone', chip: chipOf(m[2]), target: m[2], protocol: Number(m[1]) };
  return { kind: 'unknown', said: info.slice(0, 80) };
}
/** The id in firmware/index.json of what the board runs. */
export const imageIdOf = (id, caps) => id.kind === 'sdr' ? ((caps || []).includes('XW_META') ? 'sdr-xw' : 'sdr-stock') : id.kind in IMAGES ? id.kind : null;

const json = (reply, word) => { if (!reply || !reply.startsWith(word + ' ')) return null; try { return JSON.parse(reply.slice(word.length + 1)); } catch { return undefined; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Ask the board everything. Never throws for a board that does not answer: a missing reply is a result.
 * @param port { ask(cmd, timeoutMs) -> Promise<line> }
 * @param o.onStep(step) after each exchange; o.frames() -> count of sniffer frame lines seen so far; o.wait(ms)
 */
export async function runDiagnostics(port, { onStep = () => {}, frames = () => 0, wait = sleep, stray = [], syncMs = 1500 } = {}) {
  const steps = [];
  // What the port is. On the chip's own USB the rate means nothing. Behind a USB-to-serial chip the board answers at
  // one rate only, so each is tried (two SYNCs each, since opening the port restarts many boards) until one is echoed.
  const usb = port.usb || {}, bridge = usb.usbVendorId != null && usb.usbVendorId !== ESPRESSIF_USB && typeof port.openAt === 'function';
  const link = { kind: usb.usbVendorId == null ? null : bridge ? 'bridge' : 'usb', usbVendor: usb.usbVendorId ?? null, usbProduct: usb.usbProductId ?? null, baud: bridge ? null : undefined, tried: [] };
  if (bridge) {
    for (const baud of DIAG_BAUDS) {
      try { if (!(port.open && port.baud === baud)) await port.openAt(baud); } catch (e) { link.tried.push({ baud, opened: false, error: String(e.message || e) }); continue; }
      let heard = false; const probe = 'SYNC ' + Date.now();
      for (let n = 0; n < 2 && !heard; n++) { try { heard = (await port.ask(probe, syncMs)) === probe; } catch { /* nothing at this rate */ } }
      link.tried.push({ baud, opened: true, answered: heard });
      if (heard) { link.baud = baud; break; }
    }
    if (link.baud == null) { try { await port.openAt(DIAG_BAUDS[0]); } catch { /* the questions below will say */ } }
  }
  const ask = async (cmd, timeoutMs = 1500) => {
    const t0 = performance.now(); let reply = null, error = null;
    try { reply = await port.ask(cmd, timeoutMs); } catch (e) { error = e.message; }
    const step = { cmd, ms: +(performance.now() - t0).toFixed(1), reply, bytes: reply == null ? 0 : reply.length, error };
    steps.push(step); onStep(step); return reply;
  };
  // Opening the port restarts many boards, and a restart takes a second or more: keep trying for a while before
  // calling a board silent. (The first report of this tool gave up after three seconds on a board still starting.)
  const nonce = String(Date.now()), t0 = performance.now();
  let synced = null;
  for (let n = 0; n < 5 && synced == null; n++) synced = await ask('SYNC ' + nonce);
  const answeredAfterMs = synced == null ? null : Math.round(performance.now() - t0);
  const id = identify(await ask('INFO'));
  let caps = null;
  if (id.kind !== 'silent' && id.kind !== 'unknown') {
    const c = await ask('CAPS'); caps = c && c.startsWith('CAPS') ? c.split(' ').slice(1) : null;
    await ask('VERSION?');
  }
  const extra = {};
  if (id.kind === 'sdr') {
    await ask('LIMITS?'); await ask('GAIN?');
    if ((caps || []).includes('XW_META')) { await ask('XW_META?'); await ask('XW_TIME?'); }
    if ((caps || []).includes('XW_LABEL')) await ask('XW_LABEL?');
    if ((caps || []).includes('XW_HEALTH')) await ask('XW_HEALTH?');
  } else if (id.kind === 'sigsrc') {
    await ask('STATUS?'); await wait(2000); await ask('STATUS?');
  } else if (id.kind === 'tone') {
    // the radio set-up runs after the console starts: if it has not finished, look once more a little later
    const st = json(await ask('STATUS?'), 'STATUS');
    if (st && st.rf === 'starting') { await wait(3000); await ask('STATUS?'); }
  } else if (id.kind === 'sniffer') {
    const st = json(await ask('STATUS?'), 'STATUS');
    if (st && st.mode === 'off') {
      // the one thing here that changes the board's state: listen for BLE for three seconds, then stop again
      const before = frames();
      if ((await ask('BLE', 4000) || '').startsWith('OK')) { await wait(3000); await ask('STATUS?'); extra.bleFrames = frames() - before; await ask('OFF'); }
    } else if (st) { const before = frames(); await wait(2000); await ask('STATUS?'); extra.framesWhileWatching = frames() - before; }
  }
  return { format: DIAG_FORMAT, nonce, answeredAfterMs, link, identity: id, caps, steps, extra, stray: stray.slice(0, 40) };
}

/**
 * Read a finished run. @param run from runDiagnostics  @param published(imageId, target) -> { version, git_revision, build_timestamp } | null
 * @returns { image, findings: [{ level: 'ok' | 'warn' | 'fail' | 'info', text }] }
 */
export function judge(run, published = () => null) {
  const link = run.link || {}, bridge = link.kind === 'bridge', rates = (link.tried || []).map(t => t.baud).join(', ');
  const f = [], add = (level, text) => f.push({ level, text });
  const step = cmd => run.steps.find(s => s.cmd === cmd || s.cmd.startsWith(cmd + ' ')), all = cmd => run.steps.filter(s => s.cmd === cmd);
  const id = run.identity, image = imageIdOf(id, run.caps);
  const sync = run.steps.filter(s => s.cmd.startsWith('SYNC ')).find(s => s.reply != null) || step('SYNC');
  // Crash text can only appear on images that leave ESP-IDF's console on (the test tone does, for this purpose).
  const crash = run.stray.find(l => /Guru Meditation|panic'ed|abort\(\) was called|Backtrace:|assert failed/i.test(l));
  const restarts = run.stray.filter(l => /^ESP-ROM:|^rst:0x/.test(l)).length;
  if (crash) add('fail', `The firmware is crashing${restarts > 1 ? ' and restarting over and over' : ''}: "${crash.trim().slice(0, 110)}". Download this report and send it; the serial log has the rest.`);

  // ---- is anything there? ----
  if (id.kind === 'silent') {
    const boot = run.stray.find(l => /^ESP-ROM:|^rst:|waiting for download|^boot:/.test(l));
    add('fail', sync?.reply ? 'The board echoed SYNC but did not answer INFO.' : bridge ? `The board did not answer at any rate tried (${rates} baud).` : 'The board did not answer at all.');
    if (bridge) add('info', 'The port is a USB-to-serial chip, so only firmware that talks on the chip\'s UART can be reached through it: the SDR receiver. The signal source, sniffer and test tone talk on the chip\'s own USB, which this socket is not wired to. On a Heltec WiFi LoRa 32 V3 or V2, flash "SDR receiver, ya-esp32-sdr build": the flasher writes the build for boards like this.');
    add('info', run.stray.some(l => /waiting for download/i.test(l)) ? 'It printed "waiting for download": it is in the ROM bootloader, not running firmware. Unplug and replug it without holding BOOT, or flash an image.'
      : boot ? 'It printed boot text and then stayed silent: the firmware on it is not one of this project\'s images, or it is crashing at start. Flash an image with "erase the whole flash first" ticked.'
      : 'Nothing was printed either, in ' + Math.round(run.steps.reduce((a, s) => a + s.ms, 0) / 1000) + ' s of asking. Check that no other tab or program holds the port and try another cable (some carry power only). If you have just flashed the test tone: its build before 27 December 2026 set the radio up before starting its console, and a board where that step does not finish looks exactly like this. Flash the current build, which answers first and reports the radio separately.');
    return { image: null, findings: f };
  }
  if (id.kind === 'unknown') { add('fail', `The board answers, but INFO said "${id.said}", which is not ESP-SDR or one of this project's images.`); return { image: null, findings: f }; }
  add('ok', `${IMAGES[id.kind]}${image === 'sdr-xw' ? ', ya-esp32-sdr build' : image === 'sdr-stock' ? ', stock build' : ''} on an ${id.chip}, protocol ${id.protocol}.`);
  if (bridge) add(link.baud && link.baud < 2000000 ? 'info' : 'ok', `Reached through a USB-to-serial chip (USB vendor ${Number(link.usbVendor).toString(16)}) at ${link.baud} baud` + (link.baud < 2000000 && id.kind === 'sdr' ? `: a full capture takes about ${(32760 * 10 / link.baud).toFixed(2)} s to arrive, so expect ${Math.floor(link.baud / 327600)} to ${Math.ceil(link.baud / 327600)} captures a second where a board on its own USB gives 15 to 20.` : '.'));
  if (!sync?.reply) add('warn', 'It did not echo SYNC. The main tool resyncs with SYNC when it connects, so it could not connect to this board.');
  else if (sync.reply !== 'SYNC ' + run.nonce) add('warn', `SYNC came back changed ("${sync.reply.slice(0, 40)}"): old text was waiting on the port.`);
  if (run.answeredAfterMs > 2000) add('info', `It first answered ${(run.answeredAfterMs / 1000).toFixed(1)} s after the port was opened: it was restarting (opening the port does that on many boards).`);

  // ---- every question answered? A reply that never comes is the classic sign of a line too long for the board's serial buffer ----
  const unanswered = run.steps.filter(s => s.reply == null && !s.cmd.startsWith('SYNC ') && id.kind !== 'silent');
  for (const s of unanswered.filter((x, i) => unanswered.findIndex(y => y.cmd === x.cmd) === i)) add('fail', `No answer to ${s.cmd} within ${Math.round(s.ms)} ms${unanswered.filter(y => y.cmd === s.cmd).length > 1 ? ' (asked twice)' : ''}, though other commands were answered.` +
    (/STATUS\?|VERSION\?|LIMITS\?/.test(s.cmd) ? ' These replies are the long ones: builds of the signal source and test tone before 22 December 2026 dropped any reply over 256 bytes. Flash the current build.' : ''));
  const slow = run.steps.filter(s => s.reply != null && s.ms > 500);
  if (slow.length) add('warn', `Slow answers: ${slow.map(s => `${s.cmd} ${Math.round(s.ms)} ms`).join(', ')}. Normal is a few ms.`);
  if (run.stray.length) add('info', `Text the board sent unasked (boot messages): ${run.stray.slice(0, 3).map(l => `"${l.slice(0, 60)}"`).join(', ')}.`);

  // ---- which build, and is it the one on the site? ----
  const v = json(step('VERSION?')?.reply, 'VERSION');
  if (v === undefined) add('fail', 'VERSION? answered, but not with readable JSON.');
  else if (v) {
    const rev = String(v.revision || ''), pub = published(image, id.target, v.profile ?? null);      // a chip can have two builds (one for boards behind a serial chip): the board says which it is
    add('info', `Build: revision ${rev.slice(0, 12) || 'not stated'}${rev.endsWith('-dirty') ? ' (patched)' : ''}${v.build_timestamp ? `, built ${v.build_timestamp}` : ''}${v.idf ? `, ESP-IDF ${v.idf}` : ''}.`);
    if (rev === 'unknown') add('warn', 'The build does not know its own revision: it was not built by this project\'s workflow.');
    else if (!pub) add('info', 'No published build of this image for this chip was found to compare with.');
    else {
      const same = id.kind === 'sdr' ? (pub.git_revision === rev && (!pub.build_timestamp || !v.build_timestamp || pub.build_timestamp === v.build_timestamp)) : pub.version === rev;
      add(same ? 'ok' : 'warn', same ? 'This is the build currently published on the site.' : `This is not the build currently on the site (published: ${String(pub.version || pub.git_revision || '').slice(0, 12)}${pub.build_timestamp ? `, built ${pub.build_timestamp}` : ''}). Flash again to update.`);
    }
  }

  // ---- per image ----
  if (id.kind === 'sdr') {
    const lim = json(step('LIMITS?')?.reply, 'LIMITS');
    if (lim) add('ok', `Receiver limits: gain ${lim.gain?.[0]} to ${lim.gain?.[1]}, rates ${(lim.rates || []).map(r => r / 1e6).join(', ')} MS/s.`);
    const meta = step('XW_META?')?.reply, time = step('XW_TIME?')?.reply;
    if (image === 'sdr-xw') {
      const m = /^XW_META ([01]) (\d+)$/.exec(meta || '');
      if (!m) add('fail', 'CAPS lists XW_META but XW_META? was not answered properly.');
      else add(Number(m[2]) >= 2 ? 'ok' : 'warn', Number(m[2]) >= 2 ? `Capture details: version ${m[2]}.` : 'Capture details: version 1, which reports the gain 128 too high while a signal arrives. The page corrects for it; flashing the current build fixes it at the source.');
      if (!/^XW_TIME \d+$/.test(time || '')) add('warn', 'XW_TIME? was not answered: board time is unavailable.');
      const label = /^XW_LABEL (\S+)$/.exec(step('XW_LABEL?')?.reply || '');
      if (label && label[1] !== '-') add('info', `This board is labelled ${label[1]}.`);
      if ((run.caps || []).includes('XW_HEALTH')) {
        const h = json(step('XW_HEALTH?')?.reply, 'XW_HEALTH');
        if (!h) add('fail', 'CAPS lists XW_HEALTH but XW_HEALTH? was not answered properly.'); else for (const f of healthFindings(h)) add(f.level, f.text);
      } else add('info', 'This build is from before board health (XW_HEALTH): flash the current ya-esp32-sdr build to see restart cause, temperature and memory.');
    } else add('info', id.target === 'esp32' ? 'The original ESP32 (a Heltec WiFi LoRa 32 V2, for one): its receiver is ESP-SDR\'s as it is. This project\'s added commands (capture details, board health, waiting for a signal, timed captures) are not offered on this chip, whichever build is on it.' : 'Stock build: no capture details (gain used, board time). The ya-esp32-sdr build of the receiver adds them.');
    { const v2 = json(step('VERSION?')?.reply, 'VERSION'), prof = v2 && v2.profile;
      if (prof && /bridge$/.test(prof) && link.kind === 'usb') add('warn', `This is the build for boards behind a USB-to-serial chip (${prof}), on a board reached by its own USB. It works here; its UART starts at 921600 baud, which only matters to something wired to the UART pins.`);
      if (bridge && link.baud === 2000000 && id.kind === 'sdr') add('info', 'It answers at 2 Mbaud, so this serial chip is a fast one: the full capture rate is available.'); }
    add('info', 'To test capturing itself, run the self-test in the main tool\'s Diagnostics tab.');
  }
  if (id.kind === 'sigsrc') {
    const [a, b] = all('STATUS?').map(s => json(s.reply, 'STATUS'));
    if (a === undefined || b === undefined) add('fail', 'STATUS? answered, but not with readable JSON.');
    else if (a && b) {
      add(b.running ? 'ok' : 'warn', b.running ? `Transmitting${b.cycle ? ', one signal type at a time' : ', all enabled types at once'}; source ID ${b.id}, power ${b.power} dBm.` : `Not transmitting: it is waiting for START (starts ${b.autostart ? 'at power-up, so it was stopped by command' : 'on command'}).`);
      for (const [key, name] of [['ble', 'BLE'], ['z154', '802.15.4'], ['wifi', 'Wi‑Fi']]) {
        const r0 = a[key], r1 = b[key];
        if (key === 'z154' && !r1.supported) { add('info', '802.15.4: this chip has no 802.15.4 radio.'); continue; }
        if (!r1.on) { add('info', `${name}: off.`); continue; }
        const sent = r1.sent - r0.sent, failed = r1.failed - r0.failed, secs = Math.max(0.5, (b.uptime_ms - a.uptime_ms) / 1000);
        if (!b.running) add('info', `${name}: on, idle.`);
        else if (sent === 0 && failed === 0 && b.cycle) add('info', `${name}: on, not its turn during the 2 s watched (${r1.sent} sent so far).`);
        else if (sent === 0) add('fail', `${name}: on, but nothing was sent in ${secs.toFixed(1)} s` + (failed ? `; ${failed} attempts failed (last error ${r1.err}).` : r1.ready ? '.' : '; the radio never became ready.'));
        else add(failed > sent / 10 ? 'warn' : 'ok', `${name}: ${(sent / secs).toFixed(1)} packets a second (every ${r1.interval} ms asked)` + (failed ? `, ${failed} failed (last error ${r1.err})${failed > sent / 10 && !b.cycle ? ': try "One at a time"' : ''}.` : ', none failed.'));
      }
    }
  }
  if (id.kind === 'sniffer') {
    const sts = all('STATUS?').map(s => json(s.reply, 'STATUS')), last = sts[sts.length - 1];
    if (sts.includes(undefined)) add('fail', 'STATUS? answered, but not with readable JSON.');
    else if (last) {
      if ('bleFrames' in run.extra) {
        add(last.seen > 0 ? 'ok' : 'warn', last.seen > 0 ? `Listened for BLE for 3 s: the radio heard ${last.seen} advertisements and ${run.extra.bleFrames} lines reached this page${last.dropped ? `, ${last.dropped} dropped` : ''}. It is idle again.`
          : 'Listened for BLE for 3 s and heard nothing. With any phone or BLE device nearby that is unusual: the scan may not have started.');
        if (last.seen > 0 && run.extra.bleFrames === 0) add('fail', 'The board counted frames but none of their lines arrived here.');
      } else if (step('BLE') && !step('BLE').reply?.startsWith('OK')) add('fail', `It refused to listen for BLE: ${step('BLE').reply || 'no answer'}.`);
      else add('info', `It was already listening (${last.mode}${last.channel ? ' channel ' + last.channel : ''}) and was left that way: ${last.seen} heard, ${last.dropped} dropped.`);
      if (last.err) add('warn', `Its last error code is ${last.err} (0x${Number(last.err).toString(16)}).`);
    }
  }
  if (id.kind === 'tone') {
    const sts = all('STATUS?').map(s => json(s.reply, 'STATUS')), st = sts[sts.length - 1];
    if (sts.includes(undefined)) add('fail', 'STATUS? answered, but not with readable JSON.');
    else if (st && !('rf' in st)) add('warn', 'This is the first build of the test tone (protocol 1): it cannot be set to start by itself and does not report its radio. Flash the current build.');
    else if (st) {
      if (st.rf === 'ready') add('ok', `Radio set up for test signals ${st.rf_ms} ms after power-up.`);
      else add('fail', `The radio set-up has not finished ${Math.round(st.uptime_ms / 1000)} s after power-up (it normally takes well under a second). The console works, so the board can still be asked questions, but it cannot transmit. This is Espressif's RF test library not starting on this chip or build: send this report.`);
      if (st.output === 'off') add(st.back_in_s ? 'info' : 'ok', st.back_in_s ? `Off for now; the output comes back in ${st.back_in_s} s (it repeats).` : `Nothing on the air. ${st.starts} outputs started since power-up, ${st.auto_stops} stopped by the timer.`);
      else add('warn', `It is transmitting now: ${st.output} on ${st.mhz} MHz, ${st.left_s} s left before it stops itself${st.repeat_s ? `, then back after ${st.repeat_s} s` : ''}.`);
      add('info', st.autostart ? `Set to run by itself: at power-up it starts ${st.saved.output} on ${st.saved.mhz} MHz, on for ${st.hold_s} s${st.repeat_s ? `, off for ${st.repeat_s} s, and again` : ', once'}.` : 'Silent at power-up until told (the default).');
    }
    add('info', 'This check does not start anything. Use the Test tone panel to start a carrier.');
  }
  return { image, findings: f };
}
