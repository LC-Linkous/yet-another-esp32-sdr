// Firmware diagnostics (web/js/ui/fwdiag.js) against scripted boards: each
// image healthy, and the faults seen or expected on real ones. The first case
// is the exact exchange an ESP32-C3 gave on 22 December 2026.
//   node tests/fwdiag_test.mjs
import assert from 'node:assert/strict';
import { identify, imageIdOf, runDiagnostics, judge, DIAG_BAUDS } from '../web/js/ui/fwdiag.js';
import { publishedFrom } from '../web/js/ui/fwdiagpanel.js';

// A board that answers from a table: a string, a list used in turn, a function, or nothing (no answer).
function board(table) {
  const used = {};
  return { asked: [], ask(cmd) {
    this.asked.push(cmd);
    const key = cmd.startsWith('SYNC ') ? 'SYNC' : cmd; let r = table[key];
    if (Array.isArray(r)) { r = r[Math.min(used[key] || 0, r.length - 1)]; used[key] = (used[key] || 0) + 1; }
    if (typeof r === 'function') r = r(cmd);
    return r == null ? Promise.reject(new Error(`no answer to ${cmd}`)) : Promise.resolve(r);
  } };
}
const echo = cmd => cmd, quick = { wait: async () => {} };
const levels = v => v.findings.map(f => f.level), text = v => v.findings.map(f => f.text).join('\n');
const SRC = (o = {}) => 'STATUS ' + JSON.stringify({ running: true, autostart: true, cycle: false, dwell_ms: 2000, now: 'all', id: 1, power: 0, country: '01', uptime_ms: 10000,
  ble: { on: true, ready: true, interval: 100, sent: 100, failed: 0, err: 0 }, z154: { supported: true, on: true, ready: true, interval: 50, sent: 200, failed: 0, err: 0, channels: [15, 20, 25, 26] },
  wifi: { on: false, ready: false, interval: 50, sent: 0, failed: 0, err: 0, rate: '1', channels: [1, 6, 11], channels5: [0, 0, 0, 0] }, ...o });
const later = (o = {}) => { const s = JSON.parse(SRC(o).slice(7)); s.uptime_ms += 2000; s.ble.sent += o.bleSent ?? 20; s.z154.sent += o.zSent ?? 40; s.z154.failed += o.zFailed ?? 0; if (o.zFailed) s.z154.err = 3; return 'STATUS ' + JSON.stringify(s); };
const REV = 'a'.repeat(40);
const index = { images: ['sdr-stock', 'sdr-xw', 'sigsrc', 'sniffer', 'tone'].map(id => ({ id, path: id })) };
const published = publishedFrom(index, { sigsrc: { version: REV, variants: { esp32c3: { target: 'esp32c3' }, esp32c5: { target: 'esp32c5' } } },
  'sdr-xw': { version: 'x', variants: { esp32c5: { target: 'esp32c5', git_revision: 'b'.repeat(40) + '-dirty', build_timestamp: '2026-12-16T00:59:17Z' } } } });

// ---- identify ----
assert.deepEqual(identify('C3SDR 6 burst 16380'), { kind: 'sdr', chip: 'ESP32-C3', target: 'esp32c3', protocol: 6 });
assert.deepEqual(identify('XWSRC 1 esp32c3 1'), { kind: 'sigsrc', chip: 'ESP32-C3', target: 'esp32c3', protocol: 1, sourceId: 1 });
assert.equal(identify('XWSNF 1 esp32c6').chip, 'ESP32-C6'); assert.equal(identify('XWTONE 1 esp32s3').kind, 'tone');
assert.equal(identify('C6SDR 6 burst 16380').target, 'esp32c6'); assert.equal(identify('ESP32SDR 6 burst 16380').target, 'esp32');
assert.equal(identify('hello').kind, 'unknown'); assert.equal(identify(null).kind, 'silent');
assert.equal(imageIdOf(identify('C5SDR 6 burst 16380'), ['XW_META', 'GAIN']), 'sdr-xw'); assert.equal(imageIdOf(identify('C5SDR 6 burst 16380'), ['GAIN']), 'sdr-stock');

