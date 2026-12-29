// SPDX-License-Identifier: GPL-3.0-only
// What BLE advertisements say: BTHome, Ruuvi, iBeacon, Eddystone and drone Remote ID, against published examples.
//   node tests/bleadv_test.mjs
import assert from 'node:assert/strict';
import { bthome, ruuvi, ibeacon, eddystone, remoteId, dissectAdv } from '../web/js/decode/bleadv.js';
import { parseAdFields } from '../web/js/decode/ble.js';
import { compile } from '../web/js/ui/pktfilter.js';

const h = s => Uint8Array.from(s.replace(/\s+/g, '').match(/../g) || [], x => parseInt(x, 16));
const eq = assert.deepEqual, ok = assert.ok;

// ---- BTHome v2 (examples from the format's own page: C409 = 25.00 °C, BF13 = 50.55 %) ----
let r = bthome(h('40 02C409 03BF13'));
eq(r.kind, 'bthome'); eq(r.values, { temperature: 25, humidity: 50.55 }); eq(r.text, 'BTHome: 25 °C, 50.55 %');
// a Shelly BLU H&T: packet id, battery, humidity as one byte, temperature in tenths (object 0x45), no button event
r = bthome(h('44 00C8 0164 2E38 4500 CD00'.replace('4500 CD00', '45CD00')));
eq(r.values, { packet: 200, battery: 100, humidity: 56, temperature: 20.5 }); eq(r.text, 'BTHome: battery 100 %, 56 %, 20.5 °C');
// below zero, three-byte values, a binary sensor, a button press
eq(bthome(h('40 0238FF')).values.temperature, -2); eq(bthome(h('40 04138A01')).values.pressure, 1008.83); eq(bthome(h('40 0C020C')).values.voltage, 3.074);
eq(bthome(h('40 1A01')).values, { door: true }); eq(bthome(h('40 1A00')).text, 'BTHome: door off'); eq(bthome(h('40 3A01')).text, 'BTHome: button: press'); eq(bthome(h('40 3A00')).text, 'BTHome: no readings');
// the same property twice keeps both
eq(Object.keys(bthome(h('40 02C409 45CD00')).values), ['temperature', 'temperature (°C)']);
// an object the table does not hold ends the reading, and says so; what came before it is kept
r = bthome(h('40 0164 F0AABB')); eq(r.values, { battery: 100, unread: 3 }); ok(r.text.endsWith(', …'));
eq(bthome(h('40 F0AA')).text, 'BTHome: objects this page does not know');
// cut short in the middle of a value
eq(bthome(h('40 0164 02C4')).values, { battery: 100, unread: 2 });
// encrypted: said, not guessed at
eq(bthome(h('41 A1B2C3D4E5F6 00112233 AABBCCDD')), { kind: 'bthome', text: 'BTHome, encrypted', values: { encrypted: true } });
// version 1 used another service; a version byte that is not 2 is not ours
eq(bthome(h('00 02C409')), null); eq(bthome(h('')), null);

// ---- Ruuvi (the vectors in Ruuvi's own documentation) ----
r = ruuvi(h('0512FC5394C37C0004FFFC040CAC364200CDCBB8334C884F'));
eq(r.values, { temperature: 24.3, humidity: 53.49, pressure: 100044, acceleration: [0.004, -0.004, 1.036], battery: 2977, txPower: 4, movements: 66, sequence: 205 });
eq(r.text, 'Ruuvi: 24.3 °C, 53.5 %, 1000.4 hPa, battery 2.98 V');
r = ruuvi(h('058001FFFFFFFF800180018001FFFFFFFFFFFFFFFFFFFFFFFF'.slice(0, 48)));
eq(r.values.humidity, undefined); eq(r.values.pressure, undefined); eq(r.values.battery, undefined); eq(r.values.txPower, undefined, 'the "not available" markers are left out, not shown as numbers');
r = ruuvi(h('03291A1ECE1EFC18F94202CA0B53'));
eq([r.values.temperature, r.values.humidity, r.values.pressure, r.values.battery], [26.3, 20.5, 102766, 2899]); eq(r.values.acceleration, [-1, -1.726, 0.714]);
eq(ruuvi(h('0380 45')), null); eq(ruuvi(h('0512FC')), null); eq(ruuvi(h('06AABB')), null, 'other formats are left alone');

