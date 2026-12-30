# Serial protocol

> Modified from ESP-SDR ([ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) at `3ab3b65`) by the yet-another-esp32-sdr project, December 2026: the section "ya-esp32-sdr additions" was added. Nothing else on this page was changed. See [CHANGES.md](../CHANGES.md).

All burst firmware speaks the same line-based protocol over native USB or
UART0 (2 Mbaud, 8N1, no flow control). Send ASCII commands terminated by
`\n`; every command gets exactly one text reply line, and some replies are
followed by binary data. Errors start with `ERR`.

## Session

| Command | Reply | Notes |
| --- | --- | --- |
| `SYNC <nonce>` | `SYNC <nonce>` | Resynchronize after an interrupted transfer. |
| `INFO` | e.g. `S3SDR 6 burst 16380` | Family, protocol version, mode, maximum capture length. |
| `CAPS` | `CAPS <flags...>` | Optional features this firmware supports. |
| `VERSION?` | `VERSION {json}` | Git revision and build time, see [firmware-version.md](firmware-version.md). |
| `TRANSPORT?` | `TRANSPORT USB 0` or `TRANSPORT UART <baud>` | The interface this command arrived on. |
| `RELEASE` | `OK` | Give up the receiver lease. |

Only one client controls the radio at a time. The first command takes the
lease; a client on the other interface gets `ERR busy` until `RELEASE` or
five seconds of silence. Read each reply completely before sending the next
command.

Opening some ports resets the board (UART bridges with DTR/RTS wired to
EN/BOOT, the S2's USB-OTG port, the S31's USB Serial/JTAG). Clients should
send `SYNC` and discard everything up to the echoed nonce before talking to
the firmware.

## Receiver settings

