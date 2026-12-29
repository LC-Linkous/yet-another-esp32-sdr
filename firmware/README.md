# firmware/

The firmware side of yet-another-esp32-sdr: the images the project builds, where they
come from, and the source of the ones written here.

| File | What |
|---|---|
| `index.json` | The images: id, what each is, its licence, its source, which chips it is built for, and the release it is published as. The build workflow and the Firmware page both read it. |
| `PROVENANCE.md` | Per image: upstream, commit, licence, what was changed. Updated in the same commit as any change. |
| `fetch_esp_dsp.py` | Fetches Espressif's esp-dsp at the commit ESP-SDR pins, for a build of `sdr-xw/`. |
| `LICENSE` | Which licence covers which image. |

## How an image gets from here to a board

1. **Build.** `.github/workflows/firmware.yml` (Actions tab → *Build firmware* → Run workflow; it also runs when `index.json` changes). For `sdr-stock` it checks out the pinned upstream commit and the ESP-IDF commit upstream pins per target, builds each profile with upstream's `tools/build_firmware.py`, and collects them with upstream's `tools/collect_firmware.py`. For `sdr-xw` it builds the copy in `sdr-xw/` the same way, after checking that the copy is upstream plus the recorded changes. `tools/firmware_check.mjs` then checks the set.
2. **Publish.** The set (binaries, `manifest.json`, `build.json`) is attached to a GitHub release named in `index.json`, as one `.tar.gz`.
3. **Serve.** The Pages deploy downloads each release into `web/firmware/<path>/` before uploading the site, so the page fetches binaries from its own origin. If a release does not exist yet the site still deploys and the image's card says it has not been built.
4. **Flash.** The tool's Firmware tab (`web/index.html#firmware`): pick the board's port, the chip is detected, the matching build is checked against the SHA-256 in the manifest, written and verified, and the board is reset.

Binaries are never committed.

## Source in this directory

`sigsrc/`: the signal source, this project's own firmware (GPL-3.0-only). See
`sigsrc/README.md`.

`sniffer/`: the reference receiver on the chip's own radios, also this
project's own (GPL-3.0-only). See `sniffer/README.md`.

`tone/`: the test tone, on Espressif's published RF test functions, also
this project's own (GPL-3.0-only). See `tone/README.md`.

`sdr-xw/`: **ESPARGOS's ESP-SDR, modified.** A copy of its source at the
pinned commit with this project's additions, built as this project's build of
the receiver. It is their work, under their licence (GPL-3.0-or-later).
`sdr-xw/UPSTREAM.md` says exactly what was copied and how the copy is checked;
`sdr-xw/CHANGES.md` is the change log, one entry per change; `sdr-xw/README.md`
is ESP-SDR's own README with a note on top.

## Building the receiver yourself

```sh
python firmware/fetch_esp_dsp.py     # once: the one library the copy does not store
cd firmware/sdr-xw
idf.py -B build-c5 -DIDF_TARGET=esp32c5 -DSDKCONFIG=build-c5/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.esp32c5 build
```

with the ESP-IDF commit `sdr-xw/firmware-targets.json` names for the chip.
More in `sdr-xw/UPSTREAM.md`.

## Testing without a board

`test/`: a stand-in for ESP-IDF (`fake_idf/`) that lets the signal source and
the sniffer be compiled and run on a PC, and the tests that do so
(`sh firmware/test/run.sh`). The same script runs `test/sdrxw_host.c`, this
project's test of its additions to the receiver, and ESP-SDR's own tests on
the copy in `sdr-xw/`. See
the manual (`docs/manual.md`, appendix C) for what this covers and what only
a board can show.

## Planned

Nothing else has a card yet. Next in the plan: a test tone and gain-table
calibration, then triggered capture and on-chip decimation as research. See `PROVENANCE.md` and the changelog.
