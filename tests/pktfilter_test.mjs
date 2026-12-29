// SPDX-License-Identifier: GPL-3.0-only
// The packet dock's filter: plain words as before, expressions with fields and operators, and the cell menu's helpers.
import assert from 'node:assert/strict';
import { compile, conditionFor, combine, FIELDS, COLUMN_FIELDS } from '../web/js/ui/pktfilter.js';

const hex = b => b.map(x => x.toString(16).padStart(2, '0')).join('');
// a BLE advertisement from a Signal source board (id 7, sequence 1841), as decode/xwsource.js reads it
const srcRaw = hex([0x42, 0x25, 1, 2, 3, 4, 5, 6, 0x02, 0x01, 0x04, 0x0f, 0xff, 0xff, 0xff, 0x58, 0x57, 1, 1, 7, 0, 0x31, 0x07, 0, 0, 8, 37]);
const P = [
  { t: 100.0, channel: 37, type: 'ADV_IND', addr: 'aa:bb:cc:dd:ee:1f', rssiDbfs: -38, snrDb: 21, len: 27, crcOk: true, fields: { name: 'Heart Rate Strap', company: 'Polar' }, raw: srcRaw },
  { t: 101.5, channel: 38, type: 'SCAN_REQ', addr: 'aa:bb:cc:00:00:02', rssiDbfs: -71, snrDb: 9, len: 12, crcOk: false, fields: {}, raw: '0011' },
  { t: 103.0, channel: 15, type: 'Data', _decoder: 'ieee802154', addr: '0x1a2b', rssiDbfs: -55, snrDb: 14, len: 40, crcOk: true, fields: { summary: 'Zigbee NWK data 0x1a2b → 0x0000' }, raw: 'beef' },
  { t: 104.2, channel: 44, type: 'Beacon', _decoder: 'wifi-dsss', addr: '02:11:22:33:44:55', rssiDbfs: -60, snrDb: null, len: 180, crcOk: true, fields: { name: 'attic' } },
  { t: 105.0, channel: 6, type: 'OFDM 6M', _decoder: 'wifi-ofdm', addr: '—', len: 60, crcOk: true, truncated: true },
];
const cells = p => [String(p.t), String(p.channel), p.type, p.addr, String(p.rssiDbfs ?? '—'), '', p.fields?.name || p.fields?.summary || '', String(p.len), p.crcOk ? '✓' : '✗'];
const pick = text => { const f = compile(text); assert.ok(f.ok, `${text}: ${f.error}`); return P.map((p, i) => f.test(p, cells(p), { t0: 100 }) ? i : -1).filter(i => i >= 0); };
let n = 0; const eq = (text, want, why) => { assert.deepEqual(pick(text), want, why || text); n++; };

// nothing, and plain words (every word must appear in the row, in any column)
assert.equal(compile('').mode, 'none'); assert.equal(compile('   ').mode, 'none'); eq('', [0, 1, 2, 3, 4]);
assert.equal(compile('aa:bb').mode, 'text'); eq('aa:bb', [0, 1]); eq('scan_req 38', [1]); eq('38 scan_req', [1], 'in any order'); eq('BEACON attic', [3]); eq('nothing-like-this', []); eq('0x1a2b', [2]);

// comparisons
assert.equal(compile('proto == ble').mode, 'expr');
eq('proto == ble', [0, 1], 'BLE is known from the type when the table has not noted the decoder'); eq('proto == wifi', [3, 4]); eq('proto == 802.15.4', [2]); eq('protocol != ble', [2, 3, 4]);
eq('type == adv', [0], 'a type is matched from its start'); eq('type == adv_ind', [0]); eq('type == ofdm', [4]); eq('type == "ofdm 6m"', [4]); eq('type == beacon', [3]); eq('type != data', [0, 1, 3, 4]); eq('type == ad', [], 'only at a word boundary');
eq('rssi > -60', [0, 2]); eq('rssi >= -60', [0, 2, 3]); eq('rssi < -60', [1]); eq('rssi <= -71', [1]); eq('len == 40', [2]); eq('len != 40', [0, 1, 3, 4]);
eq('ch in 36..48', [0, 1, 3]); eq('ch in 48..36', [0, 1, 3], 'either way round'); eq('channel in 1..15', [2, 4]); eq('t > 3', [3, 4], 'time counts from the first packet'); eq('t in 1..3.5', [1, 2]);
eq('addr == aa:bb:cc:*', [0, 1]); eq('addr == *:1f', [0]); eq('addr == AA:BB:CC:DD:EE:1F', [0]); eq('address != aa:bb:cc:*', [2, 3, 4], 'a packet with no address differs from any');
eq('info contains "heart rate"', [0]); eq('info ~ zigbee', [2]); eq('name contains ATT', [3]); eq('company == polar', [0]); eq('raw contains 5857', [0]); eq('info contains truncated', [4]);
// a field alone, and flags
eq('crc', [0, 2, 3, 4]); eq('!crc', [1]); eq('crc == bad', [1]); eq('crc == ok', [0, 2, 3, 4]); eq('crc != ok', [1]); eq('has name', [0, 3]); eq('!addr', [4]); eq('has snr', [0, 1, 2]); eq('has name && crc', [0, 3]); eq('name && crc', [0, 3], 'inside an expression a field alone means the same');
assert.equal(compile('name').mode, 'text', 'a word alone is still a search for that word');
eq('source', [0], 'sent by a Signal source board'); eq('!source', [1, 2, 3, 4]); eq('id == 7', [0]); eq('seq == 1841', [0]); eq('seq > 2000', []); eq('source && seq in 1800..1900', [0]);
// joining
eq('proto == ble && rssi > -70', [0]); eq('proto == ble and rssi > -70', [0]); eq('proto == ble || len >= 100', [0, 1, 3]); eq('proto == ble or len >= 100', [0, 1, 3]);
eq('!(proto == ble)', [2, 3, 4]); eq('not proto == ble', [2, 3, 4]); eq('!proto == ble', [2, 3, 4]);
eq('proto == ble || proto == 802.15.4 && len >= 20', [0, 1, 2], '&& binds tighter than ||'); eq('(proto == ble || proto == 802.15.4) && len >= 20', [0, 2]);
eq('ch in 36..48 && !(addr == aa:bb:*) && crc', [3]); eq("name contains 'heart' && rssi>-40", [0], 'no spaces needed around operators');
eq('rssi > -60 && snr > 15', [0], 'a packet with no snr passes no comparison on it');

