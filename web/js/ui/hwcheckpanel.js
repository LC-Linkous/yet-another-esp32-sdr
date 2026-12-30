// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware page's "Check hardware" tab: connects to a board running either
 * SDR receiver image and measures with it (see ./hwcheck.js for the sums).
 * The report holds levels per megahertz and the board's replies: no packets,
 * so no device addresses.
 */
import { registerHolder, takePort, portChanged } from './portdesk.js';
import { defaultBands, bandProblem, bandInRange, resolveGain, pickRate, plan, BandReading, summarize, bandVerdict, antennaVerdict, checkProgress, surveyPoints, surveyRow, settleGain, surveyRetune, surveyConfirm,
  hasXiaoC6Switch, SWITCH_STATES, healthFindings, HW_FORMAT, FFT, SAMPLES, CAPTURES_PER_TUNING, SURVEY_CAPTURES, FOLLOWS_DB } from './hwcheck.js';
import { rangeText } from '../device/ranges.js';
import { LABEL_RE } from '../device/espsdr.js';

const byId = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STORE = 'ya-esp32-sdr.hwbands';
const STATE_NAME = { a: 'antenna in place', b: 'after the change', board: 'antenna on the board' };
const KIND_TEXT = { follows: 'follows the change', likely: 'follows so far', slight: 'follows, but only slightly', unsteady: 'large, but not every time', none: 'does not follow', quiet: 'no signal here to test with' };
const bar = (db, full = 30) => { const b = el('span', 'hwbar'); const f = el('i'); f.style.width = Math.max(0, Math.min(100, db / full * 100)) + '%'; b.append(f); return b; };

/** One band of the antenna verdict as a bullet: the name, the result in a few words, and the working as short points. */
export function verdictLine(band, v, luck) {
  if (v.kind === 'quiet') return { kind: 'quiet', name: band.name, result: KIND_TEXT.quiet, detail: [] };
  const of = n => v.kind === 'likely' ? `${n} of ${v.need}` : String(n);   // only a band that is short of readings gets a target
  const detail = [`${v.riseDb} dB at ${band.first + v.cell} MHz`, `${of(v.readings[0])} readings in place, ${of(v.readings[1])} after the change`];
  if (['follows', 'likely', 'slight'].includes(v.kind)) detail.push(`${v.signals} signal${v.signals > 1 ? 's' : ''} in the band: ${luck(v.chance)}`);
  return { kind: v.kind, name: band.name, result: KIND_TEXT[v.kind], detail };
}

/** The line under the progress dots: what to do next, and how far it is. */
export function nextStep(p, { seconds = null, hands = true } = {}) {
  const n = k => `${k} more reading${k === 1 ? '' : 's'}`, each = seconds ? `, about ${Math.round(seconds)} s each` : '';
  if (!p.a && !p.b) return `Start: ${hands ? 'with the antenna near a signal, ' : ''}press "antenna in place". The earliest verdict takes ${p.target} readings of each${each}.`;
  if (p.passed) return p.short && p.left ? `Good enough: one band has passed. ${n(p.left)} would settle the band${p.short > 1 ? 's' : ''} in yellow that follow${p.short > 1 ? '' : 's'} so far.`
    : p.unsettled ? 'Good enough: one band has passed. The bands in yellow show no steady change, and more readings alone will not settle them.' : 'Done: every band with a signal has passed.';
  if (p.spent) return 'The readings are there and no band has passed: the verdict below says what to try.';
  const act = p.next === 'b' ? `${hands ? 'move the antenna well away or cover it, then ' : ''}press "after the change"` : `${hands ? 'put the antenna back near the signal, then ' : ''}press "antenna in place"`;
  return `Next: ${act}. ` + (p.hopeful ? `Earliest verdict in ${n(p.left)}${each}.` : `No band follows the change so far, so make the change a bigger one; ${n(p.left)} fill${p.left === 1 ? 's' : ''} the count.`);
}

