# Firmware provenance

Where each firmware image comes from, what was changed, and when. Add to
this file in the same commit as any change it describes. Nothing here is
reconstructed after the fact.

## sdr-stock: stock ESP-SDR

| | |
|---|---|
| Upstream | [ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) |
| Commit | `3ab3b65bb62f2d9427ee33c2c3b627427e729294` (November 16, 2026, "Fix capture clock stalls on C5 and C61") |
| License | GPL-3.0-or-later |
| Changes | **None.** CI checks the commit out and builds it with upstream's own `tools/build_firmware.py`, with the ESP-IDF commit upstream pins for each target in its `firmware-targets.json`. |
| Copy in this repository | Not used for this image: the build fetches the commit from ESPARGOS's repository. (The copy in `firmware/sdr-xw/` is the same commit with changes, and builds the other receiver image.) |
| Targets built | ESP32-C3, ESP32-C5, ESP32-C6, ESP32-S3 (four of the eleven profiles upstream defines) |
| Why it exists | To prove the build and flash pipeline on firmware whose behavior is already known: every board that takes this image should still match `fixtures/protocol_baseline.json`. |

The build stamps the upstream revision into the image; the board reports it
in answer to `VERSION?`. `tools/firmware_check.mjs` refuses to publish a
build whose stamped revision is not the pinned commit or is marked dirty.
(For `sdr-xw`, below, the stamp is the commit of this repository that was
built, and the same refusal applies.)

## sdr-xw: SDR receiver, ya-esp32-sdr build