// ---- the C3 on 22 December: INFO answered, STATUS? never did (a 500-byte line into a 256-byte buffer) ----
{
  const b = board({ SYNC: echo, INFO: 'XWSRC 1 esp32c3 1', CAPS: 'CAPS BLE WIFI24', 'VERSION?': `VERSION {"image":"sigsrc","revision":"${REV}","profile":"esp32c3","proto":1}` });
  const run = await runDiagnostics(b, { ...quick, stray: ['ESP-ROM:esp32c3-api1-20210207', 'XWSRC 1 esp32c3 1 settings=stored'] });
  const v = judge(run, published);
  assert.equal(v.image, 'sigsrc'); assert.equal(v.findings[0].level, 'ok'); assert.match(v.findings[0].text, /Signal source on an ESP32-C3/);
  assert.equal(levels(v).filter(l => l === 'fail').length, 1, 'the two unanswered STATUS? questions are one finding');
  assert.match(text(v), /No answer to STATUS\? within \d+ ms \(asked twice\).* dropped any reply over 256 bytes\. Flash the current build/);
  assert.match(text(v), /This is the build currently published/); assert.match(text(v), /boot messages.*ESP-ROM/);
  assert.equal(run.steps.find(s => s.cmd === 'STATUS?').reply, null);
}

// ---- signal source, healthy; then one radio failing; then silent by command ----
{
  let v = judge(await runDiagnostics(board({ SYNC: echo, INFO: 'XWSRC 1 esp32c5 1', CAPS: 'CAPS BLE Z154 WIFI24 WIFI5', 'VERSION?': `VERSION {"image":"sigsrc","revision":"${REV}","profile":"esp32c5","proto":1}`, 'STATUS?': [SRC(), later()] }), quick), published);
  assert.ok(!levels(v).includes('fail') && !levels(v).includes('warn'), text(v));
  assert.match(text(v), /BLE: 10\.0 packets a second \(every 100 ms asked\), none failed/); assert.match(text(v), /802\.15\.4: 20\.0 packets a second/); assert.match(text(v), /Wi‑Fi: off/);
  v = judge(await runDiagnostics(board({ SYNC: echo, INFO: 'XWSRC 1 esp32c5 1', CAPS: 'CAPS', 'VERSION?': 'VERSION {"image":"sigsrc","revision":"old"}', 'STATUS?': [SRC(), later({ zSent: 5, zFailed: 35 })] }), quick), published);
  assert.match(text(v), /802\.15\.4: 2\.5 packets a second .* 35 failed \(last error 3\): try "One at a time"/); assert.match(text(v), /not the build currently on the site/);
  v = judge(await runDiagnostics(board({ SYNC: echo, INFO: 'XWSRC 1 esp32c5 1', CAPS: 'CAPS', 'VERSION?': 'VERSION {"revision":"unknown"}', 'STATUS?': [SRC(), later({ bleSent: 0, zSent: 0 })] }), quick), published);
  assert.match(text(v), /BLE: on, but nothing was sent in 2\.0 s/); assert.match(text(v), /does not know its own revision/);
  v = judge(await runDiagnostics(board({ SYNC: echo, INFO: 'XWSRC 1 esp32c3 1', CAPS: 'CAPS', 'VERSION?': 'VERSION {}', 'STATUS?': SRC({ running: false, autostart: false, z154: { supported: false, on: true, sent: 0, failed: 0 } }) }), quick), published);
  assert.match(text(v), /Not transmitting: it is waiting for START \(starts on command\)/); assert.match(text(v), /no 802\.15\.4 radio/);
}

