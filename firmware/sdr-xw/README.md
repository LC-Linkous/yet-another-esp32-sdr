# SDR receiver, ya-esp32-sdr build (`sdr-xw`)

ESPARGOS's ESP-SDR at the commit this project is pinned to, with the patches
in `patches/` applied. Licence GPL-3.0-or-later, as ESP-SDR's. No ESP-SDR
source is stored here: CI checks out upstream at the pin, applies the
patches and builds with upstream's own build script.

## What the patches add

`0001-xw-meta.patch` (6 files, about 60 lines):

- `XW_META` in the `CAPS` reply of the ESP32-C3, ESP32-S3 and C5-family
  receivers.
- `XW_META ON` / `OFF` / `?` and `XW_TIME?`.
- While on, the header line of every capture gains
  `XW2 <done_us> <gain_first> <gain_min> <gain_max> <gain_changes> <flagged>`:
  the board's clock when the capture finished; the receiver gain index
  (bits 20..26 of each captured word, which the 8- and 10-bit formats
  drop) of the first sample, the lowest, the highest, and how many times
  it changed; and how many samples had bit 27 set. The samples are
  untouched.
- `INFO` turns it off, so any client that starts a session the usual way
  gets exactly the stock protocol.

It is all in code shared by every receiver (`burst_capture.h`,
`burst_commands.h`), plus one word in three `CAPS` strings and a section in
upstream's `docs/protocol.md`.

`0002-xw-health-label.patch` (9 files, about 190 lines, most of them one new
file, `main/common/xw_health.c`):

- `XW_HEALTH?`: one line of JSON about the board itself: why it last
  restarted, uptime, chip temperature, free memory, and how many captures
  went out whole or failed on the way. The temperature sensor is started the
  first time this is asked and read only when it is asked, so a client that
  never asks runs exactly the code it ran before.
- `XW_LABEL?`, `XW_LABEL <label>`, `XW_LABEL -`: a name of up to 24
  characters kept in the board's NVS (namespace `xw`), to tell two boards
  of a kind apart. Erasing the whole flash removes it.
- `XW_HEALTH XW_LABEL` after `XW_META` in the same three `CAPS` strings, and
  the ESP-IDF temperature sensor driver added to the build's dependencies.

It uses Espressif's public API only (`esp_reset_reason`, the temperature
sensor driver, `heap_caps`, NVS).

`0003-xw-gate.patch` (6 files, about 90 lines of code):

- `XW_GATE …`: capture again and again without sending, look at each
  capture on the board, and send the first that holds a signal. The test is
  either the size of the samples against a level (`MAG`, for a fixed gain)
  or the chip's own flag on samples taken while a signal arrives (`FLAG`,
  bit 27, for automatic gain); `RISE` asks that the signal starts inside the
  capture. It ends on a hit, on its time limit, or on any byte from the host.
- The look is in `burst_send_capture()`, where all three receivers hand over
  their samples, so their capture code is not touched: a capture that does
  not pass is simply not sent. The loop is in the shared command code.
- `XW_GATE` in the same three `CAPS` strings.

Why: the radio is idle for the 43 ms it takes to send each capture, so it
listens 2 to 8 % of the time. Looping on the board should raise that to
somewhere between 13 % (C3) and 53 % (C5 at 4 MS/s); those are bounds worked
out from measurements of the stock firmware, and the self-test now measures
the real figure.

## What it does not do

- The gain index is an index into the chip's gain table, not dB. Turning
  it into dB needs the calibration planned as a later step.
- `done_us` is this board's own clock. Two boards' clocks are related only
  through the computer (`XW_TIME?`), good to a few milliseconds over USB.
- `FLAG` rests on an observation, not on documentation: bit 27 was set only
  while a signal arrived, on the three chips measured. If a chip sets it
  otherwise, `FLAG` will pass too much or too little there, and `MAG` with
  manual gain is the fallback.
- A strong signal that never stops passes every time, and the gate then
  gains nothing.
- The first patch has run on a C3, an S3 and a C5 (22 December 2026). The
  third has only run on a PC against stand-in headers. The
  second has only run on a PC against stand-in headers: whether the
  temperature sensor starts beside this firmware's radio code on each chip
  is the thing to find out.

## Keeping it current

The patches are made against the pin, each on top of the one before. When the pin moves (`firmware/index.json`,
both `sdr-stock` and `sdr-xw`), `git apply --check` it against the new
commit and regenerate it if upstream touched the same lines; the build
fails loudly if it no longer applies.

Build stamp: upstream's version record sees the patched tree, so the board
reports revision `<pinned commit>-dirty`. The checks expect exactly that
for this image.
