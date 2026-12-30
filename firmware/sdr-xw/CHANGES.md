# Changes made to ESP-SDR in this copy

The change log of this directory. It starts from ESPARGOS/esp-sdr at commit
`3ab3b65bb62f2d9427ee33c2c3b627427e729294` (see [UPSTREAM.md](UPSTREAM.md)) and
lists every change the yet-another-esp32-sdr project has made since, newest
first. This file is the record: the directory itself is the source that is
built, and nothing is applied to it at build time. Each entry names the files
it touched, and a check requires that those are exactly the files that differ
from ESP-SDR's.

**Rule: a change to any file here gets an entry here, in the same commit.**

## At a glance

| # | Date | What | Files | Run on |
|---|---|---|---|---|
| 10 | 2026-12-30 | Timed captures: the receiver is made ready before the wait | 2 | a PC; not built yet |
| 9 | 2026-12-30 | ESP-SDR's own fix for manual gain (two of their later commits) | 4 | ESP-SDR's tests on a PC; not built yet |
| 8 | 2026-12-30 | A build says which profile it is, not only which chip | 1 | not built yet |
| 7 | 2026-12-30 | Two build profiles for boards with a USB-to-serial chip (Heltec WiFi LoRa 32 V3 and V2) | 3 | not built yet, not run on a board |
| 6 | 2026-12-29 | Notices: every changed file says it was changed | 13 | no behavior to run; built December 29 |
| 5 | 2026-12-29 | ESP-SDR's own tests pass again; capability words moved to the end of `CAPS` | 6 | a PC; built December 29, not yet on a board |
| 4 | 2026-12, late | `XW_WHEN`: capture at a time or on a pin, clocks tied by a wire | 8 | a PC; built December 29, not yet on a board |
| 3 | 2026-12-27 | `XW_GATE`: wait on the board for a signal | 6 | ESP32-C3, C5, C6, S3 (December 28) |
| 2 | 2026-12-27 | `XW_HEALTH?` and `XW_LABEL` | 9 | ESP32-C3, C5, C6, S3 (December 28) |
| 1 | 2026-12-08, revised 12-22 | `XW_META`: capture details | 6 | ESP32-C3, C5, S3 (December 22), C6 (December 28) |

"Run on" is what `hardware-log/README.md` at the top of the repository
records; the reports themselves are there. Changes 1 to 6 are in the build
the workflow made from this directory on December 29, 2026 (18:42 UTC, from
commit `37d12ab` of this repository) for the ESP32-C3, C5, C6 and S3.
Changes 4 and 5 have not run on a board yet. Changes 7 and 8 add two builds that
the workflow has not made yet; changes 9 and 10 are not in any build yet.

What all of them have in common:

- **Names start with `XW_`**, so they cannot collide with a later ESP-SDR
  name.
- **Off unless asked for.** After power-up and after every `INFO` the
  protocol is ESP-SDR's, apart from five extra words at the end of the
  `CAPS` reply.
- **Advertised by three receivers**: ESP32-C3, ESP32-S3 and the C5 family
  (C5, C6, C61). The command code is shared, so the ESP32, C2, H2 and S2
  receivers compile it too, but they do not list the words and have not been
  built with it.
- **No capture code is altered.** The additions sit where the shared code
  hands samples over and where it reads commands.
- **One change is ESP-SDR's own code**, not this project's: change 9, their
  later fix for manual gain.

The commands themselves are documented in
[docs/protocol.md](docs/protocol.md), section "ya-esp32-sdr additions".

## 10. Timed captures: ready before the wait (2026-12-30)

- `XW_AT` and `XW_TRIG` (change 4) waited for their moment and then called
  the receiver's `capture()`. Every receiver's `capture()` begins by making
  the receiver ready. Usually that is nothing. After a retune, or when the
  calibration has gone stale, it is a recalibration that takes milliseconds,
  and the capture began that much after the time or the edge.
- Both commands now make the receiver ready **before** the wait, by calling
  the same `prepare_rx()` every receiver already has. `capture()` then finds
  nothing left to do. Two lines; no capture code is touched.
- What is left: a calibration that goes stale during the wait itself (up to
  10 s for `XW_AT`, 60 s for `XW_TRIG`) is still put right by `capture()`,
  and that capture begins late. The capture's own header says when it was
  really taken, as before.
- Refused arguments, and a pin that is not free, leave the receiver alone.

Checked on a PC by `firmware/test/sdrxw_host.c`, whose made-up receiver now
takes 3.2 ms to get ready when it is not: a timed capture with the receiver
not ready begins within two clock readings of its time, and an edge starts
its capture at once. The delay on real chips has not been measured here; it
was found by reading the code. Not built yet, not run on a board.

