// SPDX-License-Identifier: GPL-3.0-only
/**
 * The packet dock's filter.
 *
 * Plain words work as they always did: every word typed must appear somewhere
 * in the row. Anything with an operator in it is an expression, in the manner
 * of a protocol analyzer's display filter:
 *
 *   proto == ble && rssi > -70         comparisons, joined with && || !  (or: and or not)
 *   addr == aa:bb:cc:*                 * stands for any run of characters
 *   ch in 36..48                       a range, ends included
 *   info contains "heart rate"         contains (or ~): text anywhere in the field
 *   source                             a yes/no field alone (here: sent by a Signal source board)
 *   !crc                               ... and its opposite
 *   has name                           the packet has that field at all
 *   (proto == ble || proto == 802.15.4) && len >= 20
 *
 * Fields: t, ch (channel), proto, type, addr (address), rssi, snr, len, crc, info,
 * name, company, payload (bthome, ruuvi, ibeacon, eddystone, remoteid), raw (the bytes,
 * as hex), source, id (the source's id) and
 * seq (its sequence number). Text comparisons ignore case; == on text means
 * "the whole field", contains means "somewhere in it".
 *
 * compile() never throws: an expression that does not parse comes back with
 * ok false and a message, and the caller keeps whatever it was showing.
 */
import { sourceOf } from '../decode/xwsource.js';

// Which decoder produced the packet: the table notes it on each packet as _decoder; without that, the type gives it away for BLE.
const protoOf = p => { const d = p._decoder || p.decoder || ''; return d === 'nrf24' ? 'nrf24' : d === 'ant' ? 'ant' : d === 'bt-classic' ? 'bt' : d === 'lte' ? 'lte' : d === 'ble-adv' ? 'ble' : d === 'ieee802154' ? '802.15.4' : d.startsWith('wifi') ? 'wifi' : /^(ADV_|SCAN_|CONNECT_)/.test(p.type || '') ? 'ble' : null; };
const sourceRecord = p => { if (p._src === undefined) { let r = null; for (const decoder of p._decoder || p.decoder ? [p._decoder || p.decoder] : ['ble-adv', 'ieee802154', 'wifi']) { try { r = sourceOf({ raw: p.raw, decoder }); } catch { r = null; } if (r) break; } Object.defineProperty(p, '_src', { value: r, enumerable: false, writable: true }); } return p._src; };
const infoOf = p => { const f = p.fields || {}; return p.truncated ? 'truncated' : f.summary != null ? String(f.summary) : [f.name, f.payload?.text, f.company, f.txPower != null && `${f.txPower} dBm`].filter(Boolean).join(' '); };

/** name -> { kind: 'number' | 'text' | 'flag', get(packet, context) }. context = { t0 } for times relative to the first packet. */
export const FIELDS = {
  t: { kind: 'number', get: (p, c) => p.t != null ? p.t - (c.t0 ?? 0) : null, help: 'seconds since the first packet' },
  ch: { kind: 'number', get: p => p.channel ?? null, help: 'channel number' },
  board: { kind: 'text', get: p => (p.heard?.length ? p.heard.map(h => h.board).filter(b => b != null).join(' ') : p.board) || null, help: 'with several boards: the letter of a board that decoded the packet; == matches any of them' },
  boards: { kind: 'number', get: p => (p.heard ? p.heard.length : p.board != null ? 1 : null), help: 'how many boards decoded the packet' },
  proto: { kind: 'text', get: protoOf, help: 'ble, 802.15.4 or wifi: the decoder that read the packet' },
  type: { kind: 'text', get: p => p.type ?? null, help: 'packet type as the table shows it; == also matches a leading word, so "type == adv" takes ADV_IND and ADV_SCAN_IND' },
  addr: { kind: 'text', get: p => p.addr && p.addr !== '—' ? p.addr : null, help: 'sender address' },
  rssi: { kind: 'number', get: p => p.rssiDbfs ?? null, help: 'level of the packet, in the unit the table shows' },
  snr: { kind: 'number', get: p => p.snrDb ?? null, help: 'signal to noise inside the packet, dB' },
  len: { kind: 'number', get: p => p.len ?? null, help: 'length in bytes' },
  crc: { kind: 'flag', get: p => !!p.crcOk, help: 'the checksum was right' },
  info: { kind: 'text', get: infoOf, help: 'the Info column' },
  name: { kind: 'text', get: p => p.fields?.name ?? null, help: 'advertised name' },
  company: { kind: 'text', get: p => p.fields?.company ?? null, help: 'manufacturer' },
  payload: { kind: 'text', get: p => p.fields?.payload?.kind ?? null, help: 'what a BLE advertisement carries, when it is a format the page reads: bthome, ruuvi, ibeacon, eddystone, remoteid' },
  raw: { kind: 'text', get: p => typeof p.raw === 'string' ? p.raw : null, help: 'the bytes, as hex without spaces' },
  source: { kind: 'flag', get: p => !!sourceRecord(p), help: 'sent by a Signal source board' },
  id: { kind: 'number', get: p => sourceRecord(p)?.id ?? null, help: 'Signal source id' },
  seq: { kind: 'number', get: p => sourceRecord(p)?.seq ?? null, help: 'Signal source sequence number' },
};
const ALIAS = { protocol: 'proto', channel: 'ch', address: 'addr', level: 'rssi', length: 'len', time: 't' };
const fieldOf = name => FIELDS[ALIAS[name] || name] ? (ALIAS[name] || name) : null;

