// SPDX-License-Identifier: GPL-3.0-only
/**
 * What a BLE advertisement says, for the open formats that say something a
 * person can read: BTHome v2 sensors, Ruuvi tags, iBeacon, Eddystone and
 * drone Remote ID. These are readers of bytes the BLE decoder already has;
 * there is no radio work here.
 *
 *   dissectAdv({ service: [{ uuid, data }], maker: { id, data } | null })
 *     -> { kind, text, values } | null
 *
 * `kind` is one word (bthome, ruuvi, ibeacon, eddystone, remoteid), `text`
 * is what the Info column shows, `values` holds the readings by name.
 * Every reader checks lengths before it reads and returns null on anything
 * it does not recognise: a packet that is not one of these stays as it was.
 *
 * Where each layout comes from:
 *   BTHome v2      bthome.io/format (service data 0xFCD2)
 *   Ruuvi          docs.ruuvi.com, data formats 3 (RAWv1) and 5 (RAWv2), company 0x0499
 *   iBeacon        Apple's Proximity Beacon layout, company 0x004C, type 0x02 length 0x15
 *   Eddystone      github.com/google/eddystone protocol specification (service data 0xFEAA)
 *   Remote ID      ASTM F3411 as packed by opendroneid-core-c (service data 0xFFFA, application code 0x0D)
 */
const u16le = (d, o) => d[o] | (d[o + 1] << 8), u16be = (d, o) => (d[o] << 8) | d[o + 1];
const s16be = (d, o) => (u16be(d, o) << 16) >> 16, s8 = b => (b << 24) >> 24;
const u32be = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
const s32le = (d, o) => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24);
const hex = (d, a = 0, b = d.length) => [...d.subarray(a, b)].map(x => x.toString(16).padStart(2, '0')).join('');
const round = (x, digits) => { const f = 10 ** digits; return Math.round(x * f) / f; };
/** Printable ASCII up to the first zero byte; anything else is dropped, so a name cannot carry markup or control codes. */
const ascii = (d, a, b) => { let s = ''; for (let i = a; i < b && i < d.length && d[i] !== 0; i++) if (d[i] >= 0x20 && d[i] < 0x7f) s += String.fromCharCode(d[i]); return s.trim(); };