Files: `docs/protocol.md`, `main/common/burst_commands.h`.

## 9. ESP-SDR's own fix for manual gain (2026-12-30)

This change is not this project's work. It is two commits ESP-SDR's authors
made on December 27, 2026, after the commit this copy starts from, taken as
they are:

| ESP-SDR commit | Its title | Chips |
|---|---|---|
| `4cd7b56` | C5: rewrite the forced gain index after the force pulse | ESP32-C5 |
| `18edfec` | Fix manual RX gain on ESP32, C2, C6, C61 and H2 | the original ESP32, C2, C6, C61, H2 |

- **What was wrong**, in their words and ours: with `GAIN MANUAL <index>`
  the board could report the index asked for while the radio went on using
  another, usually higher, gain, until the next retune or gain command.
  Levels measured at a fixed gain could be wrong, and so could `XW_GATE`
  with `MAG`, which compares samples with a level.
- **Not affected:** the ESP32-C3 and ESP32-S3, and any chip under automatic
  gain.
- **How it was taken:** the two commits' changes applied to this copy
  without conflict. Three of the four files are then byte for byte
  ESP-SDR's at `18edfec`, apart from the notice line each changed file
  carries. The fourth, the original ESP32's receiver, has only this fix: an
  earlier commit of theirs to the same file (`b0c24f9`, capture timing) is
  not taken.
- **Not taken:** everything else ESP-SDR has added since the pin (capture
  timing with `CAPPHASE`, a smaller C61 buffer, an S31 fix, documentation).
  The copy still starts from `3ab3b65`, and the page is still written
  against that protocol.
- Their test for this (`tests/test_burst_gain.py`) came with it and passes
  here with the rest of their tests.

Not built yet with this in it, and not run on a board: whether it cures
what the C5 and C6 showed is theirs to say, on their boards. Gain steps
measured with the test tone on a C5 or C6 before this are worth doing again.

Files: `main/common/burst_gain.h`, `main/common/rx_gain_force.h`,
`main/targets/esp32/receiver.c`, `tests/test_burst_gain.py`.

## 8. A build says which profile it is (2026-12-30)

- Each build carries a small record of itself: revision, time and profile.
  ESP-SDR fills in the profile with the chip's name, which was right while
  every chip had one profile.
- Change 7 gave two chips a second profile. A build of `esp32s3bridge`
  would have called itself `esp32s3`, and ESP-SDR's exporter refuses a build
  whose record names another profile than the one asked for. So the two new
  builds would have failed at the export step.
- Now the profile is taken from the name of the settings file being built,
  `sdkconfig.defaults.<profile>`, which is how `tools/build_firmware.py`
  already names a profile. When no such file is given it is the chip's name,
  as before, so ESP-SDR's own profiles are unchanged.
- The board reports the same name in `VERSION?`, which is how the page's
  *Check a board* knows a board runs the build for USB-to-serial chips.

Checked with CMake on made-up paths only. Not built yet with ESP-IDF, where
the one open point is whether the settings file's path is visible at that
place in the build; if it is not, the name falls back to the chip's and the
export step fails as before, with nothing published.

Files: `main/CMakeLists.txt`.

## 7. Build profiles for boards with a USB-to-serial chip (2026-12-30)

No code is changed. Two build profiles are added, so that the workflow builds
the receiver for boards whose USB socket does not go to the chip itself.

- `esp32s3bridge`: the ESP32-S3 build with its UART (GPIO 43 and 44)
  starting at 921600 baud. For the Heltec WiFi LoRa 32 V3, whose socket goes
  through a CP2102.
- `esp32bridge`: ESP-SDR's original-ESP32 build with its UART (GPIO 1 and 3)
  starting at 921600 baud, and the crystal's frequency found at start-up.
  For the Heltec WiFi LoRa 32 V2. This project had not built the original
  ESP32 before.
- **Why 921600.** ESP-SDR's UART starts at 2 Mbaud and can be told to switch
  to 1 Mbaud, but only by a command sent at 2 Mbaud. Silicon Labs gives
  921600 as the plain CP2102's fastest rate, so a board behind one hears
  neither. 921600 is inside the range ESP-SDR's own build setting allows.
- **What these builds do not have.** The original ESP32's receiver does not
  list this project's capability words (see above), so a V2 behaves as stock
  ESP-SDR at the slower rate. Nothing is done with the boards' LoRa chip,
  screen or battery circuit; ESP-SDR floats the pins it does not use, and
  that includes the ones wired to those parts.
- `firmware-targets.json` gains the two entries and a line saying it was
  changed. ESP-SDR's own profiles are as they were.

Not built yet: the workflow has not run with these profiles, so whether they
compile is not known. Not run on a board. The crystal setting is an ESP-IDF
option this project has not used before.