// ---- tokens ----
const OPS = ['&&', '||', '==', '!=', '>=', '<=', '..', '>', '<', '!', '~', '(', ')'];
function tokens(text) {
  const out = []; let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") { const j = text.indexOf(c, i + 1); if (j < 0) throw new Error('A quote is not closed.'); out.push({ k: 'str', v: text.slice(i + 1, j) }); i = j + 1; continue; }
    const op = OPS.find(o => text.startsWith(o, i));
    // ".." only between numbers; "!" and "~" only as operators (never inside a word)
    if (op && !(op === '..' && !/\d$/.test(text.slice(0, i)))) { out.push({ k: 'op', v: op }); i += op.length; continue; }
    let j = i; while (j < text.length && !/\s/.test(text[j]) && !['(', ')', '"', "'", '=', '<', '>', '!', '~', '&', '|'].includes(text[j]) && !(text.startsWith('..', j) && /\d/.test(text[j - 1] || ''))) j++;
    if (j === i) throw new Error(`"${c}" is not understood here.`);
    out.push({ k: 'word', v: text.slice(i, j) }); i = j;
  }
  return out;
}
const WORD_OPS = { and: '&&', or: '||', not: '!', contains: '~', eq: '==', ne: '!=', gt: '>', ge: '>=', lt: '<', le: '<=' };

// ---- parser: or > and > not > comparison ----
function parse(text) {
  const ts = tokens(text).map(t => t.k === 'word' && WORD_OPS[t.v.toLowerCase()] ? { k: 'op', v: WORD_OPS[t.v.toLowerCase()] } : t); let i = 0;
  const peek = () => ts[i], take = () => ts[i++], isOp = v => peek()?.k === 'op' && peek().v === v;
  const value = () => { const t = take(); if (!t || t.k === 'op') throw new Error('A value is missing' + (t ? ` before "${t.v}"` : ' at the end') + '.'); return t; };
  const number = (t, field) => { const n = Number(t.v); if (t.k === 'str' || !Number.isFinite(n)) throw new Error(`${field} is a number: "${t.v}" is not.`); return n; };
  function comparison() {
    if (isOp('(')) { take(); const e = or(); if (!isOp(')')) throw new Error('A bracket is not closed.'); take(); return e; }
    const t = take(); if (!t) throw new Error('The filter ends too soon.');
    if (t.k !== 'word') throw new Error(`A field name was expected, not "${t.v}".`);
    if (t.v.toLowerCase() === 'has') { const w = take(), nm = w?.k === 'word' && fieldOf(w.v.toLowerCase()); if (!nm) throw new Error('"has" is followed by a field: has name.'); return { field: nm, op: 'has' }; }
    const name = fieldOf(t.v.toLowerCase()); if (!name) throw new Error(`"${t.v}" is not a field. Fields: ${Object.keys(FIELDS).join(', ')}.`);
    const f = FIELDS[name], nx = peek();
    if (nx?.k === 'word' && nx.v.toLowerCase() === 'in') {
      take(); if (f.kind !== 'number') throw new Error(`"in" needs a number field; ${name} is not one.`);
      const lo = number(value(), name); if (!isOp('..')) throw new Error('A range is written 36..48.'); take(); const hi = number(value(), name);
      return { field: name, op: 'in', lo: Math.min(lo, hi), hi: Math.max(lo, hi) };
    }
    if (nx?.k === 'op' && ['==', '!=', '>', '>=', '<', '<=', '~'].includes(nx.v)) {
      const op = take().v, v = value();
      if (f.kind === 'flag') { const s = v.v.toLowerCase(), yes = ['1', 'true', 'yes', 'ok', 'good'].includes(s), no = ['0', 'false', 'no', 'bad'].includes(s); if (!(yes || no) || !['==', '!='].includes(op)) throw new Error(`${name} is yes or no: write ${name}, !${name}, or ${name} == ok.`); return { field: name, op: 'flag', want: yes === (op === '==') }; }
      if (f.kind === 'number') { if (op === '~') throw new Error(`"contains" needs a text field; ${name} is a number.`); return { field: name, op, value: number(v, name) }; }
      if (['>', '>=', '<', '<='].includes(op)) throw new Error(`${name} is text: use ==, != or contains.`);
      return { field: name, op, value: v.v.toLowerCase() };
    }
    return { field: name, op: 'has' };
  }
  const not = () => { if (isOp('!')) { take(); return { not: not() }; } return comparison(); };
  const and = () => { let e = not(); while (isOp('&&')) { take(); e = { and: [e, not()] }; } return e; };
  function or() { let e = and(); while (isOp('||')) { take(); e = { or: [e, and()] }; } return e; }
  const e = or(); if (i < ts.length) throw new Error(`"${ts[i].v}" was not expected there. Join conditions with && or ||.`);
  return e;
}

