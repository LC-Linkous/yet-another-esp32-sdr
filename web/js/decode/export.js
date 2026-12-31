'use strict';

/*
 * export.js — turn decoded packets into files.
 *
 * JSON (the default): everything the decoder knew, one object per packet.
 *
 * pcap: classic pcap (microsecond timestamps), one file per link type, so
 * Wireshark's own dissectors take over. Each decoder maps a packet to its
 * on-air link-layer bytes:
 *   ble-adv     LINKTYPE_BLUETOOTH_LE_LL (251): access address (4 bytes, air
 *               order) + PDU + CRC (3 bytes, MSB first).
 *   ieee802154  LINKTYPE_IEEE802_15_4_WITHFCS (195): the MPDU as transmitted,
 *               i.e. the MAC payload (PSDU) with its 2-byte FCS (LSB first)
 *               re-appended — no PHY header.
 *   wifi-dsss   LINKTYPE_IEEE802_11 (105): the 802.11 MAC frame with its
 *               4-byte FCS (LSB first) re-appended — no PLCP/PHY header.
 * Packets without raw bytes (truncated ones) stay JSON-only.
 *
 * pcapng (what the page writes): one file for everything in the list, whatever
 * decoders made it, in time order. A pcapng file can hold several link types,
 * each as its own interface, and a comment on every packet:
 *   - BLE, 802.15.4 and 802.11 packets go in as above, so Wireshark dissects them.
 *     Wi-Fi OFDM frames that were read whole go in as 802.11 too.
 *   - Everything else (nRF24, ANT+, a Bluetooth Classic access code, an LTE cell
 *     sighting, a packet cut off before its end) goes on an interface of link
 *     type USER0 (147), which Wireshark shows as bytes. A packet with no bytes
 *     is an empty record: its comment is the entry.
 *   - Every packet's comment says what the page decoded: decoder, type, address,
 *     channel, level, board, and a failed checksum.
 * So the file is a complete log, and the part Wireshark knows is dissected.
 */

export function toJson(packets) {
  return JSON.stringify({
    generator: 'yet-another-esp32-sdr',
    exported: new Date().toISOString(),
    count: packets.length,
    packets,
  }, null, 1);
}

const hexToBytes = hex => Uint8Array.from(hex.match(/../g), h => parseInt(h, 16));

// Per-decoder: pcap link type + how to assemble one record's link-layer bytes.
const LINK = {
  'ble-adv': {
    linktype: 251,                                         // LINKTYPE_BLUETOOTH_LE_LL
    frame(p) {
      const pdu = hexToBytes(p.raw);
      const bytes = new Uint8Array(4 + pdu.length + 3);
      bytes.set([0xd6, 0xbe, 0x89, 0x8e], 0);              // adv access address, air order
      bytes.set(pdu, 4);
      const c = p.crc ?? 0;
      bytes.set([(c >> 16) & 255, (c >> 8) & 255, c & 255], 4 + pdu.length);  // CRC, MSB first
      return bytes;
    },
  },
  'ieee802154': {
    linktype: 195,                                         // LINKTYPE_IEEE802_15_4_WITHFCS
    frame(p) {
      const psdu = hexToBytes(p.raw);                      // MAC payload, FCS stripped by the decoder
      const bytes = new Uint8Array(psdu.length + 2);
      bytes.set(psdu, 0);
      const c = p.crc ?? 0;
      bytes.set([c & 255, (c >> 8) & 255], psdu.length);   // FCS, LSB first (on-air order)
      return bytes;
    },
  },
  'wifi-dsss': {
    linktype: 105,                                         // LINKTYPE_IEEE802_11
    frame(p) {
      const mpdu = hexToBytes(p.raw);                      // MAC frame, FCS stripped by the decoder
      const bytes = new Uint8Array(mpdu.length + 4);
      bytes.set(mpdu, 0);
      const c = (p.fcs ?? p.crc ?? 0) >>> 0;
      bytes.set([c & 255, (c >> 8) & 255, (c >> 16) & 255, (c >>> 24) & 255], mpdu.length);  // FCS, LSB first
      return bytes;
    },
  },
};

export function toPcap(packets, decoder = 'ble-adv') {
  const spec = LINK[decoder];
  if (!spec) throw new Error(`no pcap link type for ${decoder}`);
  const linktype = spec.linktype;
  const withRaw = packets.filter(p => p.raw);
  const records = withRaw.map(p => ({ t: p.t ?? 0, bytes: spec.frame(p) }));
  const size = 24 + records.reduce((a, r) => a + 16 + r.bytes.length, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0xa1b2c3d4, true);                      // magic, µs resolution
  dv.setUint16(4, 2, true); dv.setUint16(6, 4, true);     // version 2.4
  dv.setUint32(16, 65535, true);                          // snaplen
  dv.setUint32(20, linktype, true);
  let off = 24;
  for (const r of records) {
    dv.setUint32(off, Math.floor(r.t), true);
    dv.setUint32(off + 4, Math.round((r.t % 1) * 1e6), true);
    dv.setUint32(off + 8, r.bytes.length, true);
    dv.setUint32(off + 12, r.bytes.length, true);
    out.set(r.bytes, off + 16);
    off += 16 + r.bytes.length;
  }
  return { bytes: out, skipped: packets.length - withRaw.length };
}

