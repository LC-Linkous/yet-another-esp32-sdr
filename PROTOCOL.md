# How the page talks to the board

The board end is ESPARGOS's ESP-SDR burst firmware, documented upstream:
<https://github.com/ESPARGOS/esp-sdr/blob/main/docs/protocol.md>. This file
records only what this page relies on.

## Baseline

The page is written and tested against **ESP-SDR burst protocol 6, as of
upstream commit [`3ab3b65`](https://github.com/ESPARGOS/esp-sdr/commit/3ab3b65bb62f2d9427ee33c2c3b627427e729294)
(November 16, 2026)**, frozen here on December 5, 2026. "Compatible" means the
commands in this file behave as described here. It does not mean everything
upstream does, and it does not move when upstream moves.

| Where the baseline lives | What it is |
|---|---|
| [`fixtures/protocol_baseline.json`](fixtures/protocol_baseline.json) | The conversation itself: each command the page sends, in session order, with the pattern its reply must match. |
| `PROTOCOL_BASELINE` in `web/js/device/espsdr.js` | The protocol number (the `6` in `S3SDR 6 burst 16380`). The page connects to a board that reports another number, and warns in the console and on the Board tab. |
| `node tests/protocol_baseline_test.mjs` (CI) | Replays the fixture against the page's serial client: the page sends exactly these commands in this order. |
| `python tools/hw_baseline.py <port> --label "<board>, <firmware>"` (bench) | Replays the fixture against a real board and saves the result under [`hardware-log/`](hardware-log/). Run it on stock ESP-SDR and on any other firmware, on the same board, to show they agree on the wire. |
| [`tools/upstream_watch.json`](tools/upstream_watch.json) | The pinned upstream commit and a hash of each upstream file that defines these commands. |

### When upstream changes

`.github/workflows/upstream-watch.yml` runs `node tools/upstream_watch.mjs`
monthly (and by hand from the Actions tab), keeping at most one issue open. If any pinned file differs upstream, or the protocol number in
upstream's command table changes, it opens an issue (or comments on the open
one) with links to the changes. Nothing is updated automatically. For each
change, decide one of:

- **Follow**: change the page (and fixture, and this file) to match, then re-pin.
- **Ignore**: it does not touch a command the page uses; re-pin.
- **Differ on purpose**: keep the baseline behavior, say so in this file, re-pin.

Re-pinning is `node tools/upstream_watch.mjs --update`, committed with a line
in `CHANGELOG.md` saying which of the three it was.

### Names reserved for this project

Commands and `CAPS` words this project adds beyond the baseline start with
**`XW_`** (for example `XW_TRIG`, advertised as `XW_TRIG` in `CAPS`), so they
cannot collide with a name upstream introduces later. The page only uses an
`XW_` command when the board lists it in `CAPS`, which keeps it working with
stock ESP-SDR.

**`XW_META`** (the ya-esp32-sdr build of the receiver, `firmware/sdr-xw/`). When
`CAPS` lists it the page sends `XW_META ON` after the stock negotiation and
`XW_TIME?` once. Each capture's header line then reads
`DATA <n> <crc32> <us> XW2 <done_us> <gain_first> <gain_min> <gain_max> <gain_changes> <flagged>`:
the board's clock (microseconds since power-up) when the capture finished;
the receiver gain index (bits 20..26 of each sample) of the first sample, the
lowest, the highest and how many times it changed within the capture; and
how many samples had bit 27 set, a flag the chips raise on some samples
while a signal arrives (measured December 22, 2026, on the C3, S3 and C5; its
meaning is not documented). Builds before that date send `XW1` without
`flagged` and with the flag left inside the gain values; the page takes it
off and marks those values approximate. The board turns this off again
at every `INFO`, so another client always starts with the stock protocol; the
page turns it back on when a capture arrives without it.

