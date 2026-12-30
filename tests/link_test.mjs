// SPDX-License-Identifier: GPL-3.0-only
// Connecting through a USB-to-serial chip: the page tries the rates a board may be using, says which worked, and
// tries that one first the next time. A board on its own USB is opened once, as before.
//   node tests/link_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EspSdr, LINK_BAUDS, linkRates, ESPRESSIF_USB_VENDOR } from '../web/js/device/espsdr.js';
import { boardFacts } from '../web/js/ui/board.js';
import { describe } from '../web/js/ui/stored.js';

const fx = JSON.parse(readFileSync(new URL('../fixtures/protocol_baseline.json', import.meta.url), 'utf8'));
const index = JSON.parse(readFileSync(new URL('../firmware/index.json', import.meta.url), 'utf8'));
assert.deepEqual(LINK_BAUDS, [2000000, 921600, 1000000]); assert.ok(LINK_BAUDS.includes(index.links.bridge_baud), 'the rate this project\'s bridge builds start at is one the page tries');
assert.deepEqual(linkRates(null), LINK_BAUDS); assert.deepEqual(linkRates(921600), [921600, 2000000, 1000000]); assert.deepEqual(linkRates(57600), LINK_BAUDS, 'a remembered rate that is not one of these is ignored');

// ---- a browser with one port, and behind it a board whose UART runs at boardBaud ----
const store = new Map(); globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
globalThis.isSecureContext = true;
const enc = new TextEncoder(), dec = new TextDecoder();
function fakePort({ vendor, product = 0xea60, boardBaud, refuse = [], info = null }) {
  const port = { opens: [], closes: 0, baud: null, waiting: null, pending: [] };
  const give = bytes => setTimeout(() => { if (port.waiting) { const w = port.waiting; port.waiting = null; w({ value: bytes, done: false }); } else port.pending.push(bytes); }, 1);
  port.getInfo = () => (vendor == null ? {} : { usbVendorId: vendor, usbProductId: product });
  port.open = async ({ baudRate }) => { if (port.baud != null) throw new Error('The port is already open.'); if (refuse.includes(baudRate)) throw new Error('Failed to set the baud rate.'); port.opens.push(baudRate); port.baud = baudRate; port.pending = []; };
  port.close = async () => { port.baud = null; port.closes++; };
  port.readable = { getReader: () => ({ read: () => new Promise(res => { if (port.pending.length) res({ value: port.pending.shift(), done: false }); else port.waiting = res; }), cancel: async () => { if (port.waiting) { const w = port.waiting; port.waiting = null; w({ value: undefined, done: true }); } }, releaseLock() {} }) };
  port.writable = { getWriter: () => ({ releaseLock() {}, write: async bytes => {
    if (boardBaud != null && port.baud !== boardBaud) { give(Uint8Array.from([0xff, 0x00, 0xf8, 0x80])); return; }      // at the wrong rate the board hears noise, and what it sends back reads as noise
    for (const cmd of dec.decode(bytes).split('\n').map(c => c.trim()).filter(Boolean)) {
      if (cmd.startsWith('SYNC ')) { give(enc.encode(cmd + '\n')); continue; }
      const step = fx.steps.find(s => s.send === cmd);
      give(enc.encode((cmd === 'INFO' && info ? info : cmd === 'TRANSPORT?' ? `TRANSPORT UART ${boardBaud}` : step ? step.example : cmd === 'RELEASE' ? 'OK' : 'ERR command') + '\n'));
    }
  } }) };
  return port;
}
const use = port => Object.defineProperty(globalThis, 'navigator', { value: { serial: { requestPort: async () => port } }, configurable: true });
const radio = () => { const r = new EspSdr(); r.linkSyncMs = 40; r.lines = []; r.onLog = t => r.lines.push(t); return r; };

