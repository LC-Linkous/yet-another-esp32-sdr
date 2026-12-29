// SPDX-License-Identifier: GPL-3.0-only
// The page's frame: main tabs, the sidebar's folding cards, and what of that is
// remembered. It moves nothing and owns no control: each panel in the page says
// which tabs it belongs to (data-tabs="plots measure"), and this shows the ones
// that belong to the chosen tab.
export const TABS = ['plots', 'packets', 'devices', 'measure', 'recordings', 'firmware', 'settings'];
const KEY_TAB = 'ya-esp32-sdr.tab', KEY_START = 'ya-esp32-sdr.startTab', KEY_ALONG = 'ya-esp32-sdr.pktAlongside', KEY_CARDS = 'ya-esp32-sdr.sidecards';

/** True when a panel marked data-tabs="…" is shown on `tab`. The packet dock leaves the Plots tab when "packets under the plots" is off. */
export function shownOn(tabsAttr, tab, { id = '', alongside = true } = {}) {
  const tabs = String(tabsAttr || '').split(/\s+/).filter(Boolean);
  if (!tabs.includes(tab)) return false;
  if (id === 'dock' && tab === 'plots' && !alongside) return false;
  return true;
}
/** The tab an address asks for ("#packets"), or null. */
export const tabFromHash = hash => { const t = String(hash || '').replace(/^#/, ''); return TABS.includes(t) ? t : null; };
/** What an "I want to" shortcut opens: a tab, a window view, a dock tab. */
export const TASKS = { follow: { tab: 'devices', dock: 'devices' }, survey: { tab: 'measure', view: 'survey' }, compare: { tab: 'measure', view: 'boards', dock: 'compare' } };

const read = (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage off: nothing is remembered */ } };

/**
 * @param o.openView(view)    put a view into a window (Survey, Measure, Boards…)
 * @param o.setDockTab(name)  choose the dock's tab (packets, devices, census, compare, diag)
 * @param o.onLayout()        the plots have a new size: redraw
 * @param o.doc               the document (a stand-in in tests)
 */
export function initShell({ openView = () => {}, setDockTab = () => {}, onLayout = () => {}, doc = document, win = window } = {}) {
  const $ = s => doc.querySelector(s);
  const main = $('#mainArea'), tabs = [...doc.querySelectorAll('.mtab')], along = $('#pktAlongside');
  const panels = [...doc.querySelectorAll('#mainArea [data-tabs]')];
  let tab = 'plots';

  const apply = () => {
    main.dataset.tab = tab;
    for (const p of panels) p.classList.toggle('tab-off', !shownOn(p.dataset.tabs, tab, { id: p.id, alongside: along.checked }));
    for (const t of tabs) { const on = t.dataset.tab === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; }
    onLayout();
  };
  const show = (name, { remember = true, hash = true } = {}) => {
    if (!TABS.includes(name)) return false;
    tab = name;
    if (name === 'packets') setDockTab('packets');
    if (name === 'devices') setDockTab('devices');
    apply();
    if (remember) write(KEY_TAB, name);
    if (hash) { try { win.history.replaceState(null, '', name === 'plots' ? win.location.pathname + win.location.search : '#' + name); } catch { /* a file: address */ } }
    return true;
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.tab));
    t.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      show(next.dataset.tab); next.focus();
    });
  });
  along.checked = read(KEY_ALONG, '1') !== '0';
  along.addEventListener('change', () => { write(KEY_ALONG, along.checked ? '1' : '0'); apply(); });

  // Measure tab: what to open
  for (const b of doc.querySelectorAll('#measureTools [data-view]')) b.addEventListener('click', () => openView(b.dataset.view));
  $('#measureCompare').addEventListener('click', () => { openView('boards'); setDockTab('compare'); });
  $('#measureSelfTest').addEventListener('click', () => { show('settings'); $('#stab-diag')?.click(); });

  // "I want to" shortcuts that open a tab; the decoding and scanning ones are the page's own and bring the plots back
  for (const b of doc.querySelectorAll('.task')) b.addEventListener('click', () => {
    const t = TASKS[b.dataset.task]; if (!t) return;
    show(t.tab); if (t.view) openView(t.view); if (t.dock) setDockTab(t.dock);
  });
  for (const b of doc.querySelectorAll('.preset')) b.addEventListener('click', () => { if (tab !== 'plots' && tab !== 'packets') show('plots'); });

  // sidebar cards fold, and stay as they were left
  let folded = {}; try { folded = JSON.parse(read(KEY_CARDS, '{}')) || {}; } catch { folded = {}; }
  for (const card of doc.querySelectorAll('.sidecard[data-card]')) {
    const head = card.querySelector('.cardhead'); if (!head) continue;
    const set = on => { card.classList.toggle('folded', on); head.setAttribute('aria-expanded', String(!on)); };
    set(!!folded[card.dataset.card]);
    head.addEventListener('click', () => { const on = !card.classList.contains('folded'); set(on); folded[card.dataset.card] = on; write(KEY_CARDS, JSON.stringify(folded)); });
  }

  // the sidebar sticks under the top bar, whatever height that wraps to; hiding the sidebar gives the plots its width
  const bar = $('#sourcebar');
  const measure = () => doc.documentElement.style.setProperty('--topbar-h', bar.offsetHeight + 'px');
  measure();
  if (win.ResizeObserver) new win.ResizeObserver(measure).observe(bar);
  $('#stripToggle').addEventListener('click', () => win.setTimeout(onLayout, 0));

  // an address may also name a part of the Firmware tab (#hardware, #sniffer…): that opens the tab, and the tab opens the part
  const inFirmware = hash => { const id = String(hash || '').replace(/^#/, ''); return !!id && !!doc.getElementById?.(id)?.closest?.('#fwPage'); };
  const fromAddress = () => tabFromHash(win.location.hash) || (inFirmware(win.location.hash) ? 'firmware' : null);
  win.addEventListener('hashchange', () => { const t = fromAddress(); if (t) show(t, { hash: false }); });
  // the address first, then the tab chosen in Settings ("Open on"), then the tab the page was left on
  show(fromAddress() || read(KEY_START, '') || read(KEY_TAB, 'plots'), { remember: false, hash: false }) || show('plots', { remember: false, hash: false });
  return { show, tab: () => tab };
}
