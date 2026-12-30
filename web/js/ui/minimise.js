// SPDX-License-Identifier: GPL-3.0-only
/**
 * Minimize: any panel with a header can be folded down to that header when it
 * is not being used, and comes back with one click. Which panels are folded
 * is remembered in the browser. Nothing inside a folded panel stops working:
 * captures, decoding and recording go on, it is only not shown.
 */
const KEY = 'ya-esp32-sdr.minimised';
const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
const write = list => { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* not remembered */ } };

/** The name a panel is remembered by: its id, else its heading. */
export const panelName = panel => panel.id || panel.querySelector('.panelhead h2')?.textContent.trim() || '';

/**
 * Adds a Minimize button to every `.panel` that has a `.panelhead`.
 * @param onChange called after a panel is folded or unfolded (canvases inside need a redraw when they come back)
 */
export function initMinimise(root = document, onChange = () => {}) {
  let folded = read();
  const set = (panel, btn, min) => {
    panel.classList.toggle('minimised', min);
    btn.textContent = min ? 'Restore' : 'Minimize'; btn.setAttribute('aria-expanded', String(!min));
    btn.title = min ? 'Show this panel again' : 'Fold this panel down to its title. It keeps working; it is only not shown.';
  };
  for (const panel of root.querySelectorAll('.panel')) {
    const head = panel.querySelector(':scope > .panelhead'), name = panelName(panel); if (!head || !name) continue;
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'small minbtn';
    set(panel, btn, folded.includes(name));
    btn.addEventListener('click', () => {
      const min = !panel.classList.contains('minimised'); set(panel, btn, min);
      folded = min ? [...folded.filter(n => n !== name), name] : folded.filter(n => n !== name); write(folded); onChange(panel, min);
    });
    head.appendChild(btn);
  }
}