// ---- receiver: the replies the boards gave on 22 December ----
{
  const c5 = { SYNC: echo, INFO: 'C5SDR 6 burst 16380', CAPS: 'CAPS XW_META VERSION GPIO GAIN HWAGC IQ8', 'VERSION?': `VERSION {"revision":"${'b'.repeat(40)}-dirty","build_date":"2026-12-16","build_timestamp":"2026-12-16T00:59:17Z","profile":"esp32c5"}`,
    'LIMITS?': 'LIMITS {"gain":[0,80,1],"bandwidth":[11,48,1,0],"rates":[80000000,40000000,20000000,10000000,8000000,4000000],"bits":[8,10]}', 'GAIN?': 'GAIN HARDWARE -1 0 80 0', 'XW_META?': 'XW_META 0 1', 'XW_TIME?': 'XW_TIME 13999433' };
  let b = board(c5), v = judge(await runDiagnostics(b, quick), published);
  assert.equal(v.image, 'sdr-xw'); assert.match(text(v), /ya-esp32-sdr build on an ESP32-C5/); assert.match(text(v), /currently published/); assert.match(text(v), /rates 80, 40, 20, 10, 8, 4 MS\/s/);
  assert.match(text(v), /version 1, which reports the gain 128 too high/); assert.ok(!levels(v).includes('fail'));
  assert.ok(!b.asked.some(c => /^(CAP\d|CAP |RX|FREQ|GAIN [A-Z])/.test(c)), 'nothing that changes the receiver is sent');
  v = judge(await runDiagnostics(board({ ...c5, 'XW_META?': 'XW_META 0 2' }), quick), published); assert.match(text(v), /Capture details: version 2/); assert.ok(!levels(v).includes('warn'));
  assert.match(text(v), /from before board health/);
  // the build with XW_HEALTH and XW_LABEL
  const c5h = { ...c5, CAPS: 'CAPS XW_META XW_HEALTH XW_LABEL VERSION GPIO GAIN HWAGC IQ8', 'XW_META?': 'XW_META 0 2', 'XW_LABEL?': 'XW_LABEL c5-a',
    'XW_HEALTH?': 'XW_HEALTH {"v":1,"reset":"usb","reset_code":11,"uptime_ms":8000,"temp_c":44.5,"heap_free":260000,"heap_min":250000,"captures_sent":0,"send_failures":0,"label":"c5-a"}' };
  v = judge(await runDiagnostics(board(c5h), quick), published);
  assert.match(text(v), /labelled c5-a/); assert.match(text(v), /Last restart: by USB/); assert.match(text(v), /44\.5 °C/); assert.ok(!levels(v).includes('warn') && !levels(v).includes('fail'), text(v));
  v = judge(await runDiagnostics(board({ ...c5h, 'XW_HEALTH?': c5h['XW_HEALTH?'].replace('"usb","reset_code":11', '"brownout","reset_code":9') }), quick), published);
  assert.match(text(v), /supply voltage dipped/); assert.ok(levels(v).includes('warn'));
  v = judge(await runDiagnostics(board({ ...c5h, 'XW_HEALTH?': 'ERR command' }), quick), published); assert.match(text(v), /XW_HEALTH\? was not answered properly/); assert.ok(levels(v).includes('fail'));
  b = board({ ...c5, CAPS: 'CAPS VERSION GPIO GAIN', INFO: 'C3SDR 6 burst 16380' }); v = judge(await runDiagnostics(b, quick), published);
  assert.equal(v.image, 'sdr-stock'); assert.ok(!b.asked.some(c => c.startsWith('XW_')), 'a stock board is not asked XW_ commands'); assert.match(text(v), /Stock build: no capture details/);
}