**`XW_HEALTH`** and **`XW_LABEL`** (the same build, change 2 in `firmware/sdr-xw/CHANGES.md`).
`XW_HEALTH?` answers one line,
`XW_HEALTH {"v":1,"reset":"power-on","reset_code":1,"uptime_ms":…,"temp_c":41.5,"heap_free":…,"heap_min":…,"captures_sent":…,"send_failures":…,"label":"…"}`:
why the chip last restarted (in words, and as ESP-IDF's number), time since
power-up, the chip's own temperature (`null` where there is no sensor), free
memory now and at its lowest, and captures sent whole or not. It is the one
command that reads the temperature sensor, so the page never asks it by
itself: only from *Check hardware*, *Check a board*, and the main tool's
*Board health* button, which asks once when pressed and every 30 s only
after "keep reading" has been checked.
`XW_LABEL?` answers `XW_LABEL <label>` or `XW_LABEL -`; `XW_LABEL <label>`
stores 1 to 24 of `A-Z a-z 0-9 . _ -` (first a letter or digit) in the
board's flash and `XW_LABEL -` removes it. The page reads the label when it
connects. Neither command changes the receiver or any other reply.

**`XW_GATE`** (the same build, change 3): the board captures again and
again without sending and sends the first capture that holds a signal.
`XW_GATE <samples> <rate> <16|20> <timeout_ms> MAG <level> <count> [RISE]`
or `… FLAG 0 <count> [RISE]`. Every fourth sample is looked at; a capture
passes when at least `count` of those reach `level` (|I| or |Q|, 10-bit
units) or, for `FLAG`, have bit 27 set. `RISE` also asks that none in the
first eighth pass. The first reply line is `XW_GATE HIT|TIMEOUT|STOPPED
<attempts> <us> <hits or best> <peak>`; after `HIT` the usual `DATA` line and
samples follow. Any byte from the host stops a running gate. The page uses
it from the *Send* control: with hardware AGC it asks for `FLAG`, with manual
gain for `MAG` at a level taken from six plain captures (`web/js/device/gate.js`).

## Serial

Web Serial at 2 000 000 baud on a board's own USB (where the rate means
nothing). When the port is a USB-to-serial chip, the page tries 2 000 000,
921 600 (this project's builds for such boards) and 1 000 000 (what
ESP-SDR's viewer can switch a board to) until the board answers. Text commands end in `\n`; errors start with
`ERR`. After opening the port the page resyncs with `SYNC <nonce>` and
discards everything up to its echo.

## Negotiation (on connect)

| Send | Expect | Used for |
|---|---|---|
| `INFO` | `<FAMILY>SDR 6 burst <n>` | family (S3/C5/C3/…), protocol version, burst length |
| `CAPS` | `CAPS <flags…>` | `GAIN`, `HWAGC`, `LIMITS`, `LPFANA`, … |
| `LIMITS?` | `LIMITS {json}` | gain range, `rates` (fills the Span menu), `bandwidth` [min,max,step,default] (fills the Analog-filter menu), `bits` |
| `GAIN?` | `GAIN …` | fallback gain range on builds without `LIMITS?` |
| `GPIO?` | `GPIO …` | spare GPIO list (Board tab pin buttons) |
| `VERSION?` | `VERSION {json}` | which build is running (only when `CAPS` lists `VERSION`); shown on the Board tab |

Older builds without `LIMITS?` advertise slower rates as `RX40` / `RX16` in
`CAPS`.

## Per capture

`FREQ <MHz>` (100–6000; acceptance does not guarantee the front end receives
there) · `GAIN HARDWARE` / `GAIN MANUAL <index>` · `BANDWIDTH <MHz>` (0 =
widest) or `LPF AUTO` to restore the calibrated filter · then
`CAP16 <n> <rate_code>` (or `CAP20` for 10-bit) → `DATA <n> <crc32> <µs>`
followed by packed binary I/Q, CRC-checked, retried after a resync on damage.

**A marked capture** (page side only; works on stock ESP-SDR). The page
sends `GPIO <pin> 1` and the capture command in one write, so the board
goes from raising the pin to capturing without waiting for the page; it
reads `OK GPIO <pin> 1` and then the capture as usual. Another board with
`XW_WHEN` times the edge (`XW_EDGE`), which places the capture on that
board's clock. The page drives the pin low before and frees it (`Z`)
after. Used for boards on stock firmware on the timing wire; not yet run
on a board.

Rate codes, from upstream: 0 = 80 MS/s, 1 = 40, 2 = 20, 3 = 10, 4 = 8,
5 = 4(!), 6 = 16 — the page uses the `rates` list from `LIMITS?` and maps each
to its code, so it never guesses which codes a chip has.

## The console send box

Typed commands queue behind the capture in flight (one conversation with the
board at a time) and print their reply lines. `CAP*`/`IQS`/`SPEC` are refused
there — binary replies belong to the capture loop. A typed `FREQ`, `GAIN`,
`BANDWIDTH` or `LPF` makes the page forget its own last setting so the
controls re-apply on the next capture.

## Recordings (SigMF)

A recording is a `.sigmf` archive: a tar of `<name>.sigmf-meta` (JSON) and
`<name>.sigmf-data`. `core:datatype` is `ci8` (8-bit captures) or `ci16_le`
(10-bit), scaled ×128 / ×512 so the integers are exactly the board's values —
record → replay is bit-identical. Bursts have gaps, which SigMF carries as one
`captures[]` entry per burst: `core:sample_start`, per-burst `core:frequency`
and `core:datetime`, plus `espsdr:gain_mode`, `espsdr:gain_index`,
`espsdr:filter_mhz` and `espsdr:capture_us`, and with the ya-esp32-sdr receiver
build `espsdr:gain_used` (`{first, min, max, changes}`) and
`espsdr:board_time_us`. The sample rate is global, so a
recording holds one rate; the recorder stops itself if it changes.

## Decoder worker

`js/decode/worker.js` (a module Web Worker) takes
`{type:'config', decoder}` and `{type:'frame', seq, t, centerHz, rateHz, iq}`
(the `Float32Array` is transferred, not copied) and answers
`{type:'result', seq, packets, detections, crcFails}`. The registry and the
decoders are plain modules under `js/decode/`, imported directly by the node
tests — the worker is only a thin wrapper. Fixture ground truth lives next to
each fixture as `<name>.expected.json`.