// mistakes: said, never thrown, and nothing is hidden by a filter that could not be read
for (const [text, says] of [['rssi >', /value is missing/], ['rssi > loud', /is a number/], ['colour == red', /not a field/], ['type == ble &&', /ends too soon/], ['(type == ble', /bracket is not closed/], ['type == "ble', /quote is not closed/],
  ['type > ble', /is text/], ['rssi contains 4', /needs a text field/], ['addr in 1..5', /needs a number field/], ['ch in 5', /36\.\.48/], ['crc == maybe', /yes or no/], ['crc > ok', /yes or no/], ['type == ble rssi > 3', /not expected there/], ['== ble', /field name was expected/], ['has 5', /followed by a field/], ['type == ble ) ', /not expected there/]]) {
  const f = compile(text); assert.equal(f.ok, false, text); assert.equal(f.mode, 'expr'); assert.match(f.error, says, `${text}: ${f.error}`); assert.ok(P.every(p => f.test(p, cells(p)))); n++;
}
// every field is documented and reachable
for (const [k, f] of Object.entries(FIELDS)) { assert.ok(f.help && ['number', 'text', 'flag'].includes(f.kind), k); assert.ok(compile(f.kind === 'number' ? `${k} >= 0` : f.kind === 'flag' ? k : `${k} contains a`).ok, k); n++; }
assert.equal(COLUMN_FIELDS.length, 10); assert.ok(COLUMN_FIELDS.every(k => FIELDS[k]));

// the cell menu: a condition for a cell, and joining it to what is there
const c = { t0: 100 };
assert.equal(conditionFor('addr', P[0], c), 'addr == aa:bb:cc:dd:ee:1f'); assert.equal(conditionFor('type', P[0], c), 'type == adv_ind'); assert.equal(conditionFor('type', P[4], c), 'type == "OFDM 6M"'); assert.equal(conditionFor('ch', P[2], c), 'ch == 15');
assert.equal(conditionFor('rssi', P[1], c), 'rssi == -71'); assert.equal(conditionFor('crc', P[1], c), '!crc'); assert.equal(conditionFor('crc', P[0], c), 'crc'); assert.equal(conditionFor('t', P[1], c), 't == 1.5');
assert.equal(conditionFor('addr', P[4], c), null, 'nothing to filter on'); assert.equal(conditionFor('snr', P[3], c), null); assert.equal(conditionFor('nonsense', P[0], c), null);
for (const [i, field] of [[0, 'addr'], [0, 'type'], [2, 'ch'], [1, 'crc'], [3, 'info'], [0, 'len']]) { const cond = conditionFor(field, P[i], c); assert.ok(pick(cond).includes(i), `${cond} finds its own packet`); n++; }
assert.equal(combine('', 'ch == 37', 'only'), 'ch == 37'); assert.equal(combine('type == ble', 'ch == 37', 'only'), 'ch == 37'); assert.equal(combine('type == ble', 'ch == 37', 'and'), 'type == ble && ch == 37');
assert.equal(combine('type == ble', 'ch == 37', 'or'), 'type == ble || ch == 37'); assert.equal(combine('type == ble', 'ch == 37', 'not'), '!(ch == 37)'); assert.equal(combine('type == ble', 'ch == 37', 'and-not'), 'type == ble && !(ch == 37)');
assert.equal(combine('a == 1 || ch == 2', 'crc', 'and'), '(a == 1 || ch == 2) && crc', 'an "or" is bracketed before && is added'); assert.equal(combine('type == ble', '!crc', 'and-not'), 'type == ble && crc'); assert.equal(combine('', '!crc', 'not'), 'crc');
assert.equal(combine('some words', 'ch == 37', 'and'), 'ch == 37', 'plain words cannot be joined to an expression'); assert.equal(combine('', 'ch == 37', 'and-not'), '!(ch == 37)');
for (const how of ['only', 'and', 'or', 'not', 'and-not']) { assert.ok(compile(combine('type == ble || len > 5', 'addr == aa:bb:cc:dd:ee:1f', how)).ok, how); n++; }
console.log(`pktfilter_test: ${n} checks passed`);