// ---- sniffer: idle (asked to listen for three seconds, then stopped), and already listening (left alone) ----
{
  const st = o => 'STATUS ' + JSON.stringify({ mode: 'off', channel: 0, snap: 64, filter: 'all', seen: 0, reported: 0, dropped: 0, filtered: 0, err: 0, z154: true, wifi5: true, ...o });
  let frames = 0, b = board({ SYNC: echo, INFO: 'XWSNF 1 esp32c5', CAPS: 'CAPS WIFI24 BLE Z154', 'VERSION?': 'VERSION {"image":"sniffer","revision":"r"}', 'STATUS?': [st(), st({ mode: 'ble', seen: 41, reported: 41 })], BLE: () => { frames = 41; return 'OK BLE'; }, OFF: 'OK OFF' });
  let v = judge(await runDiagnostics(b, { ...quick, frames: () => frames }), published);
  assert.deepEqual(b.asked.slice(-4), ['STATUS?', 'BLE', 'STATUS?', 'OFF'], 'it is put back to idle'); assert.match(text(v), /heard 41 advertisements and 41 lines reached this page.*idle again/);
  frames = 0; b = board({ SYNC: echo, INFO: 'XWSNF 1 esp32c3', CAPS: 'CAPS', 'VERSION?': 'VERSION {}', 'STATUS?': [st(), st({ mode: 'ble', seen: 12 })], BLE: 'OK BLE', OFF: 'OK OFF' });
  assert.match(text(judge(await runDiagnostics(b, { ...quick, frames: () => 0 }), published)), /counted frames but none of their lines arrived/);
  b = board({ SYNC: echo, INFO: 'XWSNF 1 esp32c5', CAPS: 'CAPS', 'VERSION?': 'VERSION {}', 'STATUS?': st({ mode: 'z154', channel: 15, seen: 300, dropped: 2 }) });
  v = judge(await runDiagnostics(b, quick), published);
  assert.ok(!b.asked.includes('BLE') && !b.asked.includes('OFF'), 'a sniffer already listening is left alone'); assert.match(text(v), /already listening \(z154 channel 15\).*300 heard, 2 dropped/);
}

// ---- test tone: never told to transmit; radio state and power-up settings read; the first build told apart ----
{
  const TONE = o => 'STATUS ' + JSON.stringify({ rf: 'ready', rf_ms: 412, output: 'off', channel: 0, mhz: 0, atten_qdb: 0, rate: '', hold_s: 60, left_s: 0, repeat_s: 0, back_in_s: 0, autostart: false,
    saved: { output: 'off', mhz: 0, atten_qdb: 0, rate: '' }, settings: 'defaults', uptime_ms: 5000, starts: 0, auto_stops: 0, ...o });
  const base = { SYNC: echo, INFO: 'XWTONE 2 esp32s3', CAPS: 'CAPS TONE_WIFI', 'VERSION?': 'VERSION {"image":"tone","revision":"r"}' };
  let b = board({ ...base, 'STATUS?': TONE() }), v = judge(await runDiagnostics(b, quick), published);
  assert.ok(!b.asked.some(c => /^(TONE|PKT|AUTOSTART|SAVE|HOLD|REPEAT)/.test(c))); assert.match(text(v), /Radio set up for test signals 412 ms after power-up/); assert.match(text(v), /Nothing on the air/); assert.match(text(v), /Silent at power-up until told/);
  assert.ok(!levels(v).includes('fail') && !levels(v).includes('warn'));
  // the radio set-up that never finishes: the console still answers, and that is said
  b = board({ ...base, 'STATUS?': [TONE({ rf: 'starting', rf_ms: -1, uptime_ms: 4000 }), TONE({ rf: 'starting', rf_ms: -1, uptime_ms: 7000 })] }); v = judge(await runDiagnostics(b, quick), published);
  assert.equal(b.asked.filter(c => c === 'STATUS?').length, 2, 'it looks a second time before saying so'); assert.match(text(v), /radio set-up has not finished 7 s after power-up/); assert.ok(levels(v).includes('fail'));
  // set to run by itself, and on the air right now
  v = judge(await runDiagnostics(board({ ...base, 'STATUS?': TONE({ output: 'tone-ble', mhz: 2450, atten_qdb: 80, left_s: 12, hold_s: 20, repeat_s: 10, autostart: true, saved: { output: 'tone-ble', mhz: 2450, atten_qdb: 80, rate: '' } }) }), quick), published);
  assert.match(text(v), /transmitting now: tone-ble on 2450 MHz, 12 s left before it stops itself, then back after 10 s/); assert.match(text(v), /Set to run by itself: at power-up it starts tone-ble on 2450 MHz, on for 20 s, off for 10 s, and again/);
  // the build of 22 December
  v = judge(await runDiagnostics(board({ ...base, INFO: 'XWTONE 1 esp32c3', 'STATUS?': 'STATUS {"output":"off","channel":0,"mhz":0,"atten_qdb":0,"rate":"","hold_s":60,"left_s":0,"starts":0,"auto_stops":0}' }), quick), published);
  assert.match(text(v), /first build of the test tone \(protocol 1\)/);
}