// ---- iBeacon ----
r = ibeacon(h('0215 E2C56DB5DFFB48D2B060D0F5A71096E0 0001 0002 C5'));
eq(r.values, { uuid: 'e2c56db5-dffb-48d2-b060-d0f5a71096e0', major: 1, minor: 2, powerAt1m: -59 }); eq(r.text, 'iBeacon e2c56db5… major 1 minor 2');
eq(ibeacon(h('0215 E2C56DB5')), null); eq(ibeacon(h('1005 0118 AABBCC')), null, 'other Apple messages are not beacons');

// ---- Eddystone ----
eq(eddystone(h('10 EB 03 676F6F2E676C2F616263')).values, { frame: 'URL', powerAt0m: -21, url: 'https://goo.gl/abc' });
eq(eddystone(h('10 EB 00 6578616D706C65 07')).values.url, 'http://www.example.com'); eq(eddystone(h('10 EB 02 61 00 62')).values.url, 'http://a.com/b');
eq(eddystone(h('10 EB 09 61')), null, 'a scheme that does not exist');
r = eddystone(h('00 EE 00112233445566778899 AABBCCDDEEFF 0000')); eq(r.values, { frame: 'UID', powerAt0m: -18, namespace: '00112233445566778899', instance: 'aabbccddeeff' });
r = eddystone(h('20 00 0BB8 1580 00000064 00008CA0')); eq(r.values, { frame: 'TLM', battery: 3000, temperature: 21.5, advertisements: 100, uptime: 3600 }); eq(r.text, 'Eddystone telemetry: 3.00 V, 21.5 °C, up 1 h');
eq(eddystone(h('30 EE 0102030405060708')).values.eid, '0102030405060708'); eq(eddystone(h('40 00')), null); eq(eddystone(h('')), null);

// ---- drone Remote ID (the Basic ID bytes are a published example of the encoding) ----
const basic = Uint8Array.from([13, 1, 2, 16, 49, 53, 57, 54, 70, 51, 53, 57, 55, 52, 54, 49, 54, 55, 50, 54, 48, 55, 52, 57, 0, 0, 0]);
r = remoteId(basic); eq(r.values, { message: 'Basic ID', version: 2, counter: 1, idType: 'serial number', aircraft: 'not declared', id: '1596F359746167260749' });
eq(r.text, 'Drone Remote ID, not declared, serial number 1596F359746167260749');
// a location message built to the layout: airborne, 52.5200 N 13.4050 E, heading 90, 10 m/s, 120 m up
const loc = new Uint8Array(27); loc[0] = 13; loc[1] = 7; loc[2] = 0x12; loc[3] = 0x20; loc[4] = 90; loc[5] = 40; loc[6] = 0;
new DataView(loc.buffer).setInt32(7, 525200000, true); new DataView(loc.buffer).setInt32(11, 134050000, true); new DataView(loc.buffer).setUint16(17, 2400, true); new DataView(loc.buffer).setUint16(19, 2240, true);
r = remoteId(loc); eq([r.values.status, r.values.latitude, r.values.longitude, r.values.direction, r.values.speed, r.values.verticalSpeed, r.values.altitude, r.values.height], ['airborne', 52.52, 13.405, 90, 10, 0, 200, 120]);
eq(r.text, 'Drone Remote ID, Location: airborne, 52.52000, 13.40500, 120 m up, 10 m/s');
loc[3] = 0x23; loc[4] = 10; loc[5] = 100; r = remoteId(loc); eq([r.values.direction, r.values.speed], [190, 138.75], 'the east/west bit adds 180 degrees; the multiplier bit switches the speed scale');
loc.fill(0, 7, 15); eq(remoteId(loc).text.includes('no position'), true);
const self = new Uint8Array(27); self[0] = 13; self[2] = 0x32; self.set(new TextEncoder().encode('Survey flight <b>x</b>\x07'), 4); eq(remoteId(self).values.text, 'Survey flight <b>x</b>', 'printable text only; the page writes it as text, never as markup');
eq(remoteId(basic.subarray(0, 20)), null); eq(remoteId(Uint8Array.from([12, ...basic.subarray(1)])), null, 'another application code'); { const x = basic.slice(); x[2] = 0xf2; eq(remoteId(x), null, 'a message pack does not fit a legacy advertisement'); }