// ---- BTHome v2 ----
// id: [name, bytes, signed, factor, unit]. An object the table does not hold ends the reading there, since its
// length is not known. Lengths and factors as in the format's object table; binary sensors are one byte each.
const BT = {
  0x00: ['packet', 1, 0, 1, ''], 0x01: ['battery', 1, 0, 1, '%'], 0x02: ['temperature', 2, 1, 0.01, '°C'], 0x03: ['humidity', 2, 0, 0.01, '%'],
  0x04: ['pressure', 3, 0, 0.01, 'hPa'], 0x05: ['illuminance', 3, 0, 0.01, 'lux'], 0x06: ['mass', 2, 0, 0.01, 'kg'], 0x07: ['mass', 2, 0, 0.01, 'lb'],
  0x08: ['dew point', 2, 1, 0.01, '°C'], 0x09: ['count', 1, 0, 1, ''], 0x0a: ['energy', 3, 0, 0.001, 'kWh'], 0x0b: ['power', 3, 0, 0.01, 'W'],
  0x0c: ['voltage', 2, 0, 0.001, 'V'], 0x0d: ['PM2.5', 2, 0, 1, 'µg/m³'], 0x0e: ['PM10', 2, 0, 1, 'µg/m³'], 0x12: ['CO2', 2, 0, 1, 'ppm'],
  0x13: ['TVOC', 2, 0, 1, 'µg/m³'], 0x14: ['moisture', 2, 0, 0.01, '%'], 0x2e: ['humidity', 1, 0, 1, '%'], 0x2f: ['moisture', 1, 0, 1, '%'],
  0x3a: ['button', 1, 0, 1, ''], 0x3c: ['dimmer', 2, 0, 1, ''], 0x3d: ['count', 2, 0, 1, ''], 0x3e: ['count', 4, 0, 1, ''], 0x3f: ['rotation', 2, 1, 0.1, '°'],
  0x40: ['distance', 2, 0, 1, 'mm'], 0x41: ['distance', 2, 0, 0.1, 'm'], 0x42: ['duration', 3, 0, 0.001, 's'], 0x43: ['current', 2, 0, 0.001, 'A'],
  0x44: ['speed', 2, 0, 0.01, 'm/s'], 0x45: ['temperature', 2, 1, 0.1, '°C'], 0x46: ['UV index', 1, 0, 0.1, ''], 0x47: ['volume', 2, 0, 0.1, 'L'],
  0x48: ['volume', 2, 0, 1, 'mL'], 0x49: ['flow', 2, 0, 0.001, 'm³/h'], 0x4a: ['voltage', 2, 0, 0.1, 'V'], 0x4b: ['gas', 3, 0, 0.001, 'm³'],
  0x4c: ['gas', 4, 0, 0.001, 'm³'], 0x4d: ['energy', 4, 0, 0.001, 'kWh'], 0x4e: ['volume', 4, 0, 0.001, 'L'], 0x4f: ['water', 4, 0, 0.001, 'L'],
  0x50: ['timestamp', 4, 0, 1, 's'], 0x51: ['acceleration', 2, 0, 0.001, 'm/s²'], 0x52: ['gyroscope', 2, 0, 0.001, '°/s'],
};
const BT_BINARY = { 0x0f: 'generic', 0x10: 'power', 0x11: 'opening', 0x15: 'battery low', 0x16: 'charging', 0x17: 'carbon monoxide', 0x18: 'cold', 0x19: 'connectivity', 0x1a: 'door',
  0x1b: 'garage door', 0x1c: 'gas', 0x1d: 'heat', 0x1e: 'light', 0x1f: 'lock', 0x20: 'moisture', 0x21: 'motion', 0x22: 'moving', 0x23: 'occupancy', 0x24: 'plug', 0x25: 'presence',
  0x26: 'problem', 0x27: 'running', 0x28: 'safety', 0x29: 'smoke', 0x2a: 'sound', 0x2b: 'tamper', 0x2c: 'vibration', 0x2d: 'window' };
const BT_BUTTON = { 0: 'none', 1: 'press', 2: 'double press', 3: 'triple press', 4: 'long press', 5: 'long double press', 6: 'long triple press', 0x80: 'hold press', 0xfe: 'hold' };

export function bthome(d) {
  if (d.length < 1 || (d[0] >> 5) !== 2) return null;                       // bits 5 to 7: the version, 2
  if (d[0] & 1) return { kind: 'bthome', text: 'BTHome, encrypted', values: { encrypted: true } };
  const values = {}, parts = []; let o = 1, more = false;
  while (o < d.length) {
    const id = d[o], bin = BT_BINARY[id], t = BT[id];
    if (bin) { if (o + 2 > d.length) { more = true; break; } values[bin] = d[o + 1] !== 0; parts.push(`${bin} ${d[o + 1] ? 'on' : 'off'}`); o += 2; continue; }
    if (!t || o + 1 + t[1] > d.length) { more = true; break; }
    let raw = 0; for (let i = t[1] - 1; i >= 0; i--) raw = raw * 256 + d[o + 1 + i];
    if (t[2] && raw >= 2 ** (8 * t[1] - 1)) raw -= 2 ** (8 * t[1]);
    const key = t[0] in values ? `${t[0]} (${t[4] || id.toString(16)})` : t[0];
    if (id === 0x3a) { values[key] = BT_BUTTON[raw] ?? raw; if (raw) parts.push(`button: ${values[key]}`); }
    else if (id === 0x3c) { values[key] = raw; }
    else { values[key] = round(raw * t[3], 3); if (id !== 0x00) parts.push(id === 0x01 ? `battery ${values[key]} %` : `${t[0] === 'temperature' || t[0] === 'humidity' ? '' : t[0] + ' '}${values[key]}${t[4] ? ' ' + t[4] : ''}`); }
    o += 1 + t[1];
  }
  if (more) values.unread = d.length - o;
  return { kind: 'bthome', text: 'BTHome: ' + (parts.length ? parts.slice(0, 5).join(', ') + (parts.length > 5 || more ? ', …' : '') : more ? 'objects this page does not know' : 'no readings'), values };
}

