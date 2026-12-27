# Using the page

What each part of the site does and how to use it. The technical side of the
board protocol is in `PROTOCOL.md`; what was measured on real boards is in
`docs/measured-limits.md` and `hardware-log/`.

This guide is updated with each feature. If something here is not on the
page, the page is older than the guide: reload it.

## Contents

1. [Connecting](#connecting)
2. [Tuning, gain and what gets sent](#tuning-gain-and-what-gets-sent)
3. [The views](#the-views)
4. [Packets and the dock](#packets-and-the-dock)
5. [The packet filter](#the-packet-filter)
6. [Traces](#traces)
7. [Recording and replay](#recording-and-replay)
8. [Diagnostics and the self-test](#diagnostics-and-the-self-test)
9. [The Firmware page](#the-firmware-page)
10. [Keyboard](#keyboard)

## Connecting

Chrome or Edge on a laptop or desktop. *Connect* asks for the board's serial
port. *Try without hardware* runs a simulated board; *Open recording…* replays
a saved capture. One page holds one board; a second board goes in a second
browser tab, or in a tab of the Firmware page.

Which firmware a board runs decides what is available:

| | stock ESP-SDR | espsdr-web build |
|---|---|---|
| Spectrum, waterfall, decoding, recording | yes | yes |
| Gain the capture was really taken at | no | yes |
| Send only captures with a signal | no | yes |
| Board health and a stored name | no | yes |

## Tuning, gain and what gets sent

- **Frequency, span, filter**: the firmware accepts 100 to 6000 MHz; each
  chip receives over part of that (the *Board* tab says which).
- **Hardware AGC / manual gain**: AGC follows the signal. Manual gain holds
  still, which is what level comparisons need.
- **Send** (espsdr-web build): *every capture*, *only captures with a
  signal*, or *only captures where a signal starts*. With the last two the
  board keeps capturing by itself and sends only what passes, so far less air
  time is lost while a capture travels to the computer. The line under the
  control says how many looks each capture cost and what share of the wait
  the radio was listening. With manual gain the page first measures the noise
  with six plain captures.

## The views

*Windows* shows general views in one, two or four windows: spectrum and
waterfall, occupancy, time domain, I/Q scatter, signal level, when heard.
*Trace* shows up to four traced packets side by side. The spectrum has
markers with a table, hold and averaging, and band overlays.

## Packets and the dock

Pick a decoder (BLE advertising, 802.15.4, Wi-Fi) or a *Decode…* preset. The
dock under the views lists what was decoded: *Packets* one row each,
*Devices* one row per sender.

- Click a row to open it: every field, the bytes, and buttons to show that
  packet's capture in the views or save its I/Q.
- *Pause table* stops the list moving. *Hold next* freezes the views on the
  next packet that passes the filter.
- *Export* writes JSON or a pcap file for Wireshark.

## The packet filter

The box above the table. Two ways to use it.

**Plain words** find rows that hold every word, in any column:
`aa:bb sensor`.

**An expression** compares fields. The box turns green while one is in
force, and red, with the reason under it, for one that cannot be read (the
table then keeps the last filter that could).

| Write | Meaning |
|---|---|
| `proto == ble` | decoded as BLE (`ble`, `802.15.4`, `wifi`) |
| `type == adv` | type is ADV, or starts with that word (ADV_IND, ADV_SCAN_IND) |
| `addr == aa:bb:cc:*` | address starts with those bytes; `*` is any run of characters |
| `rssi > -70`, `len >= 20` | numbers: `==` `!=` `>` `>=` `<` `<=` |
| `ch in 36..48` | a range, ends included |
| `info contains "heart rate"` | text anywhere in the field (`~` means the same) |
| `source` | sent by one of your Signal source boards |
| `seq in 1800..1900` | by the source's sequence number; `id == 7` by its id |
| `!crc`, `crc == bad` | the checksum was wrong |
| `has name` | the packet has that field at all |
| `a && b`, `a \|\| b`, `!a`, `( … )` | and, or, not, grouping; the words `and`, `or`, `not` work too |

Fields: `t` (seconds since the first packet), `ch`, `proto`, `type`, `addr`,
`rssi`, `snr`, `len`, `crc`, `info`, `name`, `company`, `raw` (the bytes as
hex), `source`, `id`, `seq`. The *Filter help* fold on the page lists them.

**Filter on a cell**: right-click any cell in the table. *Show only this*
replaces the filter with that cell's value; *Hide this* shows everything
else. When an expression is already there, *… and this*, *… or this* and
*… and not this* add to it.

**Saved filters**: *Save* keeps the current filter as a button under the
box. Click it to apply, click again to clear, × to forget it. They are kept
in this browser.

The filter decides what the table shows, what *Hold next* waits for, and
which packet the Selection views follow. The Devices tab filters on plain
words only. Export writes every packet kept, filtered or not.

## Traces

A trace follows one device or keeps one packet, with its own colour in the
table and its own column in the *Trace* workspace. Start one from an opened
packet row or from the Devices tab.

## Recording and replay

*Recording options* saves captures as SigMF, by hand or only when something
decodes. Recordings replay through *Open recording…* with the same views and
decoders. Recordings hold other people's device addresses: keep them
private.

## Diagnostics and the self-test

The *Diagnostics* tab has the link's error counts and the hardware
self-test, which measures capture rates, sweeps the bands, checks the
decoders and, on the espsdr-web build, measures how much of the time the
radio listens while it waits for a signal. Its JSON report holds counts only
and is safe to share.

## The Firmware page

- **Flash a board**: one tab per firmware image. The chip is detected and
  its build is written, each file checked against its SHA-256.
- **Check a board**: works out what a board is running and whether it
  answers as it should, including restart cause and temperature where the
  firmware reports them.
- **Check hardware**: for a receiver board. Board health, a name for the
  board, the level in each band, an antenna check (alternate two readings,
  changing one thing in between, until the page is sure), and a tuning
  survey across any range.
- **Signal source**, **Test tone**, **Sniffer**: control boards running
  those images. Each tab has its own connection, so several boards can be
  connected at once.

## Keyboard

Firmware page tabs: arrow keys, Home, End. Packet table: Tab to a row, Enter
to open it. Esc closes the cell menu, which is opened with a right-click
(there is no key for it yet). More keys are on the roadmap.
