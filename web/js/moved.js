// SPDX-License-Identifier: GPL-3.0-only
// The project was called espsdr-web until December 28, 2026. What a browser
// remembered under the old name (theme, layout, settings, saved filters,
// baselines) is copied to the new name once, so nothing resets. The old
// entries are left where they are. Loaded as a plain script at the top of
// every page, before anything reads a setting.
(function () {
  try {
    var NEW = 'ya-esp32-sdr.', store = window.localStorage;
    if (store.getItem(NEW + 'moved')) return;
    var keys = []; for (var i = 0; i < store.length; i++) keys.push(store.key(i));
    keys.forEach(function (k) {
      var m = /^espsdr(?:-web)?\.(.+)$/.exec(k);
      if (m && store.getItem(NEW + m[1]) === null) store.setItem(NEW + m[1], store.getItem(k));
    });
    store.setItem(NEW + 'moved', '1');
  } catch (e) { /* storage is off: nothing was remembered, nothing to move */ }
})();