// ---- Ruuvi ----
export function ruuvi(d) {
  if (d[0] === 5 && d.length >= 24) {
    const t = s16be(d, 1), h = u16be(d, 3), p = u16be(d, 5), pw = u16be(d, 13), v = {};
    if (t !== -32768) v.temperature = round(t * 0.005, 3);
    if (h !== 0xffff) v.humidity = round(h * 0.0025, 2);
    if (p !== 0xffff) v.pressure = p + 50000;
    const acc = [7, 9, 11].map(o => s16be(d, o)); if (acc.every(a => a !== -32768)) v.acceleration = acc.map(a => a / 1000);
    if ((pw >> 5) !== 2047) v.battery = (pw >> 5) + 1600;
    if ((pw & 31) !== 31) v.txPower = (pw & 31) * 2 - 40;
    if (d[15] !== 255) v.movements = d[15];
    if (u16be(d, 16) !== 0xffff) v.sequence = u16be(d, 16);
    return { kind: 'ruuvi', text: 'Ruuvi: ' + ruuviText(v), values: v };
  }
  if (d[0] === 3 && d.length >= 14) {
    const v = { humidity: d[1] * 0.5, temperature: round(((d[2] & 0x7f) + d[3] / 100) * (d[2] & 0x80 ? -1 : 1), 2), pressure: u16be(d, 4) + 50000,
      acceleration: [6, 8, 10].map(o => s16be(d, o) / 1000), battery: u16be(d, 12) };
    return { kind: 'ruuvi', text: 'Ruuvi: ' + ruuviText(v), values: v };
  }
  return null;
}
const ruuviText = v => [v.temperature != null && `${round(v.temperature, 2)} °C`, v.humidity != null && `${round(v.humidity, 1)} %`, v.pressure != null && `${round(v.pressure / 100, 1)} hPa`,
  v.battery != null && `battery ${(v.battery / 1000).toFixed(2)} V`].filter(Boolean).join(', ') || 'no readings';

// ---- iBeacon ----
export function ibeacon(d) {
  if (d.length < 23 || d[0] !== 0x02 || d[1] !== 0x15) return null;
  const u = hex(d, 2, 18), uuid = `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`;
  const values = { uuid, major: u16be(d, 18), minor: u16be(d, 20), powerAt1m: s8(d[22]) };
  return { kind: 'ibeacon', text: `iBeacon ${uuid.slice(0, 8)}… major ${values.major} minor ${values.minor}`, values };
}

// ---- Eddystone ----
const URL_SCHEME = ['http://www.', 'https://www.', 'http://', 'https://'];
const URL_CODE = ['.com/', '.org/', '.edu/', '.net/', '.info/', '.biz/', '.gov/', '.com', '.org', '.edu', '.net', '.info', '.biz', '.gov'];
export function eddystone(d) {
  if (!d.length) return null;
  const frame = d[0];
  if (frame === 0x00 && d.length >= 18) { const values = { frame: 'UID', powerAt0m: s8(d[1]), namespace: hex(d, 2, 12), instance: hex(d, 12, 18) }; return { kind: 'eddystone', text: `Eddystone UID ${values.namespace.slice(0, 8)}… / ${values.instance}`, values }; }
  if (frame === 0x10 && d.length >= 3 && d[2] < URL_SCHEME.length) {
    let url = URL_SCHEME[d[2]]; for (let i = 3; i < d.length; i++) url += d[i] < URL_CODE.length ? URL_CODE[d[i]] : d[i] > 0x20 && d[i] < 0x7f ? String.fromCharCode(d[i]) : '';
    return { kind: 'eddystone', text: `Eddystone URL ${url}`, values: { frame: 'URL', powerAt0m: s8(d[1]), url } };
  }
  if (frame === 0x20 && d.length >= 14 && d[1] === 0x00) {
    const values = { frame: 'TLM', battery: u16be(d, 2), temperature: round(s16be(d, 4) / 256, 2), advertisements: u32be(d, 6), uptime: u32be(d, 10) / 10 };
    return { kind: 'eddystone', text: `Eddystone telemetry: ${values.battery ? (values.battery / 1000).toFixed(2) + ' V, ' : ''}${values.temperature === -128 ? '' : values.temperature + ' °C, '}up ${Math.round(values.uptime / 3600)} h`, values };
  }
  if (frame === 0x30 && d.length >= 10) return { kind: 'eddystone', text: 'Eddystone EID (rotating identifier)', values: { frame: 'EID', powerAt0m: s8(d[1]), eid: hex(d, 2, 10) } };
  return null;
}