const glob = pattern => new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
function test(e, p, c) {
  if (e.not) return !test(e.not, p, c);
  if (e.and) return test(e.and[0], p, c) && test(e.and[1], p, c);
  if (e.or) return test(e.or[0], p, c) || test(e.or[1], p, c);
  const f = FIELDS[e.field], v = f.get(p, c);
  if (e.op === 'has') return f.kind === 'flag' ? v : v != null && v !== '';
  if (e.op === 'flag') return v === e.want;
  if (v == null) return e.op === '!=';                           // a packet without the field differs from any value, and matches nothing else
  if (f.kind === 'number') return e.op === 'in' ? v >= e.lo && v <= e.hi : e.op === '==' ? v === e.value : e.op === '!=' ? v !== e.value : e.op === '>' ? v > e.value : e.op === '>=' ? v >= e.value : e.op === '<' ? v < e.value : v <= e.value;
  const s = String(v).toLowerCase();
  if (e.op === '~') return s.includes(e.value);
  // type == adv takes ADV_IND too: a type is matched from its start, at a word boundary
  const same = e.field === 'board' ? s.split(' ').includes(e.value) : e.value.includes('*') ? (e.re ||= glob(e.value)).test(s) : s === e.value || (e.field === 'type' && s.startsWith(e.value) && !/[a-z0-9]/.test(s[e.value.length] || ''));
  return e.op === '==' ? same : !same;
}

const LOOKS_LIKE_EXPRESSION = /==|!=|>=|<=|[<>~()]|&&|\|\||^\s*!|\s(and|or|in|contains)\s|^\s*(not|has)\s/i;

/**
 * @param text what is in the filter box
 * @returns { mode: 'none' | 'text' | 'expr', ok, error, test(packet, cells, context) }
 *   test is always callable; when ok is false it passes everything.
 */
export function compile(text) {
  const src = (text || '').trim();
  if (!src) return { mode: 'none', ok: true, error: null, source: '', test: () => true };
  const lone = fieldOf(src.toLowerCase());
  if (!LOOKS_LIKE_EXPRESSION.test(src) && !(lone && FIELDS[lone].kind === 'flag')) {
    const words = src.toLowerCase().split(/\s+/);
    return { mode: 'text', ok: true, error: null, source: src, test: (p, cells) => { const row = cells.join(' ').toLowerCase(); return words.every(w => row.includes(w)); } };
  }
  try { const e = parse(src); return { mode: 'expr', ok: true, error: null, source: src, test: (p, cells, c = {}) => test(e, p, c) }; }
  catch (err) { return { mode: 'expr', ok: false, error: err.message, source: src, test: () => true }; }
}

/** The filter text for "this cell's value", for the cell menu. null when the cell has nothing to filter on. */
export function conditionFor(field, p, context = {}) {
  const name = fieldOf(field), f = name && FIELDS[name]; if (!f) return null;
  const v = f.get(p, context); if (v == null || v === '') return null;
  if (f.kind === 'flag') return v ? name : '!' + name;
  if (f.kind === 'number') return `${name} == ${name === 't' ? v.toFixed(1) : v}`;
  const s = String(v); return /^[\w:.\-]+$/.test(s) ? `${name} == ${s.toLowerCase()}` : `${name} == "${s.replace(/"/g, '')}"`;
}

/** Joins a new condition onto what is in the box. how: 'only' | 'and' | 'or' | 'not' | 'and-not'. */
export function combine(current, condition, how) {
  const cur = (current || '').trim(), neg = condition.startsWith('!') ? condition.slice(1) : `!(${condition})`;
  const wrap = s => /\|\|/.test(s) || /\sor\s/i.test(s) ? `(${s})` : s;
  const curExpr = compile(cur).mode === 'expr' ? cur : '';                                   // plain words cannot be joined to an expression: they are replaced
  if (how === 'only') return condition; if (how === 'not') return neg;
  if (!curExpr) return how === 'and-not' ? neg : condition;
  return how === 'or' ? `${curExpr} || ${condition}` : `${wrap(curExpr)} && ${how === 'and-not' ? neg : condition}`;
}

/** Which field each column of the packet table shows, in order. */
export const COLUMN_FIELDS = ['t', 'board', 'ch', 'type', 'addr', 'rssi', 'snr', 'info', 'len', 'crc'];
