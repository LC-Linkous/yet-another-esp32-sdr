// pcap export per decoder: correct link type and on-air byte assembly.
//   node tests/export_test.mjs
import assert from 'node:assert/strict';
import { toPcap, toJson } from '../web/js/decode/export.js';

const rd32 = (b, o) => b[o] | (b[o+1]<<8) | (b[o+2]<<16) | (b[o+3]<<24);

// --- 802.15.4: LINKTYPE 195, record = PSDU + FCS (LSB first), no PHY header ---
const z = { t: 1.5, raw: '6188', crc: 0xabcd, channel: 15, decoder: 'ieee802154' };
const { bytes: zp, skipped: zskip } = toPcap([z], 'ieee802154');
assert.equal(rd32(zp, 20), 195, 'link type IEEE802_15_4_WITHFCS');
assert.equal(zskip, 0);
const zlen = rd32(zp, 24 + 8);                       // captured length of record 0
assert.equal(zlen, 4, 'PSDU(2) + FCS(2)');
const zrec = zp.slice(24 + 16, 24 + 16 + zlen);
assert.deepEqual([...zrec], [0x61, 0x88, 0xcd, 0xab], 'MPDU bytes + FCS little-endian');

// --- BLE still LINKTYPE 251, AA prefix + CRC (MSB first) ---
const b = { t: 0, raw: '0201', crc: 0x112233, decoder: 'ble-adv' };
const { bytes: bp } = toPcap([b], 'ble-adv');
assert.equal(rd32(bp, 20), 251, 'link type BLUETOOTH_LE_LL');
const blen = rd32(bp, 24 + 8);
assert.equal(blen, 4 + 2 + 3);
const brec = bp.slice(24 + 16, 24 + 16 + blen);
assert.deepEqual([...brec.slice(0, 4)], [0xd6, 0xbe, 0x89, 0x8e], 'adv access address');
assert.deepEqual([...brec.slice(6)], [0x11, 0x22, 0x33], 'CRC MSB first');

// --- Wi-Fi: LINKTYPE 105, record = MAC frame + FCS (LSB first) ---
const w = { t: 2, raw: '8000abcd', fcs: 0x11223344, channel: 6, decoder: 'wifi-dsss' };
const { bytes: wp } = toPcap([w], 'wifi-dsss');
assert.equal(rd32(wp, 20), 105, 'link type IEEE802_11');
const wlen = rd32(wp, 24 + 8);
assert.equal(wlen, 4 + 4, 'MAC(4) + FCS(4)');
const wrec = wp.slice(24 + 16, 24 + 16 + wlen);
assert.deepEqual([...wrec], [0x80, 0x00, 0xab, 0xcd, 0x44, 0x33, 0x22, 0x11], 'MAC bytes + FCS little-endian');

// truncated packets (no raw) are counted as skipped, not written
assert.equal(toPcap([{ t: 0, truncated: true }], 'ieee802154').skipped, 1);

// unknown decoder → explicit error, never a silent bad file
assert.throws(() => toPcap([z], 'wifi-ofdm'), /no pcap link type/);

// JSON export carries the upper-layer dissection and stays clean (no typed-array blobs)
const json = JSON.parse(toJson([{ channel: 15, type: 'Data', addr: '0x1 → 0x2',
  fields: { proto: 'Zigbee', summary: 'Zigbee: data 0x1→0x2' }, raw: '6188', crc: 0xabcd }]));
assert.equal(json.count, 1);
assert.equal(json.packets[0].fields.proto, 'Zigbee');
assert.ok(!('payload' in json.packets[0]), 'no raw byte array in JSON');

console.log('export ok: Wi-Fi pcap (link 105), 802.15.4 pcap (link 195, FCS LE), BLE pcap (link 251), JSON clean');