// ---- drone Remote ID ----
const RID_TYPE = ['Basic ID', 'Location', 'Authentication', 'Self-ID', 'System', 'Operator ID'];
const UA_TYPE = ['not declared', 'aeroplane', 'multirotor', 'gyroplane', 'hybrid lift', 'ornithopter', 'glider', 'kite', 'free balloon', 'captive balloon', 'airship', 'parachute', 'rocket', 'tethered', 'ground obstacle', 'other'];
const ID_TYPE = ['none', 'serial number', 'registration', 'UTM id', 'session id'];
const RID_STATUS = ['undeclared', 'on the ground', 'airborne', 'emergency', 'system failure'];
export function remoteId(d) {
  if (d.length < 27 || d[0] !== 0x0d) return null;                          // application code, counter, then one 25-byte message
  const m = d.subarray(2, 27), type = m[0] >> 4, values = { message: RID_TYPE[type] ?? `type ${type}`, version: m[0] & 15, counter: d[1] };
  const alt = raw => (raw === 0 ? null : raw * 0.5 - 1000);
  let text = values.message;
  if (type === 0) { values.idType = ID_TYPE[m[1] >> 4] ?? m[1] >> 4; values.aircraft = UA_TYPE[m[1] & 15]; values.id = ascii(m, 2, 22); text = `${values.aircraft}, ${values.idType} ${values.id}`; }
  else if (type === 1) {
    const lat = s32le(m, 5) / 1e7, lon = s32le(m, 9) / 1e7, speed = m[3] === 255 ? null : m[1] & 1 ? m[3] * 0.75 + 255 * 0.25 : m[3] * 0.25;
    Object.assign(values, { status: RID_STATUS[m[1] >> 4] ?? m[1] >> 4, latitude: lat, longitude: lon, direction: m[2] > 180 ? null : m[2] + (m[1] & 2 ? 180 : 0), speed,
      verticalSpeed: s8(m[4]) === 126 ? null : s8(m[4]) * 0.5, altitude: alt(u16le(m, 15)), height: alt(u16le(m, 17)) });
    text = lat === 0 && lon === 0 ? `Location: ${values.status}, no position` : `Location: ${values.status}, ${lat.toFixed(5)}, ${lon.toFixed(5)}${values.height != null ? `, ${values.height} m up` : ''}${speed != null ? `, ${round(speed, 1)} m/s` : ''}`;
  } else if (type === 3) { values.text = ascii(m, 2, 25); text = `Self-ID: ${values.text}`; }
  else if (type === 4) { const lat = s32le(m, 2) / 1e7, lon = s32le(m, 6) / 1e7; Object.assign(values, { operatorLatitude: lat, operatorLongitude: lon }); text = lat === 0 && lon === 0 ? 'System: no operator position' : `System: operator at ${lat.toFixed(5)}, ${lon.toFixed(5)}`; }
  else if (type === 5) { values.operator = ascii(m, 2, 22); text = `Operator ID: ${values.operator}`; }
  else if (type > 5) return null;
  return { kind: 'remoteid', text: `Drone Remote ID, ${text}`, values };
}

/** The first of the formats above that an advertisement carries, or null. */
export function dissectAdv({ service = [], maker = null }) {
  try {
    for (const s of service) {
      const r = s.uuid === 0xfcd2 ? bthome(s.data) : s.uuid === 0xfeaa ? eddystone(s.data) : s.uuid === 0xfffa ? remoteId(s.data) : null;
      if (r) return r;
    }
    if (maker) { const r = maker.id === 0x0499 ? ruuvi(maker.data) : maker.id === 0x004c ? ibeacon(maker.data) : null; if (r) return r; }
  } catch { /* a malformed packet is not one of these */ }
  return null;
}
