// SPDX-License-Identifier: GPL-3.0-only
/**
 * The dark / light button in the top bar, shared by every page. It is the
 * quick switch; the fuller choice (sepia, contrast, following the computer)
 * is on the tool's Settings tab. Both go through window.yaLook (js/look.js),
 * which the page's <head> loads before first paint.
 */
export function initTheme(btn) {
  const look = window.yaLook;
  const show = () => {
    const light = document.documentElement.dataset.theme !== 'dark';   // sepia is a light tone
    btn.textContent = light ? 'Dark theme' : 'Light theme';
    btn.setAttribute('aria-pressed', String(light));
  };
  btn.addEventListener('click', () => { look?.set('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); show(); });
  window.addEventListener('ya-look', show);
  show();
}