// ---- through the advertising parser, as the page uses them ----
const ad = (...parts) => Uint8Array.from(parts.flatMap(([type, bytes]) => [bytes.length + 1, type, ...bytes]));
let f = parseAdFields(ad([0x01, [6]], [0x16, [0xd2, 0xfc, ...h('40 02C409 03BF13')]], [0x09, [...new TextEncoder().encode('ATC_1234')]]));
eq(f.payload.kind, 'bthome'); eq(f.name, 'ATC_1234'); eq(f.flags, 6);
f = parseAdFields(ad([0xff, [0x99, 0x04, ...h('0512FC5394C37C0004FFFC040CAC364200CDCBB8334C884F')]])); eq([f.company, f.payload.kind, f.payload.values.temperature], ['Ruuvi', 'ruuvi', 24.3]);
f = parseAdFields(ad([0x01, [6]], [0xff, [0x4c, 0x00, ...h('0215 E2C56DB5DFFB48D2B060D0F5A71096E0 0001 0002 C5')]])); eq([f.company, f.payload.kind], ['Apple', 'ibeacon']);
f = parseAdFields(ad([0x03, [0xaa, 0xfe]], [0x16, [0xaa, 0xfe, ...h('10 EB 03 676F6F2E676C2F616263')]])); eq(f.payload.values.url, 'https://goo.gl/abc');
f = parseAdFields(ad([0x16, [0xfa, 0xff, ...basic]])); eq(f.payload.kind, 'remoteid');
// an ordinary advertisement is untouched, and so is one whose payload is none of these
eq(parseAdFields(ad([0x01, [6]], [0x09, [...new TextEncoder().encode('Strap')]], [0xff, [0x6b, 0x00, 1, 2, 3]])), { flags: 6, name: 'Strap', company: '0x006b' });
eq(parseAdFields(ad([0x16, [0x0f, 0x18, 0x64]])), {}, 'battery service data is not one of the five');
eq(parseAdFields(ad([0xff, [0x4c, 0x00, 0x10, 0x05, 1, 2, 3]])), { company: 'Apple' });
// rubbish in, nothing out, no exception
for (let i = 0; i < 2000; i++) { const junk = Uint8Array.from({ length: (i * 7) % 31 }, (_, j) => (i * 131 + j * 17 + (i >> 3)) & 255); assert.doesNotThrow(() => { parseAdFields(junk); dissectAdv({ service: [{ uuid: [0xfcd2, 0xfeaa, 0xfffa][i % 3], data: junk }], maker: { id: i % 2 ? 0x0499 : 0x004c, data: junk } }); }); }

// ---- the filter ----
const pk = [{ fields: parseAdFields(ad([0x16, [0xd2, 0xfc, ...h('40 02C409')]])) }, { fields: { name: 'Strap' } }, { fields: parseAdFields(ad([0xff, [0x99, 0x04, ...h('0512FC5394C37C0004FFFC040CAC364200CDCBB8334C884F')]])) }];
const hits = text => { const f = compile(text); assert.ok(f.ok, `${text}: ${f.error}`); return pk.map((p, i) => (f.test(p, [], { t0: 0 }) ? i : -1)).filter(i => i >= 0); };
eq(hits('payload == bthome'), [0]); eq(hits('has payload'), [0, 2]); eq(hits('payload == ruuvi || payload == bthome'), [0, 2]); eq(hits('info contains "24.3 °C"'), [2]); eq(hits('!has payload'), [1]);
console.log('bleadv: ok');
