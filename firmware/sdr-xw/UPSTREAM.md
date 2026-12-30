# Where this source comes from

This directory is a copy of **ESP-SDR**, the firmware by ESPARGOS that turns
an ESP32's own radio into a receive-only SDR, with a small number of changes
made by the yet-another-esp32-sdr project. ESP-SDR is not this project's
work. This file says exactly what was copied and how the copy is kept honest;
[CHANGES.md](CHANGES.md) lists every change made to it.

## The original

| | |
|---|---|
| Project | ESP-SDR, by ESPARGOS |
| Authors | Florian Euchner, Zoltan Doczi, 14sea and the other contributors named in [README.md](README.md#contributors) and in the original's history |
| Repository | <https://github.com/ESPARGOS/esp-sdr> |
| Commit copied | `3ab3b65bb62f2d9427ee33c2c3b627427e729294` (November 16, 2026, "Fix capture clock stalls on C5 and C61") |
| Copied on | December 29, 2026 |
| License | GNU General Public License, version 3 or (at your option) any later version. [LICENSE](LICENSE) is their file, unchanged. |
| Project page | <https://espargos.net/espsdr/> |

The copy is every file ESP-SDR tracks at that commit: all eleven firmware
profiles, the documentation, their tests and their build tools. Their git
history is not here. It is in their repository, and the commit above is the
way back to it.

## What is theirs and what is not

- **Everything in this directory is ESP-SDR's**, byte for byte, except the
  files named in the next two points.
- **Ten of their files are changed and three files are added.**
  [CHANGES.md](CHANGES.md) names each one. Every changed file says so in its
  first lines, with the date.
- **Three files are this project's records, not source**: this file,
  `CHANGES.md` and `upstream-files.json`.

Their `.github/workflows/` and `.gitmodules` are kept because they are part
of the commit, but nothing acts on them here: GitHub and git read those files
only at the top of a repository.

## What is not stored here

| | | |
|---|---|---|
| `components/esp-dsp` | Espressif's DSP library, Apache-2.0. ESP-SDR includes it as a git submodule at commit `a53a0756833c045311ea1d79a2badf495cdfde4c`. | `python firmware/fetch_esp_dsp.py` fetches exactly that commit into place. git ignores the result. |
| ESP-IDF | Espressif's SDK, Apache-2.0. | Each profile in [firmware-targets.json](firmware-targets.json) names the ESP-IDF commit it must be built with. |

## Later ESP-SDR commits taken

The copy starts from one commit and does not follow ESP-SDR's branch. Where a
later fix of theirs is needed it is taken by itself and listed in
`CHANGES.md` like any other change, with their commit named.

| Taken | ESP-SDR commits | What |
|---|---|---|
| December 30, 2026 | `4cd7b56`, `18edfec` (both December 27, 2026) | Manual gain could differ from the index reported, on the C5, C6, C61, C2, H2 and the original ESP32. `CHANGES.md`, change 9 |

Not taken, as of ESP-SDR's `1e8715f` (December 28, 2026): `b0c24f9`
(capture timing, `CAPPHASE`), `18ffbbc` (C61 buffer), `abc7fcc` (S31), and
two documentation commits.

## How the copy is checked

1. **`upstream-files.json`** holds a SHA-256 of every file ESP-SDR has at the
   commit. `node tools/xw_source.mjs` (and `tests/sdrxw_source_test.mjs`, which
   runs with the other tests) checks, with no network, that every upstream
   file is present, that each is identical to upstream's unless it is listed
   as changed, and that nothing else has appeared in the directory.
2. **Against ESPARGOS's repository.** The firmware workflow checks ESP-SDR
   out at the commit and requires the recorded hashes to be its files'
   hashes (`node tools/xw_source.mjs --verify <checkout>`), then repeats
   check 1. So the 157 unchanged files are proven to be theirs, and the ones
   that differ are exactly those `CHANGES.md` lists. A build is published
   only if that passes.
3. **Their own tests** (`python3 -m unittest discover -s tests`) are run on
   this copy by the same workflow and by `sh firmware/test/run.sh`. All 59
   pass.

## Building it

```sh
python firmware/fetch_esp_dsp.py          # once
cd firmware/sdr-xw
# with the ESP-IDF commit firmware-targets.json names for the chip checked out, installed and exported:
idf.py -B build-c5 -DIDF_TARGET=esp32c5 -DSDKCONFIG=build-c5/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.esp32c5 build
idf.py -B build-c5 -p <port> flash
```

That is ESP-SDR's own procedure ([README.md](README.md#build-and-flash)),
unchanged. `python tools/build_firmware.py --profile esp32c5 --version local
--output <a new directory>` makes the same release files the workflow makes;
it refuses to run with any ESP-IDF commit but the pinned one.

The build stamps a revision into the image, which the board reports in answer
to `VERSION?`. In this copy that is **the commit of this repository**, with
`-dirty` added if tracked files had uncommitted changes when it was built.

The workflow builds and publishes four profiles: ESP32-C3, ESP32-C5,
ESP32-C6 and ESP32-S3. The other profiles are here as ESP-SDR has them and
have not been built with this project's changes.

## Taking a newer ESP-SDR

1. Check out the new upstream commit somewhere.
2. Take the difference between the old commit and the new one in their
   repository, and apply it to this directory. Only the ten changed files
   can conflict; settle those by hand, keeping the changes `CHANGES.md`
   describes.
3. Keep the three records.
4. `node tools/xw_source.mjs --write <checkout>` rewrites
   `upstream-files.json`; `--verify <checkout>` must then pass.
5. Update the commit and dates in this file, in `firmware/index.json` (both
   receiver images), in `firmware/PROVENANCE.md` and in
   `tools/upstream_watch.json`, and add an entry to `CHANGES.md`.

`tools/upstream_watch.mjs` reports monthly when ESP-SDR has moved.

## License of this directory

All of it, ESP-SDR's source and this project's changes to it alike, is under
the GNU General Public License, version 3 or (at your option) any later
version. That is ESP-SDR's license, and the changes are offered under the
same terms so that ESPARGOS can take any of them back. The rest of the
yet-another-esp32-sdr repository is GPL-3.0-only; that does not apply here.

## This is not ESPARGOS's build

A board flashed from this directory runs a modified ESP-SDR. A problem seen
with it is this project's to look into first:
<https://github.com/LC-Linkous/yet-another-esp32-sdr/issues>. The unmodified
firmware is ESPARGOS's own, and this project also builds it unchanged as the
`sdr-stock` image for comparison.
