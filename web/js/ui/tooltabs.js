// SPDX-License-Identifier: GPL-3.0-only
/**
 * The Firmware page's tabbed cards: one pane shown at a time, the others kept
 * (and kept working: connected, or writing a board) while hidden. A tab shows
 * a dot while a given element in its pane is showing: the Disconnect button
 * of a tool, the progress bar of a flash. The tab is remembered under `key`,
 * and a link to #<pane id> opens it.
 */
export function initToolTabs(root, { key, busy }) {
  const tabs = [...root.querySelectorAll('[role="tab"]')], pane = t => document.getElementById(t.dataset.pane);
  function show(id, focus = false) {
    const tab = tabs.find(t => t.dataset.pane === id); if (!tab) return false;
    for (const t of tabs) { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; pane(t).hidden = !on; }
    if (focus) tab.focus();
    try { localStorage.setItem(key, id); } catch { /* private mode: not remembered */ }
    return true;
  }
  const list = root.querySelector('[role="tablist"]');
  list.addEventListener('click', e => { const t = e.target.closest('[role="tab"]'); if (t) show(t.dataset.pane); });
  list.addEventListener('keydown', e => {
    const i = tabs.indexOf(document.activeElement); if (i < 0) return;
    const to = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); show(tabs[to].dataset.pane, true); }
  });
  // busy dots
  for (const t of tabs) {
    const off = pane(t).querySelector(busy), dot = t.querySelector('.dot'); if (!off || !dot) continue;
    const sync = () => { dot.hidden = off.hidden; }; new MutationObserver(sync).observe(off, { attributes: true, attributeFilter: ['hidden'] }); sync();
  }
  const fromHash = () => { const id = location.hash.slice(1); if (id && show(id)) root.scrollIntoView({ block: 'start' }); };
  window.addEventListener('hashchange', fromHash);
  let remembered = null; try { remembered = localStorage.getItem(key); } catch { /* not available */ }
  if (!(location.hash && show(location.hash.slice(1)))) show(remembered) || show(tabs[0].dataset.pane);
  return { show };
}