Files: `firmware-targets.json`, `sdkconfig.defaults.esp32bridge` (new),
`sdkconfig.defaults.esp32s3bridge` (new).

## 6. Notices (2026-12-29)

- Each of the nine source and documentation files changed below now begins
  with a line saying it was modified from ESP-SDR, by whom and when, and
  pointing here.
- `README.md` begins with a note that this is a modified copy, where the
  original is, and that the README's links to ESPARGOS's viewer and installer
  lead to their unmodified firmware. The rest of the README is theirs,
  unchanged.
- The three added files say they are not part of ESP-SDR, who holds the
  copyright (LC Linkous, 2026) and that they carry ESP-SDR's license.

Files: `README.md`, `docs/protocol.md`, `main/CMakeLists.txt`,
`main/common/burst_capture.h`, `main/common/burst_commands.h`,
`main/common/burst_gpio.c`, `main/common/burst_gpio.h`,
`main/common/xw_health.c`, `main/common/xw_health.h`,
`main/common/xw_when.h`, `main/families/c5_c6_c61/receiver.c`,
`main/targets/esp32c3/receiver.c`, `main/targets/esp32s3/receiver.c`.

## 5. ESP-SDR's own tests pass again (2026-12-29)

Found when the source was brought into this repository and ESP-SDR's tests
were run on it for the first time: 11 of the 59 failed. They had failed since
change 1. Nothing was wrong on a board; the tests compile the shared command
and capture code on a PC, without ESP-IDF, and the additions needed ESP-IDF.

- The additions in `burst_commands.h` are compiled only when ESP-IDF is
  building (`ESP_PLATFORM`, which ESP-IDF defines for every build). On a PC
  the file is as ESP-SDR wrote it.
- `burst_capture.h` reads the clock through one macro, `xw_now_us()`, which
  is `esp_timer_get_time()` on a chip and zero on a PC.
- **The five capability words moved from the start of the `CAPS` reply to
  its end**, in all three receivers. One ESP-SDR test reads the reply into a
  128-byte buffer and looks for ESP-SDR's own words; with five words in front
  they no longer fitted. A client that reads `CAPS` as a list of words, as
  this project's page does, sees no difference.
- `docs/protocol.md` says "at the end of".

For a chip, the compiled code differs from change 4 only in the `CAPS`
strings. Built with ESP-IDF for the four chips on December 29, 2026. Not yet
run on a board.

Files: `docs/protocol.md`, `main/common/burst_capture.h`,
`main/common/burst_commands.h`, `main/families/c5_c6_c61/receiver.c`,
`main/targets/esp32c3/receiver.c`, `main/targets/esp32s3/receiver.c`.

## 4. `XW_WHEN`: choosing when a capture is taken (late December 2026)

About 150 lines of code, most of them in one new file.

- `XW_AT <us> <n> <rate> <16|20>`: one capture, started when the board's
  clock reaches a time. For several boards capturing at the same moment, and
  for aiming a capture at a device that sends at a steady interval.
- `XW_TRIG <pin> <R|F> <timeout_ms> <n> <rate> <16|20>`: one capture, started
  by an edge on a pin; the reply ends with the board's clock at the edge.
- `XW_EDGE <pin> <R|F> <timeout_ms>` and `XW_PULSE <pin> <width_us>`: the
  board's clock at an edge it sees, and at a pulse it sends. With a wire
  between two boards these tie their clocks to a few microseconds.
- One capability word, `XW_WHEN`.
- A pin is used only while ESP-SDR's `GPIO` commands have it free, and is
  given back as it was. One function, `burst_gpio_free()`, is added to
  `burst_gpio.c` for that.
- The edge's time is taken in the pin's interrupt. The commands wait, then
  call the receiver's own `capture()`.

Checked on a PC by `firmware/test/sdrxw_host.c` with a made-up pin and a
clock that runs. Built with ESP-IDF for the four chips on December 29, 2026.
Not yet run on a board.

Files: `docs/protocol.md`, `main/common/burst_commands.h`,
`main/common/burst_gpio.c`, `main/common/burst_gpio.h`,
`main/common/xw_when.h` (new), `main/families/c5_c6_c61/receiver.c`,
`main/targets/esp32c3/receiver.c`, `main/targets/esp32s3/receiver.c`.

## 3. `XW_GATE`: wait on the board for a signal (2026-12-27)

About 90 lines of code.

- `XW_GATE …`: capture again and again without sending, look at each capture
  on the board, and send the first that holds a signal. The test is either
  the size of the samples against a level (`MAG`, for a fixed gain) or the
  chip's own flag on samples taken while a signal arrives (`FLAG`, bit 27,
  for automatic gain). `RISE` asks that the signal starts inside the capture.
  It ends on a hit, on its time limit, or on any byte from the host.