/** @param o.open() -> a device with the shape of device/espsdr.js EspSdr (the real one, or the simulator) */
export function initHwPanel({ canSerial, open }) {
  const ui = Object.fromEntries(['Connect', 'Disconnect', 'Download', 'Stop', 'State', 'Board', 'Bands', 'AddBand', 'ResetBands', 'SwitchRow', 'Switch', 'ReadA', 'ReadB', 'ReadBoard', 'Clear',
    'Results', 'Verdict', 'Progress', 'SurveyFrom', 'SurveyTo', 'SurveyStep', 'Survey', 'SurveyRows', 'SurveyWrap', 'Work', 'Health', 'HealthAgain', 'Label', 'LabelSet', 'LabelRow'].map(k => [k, byId('hw' + k)]));
  let dev = null, info = null, bands = [], readings = [], survey = [], health = [], busy = false, stop = false, rate = 0;
  // The gain each band settled at on its first reading. Later readings of the band use the same one, so they compare.
  const settled = new Map();
  const MARK = { ok: '✔', warn: '!', fail: '✖', info: '·' };

  // ---- the band table ----
  const load = family => { try { const s = JSON.parse(localStorage.getItem(STORE)); if (Array.isArray(s) && s.length && s.every(b => !bandProblem(b))) return s.map(b => ({ name: String(b.name || '').slice(0, 60), first: b.first, last: b.last, gain: b.gain, use: !!b.use })); } catch { /* nothing stored */ } return defaultBands(family); };
  const store = () => { try { localStorage.setItem(STORE, JSON.stringify(bands)); } catch { /* not remembered */ } };
  function drawBands() {
    ui.Bands.replaceChildren(...bands.map((b, i) => {
      const tr = el('tr'), cell = (...c) => { const td = el('td'); td.append(...c); tr.append(td); return td; };
      const input = (type, value, on, attrs = {}) => { const e = el('input'); e.type = type; Object.assign(e, attrs); if (type === 'checkbox') e.checked = value; else e.value = value; e.addEventListener('change', () => { on(e); store(); drawBands(); }); return e; };
      cell(input('checkbox', b.use, e => { b.use = e.checked; }, { ariaLabel: 'measure this band' }));
      cell(input('text', b.name, e => { b.name = e.value.slice(0, 60); }, { size: 30, ariaLabel: 'name' }));
      cell(input('number', b.first, e => { b.first = Number(e.value); }, { min: 100, max: 6000, step: 1, ariaLabel: 'first MHz' }));
      cell(input('number', b.last, e => { b.last = Number(e.value); }, { min: 100, max: 6000, step: 1, ariaLabel: 'last MHz' }));
      cell(input('text', b.gain, e => { const v = e.value.trim().toLowerCase(); b.gain = /^\d+$/.test(v) ? Number(v) : v; }, { size: 5, ariaLabel: 'gain: mid, high or an index', title: 'mid, high, or a gain index of this board' }));
      const problem = bandProblem(b), known = info ? bandInRange(info.family, b) : null;
      cell(el('span', problem ? 'warn' : 'hint', problem || (known === false ? `outside where the ${info.device} has been seen to receive (${rangeText(info.family)}): worth a try, expect little` : known ? 'inside this chip\'s measured range' : '')));
      const rm = el('button', 'small', 'Remove'); rm.type = 'button'; rm.addEventListener('click', () => { bands.splice(i, 1); store(); drawBands(); }); cell(rm);
      return tr;
    }));
  }
  ui.AddBand.addEventListener('click', () => { bands.push({ name: 'My band', first: 2400, last: 2420, gain: 'high', use: true }); store(); drawBands(); });
  ui.ResetBands.addEventListener('click', () => { bands = defaultBands(info?.family); store(); drawBands(); });

  // ---- the board ----
  function setOn(on) {
    ui.Connect.hidden = on; ui.Disconnect.hidden = !on; ui.Stop.hidden = !busy;
    for (const k of ['ReadA', 'ReadB', 'ReadBoard', 'Survey', 'HealthAgain', 'LabelSet', 'Label']) ui[k].disabled = !on || busy;
    ui.HealthAgain.hidden = !(on && dev?.hasHealth); ui.LabelRow.hidden = !(on && dev?.hasLabel);
    ui.Disconnect.disabled = busy; ui.Download.disabled = !(readings.length || survey.length || health.length);
    ui.ReadBoard.hidden = !ui.Switch.checked; portChanged(); drawProgress();
  }
  const say = t => { ui.State.textContent = t; };
  const usesSwitch = () => !!dev && !ui.SwitchRow.hidden && ui.Switch.checked;
  async function setSwitch(state) { for (const [pin, level] of SWITCH_STATES[state]) await dev.setGpio(pin, level); }

  ui.Connect.addEventListener('click', async () => {
    try {
      await takePort(holder); say('Choose the board…'); info = null; dev = open(); info = await dev.connect(); rate = pickRate(dev.rxRates);
      const sw = dev.hasGpio && hasXiaoC6Switch(dev.family, dev.gpioPins);
      ui.SwitchRow.hidden = !sw; ui.Switch.checked = false;
      const facts = [['Board', `${info.device}, ${info.identity}`], ['Build', info.build?.revision ? `${info.build.revision.slice(0, 8)}${info.build.revision.endsWith('-dirty') ? '-dirty' : ''}, ${info.build.build_timestamp || info.build.build_date || 'date not given'}` : 'does not say'],
        ['Seen to receive', rangeText(dev.family) || 'not measured for this chip'], ['Sweeps at', `${rate / 1e6} MS/s, ${CAPTURES_PER_TUNING} short captures per tuning`],
        ['Gain', dev.hasGain ? `manual, index ${dev.gainMin} to ${dev.gainMax}` : 'automatic only on this firmware: it can hide a change, so treat the antenna check as a hint'],
        ['Antenna switch', sw ? 'pins 3 and 14 are free: check the box below if this is a XIAO ESP32-C6' : dev.family === 'C6' ? 'this firmware does not offer pins 3 and 14, so the switch cannot be driven from here' : 'none on this board: change the surroundings by hand']];
      ui.Board.replaceChildren(...facts.map(([k, v]) => { const li = el('li'); li.append(el('b', null, k + ': '), v); return li; }));
      bands = load(dev.family); drawBands(); readings = []; survey = []; health = []; settled.clear(); drawResults(); drawSurvey(); ui.Label.value = dev.label || ''; setOn(true);
      await askHealth(); say('Connected. Nothing is transmitted: this firmware only receives.');
    } catch (e) { try { await dev?.disconnect(); } catch { /* already gone */ } dev = null; setOn(false); say(/No port selected/i.test(e.message) ? 'No port chosen.' : e.message); }
  });
  async function letGo(note) {
    stop = true;   // a sweep that is running ends at its next capture
    try { if (usesSwitch()) await setSwitch('released'); } catch { /* the port may be gone */ }
    try { await dev?.disconnect(); } catch { /* already gone */ }
    dev = null; setOn(false); ui.Health.replaceChildren(); say(note);
  }
  ui.Disconnect.addEventListener('click', () => letGo('Disconnected.'));
  // the readings stay on the page when another tab takes the board, so the report can still be downloaded
  const holder = registerHolder({ tab: 'Check hardware', holding: () => !!dev, board: () => (dev && info?.device) || null, release: why => letGo('Disconnected' + why + (readings.length || survey.length ? ' The readings are kept.' : '')) });
  ui.Stop.addEventListener('click', () => { stop = true; });

  // ---- board health and the label (ya-esp32-sdr build of the receiver) ----
  function drawHealth(items) { ui.Health.replaceChildren(...items.map(x => { const li = el('li', 'diag-' + x.level); li.append(el('span', 'mark', MARK[x.level]), ' ' + x.text); return li; })); }
  async function askHealth() {
    if (!dev.hasHealth) { drawHealth([{ level: 'info', text: 'This firmware does not report board health (restart cause, temperature, memory). The SDR receiver, ya-esp32-sdr build does, from the build that adds XW_HEALTH.' }]); return; }
    try { const h = await dev.boardHealth(); health.push({ at: new Date().toISOString(), ...h }); drawHealth([...(dev.label ? [{ level: 'info', text: `This board is labeled ${dev.label}.` }] : []), ...healthFindings(h)]); }
    catch (e) { drawHealth([{ level: 'fail', text: 'The board lists XW_HEALTH but did not answer it properly: ' + e.message }]); }
    setOn(!!dev);
  }
  ui.HealthAgain.addEventListener('click', () => { if (!busy) askHealth(); });
  ui.LabelSet.addEventListener('click', async () => {
    const text = ui.Label.value.trim();
    if (text && !LABEL_RE.test(text)) { say('A label is 1 to 24 letters, digits, dots, dashes or underscores, starting with a letter or digit.'); return; }
    try { await dev.setLabel(text); say(text ? `This board now calls itself ${text}. It keeps the name through power cycles; flashing with "erase the whole flash" removes it.` : 'Label removed.'); await askHealth(); }
    catch (e) { say('Label not stored: ' + e.message); }
  });
  ui.Switch.addEventListener('change', () => setOn(!!dev));

  async function work(what, fn) {
    busy = true; stop = false; setOn(true);
    try { await fn(); say(stop ? 'Stopped.' : what + ' done.'); }
    catch (e) { say('Stopped: ' + e.message + (dev?.failed ? ' The port is gone: connect again.' : '')); }
    finally { try { if (dev && dev.hasGain) await dev.setGain('HARDWARE'); } catch { /* leave it */ } busy = false; setOn(!!dev); if (!dev) say('Stopped: the board was disconnected.'); }
  }
  async function spectraAt(mhz, gain, count = CAPTURES_PER_TUNING) {
    const out = []; let clipped = false, gainUsed = null;
    for (let i = 0; i < count; i++) {
      const c = await dev.capture({ frequency: mhz, rate, bits: 8, fft: FFT, samples: SAMPLES, gainMode: dev.hasGain ? 'MANUAL' : 'HARDWARE', gain });
      out.push(c.spectrum); gainUsed = c.gainUsed ?? gainUsed;
      let top = 0; for (let j = 0; j < c.iq.length; j += 7) { const a = Math.abs(c.iq[j]); if (a > top) top = a; }
      clipped ||= top >= 0.98;
    }
    return { spectra: out, clipped, gainUsed };
  }

  // ---- band readings and the antenna check ----
  async function read(state) {
    const use = bands.filter(b => b.use);
    if (!use.length) { say('Check at least one band.'); return; }
    const bad = use.find(bandProblem); if (bad) { say(`"${bad.name}": ${bandProblem(bad)}.`); return; }
    await work('Reading', async () => {
      const began = performance.now();
      if (usesSwitch()) await setSwitch(state === 'a' ? 'connector' : state === 'b' ? 'off' : 'board');
      const out = [];
      for (const band of use) {
        const tunings = plan(band, rate), wanted = resolveGain(band.gain, dev.gainMin, dev.gainMax);
        const sweep = async gain => {
          const r = new BandReading(band); let clipped = false;
          for (const [i, mhz] of tunings.entries()) {
            if (stop) return null;
            say(`${STATE_NAME[state]}: ${band.name}, ${mhz} MHz (${i + 1} of ${tunings.length})${gain === wanted ? '' : `, gain lowered to ${gain}`}…`);
            const s = await spectraAt(mhz, gain); clipped ||= s.clipped; for (const ps of s.spectra) r.fold(mhz, ps, rate);
          }
          return { clipped, r };
        };
        // "mid" and "high" are a starting point: on the band's first reading the gain comes down until nothing hits full
        // scale, and stays there for the session. A gain typed as a number is taken as meant, and only flagged.
        const id = key(band), had = settled.get(id), auto = typeof band.gain === 'string' && dev.hasGain;
        const got = had && had.preset === band.gain ? await settleGain(sweep, had.gain, dev.gainMin, { tries: 0 }) : await settleGain(sweep, wanted, dev.gainMin, auto ? {} : { tries: 0 });
        if (!got) return;
        if (!(had && had.preset === band.gain)) settled.set(id, { preset: band.gain, gain: got.gain });
        const linear = got.r.linear();
        out.push({ name: band.name, first: band.first, last: band.last, gain: dev.hasGain ? got.gain : null, gainAsked: dev.hasGain && got.gain !== wanted ? wanted : null, clipped: got.clipped, linear, ...summarize(band, linear) });
      }
      readings.push({ state, at: new Date().toISOString(), seconds: Math.round((performance.now() - began) / 100) / 10, switch: usesSwitch(), bands: out }); drawResults();
    });
  }
  ui.ReadA.addEventListener('click', () => read('a')); ui.ReadB.addEventListener('click', () => read('b')); ui.ReadBoard.addEventListener('click', () => read('board'));
  ui.Clear.addEventListener('click', () => { readings = []; survey = []; settled.clear(); health = health.slice(-1); drawResults(); drawSurvey(); setOn(!!dev); });

  const key = b => `${b.first}-${b.last}`;
  // ---- the progress bar: dots for the readings of each state, what to do next, and every reading as a chip that can be taken out ----
  function drawProgress() {
    const a = antenna(), p = checkProgress(readings.map(r => r.state), a.rows.filter(r => r.verdict).map(r => r.verdict), a.overall), on = !!dev;
    ui.Progress.hidden = !(on || readings.length); if (ui.Progress.hidden) return;
    const row = (label, have) => { const d = el('span', 'hwdots'); d.append(el('span', 'hwdotlabel', label));
      for (let i = 0; i < Math.max(p.target, have); i++) d.append(el('i', i < have ? 'done' : p.passed ? 'short' : null)); d.append(el('span', 'hint', `${have} of ${Math.max(p.target, have)}`)); return d; };
    const times = readings.map(r => r.seconds).filter(Boolean), seconds = times.length ? times.reduce((x, y) => x + y, 0) / times.length : null;
    const hist = el('div', 'hwhist'); if (readings.length) hist.append(el('span', 'hint', 'Taken: '), ...readings.map((r, i) => {
      const c = el('span', 'hwchip hws-' + r.state, `${i + 1} ${r.state === 'a' ? 'in place' : r.state === 'b' ? 'after' : 'on the board'}`);
      const x = el('button', null, '×'); x.type = 'button'; x.title = `Take reading ${i + 1} out, for one made with the antenna in the wrong place`; x.setAttribute('aria-label', x.title); x.disabled = busy;
      x.addEventListener('click', () => { readings.splice(i, 1); drawResults(); setOn(!!dev); }); c.append(x); return c; }));
    const dots = el('div', 'hwdotrow'); dots.append(row('in place', p.a), row('after the change', p.b));
    ui.Progress.className = 'hwprogress' + (p.passed ? ' passed' : '');
    ui.Progress.replaceChildren(dots, el('div', 'hwnext', on ? nextStep(p, { seconds, hands: !usesSwitch() }) : 'Connect again to take more readings.'), hist);
    // the button to press next carries the emphasis; once one band has passed, neither does
    ui.ReadA.classList.toggle('primary', !p.passed && p.next === 'a'); ui.ReadB.classList.toggle('primary', !p.passed && p.next === 'b');
  }
  function antenna() {
    const names = new Map(); for (const r of readings) for (const b of r.bands) names.set(key(b), b);
    const rows = [...names.values()].map(b => {
      const of = s => readings.filter(r => r.state === s).map(r => r.bands.find(x => key(x) === key(b))).filter(Boolean).map(x => x.linear);
      const a = of('a'), bb = of('b');
      return { band: b, verdict: a.length && bb.length ? bandVerdict(a, bb) : null };
    });
    const judged = rows.filter(r => r.verdict);
    return { rows, overall: judged.length ? antennaVerdict(judged.map(r => r.verdict)) : null };
  }
  function drawResults() {
    ui.Results.replaceChildren(...readings.flatMap((r, i) => r.bands.map((b, j) => {
      const tr = el('tr'); const cells = [j ? '' : `${i + 1}. ${STATE_NAME[r.state]}`, b.name, b.floorDb == null ? 'nothing measured' : `${b.floorDb} dB`];
      for (const t of cells) tr.append(el('td', null, t));
      const td = el('td'); if (b.peakOverFloorDb != null) td.append(bar(b.peakOverFloorDb), ` ${b.peakOverFloorDb} dB over the floor, at ${b.peakMHz} MHz`); tr.append(td);
      tr.append(el('td', b.clipped ? 'warn' : null, b.clipped ? `samples hit full scale at gain ${b.gain}: lower this band's gain` : b.gain == null ? 'automatic gain' : `gain ${b.gain}` + (b.gainAsked != null ? ` (lowered from ${b.gainAsked}: the band's first reading hit full scale)` : '')));
      return tr;
    })));
    const a = antenna(), lines = [];
    const luck = c => c >= 0.995 ? 'luck alone would do this' : `luck alone would do this ${c < 0.01 ? 'less than 1' : Math.round(c * 100)} time${c >= 0.015 ? 's' : ''} in 100`;
    for (const { band, verdict: v } of a.rows) if (v) lines.push(verdictLine(band, v, luck));
    const head = { pass: 'PASS: a signal follows the change, so the antenna is receiving.' + (a.rows.some(r => r.verdict && !['follows', 'quiet'].includes(r.verdict.kind)) ? ' That is good enough. The bands in yellow have not passed: too few readings yet, or no steady change.' : ''), unclear: 'UNCLEAR: something changes, but not clearly. Make the change bigger (nearer to or further from a router, or a window) and measure again.',
      fail: `FAIL: there are signals, and none follows the change by ${FOLLOWS_DB} dB. Check the antenna is seated and that the change is a real one.`, more: 'NOT SURE YET: with this few readings, traffic that comes and goes could do the same by luck. Keep alternating the two buttons.',
      quiet: 'NOTHING TO TEST WITH: no signal stood out in any band. Try nearer to a Wi-Fi router, or check a band that has something in it.' }[a.overall];
    ui.Verdict.className = 'hwverdict' + (a.overall ? ' hw-' + a.overall : '');
    const list = el('ul', 'hwbands'); list.append(...lines.map(l => { const li = el('li', 'hwk-' + l.kind); li.append(el('b', null, l.name), el('span', 'hwres', l.result)); if (l.detail.length) { const d = el('ul', 'hint'); d.append(...l.detail.map(t => el('li', null, t))); li.append(d); } return li; }));
    const [word, ...rest] = (head || '').split(': ');
    ui.Verdict.replaceChildren(...(head ? [el('strong', 'hwword', word + ':'), el('span', null, ' ' + rest.join(': ')), list] : readings.length ? [el('span', 'hint', 'For the antenna check, change something and press the second button, then keep alternating.')] : []));
    ui.Work.hidden = !readings.length; drawProgress();
  }

  // ---- the tuning survey ----
  ui.Survey.addEventListener('click', async () => {
    let points; try { points = surveyPoints(Number(ui.SurveyFrom.value), Number(ui.SurveyTo.value), Number(ui.SurveyStep.value)); } catch (e) { say(e.message); return; }
    survey = []; drawSurvey();
    await work('Survey', async () => {
      const gain = resolveGain('high', dev.gainMin, dev.gainMax);
      for (const [i, mhz] of points.entries()) {
        if (stop) return;
        say(`Survey: ${mhz} MHz (${i + 1} of ${points.length})…`);
        const at = async (f, start) => settleGain(async g => { if (stop) return null; const s = await spectraAt(f, g, SURVEY_CAPTURES); return { clipped: s.clipped, row: surveyRow(f, s.spectra, rate, dev.family) }; }, start, dev.gainMin, dev.hasGain ? {} : { tries: 0 });
        const first = await at(mhz, gain); if (!first) return;
        const { first: _f, cellsDb: _c, ...kept } = first.row;
        let row = { ...kept, clipped: first.clipped, gain: dev.hasGain ? first.gain : null };
        if (row.standsOut) {          // is it on the air, or made by the receiver? Retune a little and see whether it stays put
          say(`Survey: ${mhz} MHz stands out; taking it again from ${surveyRetune(row)} MHz…`);
          const again = await at(surveyRetune(row), first.gain); if (!again) return;
          row = surveyConfirm(row, again.row);
        }
        survey.push(row); drawSurvey();
      }
    });
  });
  function drawSurvey() {
    ui.SurveyWrap.hidden = !survey.length;
    ui.SurveyRows.replaceChildren(...survey.map(r => {
      const tr = el('tr', r.standsOut ? 'hwhit' : null); tr.append(el('td', null, r.mhz + ' MHz'), el('td', null, r.floorDb == null ? '' : r.floorDb + ' dB'));
      const td = el('td'); if (r.peakOverFloorDb != null) td.append(bar(r.peakOverFloorDb), ` ${r.peakOverFloorDb} dB at ${r.peakMHz} MHz`); tr.append(td);
      tr.append(el('td', r.artefact ? 'hint' : null, (r.artefact ? 'made by the receiver: it moved when the tuning did' : r.once ? 'a signal that came and went: there on one look of two' : r.standsOut ? 'a signal' : 'only the floor') + (r.clipped ? ', full scale' : '')), el('td', 'hint', r.known == null ? '' : r.known ? 'inside the measured range' : 'outside the measured range'));
      return tr;
    }));
  }

  ui.Download.addEventListener('click', () => {
    const a = antenna(), now = new Date().toISOString();
    const report = { tool: 'yet-another-esp32-sdr', kind: 'hardware-check', format: HW_FORMAT, generated: now, page: location.href.split('?')[0], browser: navigator.userAgent,
      board: info && { identity: info.identity, label: dev?.label ?? info.label ?? null, family: info.family, device: info.device, link: info.link ?? dev?.link ?? null, protocol: info.protocol, build: info.build, caps: dev?.caps ?? null, capture_details: info.capture_details, gain_range: dev?.hasGain ? [dev.gainMin, dev.gainMax] : null },
      settings: { rate, fft: FFT, samples_per_capture: SAMPLES, captures_per_tuning: CAPTURES_PER_TUNING, captures_per_survey_point: SURVEY_CAPTURES, scale: 'dB on the receiver\'s own scale at the gain given, not dBm' },
      readings: readings.map(r => ({ state: r.state, what: STATE_NAME[r.state], at: r.at, seconds: r.seconds ?? null, antenna_switch: r.switch, bands: r.bands.map(({ linear, ...b }) => b) })),
      antenna: { overall: a.overall, bands: a.rows.filter(r => r.verdict).map(r => ({ name: r.band.name, first: r.band.first, last: r.band.last, mhz: r.band.first + r.verdict.cell, ...r.verdict })) },
      survey, health };
    const link = el('a'); link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1) + '\n'], { type: 'application/json' }));
    link.download = `ya-esp32-sdr-hardware-check-${((dev?.label ? dev.label + '-' : '') + (info?.device || 'board')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${now.replace(/[:T]/g, '-').slice(0, 19)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  ui.Connect.disabled = !canSerial; bands = load(null); drawBands(); drawResults(); drawSurvey(); setOn(false);
}