| | |
|---|---|
| Source | `firmware/sdr-xw/` in this repository: a copy of [ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) at commit `3ab3b65bb62f2d9427ee33c2c3b627427e729294`, the same commit as `sdr-stock`, with this project's changes. Copied on December 29, 2026. Until then the build fetched upstream and applied patches kept here; those patch files are gone, and nothing is applied at build time. |
| Whose work | ESP-SDR's authors'. `firmware/sdr-xw/README.md` is their README and names them; `firmware/sdr-xw/LICENSE` is their license file. This project's part is the changes. |
| License | GPL-3.0-or-later (ESP-SDR's), for the whole directory. The changes are a modification of ESP-SDR and carry the same license; Copyright (C) 2026 LC Linkous for the added lines. |
| Changes | Listed one by one, with the files each touched, in `firmware/sdr-xw/CHANGES.md`. In short: optional commands whose names start with `XW_` (capture details, board health and a stored label, waiting for a signal, captures at a chosen time or on a pin), five capability words at the end of three `CAPS` replies, two build profiles for boards with a USB-to-serial chip, a section in `docs/protocol.md`, and a notice at the top of each changed file. |
| What was copied | Every file ESP-SDR tracks at the commit (172). 157 are byte for byte theirs, 15 are changed, 5 are added. Four of the 15 are changed only by taking ESP-SDR's own later fix for manual gain (their commits `4cd7b56` and `18edfec`, change 9). `firmware/sdr-xw/upstream-files.json` holds a SHA-256 of each upstream file. Not copied: their git history, and Espressif's esp-dsp, which ESP-SDR links as a submodule and the build fetches at the pinned commit. |
| How that is checked | Offline by `tools/xw_source.mjs` and `tests/sdrxw_source_test.mjs` against the hashes. In the firmware workflow, upstream is fetched from ESPARGOS's repository and the recorded hashes must be its files' hashes before anything is published: the unchanged files are theirs, and the ones that differ are exactly those the change log lists. ESP-SDR's own 59 tests are run on the copy. |
| Marked as changed | At the top of every changed file and of the directory's README, in the image's name and summary on the Firmware page, in the release notes, and in `docs/protocol.md` inside the directory. The board reports the commit of **this** repository as its revision, so it cannot be taken for an ESPARGOS build. |

## sniffer

| | |
|---|---|
| Source | `firmware/sniffer/` in this repository |
| License | GPL-3.0-only, Copyright (C) 2026 LC Linkous |
| Derived from | Nothing. Written for this project against ESP-IDF's public headers at the commit upstream pins (`25fe69f`): `esp_wifi.h` (promiscuous receive), NimBLE's `ble_gap_disc`, `esp_ieee802154.h` (receive). No ESP-SDR code, and none of its private PHY calls. |
| Consulted while writing | ESP-IDF's `examples/bluetooth/nimble/blecent` (scan parameters) and `examples/ieee802154/ieee802154_cli` (promiscuous receive), read, not copied. ESP-SDR's `main/targets/esp32c3/receiver.c` showed that Wi-Fi mode NULL with promiscuous on allows `esp_wifi_set_channel`; that is a fact about the ESP-IDF API, no code was taken. |
| Build tools borrowed | As for `sigsrc`: upstream's export and collect tools package the build. |

## tone: test tone

| | |
|---|---|
| Source | `firmware/tone/` in this repository |
| License | GPL-3.0-only, Copyright (C) 2026 LC Linkous |
| Derived from | Nothing. Written for this project against ESP-IDF's public `esp_phy_cert_test.h` at the commit upstream pins (`25fe69f`). No ESP-SDR code and none of its private PHY calls: only the documented functions `esp_phy_rftest_config`, `esp_phy_rftest_init`, `esp_phy_wifi_tx_tone`, `esp_phy_bt_tx_tone`, `esp_phy_wifi_tx`, `esp_phy_ble_tx`, `esp_phy_test_start_stop`, `esp_wifi_power_domain_on`. |
| Consulted while writing | ESP-IDF's `examples/phy/cert_test` (Apache-2.0) for the order of the set-up calls, the use of a task for the packet functions, and its `sdkconfig.defaults`. Read, not copied. |
| Linked into the image | ESP-IDF (Apache-2.0) and Espressif's binary RF test library (`librftest`), enabled by `CONFIG_ESP_PHY_ENABLE_CERT_TEST` for this image only. |

## sigsrc: signal source

| | |
|---|---|
| Source | `firmware/sigsrc/` in this repository |
| License | GPL-3.0-only, Copyright (C) 2026 LC Linkous |
| Derived from | Nothing. Written for this project against ESP-IDF's public headers at the commit upstream pins (`25fe69f`): `esp_wifi.h`, `esp_ieee802154.h`, NimBLE's `ble_gap`, `usb_serial_jtag.h`, `esp_partition.h`. No ESP-SDR code, and none of its private PHY calls. |
| Consulted while writing | ESP-IDF's own examples for the order of initialisation (`examples/wifi/espnow`, `examples/bluetooth/nimble/bleprph`), read, not copied. |
| Build tools borrowed | Upstream ESP-SDR's `tools/export_web_firmware.py` and `tools/collect_firmware.py` are run in CI to package the build into the same manifest format as the stock image. They are tools run on the output; nothing of theirs is in the image. |
| Linked into the image | ESP-IDF (Apache-2.0) and its Wi-Fi, Bluetooth and 802.15.4 libraries, as in any ESP-IDF application. |

## Ideas and inspiration (no code taken)

| What | From | Used for |
|---|---|---|
| Flashing from the page with a vendored esptool-js | the author's own [fox-bench](https://github.com/LC-Linkous/fox-bench) `flasher/` (Apache-2.0) | `web/flasher/` here is adapted from it |
| A browser firmware installer driven by a manifest of parts and offsets | ESPARGOS's installer at espargos.net and upstream's `tools/export_web_firmware.py` manifest format | The Firmware page reads the manifest upstream's tools write, unchanged |

## Log

| Date | Image | What |
|---|---|---|
| 2026-12-29 | sdr-xw | **First build from the copy in the repository** (18:42 UTC, by the workflow, from commit `37d12ab`), for the ESP32-C3, C5, C6 and S3. The check that the copy is ESP-SDR at the pinned commit plus the listed changes passed, and the build published. It is the first ESP-IDF build of timed capture (change 4), of the fix for ESP-SDR's tests (change 5) and of the notices (change 6). The board now reports this repository's commit as its revision. Changes 4 and 5 not yet run on a board. |
| 2026-12-29 | sdr-xw | **ESP-SDR's source brought into the repository** (`firmware/sdr-xw/`), at the same commit, with the four existing changes applied, so that the image is built here and every change is an ordinary, reviewable edit beside a change log. Running ESP-SDR's own tests on it for the first time showed 11 of 59 failing since the first change; fixed (change 5), and the five capability words moved to the end of `CAPS`. Notices added to every changed file (change 6). Built the same day: see the line above. |
| 2026-12-27 | tone | After a flashed board answered nothing: the console now starts before the RF test set-up (which runs in its own task and is reported by `STATUS?`), ESP-IDF's console is on the USB port so a crash prints its panic text, and settings in a new `xwcfg` partition let it start by itself at power-up and repeat (`AUTOSTART`, `REPEAT`, `SAVE`, `DEFAULTS`). Protocol 2. |
| 2026-12-22 | sigsrc, tone, sniffer | Serial output: transmit buffer raised to 4096 bytes and lines written in pieces of 256, after a board showed that replies over 256 bytes were dropped whole. |
| 2026-12-22 | sdr-xw | Patch revised after its first run on three chips: the gain index is taken from bits 20..26; bit 27, a flag the chips set while a signal arrives, is counted separately (`XW2` line). |
| 2026-12-27 | sdr-xw | Third patch written: gated capture (`XW_GATE`). Run on a PC against stand-ins (hits, time limit, host stop, failures, arguments). Not yet built or run. |
| 2026-12-27 | sdr-xw | Second patch written: board health and a stored label (`XW_HEALTH?`, `XW_LABEL`). Run on a PC against stand-ins, with and without a temperature sensor. Not yet built or run. |
| 2026-12-22 | all but tone | ESP32-C6 added to the chips each image is built for. |
| 2026-12-08 | tone | First version written: carrier by frequency or channel, Wi-Fi and BLE test packets, automatic stop. Run on a PC against a stand-in. Not yet built or run. |
| 2026-12-08 | sdr-xw | Patch written against the pin: capture details (`XW_META`). Shared code compiled on a PC against stand-in headers. Not yet built or run. |
| 2026-12-08 | sniffer | First version written: Wi-Fi monitor, passive BLE scan, 802.15.4 receive, one line per frame. Not yet built or run. |
| 2026-12-08 | sigsrc | First version written: BLE, 802.15.4, experimental Wi-Fi, settings partition, serial commands. Not yet built or run. |
| 2026-12-07 | sdr-stock | Directory, build workflow and Firmware page added. Pinned to `3ab3b65`, built unmodified. |
| 2026-12-08 | sdr-stock | First build by the workflow (04:20 UTC), published as release `firmware-sdr-stock-3ab3b65`. Flashed to an ESP32-C5 from the Firmware page; the board reports the pinned revision with the new build timestamp and behaves as ESPARGOS's build did (`hardware-log/xiao-esp32-c5-selftest-20261208-043008.json`). |
| 2026-12-08 | sdr-stock | Flashed to the ESP32-C3 and ESP32-S3 from the Firmware page with the same result (`hardware-log/esp32-c3-selftest-20261208-044700.json`, `hardware-log/xiao-esp32-s3-selftest-20261208-045115.json`). The build and flash pipeline is proven on all three chips. |