- The look is in `burst_send_capture()`, where every receiver hands over its
  samples: a capture that does not pass is simply not sent.
- One capability word, `XW_GATE`.

Why: the radio is idle for the 43 ms it takes to send each capture, so it
listens 2 to 8 % of the time. Looping on the board should raise that to
somewhere between 13 % (C3) and 53 % (C5 at 4 MS/s). Those are bounds worked
out from measurements of the stock firmware, not measurements of this.

On boards (December 28, 2026): the command answers on all four chips built.
How much listening time it gains has not been measured yet.

Files: `docs/protocol.md`, `main/common/burst_capture.h`,
`main/common/burst_commands.h`, `main/families/c5_c6_c61/receiver.c`,
`main/targets/esp32c3/receiver.c`, `main/targets/esp32s3/receiver.c`.

## 2. `XW_HEALTH?` and `XW_LABEL` (2026-12-27)

About 190 lines, most of them in one new file.

- `XW_HEALTH?`: one line of JSON about the board itself: why it last
  restarted, uptime, chip temperature, free memory, and how many captures
  went out whole or failed on the way. The temperature sensor is started the
  first time this is asked and read only when it is asked.
- `XW_LABEL?`, `XW_LABEL <label>`, `XW_LABEL -`: a name of up to 24
  characters kept in the board's NVS (namespace `xw`), to tell two boards of
  a kind apart. Erasing the whole flash removes it.
- Two capability words, and ESP-IDF's temperature sensor driver added to the
  build's dependencies.

It uses Espressif's public API only (`esp_reset_reason`, the temperature
sensor driver, `heap_caps`, NVS).

On boards (December 28, 2026): both commands answer on all four chips built,
in 1 to 4 ms. Temperatures were read on the C3, C6 and S3, and the S3's
reading fell when the chip was cooled.

Files: `docs/protocol.md`, `main/CMakeLists.txt`,
`main/common/burst_capture.h`, `main/common/burst_commands.h`,
`main/common/xw_health.c` (new), `main/common/xw_health.h` (new),
`main/families/c5_c6_c61/receiver.c`, `main/targets/esp32c3/receiver.c`,
`main/targets/esp32s3/receiver.c`.

## 1. `XW_META`: capture details (2026-12-08, revised 2026-12-22)

About 60 lines.

- `XW_META ON` / `OFF` / `?` and `XW_TIME?`.
- While on, the header line of every capture gains
  `XW2 <done_us> <gain_first> <gain_min> <gain_max> <gain_changes> <flagged>`:
  the board's clock when the capture finished; the receiver gain index (bits
  20..26 of each captured word, which the 8- and 10-bit formats drop) of the
  first sample, the lowest, the highest, and how many times it changed; and
  how many samples had bit 27 set. The samples are untouched.
- `INFO` turns it off.
- One capability word, `XW_META`, and a section in `docs/protocol.md`.

Revised on December 22 after its first run on three chips: the gain index is
taken from bits 20..26, and bit 27 is counted separately.

Files: `docs/protocol.md`, `main/common/burst_capture.h`,
`main/common/burst_commands.h`, `main/families/c5_c6_c61/receiver.c`,
`main/targets/esp32c3/receiver.c`, `main/targets/esp32s3/receiver.c`.

## What the additions do not do

- The gain index is an index into the chip's gain table, not dB.
- `done_us` and every other time is the board's own clock. Two boards'
  clocks are related through the computer (`XW_TIME?`, good to a few
  milliseconds over USB) or through a wire (`XW_EDGE` and `XW_PULSE`).
- `FLAG` rests on an observation, not on documentation: bit 27 was set only
  while a signal arrived, on the three chips first measured. A later
  recording from an ESP32-S3 at 80 MS/s with automatic gain had flagged
  samples in almost every capture, so the flag is not silent on quiet air
  there. Where a chip sets it otherwise, `FLAG` passes too much or too
  little, and `MAG` with manual gain is the fallback.
- A strong signal that never stops passes the gate every time, and the gate
  then gains nothing.
- The ESP32-S3 has little free memory with this build: about 32 kB, steady.

## Adding an entry

1. Edit the source here. A file changed for the first time gets the notice
   line at its top.
2. Add the entry at the top of this file, with its `Files:` line, and a row
   to the table.
3. If a file was changed or added for the first time, add it to `changed` or
   `added` in `upstream-files.json`.
4. `node tools/xw_source.mjs` checks the directory against the record.
   `sh firmware/test/run.sh` runs this project's test of the additions and
   ESP-SDR's own tests.

To see any change as a difference, compare a file here with the same file in
ESP-SDR at the commit above, or read this repository's history from 29
December 2026 on.