// ---- a board that is still restarting when the port opens: found on a later try, not called silent ----
{
  let n = 0; const b = board({ SYNC: c => (++n < 4 ? null : c), INFO: 'XWSNF 1 esp32c6', CAPS: 'CAPS BLE', 'VERSION?': 'VERSION {}', 'STATUS?': 'STATUS {"mode":"wifi","channel":6,"seen":3,"dropped":0,"err":0}' });
  const run = await runDiagnostics(b, quick), v = judge(run, published);
  assert.equal(b.asked.filter(c => c.startsWith('SYNC ')).length, 4); assert.equal(v.image, 'sniffer'); assert.ok(!text(v).includes('did not echo SYNC'));
  assert.equal(run.steps.filter(s => s.cmd.startsWith('SYNC ') && s.reply == null).length, 3);
  // the report of 27 December: nothing at all, now asked for longer and with the test tone's old behaviour named
  const dead = board({}), silent = await runDiagnostics(dead, quick);
  assert.equal(dead.asked.filter(c => c.startsWith('SYNC ')).length, 5); assert.equal(silent.identity.kind, 'silent');
  assert.match(text(judge(silent, published)), /If you have just flashed the test tone: its build before 27 December 2026/);
  assert.equal(levels(judge(silent, published)).filter(l => l === 'fail').length, 1, 'one finding, not one per unanswered question');
}