// ---- pcapng: every packet in one file, whatever decoder made it ----
{ const { toPcapng, packetComment } = await import('../web/js/decode/export.js');
  const u16 = (b, o) => b[o] | (b[o + 1] << 8), u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0, text = b => new TextDecoder().decode(b);
  /** Read the file back: its blocks, each checked for its two lengths, with options decoded. */
  const read = bytes => { const blocks = []; let o = 0;
    while (o < bytes.length) { const type = u32(bytes, o), len = u32(bytes, o + 4); assert.equal(len % 4, 0, 'block length is a multiple of 4'); assert.equal(u32(bytes, o + len - 4), len, 'the length is repeated at the end of the block'); blocks.push({ type, body: bytes.slice(o + 8, o + len - 4) }); o += len; }
    assert.equal(o, bytes.length); return blocks; };
  const options = b => { const out = {}; let o = 0; while (o + 4 <= b.length) { const code = u16(b, o), len = u16(b, o + 2); if (code === 0) break; out[code] = b.slice(o + 4, o + 4 + len); o += 4 + ((len + 3) & ~3); } return out; };
  const withDecoder = (p, d) => Object.defineProperty(p, '_decoder', { value: d, enumerable: false });
  const list = [
    withDecoder({ t: 1767130000.25, tc: 1767130000.2504, raw: '0201aabbccddeeff', crc: 0x112233, type: 'ADV_IND', addr: 'aa:bb:cc:dd:ee:ff', channel: 37, rssiDbfs: -41.26, board: 'A', heard: [{ board: 'A' }, { board: 'B' }], crcOk: true }, 'ble-adv'),
    withDecoder({ t: 1767130000.10, raw: '6188', crc: 0xabcd, type: 'Data', channel: 15, rssiDbfs: -50, board: 'B', crcOk: true }, 'ieee802154'),
    withDecoder({ t: 1767130000.30, raw: '8000abcd', fcs: 0x11223344, type: 'Beacon', channel: 6, board: 'A', crcOk: true }, 'wifi-dsss'),
    withDecoder({ t: 1767130000.05, raw: 'e7e7e7e7e70c00010203', type: 'nRF24 ESB', addr: 'nrf-e7e7e7e7e7', channel: 76, rssiDbfs: -33.4, board: 'A', crcOk: true }, 'nrf24'),
    withDecoder({ t: 1767130000.40, raw: null, type: 'LTE cell', addr: 'cell-301', freqMHz: 2355.0, board: 'A' }, 'lte'),
    withDecoder({ t: 1767130000.20, raw: null, type: 'ADV_IND', channel: 38, crcOk: false, truncated: true, board: 'B' }, 'ble-adv'),
    withDecoder({ t: 1767130000.35, raw: '5a11c3', type: 'Access code', addr: 'bt-5A11C3', channel: 40, board: 'A', crcOk: true }, 'bt-classic'),
    withDecoder({ t: 1767130000.45, raw: '0304', crc: 0x445566, type: 'AUX_ADV_IND', phy: 'coded S=8', channel: 12, board: 'A', crcOk: true }, 'ble-adv'),
  ];
  const made = toPcapng(list), blocks = read(made.bytes);
  assert.deepEqual([made.dissected, made.asBytes, made.notes], [4, 2, 2]);
  // section header: byte-order magic, version 1.0, and who wrote it
  assert.equal(blocks[0].type, 0x0a0d0d0a); assert.equal(u32(blocks[0].body, 0), 0x1a2b3c4d); assert.deepEqual([u16(blocks[0].body, 4), u16(blocks[0].body, 6)], [1, 0]); assert.equal(text(options(blocks[0].body.slice(16))[4]), 'yet-another-esp32-sdr');
  // one interface per link type in use, in the order first met, named for its decoder, microsecond time
  const idb = blocks.filter(b => b.type === 1), names = idb.map(b => text(options(b.body.slice(8))[2])), links = idb.map(b => u16(b.body, 0));
  assert.deepEqual(names, ['ble-adv', 'ieee802154', 'wifi-dsss', 'nrf24', 'lte', 'ble-adv', 'bt-classic']); assert.deepEqual(links, [251, 195, 105, 147, 147, 147, 147]);
  assert.deepEqual(made.interfaces.map(f => f.packets), [2, 1, 1, 1, 1, 1, 1]); for (const b of idb) assert.deepEqual([...options(b.body.slice(8))[9]], [6]);
  assert.match(text(options(idb[3].body.slice(8))[3]), /private link type \(USER0\)/); assert.match(text(options(idb[0].body.slice(8))[3]), /standard link type/);
  assert.ok(blocks.findIndex(b => b.type === 6) > blocks.map(b => b.type).lastIndexOf(1), 'every interface is described before the first packet');
  // packets: in time order, each on its interface, with its bytes and a comment
  const epb = blocks.filter(b => b.type === 6).map(b => { const len = u32(b.body, 12); return { iface: u32(b.body, 0), us: BigInt(u32(b.body, 4)) * 4294967296n + BigInt(u32(b.body, 8)), len, orig: u32(b.body, 16), data: [...b.body.slice(20, 20 + len)], comment: text(options(b.body.slice(20 + ((len + 3) & ~3)))[1] ?? new Uint8Array()) }; });
  assert.equal(epb.length, 8); for (let i = 1; i < epb.length; i++) assert.ok(epb[i].us >= epb[i - 1].us, 'time order');
  assert.deepEqual(epb.map(e => names[e.iface] + '/' + links[e.iface]), ['nrf24/147', 'ieee802154/195', 'ble-adv/147', 'ble-adv/251', 'wifi-dsss/105', 'bt-classic/147', 'lte/147', 'ble-adv/251']);
  const ble = epb[3]; assert.equal(ble.us, 1767130000250400n, 'the capture-timed moment, to the microsecond'); assert.deepEqual(ble.data.slice(0, 4), [0xd6, 0xbe, 0x89, 0x8e]); assert.deepEqual(ble.data.slice(-3), [0x11, 0x22, 0x33]); assert.equal(ble.len, 4 + 8 + 3); assert.equal(ble.orig, ble.len);
  assert.equal(ble.comment, 'ble-adv · ADV_IND · aa:bb:cc:dd:ee:ff · ch 37 · -41.3 dBFS · board A (+1)');
  assert.deepEqual(epb[1].data, [0x61, 0x88, 0xcd, 0xab]); assert.deepEqual(epb[4].data, [0x80, 0x00, 0xab, 0xcd, 0x44, 0x33, 0x22, 0x11]);
  assert.deepEqual(epb[0].data, [0xe7, 0xe7, 0xe7, 0xe7, 0xe7, 0x0c, 0x00, 0x01, 0x02, 0x03]); assert.equal(epb[0].comment, 'nrf24 · nRF24 ESB · nrf-e7e7e7e7e7 · ch 76 · -33.4 dBFS · board A');
  // nothing to write: an empty record whose comment is the entry
  assert.equal(epb[6].len, 0); assert.equal(epb[6].comment, 'lte · LTE cell · cell-301 · 2355 MHz · board A'); assert.equal(epb[2].len, 0); assert.equal(epb[2].comment, 'ble-adv · ADV_IND · ch 38 · board B · checksum failed · cut off');
  assert.equal(epb[7].comment, 'ble-adv · AUX_ADV_IND · coded S=8 · ch 12 · board A'); assert.deepEqual(epb[5].data, [0x5a, 0x11, 0xc3]);
  // an empty list is still a file a reader opens; packets with a plain decoder field work without the page's hidden one
  const none = read(toPcapng([]).bytes); assert.deepEqual(none.map(b => b.type), [0x0a0d0d0a]);
  const plain = toPcapng([{ t: 5, raw: '6188', crc: 1, decoder: 'ieee802154' }, { t: 6, raw: 'zz' }]); assert.deepEqual(plain.interfaces, [{ name: 'ieee802154', linktype: 195, packets: 1 }, { name: 'unknown', linktype: 147, packets: 1 }]); assert.equal(plain.notes, 1);
  assert.equal(packetComment({ type: 'x' }, 'ant'), 'ant · x');
  if (process.argv[2]) (await import('node:fs')).writeFileSync(process.argv[2], made.bytes);
}
console.log('export ok: pcapng holds every decoder\'s packets in one file, dissected where Wireshark knows the format');