// ---- pcapng ----
const LINKTYPE_USER0 = 147;
const utf8 = new TextEncoder();
const pad4 = n => (n + 3) & ~3;
/** One option: code, length, value padded to 32 bits. */
function option(code, value) {
  const v = typeof value === 'string' ? utf8.encode(value) : value, out = new Uint8Array(4 + pad4(v.length)), dv = new DataView(out.buffer);
  dv.setUint16(0, code, true); dv.setUint16(2, v.length, true); out.set(v, 4); return out;
}
const END = new Uint8Array(4);                             // opt_endofopt
/** One block: type, total length, body, total length again. */
function block(type, ...parts) {
  const body = parts.reduce((n, p) => n + p.length, 0), out = new Uint8Array(12 + body), dv = new DataView(out.buffer);
  dv.setUint32(0, type, true); dv.setUint32(4, out.length, true); let o = 8; for (const p of parts) { out.set(p, o); o += p.length; } dv.setUint32(o, out.length, true); return out;
}
const u32s = (...v) => { const out = new Uint8Array(4 * v.length), dv = new DataView(out.buffer); v.forEach((x, i) => dv.setUint32(4 * i, x >>> 0, true)); return out; };

/** What the page decoded, in one line, for the packet's comment. */
export function packetComment(p, decoder) {
  const lvl = Number.isFinite(p.rssiDbfs) ? `${p.rssiDbfs.toFixed(1)} dBFS` : null;
  return [decoder, p.type || null, p.phy && p.phy !== '1M' ? p.phy : null, p.addr || null, p.channel != null ? `ch ${p.channel}` : p.freqMHz != null ? `${p.freqMHz} MHz` : null, lvl,
    p.board != null ? `board ${p.board}${p.heard?.length > 1 ? ` (+${p.heard.length - 1})` : ''}` : null, p.crcOk === false ? 'checksum failed' : null, p.truncated ? 'cut off' : null].filter(Boolean).join(' · ');
}
/** Which interface a packet goes on, and its bytes. */
function place(p, decoder) {
  const spec = LINK[decoder] || (decoder === 'wifi-ofdm' ? LINK['wifi-dsss'] : null);
  if (spec && p.raw) { try { return { key: decoder === 'wifi-ofdm' ? 'wifi-ofdm' : decoder, linktype: spec.linktype, bytes: spec.frame(p), how: 'dissected' }; } catch { /* odd bytes: as raw below */ } }
  let bytes = new Uint8Array(0); if (p.raw && /^([0-9a-f]{2})+$/i.test(p.raw)) bytes = hexToBytes(p.raw);
  return { key: `${decoder}:raw`, linktype: LINKTYPE_USER0, bytes, how: bytes.length ? 'bytes' : 'note' };
}
const IF_NOTE = { dissected: 'in its standard link type', raw: 'as bytes on a private link type (USER0): the comment on each packet says what the page decoded' };

/**
 * Every packet in one pcapng file. `decoderOf(p)` says which decoder made a packet (the page keeps that beside each).
 * Returns { bytes, dissected, asBytes, notes, interfaces: [{ name, linktype, packets }] }:
 *   dissected  packets Wireshark has a dissector for
 *   asBytes    packets written as plain bytes
 *   notes      packets with no bytes: a comment only
 */
export function toPcapng(packets, { decoderOf = p => p._decoder || p.decoder || 'unknown', app = 'yet-another-esp32-sdr' } = {}) {
  const ifaces = [], index = new Map(), records = []; const tally = { dissected: 0, bytes: 0, note: 0 };
  for (const p of packets) {
    const decoder = decoderOf(p), at = place(p, decoder);
    let id = index.get(at.key);
    if (id === undefined) { id = ifaces.length; index.set(at.key, id); ifaces.push({ name: at.key.replace(':raw', ''), linktype: at.linktype, packets: 0, raw: at.linktype === LINKTYPE_USER0 }); }
    ifaces[id].packets++; tally[at.how]++;
    const t = Number.isFinite(p.tc) ? p.tc : Number.isFinite(p.t) ? p.t : 0;
    records.push({ id, us: BigInt(Math.round(t * 1e6)), bytes: at.bytes, comment: packetComment(p, decoder) });
  }
  records.sort((a, b) => (a.us < b.us ? -1 : a.us > b.us ? 1 : 0));
  const parts = [];
  // section header: byte-order magic, version 1.0, section length unknown (-1)
  parts.push(block(0x0a0d0d0a, u32s(0x1a2b3c4d), Uint8Array.of(1, 0, 0, 0), u32s(0xffffffff, 0xffffffff), option(4, app), END));
  // one interface description per link type in use: link type, snap length 0 (no limit), its name, what is on it, microseconds
  for (const f of ifaces) parts.push(block(1, Uint8Array.of(f.linktype & 255, f.linktype >> 8, 0, 0), u32s(0), option(2, f.name), option(3, `${f.name} packets ${f.raw ? IF_NOTE.raw : IF_NOTE.dissected}`), option(9, Uint8Array.of(6)), END));
  // enhanced packet blocks
  for (const r of records) {
    const data = new Uint8Array(pad4(r.bytes.length)); data.set(r.bytes);
    parts.push(block(6, u32s(r.id, Number(r.us >> 32n), Number(r.us & 0xffffffffn), r.bytes.length, r.bytes.length), data, ...(r.comment ? [option(1, r.comment), END] : [])));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return { bytes: out, dissected: tally.dissected, asBytes: tally.bytes, notes: tally.note, interfaces: ifaces.map(({ name, linktype, packets: n }) => ({ name, linktype, packets: n })) };
}