// a Heltec V3 as this project builds for it: a CP2102 (Silicon Labs, 10C4:EA60) and the UART at 921600
let port = fakePort({ vendor: 0x10c4, boardBaud: 921600 }); use(port); let r = radio(), got = await r.connect();
assert.deepEqual(port.opens, [2000000, 921600], 'ESP-SDR\'s own rate first, then the bridge builds\''); assert.equal(port.closes, 1);
assert.deepEqual(r.link, { kind: 'bridge', baud: 921600, usbVendor: 0x10c4, usbProduct: 0xea60 }); assert.deepEqual(got.link, r.link); assert.equal(r.family, 'S3');
assert.ok(r.lines.some(l => /no answer at 2000000 baud, trying 921600/.test(l))); assert.ok(r.lines.some(l => /through a USB-to-serial chip at 921600 baud: a full capture takes about 0\.36 s to arrive/.test(l)));
assert.deepEqual(JSON.parse(store.get('ya-esp32-sdr.linkbaud')), { '4292:60000': 921600 }); await r.disconnect(); assert.equal(port.closes, 2);
// the same kind of chip again: the rate that worked is tried first, and the port is opened once
port = fakePort({ vendor: 0x10c4, boardBaud: 921600 }); use(port); r = radio(); await r.connect(); assert.deepEqual(port.opens, [921600]); await r.disconnect();
// …and when this time the board behind it runs stock ESP-SDR at 2 Mbaud (a faster serial chip of the same kind), the others are still tried
port = fakePort({ vendor: 0x10c4, boardBaud: 2000000 }); use(port); r = radio(); await r.connect(); assert.deepEqual(port.opens, [921600, 2000000]); assert.equal(r.link.baud, 2000000); assert.ok(!r.lines.some(l => /a full capture takes/.test(l))); await r.disconnect();
assert.equal(JSON.parse(store.get('ya-esp32-sdr.linkbaud'))['4292:60000'], 2000000);
// a board switched to 1 Mbaud by ESP-SDR's viewer, on another make of serial chip; and an original ESP32 (a Heltec V2) says so
store.clear(); port = fakePort({ vendor: 0x1a86, product: 0x7523, boardBaud: 1000000, info: 'ESP32SDR 6 burst 16380' }); use(port); r = radio(); await r.connect();
assert.deepEqual(port.opens, [2000000, 921600, 1000000]); assert.equal(r.link.baud, 1000000); assert.equal(r.family, 'ESP32'); assert.equal(r.deviceName, 'ESP32'); await r.disconnect();
// a serial chip whose driver refuses 2 Mbaud outright: passed over, not an error
store.clear(); port = fakePort({ vendor: 0x10c4, boardBaud: 921600, refuse: [2000000] }); use(port); r = radio(); await r.connect(); assert.deepEqual(port.opens, [921600]); assert.ok(r.lines.some(l => /2000000 baud: the port would not open at that rate/.test(l))); await r.disconnect();
// nothing answers at any rate: one message naming the rates tried, and the port is left closed
store.clear(); port = fakePort({ vendor: 0x10c4, boardBaud: 115200 }); use(port); r = radio();
await assert.rejects(r.connect(), e => /^The board did not answer at 2000000, 921600, 1000000 baud\. Could not sync with the board\. Tap its RESET button/.test(e.message)); assert.deepEqual(port.opens, [2000000, 921600, 1000000]); assert.equal(store.get('ya-esp32-sdr.linkbaud'), undefined);
await r.disconnect(); assert.equal(port.baud, null);
// a board on its own USB (Espressif's vendor number), or a port that does not say what it is: opened once at the usual rate, nothing remembered
for (const vendor of [ESPRESSIF_USB_VENDOR, null]) { store.clear(); port = fakePort({ vendor, product: 0x1001, boardBaud: null }); use(port); r = radio(); await r.connect(); assert.deepEqual(port.opens, [2000000]); assert.deepEqual(r.link, { kind: 'usb', baud: null, usbVendor: vendor, usbProduct: vendor == null ? null : 0x1001 }); assert.equal(store.size, 0); assert.ok(!r.lines.some(l => /\[link\]/.test(l))); await r.disconnect(); }
// a port that is in use is still reported as that, not passed over
{ const busy = fakePort({ vendor: 0x10c4, boardBaud: 921600 }); busy.baud = 9600; use(busy); await assert.rejects(radio().connect(), /already open/); }

// ---- said on the Board tab, and listed among what the browser keeps ----
const facts = l => Object.fromEntries(boardFacts({ deviceName: 'ESP32-S3', link: l }, { connected: true }));
assert.equal(facts({ kind: 'bridge', baud: 921600 }).Link, 'through a USB-to-serial chip at 921600 baud: about 2.8 full captures a second at most'); assert.equal(facts({ kind: 'bridge', baud: 2000000 }).Link, 'through a USB-to-serial chip at 2000000 baud'); assert.equal(facts({ kind: 'usb', baud: null }).Link, 'the chip\'s own USB'); assert.equal(facts(null).Link, undefined);
assert.match(describe('ya-esp32-sdr.linkbaud').what, /serial rate that worked/); assert.equal(describe('ya-esp32-sdr.linkbaud').personal, false);
console.log('link: ok');