// ---- crash text on the port ----
{
  const stray = ['ESP-ROM:esp32c3-api1-20210207', "Guru Meditation Error: Core  0 panic'ed (Load access fault). Exception was unhandled.", 'Rebooting...', 'ESP-ROM:esp32c3-api1-20210207', 'rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)'];
  const v = judge(await runDiagnostics(board({}), { ...quick, stray }), published);
  assert.match(text(v), /The firmware is crashing and restarting over and over: "Guru Meditation Error: Core  0 panic'ed \(Load access fault\)/);
}

// ---- nothing sensible on the port ----
{
  let v = judge(await runDiagnostics(board({}), { ...quick, stray: ['ESP-ROM:esp32c3-api1-20210207', 'waiting for download'] }), published);
  assert.equal(v.image, null); assert.match(text(v), /did not answer at all/); assert.match(text(v), /ROM bootloader/);
  v = judge(await runDiagnostics(board({}), quick), published); assert.match(text(v), /another cable/);
  v = judge(await runDiagnostics(board({}), { ...quick, stray: ['ESP-ROM:esp32c3-api1-20210207', 'rst:0x15 (USB_UART_CHIP_RESET),boot:0xd (SPI_FAST_FLASH_BOOT)'] }), published); assert.match(text(v), /not one of this project's images, or it is crashing/);
  v = judge(await runDiagnostics(board({ SYNC: echo, INFO: '>>> ' }), quick), published); assert.match(text(v), /INFO said ">>> "/);
  v = judge(await runDiagnostics(board({ SYNC: 'garbage', INFO: 'XWTONE 1 esp32c3', CAPS: 'CAPS', 'VERSION?': 'VERSION {', 'STATUS?': 'STATUS {' }), quick), published);
  assert.match(text(v), /SYNC came back changed/); assert.match(text(v), /VERSION\? answered, but not with readable JSON/);
}
// ---- a board behind a USB-to-serial chip (Heltec WiFi LoRa 32 V3 and V2): the rate has to be found ----
{
  // a port that is a CP2102, with a board whose UART runs at `at`: it answers only while the port is open at that rate
  const bridged = (table, at, { vendor = 0x10c4, refuse = [] } = {}) => { const b = board(table), inner = b.ask.bind(b); return Object.assign(b, { usb: { usbVendorId: vendor, usbProductId: 0xea60 }, baud: 115200, open: true, opened: [],
    async openAt(baud) { if (refuse.includes(baud)) throw new Error('Failed to set the baud rate.'); this.baud = baud; this.opened.push(baud); }, ask(cmd) { return this.baud === at ? inner(cmd) : Promise.reject(new Error(`no answer to ${cmd}`)); } }); };
  const fast = { ...quick, syncMs: 5 };
  const s3 = { SYNC: echo, INFO: 'S3SDR 6 burst 16380', CAPS: 'CAPS VERSION GPIO GAIN XW_META XW_HEALTH XW_LABEL XW_GATE XW_WHEN', 'VERSION?': `VERSION {"revision":"${'c'.repeat(40)}","build_timestamp":"2026-12-30T20:00:00Z","profile":"esp32s3bridge"}`,
    'LIMITS?': 'LIMITS {"gain":[0,82,1],"rates":[80000000,40000000,16000000],"bits":[8,10]}', 'GAIN?': 'GAIN HARDWARE -1 0 82 0', 'XW_META?': 'XW_META 0 2', 'XW_TIME?': 'XW_TIME 1234', 'XW_LABEL?': 'XW_LABEL -',
    'XW_HEALTH?': 'XW_HEALTH {"v":1,"reset":"power-on","reset_code":1,"uptime_ms":9000,"temp_c":38.5,"heap_free":200000,"heap_min":190000,"captures_sent":0,"send_failures":0,"label":""}' };
  // two builds for the S3 on the site: the board says which it is, and is compared with that one
  const pub = publishedFrom(index, { 'sdr-xw': { version: 'x', variants: { esp32s3: { target: 'esp32s3', git_revision: 'c'.repeat(40), build_timestamp: '2026-12-30T19:00:00Z' }, esp32s3bridge: { target: 'esp32s3', git_revision: 'c'.repeat(40), build_timestamp: '2026-12-30T20:00:00Z' } } } });
  assert.deepEqual(DIAG_BAUDS, [115200, 2000000, 921600, 1000000]);
  let b = bridged(s3, 921600), run = await runDiagnostics(b, fast), v = judge(run, pub);
  assert.deepEqual(b.opened, [2000000, 921600], 'already open at 115200; then each rate until one answers'); assert.equal(run.format, 3);
  assert.deepEqual(run.link, { kind: 'bridge', usbVendor: 0x10c4, usbProduct: 0xea60, baud: 921600, tried: [{ baud: 115200, opened: true, answered: false }, { baud: 2000000, opened: true, answered: false }, { baud: 921600, opened: true, answered: true }] });
  assert.match(text(v), /SDR receiver, ya-esp32-sdr build on an ESP32-S3/); assert.match(text(v), /Reached through a USB-to-serial chip \(USB vendor 10c4\) at 921600 baud: a full capture takes about 0\.36 s to arrive, so expect 2 to 3 captures a second/);
  assert.match(text(v), /This is the build currently published on the site/, 'compared with the bridge build, not the plain one'); assert.ok(!levels(v).includes('fail') && !levels(v).includes('warn'), text(v));
  assert.equal(pub('sdr-xw', 'esp32s3').build_timestamp, '2026-12-30T19:00:00Z'); assert.equal(pub('sdr-xw', 'esp32s3', 'esp32s3bridge').build_timestamp, '2026-12-30T20:00:00Z'); assert.equal(pub('sdr-xw', 'esp32s3', 'esp32c3').build_timestamp, '2026-12-30T19:00:00Z', 'a profile for another chip is not believed');
  // a fast serial chip with stock ESP-SDR at 2 Mbaud; and a serial chip whose driver refuses that rate
  v = judge(await runDiagnostics(bridged({ ...s3, 'VERSION?': s3['VERSION?'].replace('esp32s3bridge', 'esp32s3') }, 2000000), fast), pub); assert.match(text(v), /at 2000000 baud\./); assert.match(text(v), /this serial chip is a fast one/);
  b = bridged(s3, 921600, { refuse: [2000000] }); run = await runDiagnostics(b, fast); assert.equal(run.link.baud, 921600); assert.deepEqual(run.link.tried[1], { baud: 2000000, opened: false, error: 'Failed to set the baud rate.' });
  // a Heltec V2: an original ESP32, whose receiver does not list this project's additions
  const v2 = { SYNC: echo, INFO: 'ESP32SDR 6 burst 16380', CAPS: 'CAPS VERSION GPIO SPEC UARTBAUD RXLIMITS GAIN HWAGC IQ8', 'VERSION?': `VERSION {"revision":"${'c'.repeat(40)}","profile":"esp32bridge"}`, 'LIMITS?': 'LIMITS {"gain":[0,60,1],"rates":[80000000,40000000,16000000],"bits":[8,10]}', 'GAIN?': 'GAIN HARDWARE -1 0 60 0' };
  v = judge(await runDiagnostics(bridged(v2, 921600), fast), pub); assert.match(text(v), /SDR receiver, stock build on an ESP32, protocol 6/); assert.match(text(v), /The original ESP32 \(a Heltec WiFi LoRa 32 V2, for one\).*not offered on this chip/); assert.match(text(v), /rates 80, 40, 16 MS\/s/); assert.ok(!levels(v).includes('fail'));
  // nothing at any rate: said with the rates, and with what can and cannot be reached through such a port
  b = bridged(s3, 57600); run = await runDiagnostics(b, fast); v = judge(run, pub); assert.equal(run.link.baud, null); assert.deepEqual(b.opened, [2000000, 921600, 1000000, 115200], 'left open at the first rate again');
  assert.match(text(v), /did not answer at any rate tried \(115200, 2000000, 921600, 1000000 baud\)/); assert.match(text(v), /only firmware that talks on the chip's UART can be reached.*flash "SDR receiver, ya-esp32-sdr build"/);
  // the bridge build on a board reached by its own USB (a Heltec V4 flashed by hand with the wrong one): works, and said
  const own = Object.assign(board(s3), { usb: { usbVendorId: 0x303a, usbProductId: 0x1001 }, openAt() { throw new Error('not called'); } }); run = await runDiagnostics(own, fast); v = judge(run, pub);
  assert.equal(run.link.kind, 'usb'); assert.deepEqual(run.link.tried, []); assert.match(text(v), /build for boards behind a USB-to-serial chip \(esp32s3bridge\), on a board reached by its own USB/); assert.ok(!/Reached through/.test(text(v)));
  // a port that does not say what it is, as every board above this block: no link claimed, nothing reopened
  run = await runDiagnostics(board(s3), fast); assert.equal(run.link.kind, null); assert.ok(!/USB-to-serial/.test(text(judge(run, pub))));
}
console.log('fwdiag_test: every image recognised and judged, the 22 December STATUS fault explained, silent and foreign boards told apart, boards behind a serial chip found at their rate');
