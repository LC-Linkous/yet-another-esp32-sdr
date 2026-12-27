// The test tone's power-up settings, as the page writes them when flashing.
// The expected bytes are the ones the firmware's own code produced when its
// source was run on a PC (firmware/test/tone_host.c prints them; where a C
// compiler is present tests/firmware_host_test.mjs compares live).
//   node tests/tone_settings_test.mjs
import assert from 'node:assert/strict';
import { encodeToneSettings, toneSettingsPart, describeTone, TONE_RATES } from '../web/js/ui/tonepanel.js';
import { readFileSync } from 'node:fs';

const hex = b => Buffer.from(b).toString('hex');
assert.equal(hex(encodeToneSettings({ autostart: true, output: 'carrier', mhz: 2450, attenDb: 20, holdS: 20, repeatS: 10 })), '5857543101021850000014000a006400e80300006c137415');
assert.equal(hex(encodeToneSettings({ autostart: true, output: 'wifi-packets', channel: 6, rate: '54', attenDb: 10, bytes: 200, gapUs: 500 })), '58575431010306280b003c000000c800f4010000bf181c2a');
assert.equal(hex(encodeToneSettings({ autostart: false, output: 'wifi-packets', channel: 6, rate: '54', attenDb: 10, bytes: 200, gapUs: 500 })), '58575431000306280b003c000000c800f40100002e897484');
assert.equal(hex(encodeToneSettings({})), '585754310000000000003c00000000000000000069e35900', 'nothing chosen: silent at power-up');

// "start by itself" with nothing to start is not a thing the firmware accepts: it is written as silent
assert.equal(encodeToneSettings({ autostart: true, output: 'off' })[4], 0);
// out-of-range values are brought into range, since the firmware refuses a whole block for one bad value
const c = encodeToneSettings({ autostart: true, output: 'carrier', mhz: 5180, attenDb: 99, holdS: 100000, repeatS: -4 });
assert.equal(c[6], 39, '2480 MHz, the top of the grid'); assert.equal(c[7], 160); assert.equal(c[10] | (c[11] << 8), 600); assert.equal(c[12] | (c[13] << 8), 0);
assert.equal(encodeToneSettings({ output: 'carrier', mhz: 2441 })[6], 19, 'an odd frequency goes to the even one below');
// the partition: the block, then erased flash
const part = toneSettingsPart({ autostart: true, output: 'carrier' });
assert.equal(part.length, 4096); assert.equal(hex(part.subarray(0, 4)), '58575431'); assert.ok(part.subarray(24).every(b => b === 0xff));
// the rate names are in the firmware's order
const src = readFileSync(new URL('../firmware/tone/main/main.c', import.meta.url), 'utf8');
const inC = [...src.slice(src.indexOf('} RATES[] = {'), src.indexOf('#define N_RATES')).matchAll(/\{ "([^"]+)", PHY_RATE_/g)].map(m => m[1]);
assert.deepEqual(inC, TONE_RATES);
// status lines for a board running by itself
const st = { rf: 'ready', output: 'off', mhz: 0, atten_qdb: 0, rate: '', left_s: 0, repeat_s: 5, back_in_s: 3, autostart: true, saved: { output: 'tone-ble', mhz: 2450 }, starts: 4, auto_stops: 4 };
assert.equal(describeTone(st), 'Off for now: the output comes back in 3 s (repeat every 5 s after a stop). At power-up it starts a carrier on 2450 MHz by itself.');
assert.match(describeTone({ ...st, output: 'tone-ble', mhz: 2450, atten_qdb: 80, left_s: 41, back_in_s: 0 }), /^Carrier on 2450 MHz, 20 dB below full power; stops by itself in 41 s, then comes back after 5 s\. At power-up/);
assert.match(describeTone({ ...st, rf: 'starting', back_in_s: 0, autostart: false }), /The radio is still being set up\.$/);
console.log('tone_settings_test: the page writes the settings bytes the firmware saves, clamps what it would refuse, and describes a board running alone');