| Command | Notes |
| --- | --- |
| `FREQ <MHz>` | Whole MHz, 100–6000 (`RANGE?`). Accepting a frequency does not guarantee PLL lock. |
| `LIMITS?` | `LIMITS {"gain":[min,max,step],"bandwidth":[min,max,step,default]\|null,"rates":[...],"bits":[...]}` |
| `GAIN HARDWARE` / `GAIN MANUAL <index>` / `GAIN?` | Hardware AGC is the default. Indices are PHY table entries, not dB. |
| `BANDWIDTH <MHz>` | Approximate analog bandwidth; `0` selects the widest setting. |
| `GPIO?` / `GPIO <pin> <Z\|0\|1>` | Spare GPIO outputs, e.g. for antenna switches. See [rx-controls.md](rx-controls.md#gpio-outputs). |

Details on gain, bandwidth, calibration and extended tuning are in
[rx-controls.md](rx-controls.md).

## Captures

`CAP16 <samples> <rate>` and `CAP20 <samples> <rate>` return samples as
`(I, -Q)` pairs. Both components are signed two's complement integers.

**Q is negated in the transmitted samples.** Negate the second component
when decoding to obtain standard `(I, Q)` samples.

| Format | Bits per sample | I | -Q |
| --- | --- | --- | --- |
| `CAP16` | 16 | First byte, signed 8-bit | Second byte, signed 8-bit |
| `CAP20` | 20 | Bits 0–9, signed 10-bit | Bits 10–19, signed 10-bit |

`CAP20` samples are packed consecutively, LSB first, with no padding between
samples. The reply is

```text
DATA <samples> <crc32-hex> <capture-microseconds>
```

followed by exactly `ceil(samples * bits * 2 / 8)` bytes. Check the CRC32
(zlib polynomial) before using the data. Only use rates listed in `LIMITS?`:

| Rate code | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| MS/s | 80 | 40 | 20 | 10 | 8 | 4 | 16 | 32 | 10.667 | 6.4 |

A capture is a single burst; there are gaps between captures.

The [S3 continuous stream](iq-stream.md) also sends `(I, -Q)` pairs.
The separate [S31 streaming firmware](s31-streaming.md#iq-packets) sends
`(I, Q)` pairs.

## Streaming modes

- On-chip spectra (`SPEC`, all chips): [spectrum.md](spectrum.md)
- Continuous decimated I/Q on the S3 (`IQS`): [iq-stream.md](iq-stream.md)
- Continuous I/Q over Ethernet/USB on the S31 (separate firmware): [s31-streaming.md](s31-streaming.md)

## ya-esp32-sdr additions (XW_META, XW_HEALTH, XW_LABEL, XW_GATE, XW_WHEN)

This build is ESP-SDR with a few optional additions, made by the yet-another-esp32-sdr
project (https://github.com/LC-Linkous/yet-another-esp32-sdr). Its names start with
`XW_` so they cannot collide with a later upstream name. With `XW_META` off,
which is the state after power-up and after every `INFO`, the protocol is
unchanged apart from the extra words `XW_META XW_HEALTH XW_LABEL XW_GATE XW_WHEN` at the end of the
`CAPS` reply of the ESP32-C3, ESP32-S3 and C5-family receivers.

| Command | Reply |
|---|---|
| `XW_META?` | `XW_META <0 or 1> <version>` |
| `XW_META ON`, `XW_META OFF` | `OK` |
| `XW_TIME?` | `XW_TIME <us>`: microseconds since power-up, the clock used below |

While on, every capture's header line is

    DATA <n> <crc32> <us> XW2 <done_us> <gain_first> <gain_min> <gain_max> <gain_changes> <flagged>

`done_us` is read right after the capture completed and was checked (the
capture started about `us` earlier, plus the time to check the buffer).
The gain values are the receiver gain index, bits 20..26 of the captured
words: of the first sample, the lowest and highest in the capture, and how
many times it changed from one sample to the next. `flagged` is the number
of samples with bit 27 set, which was seen only while a signal was arriving;
its meaning is not documented. The payload is unchanged.

Version 1 of this line (`XW1`, without `flagged`) reported bits 20..27
together, so its gain values were 128 too high on flagged samples.

### XW_HEALTH? and XW_LABEL

| Command | Reply |
|---|---|
| `XW_HEALTH?` | `XW_HEALTH {"v":1,"reset":"power-on","reset_code":1,"uptime_ms":…,"temp_c":41.5,"heap_free":…,"heap_min":…,"captures_sent":…,"send_failures":…,"label":"…"}` |
| `XW_LABEL?` | `XW_LABEL <label>`, or `XW_LABEL -` when there is none |
| `XW_LABEL <label>` | `OK`; the label is 1 to 24 of `A-Z a-z 0-9 . _ -`, starting with a letter or digit, and is kept in flash |
| `XW_LABEL -` | `OK`; removes the label |

`reset` is why the chip last restarted, in words, and `reset_code` is the
same thing as ESP-IDF's `esp_reset_reason()` number. `temp_c` is the chip's
own temperature sensor, read when the command is asked and at no other time;
it is `null` where the chip has no sensor or it would not start. `heap_min`
is the least free memory since power-up. The two counts are captures sent
whole and captures whose transfer failed, since power-up. Neither command
changes the receiver's state or what any other command answers.

### XW_GATE: send only a capture that holds a signal

    XW_GATE <samples> <rate> <16|20> <timeout_ms> MAG <level> <count> [RISE]
    XW_GATE <samples> <rate> <16|20> <timeout_ms> FLAG 0 <count> [RISE]

`samples`, `rate` and the format are those of `CAP16` (16) and `CAP20` (20).
The board captures again and again without sending anything, looks at every
fourth sample of each capture, and sends the first capture in which at least
`count` of the samples looked at pass the test:

- `MAG <level>`: |I| or |Q| reaches `level`, in 10-bit sample units (1 to
  511). For a fixed gain. The level has to sit above the noise at that gain.
- `FLAG 0`: bit 27 of the sample is set. The chips raise it on some samples
  while a signal arrives and never in a quiet capture (measured on the C3,
  S3 and C5; its meaning is not documented). For automatic gain, where the
  level of the samples says little.
- `RISE`: also, none of the samples looked at in the first eighth of the
  capture passes, so the signal began inside the capture.

`timeout_ms` is 1 to 60000 and `count` at most a quarter of `samples`. It
ends in one of four ways:

| Reply | Meaning |
|---|---|
| `XW_GATE HIT <attempts> <us> <hits> <peak>`, then the `DATA` line and samples exactly as `CAP16`/`CAP20` would send them | a capture passed |
| `XW_GATE TIMEOUT <attempts> <us> <best> <peak>` | the time ran out |
| `XW_GATE STOPPED <attempts> <us> <best> <peak>` | the host sent a byte (bytes up to and including the next newline are consumed) |
| an `ERR` line of the capture itself | a capture failed |

`attempts` is the number of captures taken, `us` the time since the command
arrived, `hits` the passing samples in the capture sent, `best` the most in
any capture, and `peak` the largest |I| or |Q| seen (useful for choosing a
level). With `XW_META` on, the `DATA` line carries its usual extra fields.
The loop gives the idle task one tick in every 250 ms.

### XW_WHEN: choosing when a capture is taken, and tying clocks together

One capability word, `XW_WHEN`, for four commands. `samples`, `rate` and the
format are those of `CAP16` (16) and `CAP20` (20). Times are the board's
clock, `XW_TIME?`, in microseconds.

| Command | What it does | Reply |
|---|---|---|
| `XW_AT <us> <samples> <rate> <16\|20>` | Waits until the board's clock reaches `us`, then captures once. A time already past captures at once. A time more than 10 s ahead is refused. | the capture, as `CAP` sends it; `XW_AT STOPPED` if the host sent a byte while it waited; `ERR xw_at_args` |
| `XW_TRIG <pin> <R\|F> <timeout_ms> <samples> <rate> <16\|20>` | Waits for a rising or falling edge on the pin, then captures once. | the capture, then `XW_TRIG EDGE <us>` with the clock at the edge; or `XW_TRIG TIMEOUT`, `XW_TRIG STOPPED`, `XW_TRIG NOPIN`; `ERR xw_trig_args` |
| `XW_EDGE <pin> <R\|F> <timeout_ms>` | Waits for an edge on the pin. | `XW_EDGE <us>`, or `XW_EDGE TIMEOUT`, `STOPPED`, `NOPIN`; `ERR xw_edge_args` |
| `XW_PULSE <pin> <width_us>` | Drives the pin low, then high for 10 to 100000 µs, then releases it. | `XW_PULSE <us>` with the clock just before the pin went high; `ERR xw_pulse_args` |

For `XW_AT` and `XW_TRIG` the receiver is made ready before the wait (retuned and recalibrated if it needs it), so that the capture begins at the time or the edge and not some milliseconds after it. A calibration that goes stale during the wait is still put right just before the capture.

- With `XW_META` on, the capture's header says when it finished (`done_us`)
  and how long it took, so the host can tell how late after the asked-for
  time or the edge it began. The wait itself ends within a few microseconds
  of the time; the receiver then takes its usual time to start.
- The edge's time is read in the pin's interrupt. While waiting, the pin is
  an input pulled away from the edge (down for `R`, up for `F`).
- A pin can be used only while the `GPIO` commands have it free (state `Z`)
  and is returned to that state. Timeouts are 1 to 60000 ms.
- Two boards' clocks: connect a pin of each and their grounds, send
  `XW_EDGE` to one and then `XW_PULSE` to the other. The difference of the
  two replies is the difference of the two clocks at that moment, to a few
  microseconds. These are 3.3 V pins; a series resistor of about 1 kΩ
  protects them if both ends ever drive.
- A byte from the host ends a wait (`STOPPED`), as it ends `XW_GATE`.

