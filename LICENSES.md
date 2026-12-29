# Licences in this repository

The top-level licence is the **GNU General Public License, version 3**
(**GPL-3.0-only**; see [`LICENSE`](LICENSE)). Copyright © 2026 LC Linkous.

| What | Where | Licence | Why |
|---|---|---|---|
| ESP-SDR serial client | `web/js/device/espsdr.js` (and the frozen copy in `web/classic/`) | **GPL-3.0-or-later** | Adapted from espsdr-demo's `radio.js`, which contains portions from [ESPARGOS/esp-web-sdr](https://github.com/ESPARGOS/esp-sdr) (GPL-3.0-or-later). It keeps the licence it arrived with. |
| Browser flasher | `web/flasher/` (`flasher.js`, `md5.js`) | **Apache-2.0**, © 2026 Lauren Linkous | Adapted from the author's own fox-bench flasher, which is published under Apache-2.0; kept under it so the two can share fixes. See `web/flasher/NOTICE`. |
| esptool-js 0.7.0 (Espressif), which bundles pako 2.1.0 | `web/flasher/vendor/esptool-js/` | **Apache-2.0** (pako: MIT AND Zlib) | Vendored unchanged; the page loads no code from a CDN. |
| ESP-SDR, modified | `firmware/sdr-xw/` (the whole directory) | **GPL-3.0-or-later** | A copy of ESPARGOS's [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) at one commit, with this project's changes to it. It is ESP-SDR's authors' work and keeps their licence, their `LICENSE` file and their notices; this project's changes inside it are offered under the same licence so that upstream can use them. `firmware/sdr-xw/UPSTREAM.md` says what was copied, `firmware/sdr-xw/CHANGES.md` what was changed. |
| Firmware images | built by CI, published as releases, described in `firmware/` | per image: see `firmware/LICENSE` | The two receiver images are ESP-SDR, **GPL-3.0-or-later**: the stock one is built from ESPARGOS's repository unchanged, the other from `firmware/sdr-xw/`. The signal source (`firmware/sigsrc/`), the sniffer (`firmware/sniffer/`) and the test tone (`firmware/tone/`) are this project's own, **GPL-3.0-only**. No binaries are stored. |
| Everything else | the rest, including `web/classic/`, `tests/`, `tools/`, `fixtures/`, `hardware-log/` and the documents | **GPL-3.0-only**, © 2026 LC Linkous | Original work (much of it first written for [espsdr-demo](https://github.com/interactive-hardware-interfacing/espsdr-demo) by the same author, copied here by the copyright holder). |

Files that carry an `SPDX-License-Identifier` line say the same thing in
machine-readable form. A file without one is covered by the row it falls
under in the table.

Apache-2.0 code may be combined into a GPLv3 work, so the flasher does not
change the licence of the whole.

## How the two fit together

GPL-3.0-or-later code may be used under GPL version 3, so the combination of
`ya-esp32-sdr.js` with the rest of the project is a single work under **GPLv3**.
There is no longer a split between incompatible licence versions: the project
as a whole can be copied, modified and redistributed under the terms in
`LICENSE`.

"-only" for the author's own files means version 3 and not automatically any
later version the Free Software Foundation may publish. The copyright holder
can widen that to "or later" at any time; it cannot be narrowed again for
copies already released.

## History

Through v1.0.0 (commit `bebb456`, 5 December 2026) the author's files were
**GPL-2.0-only** while `ya-esp32-sdr.js` was GPL-3.0-or-later, an intentional and
documented incompatibility that kept the combined work from being
redistributed. The author's files were relicensed to GPL-3.0-only by the
copyright holder in the change that introduced this version of the file.
Copies obtained before that change remain under the terms they were
published with.

## ESP-SDR in this repository

The receiver firmware is ESPARGOS's [ESP-SDR](https://github.com/ESPARGOS/esp-sdr)
(GPL-3.0-or-later). Two parts of this repository come from it:

- `firmware/sdr-xw/` is a copy of its source at one commit with this
  project's changes, as the table says. The copy leaves out one thing ESP-SDR
  itself only links to: Espressif's esp-dsp library (Apache-2.0), fetched at
  build time.
- `web/js/device/espsdr.js` contains adapted portions of ESPARGOS's browser
  client, noted above.

[`PROTOCOL.md`](PROTOCOL.md) records which upstream commit the page's protocol
baseline was taken from. The web fonts are loaded from Google Fonts at run
time and are not redistributed.

## For contributors

Contributions are accepted under GPL-3.0-only unless a file's header says
otherwise. Code taken or adapted from another project must name its source
and licence in the file header and in the table above.
