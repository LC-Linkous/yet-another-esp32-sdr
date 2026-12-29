// SPDX-License-Identifier: GPL-3.0-only
// How the page looks: tone (dark, light, sepia), contrast (soft, standard,
// high), text size, font and motion. Loaded as a plain script in the <head> of
// every page, before the stylesheet paints, so a page never flashes the wrong
// colours first. With nothing chosen the page follows the computer: its light
// or dark setting, and its "more contrast" / "less contrast" setting.
(function () {
  var P = 'ya-esp32-sdr.', root = document.documentElement;
  var CHOICES = { theme: ['system', 'dark', 'light', 'sepia'], contrast: ['system', 'soft', 'standard', 'high'], textSize: ['small', 'normal', 'large'], font: ['page', 'system'], motion: ['system', 'reduce'] };
  var mem = {};   // choices made while storage is off: they last for this visit
  var DEFAULTS = { theme: 'system', contrast: 'system', textSize: 'normal', font: 'page', motion: 'system' };
  function get(k) { var v = null; try { v = window.localStorage.getItem(P + k); } catch (e) { /* storage off: the defaults */ } if (mem[k]) v = mem[k]; return CHOICES[k].indexOf(v) >= 0 ? v : DEFAULTS[k]; }
  function mq(q) { try { return !!window.matchMedia && window.matchMedia(q).matches; } catch (e) { return false; } }
  /** What is chosen, as stored ("system" where the computer decides). */
  function chosen() { var o = {}; for (var k in CHOICES) o[k] = get(k); return o; }
  /** What that comes to on this computer right now. */
  function resolved() {
    var c = chosen();
    return { theme: c.theme === 'system' ? (mq('(prefers-color-scheme: light)') ? 'light' : 'dark') : c.theme,
      contrast: c.contrast === 'system' ? (mq('(prefers-contrast: more)') ? 'high' : mq('(prefers-contrast: less)') ? 'soft' : 'standard') : c.contrast,
      textSize: c.textSize, font: c.font, motion: c.motion === 'system' ? (mq('(prefers-reduced-motion: reduce)') ? 'reduce' : 'full') : 'reduce' };
  }
  function apply() {
    var r = resolved();
    root.dataset.theme = r.theme; root.dataset.contrast = r.contrast; root.dataset.text = r.textSize; root.dataset.font = r.font; root.dataset.motion = r.motion;
    try { window.dispatchEvent(new Event('ya-look')); } catch (e) { /* very old browser: nothing listens */ }
    return r;
  }
  function set(k, v) { if (!CHOICES[k] || CHOICES[k].indexOf(v) < 0) return false; try { window.localStorage.setItem(P + k, v); delete mem[k]; } catch (e) { mem[k] = v; } apply(); return true; }
  window.yaLook = { CHOICES: CHOICES, DEFAULTS: DEFAULTS, chosen: chosen, resolved: resolved, apply: apply, set: set };
  apply();
  try { ['(prefers-color-scheme: light)', '(prefers-contrast: more)', '(prefers-contrast: less)', '(prefers-reduced-motion: reduce)'].forEach(function (q) { window.matchMedia(q).addEventListener('change', apply); }); } catch (e) { /* no live updates; applied at load */ }
})();
