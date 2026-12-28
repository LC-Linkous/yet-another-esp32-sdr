# Using the page

What each part of the site does and how to use it. The technical side of the
board protocol is in `PROTOCOL.md`; what was measured on real boards is in
`docs/measured-limits.md` and `hardware-log/`.

This guide is updated with each feature. If something here is not on the
page, the page is older than the guide: reload it.

## Contents

1. [Connecting](#connecting)
2. [The top of the page](#the-top-of-the-page)
3. [Tuning, gain and what gets sent](#tuning-gain-and-what-gets-sent)
4. [The views](#the-views)
5. [Packets and the dock](#packets-and-the-dock)
6. [The packet filter](#the-packet-filter)
7. [Following one device](#following-one-device)
8. [The census](#the-census)
9. [Traces](#traces)
10. [Recording and replay](#recording-and-replay)
11. [Diagnostics and the self-test](#diagnostics-and-the-self-test)
12. [The Firmware page](#the-firmware-page)
13. [Keyboard](#keyboard)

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

## The top of the page

- **Source bar**: the ways in (board, simulator, recording), then the board's
  name once connected, with its stored label if it has one.
- **Board health** (espsdr-web build): press it for why the board last
  restarted, its temperature, memory, and captures sent. The button then
  shows the temperature and *ok*, *look* or *problem*. Tick *keep reading
  every 30 s* to have it stay current; it is off until you tick it.
- **The line under the bar** says what the page is doing right now:
  capturing, waiting on the board for a signal, measuring the noise, paused,
  holding one capture, which decoder is running, whether a device is
  followed and whether a filter is on.
- **Hide controls** folds the tuning strip down to one line that still
  shows the frequency, rate, gain, send mode and decoder. It folds by itself
  while a device is followed and unfolds when the follow ends.
- **Minimise** on a panel (spectrum, dock, console) folds it down to its
  title; the small **–** on a window folds that window. Everything keeps
  running while folded, and what is folded is remembered.

## Tuning, gain and what gets sent

- **Frequency, span, filter**: the firmware accepts 100 to 6000 MHz; each
  chip receives over part of that (the *Board* tab says which).
- **Jump to band**: tunes to the middle of a band and stops channel
  hopping. The list holds the presets and any bands you added under *Check
  hardware* on the Firmware page; a band outside the chip's measured range
  says so.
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
*Devices* one row per sender, *Census* who is in range and who came and went.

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

## Following one device

*Follow this device* (in an opened packet row, or *Follow* on the Devices
tab) singles one device out. A bar appears above the spectrum naming it,
with how many of its packets were heard, how long ago, and how often.

While a follow is on:

- the packet table shows only that device's packets, and the filter narrows
  those further;
- *Hold next* and the Selection views (I/Q scatter and time domain set to
  *Selection*) take only its packets. *Show its packets in the views* sets
  both to Selection for you;
- the spectrum, the waterfall and the Live views of every capture are not
  changed. Follow adds a way of looking; nothing is taken away.

*Tune to it* tunes to the frequency it was last heard on and stops the
decoder hopping between channels. On the espsdr-web build of the receiver it
also sets *Send* to "only captures where a signal starts".

**When the address changes.** Many BLE devices change their address every
few minutes so that they cannot be tracked. By default the follow stays on
the one address and says when it has gone quiet. Tick *carry over when its
address changes* and the follow moves to a new address, but only when all of
this holds: both addresses are BLE random addresses of the same packet type;
the advertising data is identical, byte for byte, and at least 8 bytes long;
the old address has been silent for three of its usual gaps (2 s at least)
and stays silent; the new address was never heard before, has been heard
twice, and is about as strong; and no second new address carries the same
data. Each time it carries over, the log says from which address to which
and why. It can still be wrong (two identical devices swapping places would
fool it), which is why it is a switch and off by default. Where it cannot
work, the bar says why: the device has a fixed address, is not BLE, or
advertises too little to be recognised by.

A follow ends with *Stop following*, or when you connect again.

### The Track view

*Track* is one of the views a window can show. It needs a follow. Time runs
left to right and every packet from the followed device is a point, in four
lanes:

| Lane | What it is |
|---|---|
| level | the packet's strength, in the unit the table shows |
| offset | how far its carrier sat from the channel centre, kHz |
| I/Q error | how clean the packet was, dB; lower is cleaner |
| gap | seconds since the previous packet from the device |

- **Click a point** to select that packet: the I/Q scatter and time domain
  (on Selection) show it, and its row is selected in the table. **Left and
  right arrows** step packet by packet while the track has the focus, as do
  the *← earlier* and *later →* buttons. **Esc** or *Newest* goes back to
  following the newest packet.
- *Last* sets how far back the track looks: 60 s, 5 min, 30 min, or
  everything since the follow began (up to 2000 packets).
- **Trail** (a tick box on the I/Q scatter): the last 30 packets from the
  device stay faintly behind the current one, older ones fainter, so drift
  and spread show. Live mode is not affected.

What the numbers mean, and do not:

- *offset* for Wi-Fi OFDM is the decoder's own estimate. For BLE and
  802.15.4 it is the average frequency of the packet's samples, which is the
  carrier offset as long as the data is balanced; it wanders by a few kHz
  with the data. Watch its trend, not single values.
- *I/Q error* for Wi-Fi OFDM is the error of the subcarriers against the
  ideal constellation (EVM). For BLE and 802.15.4 it is how much the
  envelope wobbled, since those signals should have a steady one. The two
  are different measurements: compare a device with itself, not across
  protocols.
- *gap* is an upper bound on the device's real interval: a burst receiver
  misses most packets.
- A packet is measured when it arrives. Offset and I/Q error are blank for a
  packet that did not stand out from the noise and whose checksum failed.
- Captures are kept in memory for a while (the last 120 that decoded). A
  point older than that still shows its numbers, but the other views can no
  longer show its samples; the readout says so.

### Flags for interest

The Track view can also say when the followed device departs from what was
normal for it. These are flags for interest, not alarms: some will turn out
to be nothing, and each one says what changed, by how much and over how many
packets so that you can judge it. Flags appear as small marks at the top of
the lane they are about, as a list under the track (click one to look at the
packet it was raised on), and in the log.

**Flags** (off, low, medium, high) sets how small a change is flagged.

Two kinds of "normal" are compared:

- **The recent past**, always: the last 40 packets, leaving out the newest
  five. A change has to hold for five packets in a row to be flagged, so one
  odd packet is ignored. This catches a sudden change that stays. It moves
  with the device, so it never notices a slow drift.
- **A frozen baseline**, when you choose one: *Freeze baseline* keeps what is
  normal right now under a name. It does not move, so a slow drift shows
  against it, flagged once when the device leaves it and once when it comes
  back. Several can be kept and chosen under *against*; *Export* and *Import*
  move them between browsers. A baseline file holds levels and spreads, and
  no device address.

What gets flagged:

| Flag | Meaning |
|---|---|
| level, offset or I/Q error rose or fell | a change that stayed, against the recent past |
| above or below the baseline, and back within it | against the frozen baseline in use |
| heard more or less often | the gaps between packets changed, over fifteen packets |
| not heard, and heard again | silent for several of its usual gaps (ten seconds at least) |
| the board restarted | a Signal source board's packet number went back |

How it does on made-up data (a steady device with planted changes; 60 runs
of 300 to 400 packets each, 27 December 2026). Real devices will differ:

| | low | medium | high |
|---|---|---|---|
| False flags on a steady device, per 1000 packets | under 0.1 | under 1 | about 9 |
| A 10 dB drop in level, caught | 98 % | 100 % | 100 % |
| A 6 dB drop in level, caught | 28 % | 78 % | 100 % |
| A 3 dB rise in level, caught | 0 % | 0 % | 38 % |
| I/Q error 6 dB worse, caught | 42 % | 100 % | 100 % |
| Sending four times less often, caught | 48 % | 90 % | 98 % |
| A slow drift, recent past only | 0 % | 0 % | 22 % |
| A slow drift, against a frozen baseline | 100 % | 100 % | 100 % |
| One packet 15 dB off (should not flag) | 0 % | 0 % | 0 % |

All the false flags were of the "heard more or less often" kind: a receiver
that misses most packets sees erratic gaps. With gated capture they should
be rarer.

It runs on the page, not on the board, and works the same on a recording as
on a live board.

**Possible cause.** Under a flag the page offers the likeliest reason, when
it has one. It is a suggestion with its evidence, it only knows the causes
below, and it can be wrong. Its main tool is comparison with every other
device heard at the same moment.

| What was seen | Possible cause offered |
|---|---|
| you changed the frequency, rate, filter, gain or Send mode within 8 s before | the receiver's settings, not the device |
| level changed, and at least two other devices changed the same way | the receiver's side: antenna, cable, gain, something near the board |
| level changed, and the other devices stayed where they were | this device only: it moved, or something is in the way |
| level changed, too few other devices to compare | says that it cannot tell |
| I/Q error worse and the level fell | a weaker signal |
| I/Q error worse and the level did not change | interference, or the device's own signal |
| offset away from a frozen baseline | an oscillator warming or cooling, in the device or the board |
| offset jumped | the device restarted or retuned |
| heard less often, and so was everything else | the receiver is catching less |
| heard less often, others as before | the device changed how often it sends |
| quiet while the page is paused | the pause |
| quiet, nothing else heard either | the receiver stopped |
| quiet, others still heard | out of range, off, or on another channel |
| quiet, and a new address with the same advertising data appeared | it may have changed its address |
| a Signal source's packet number went back | the board lost power or was reset |

For a change, a first answer is given at once and a second fifteen seconds
later, when there are packets on the far side of the change to compare
with. Both go in the log (as `cause` lines when a log is being saved).

### The log

*Save a log*, under the track, keeps a record of what was followed and
flagged: one line per event (starting and stopping a follow, a carry-over to
a changed address, each flag with its numbers, baselines frozen and chosen).

- In Chrome and Edge on a computer you are asked for a file, and lines are
  added to it every five seconds, so a long run survives a closed tab or a
  crash. If you cancel the file choice, or in other browsers, the log is
  kept in memory: use *Download log* before closing the page.
- **Addresses are stand-ins by default.** Every address is written as
  `device-1`, `device-2` and so on: the same stand-in for the same device
  throughout one log, and meaningless outside it. Advertised names are left
  out. A log made this way can be shown in a demo or shared.
- **With real addresses (my own devices)**: tick this before starting a log
  to have addresses and names written as they are. The first line of the
  file then says so. Such a log holds other people's addresses too if their
  devices were followed: keep it out of the repository.
- The file is JSON Lines: each line is one JSON object. The first says what
  the file is, when it began, which kind of addresses it holds, and the
  tuning and decoder at that moment.

The page's serial console log (*Download log* in the Console panel) is a
different thing: it is the conversation with the board.

## The census

The dock's third tab, *Census*, counts everything heard, not one device: who
is in range, who arrived, who left.

- The line at the top gives how many are **here now**, how many
  **addresses** were heard in all, and how many arrived and left.
- The table has one row per device: its addresses, name, kind, whether it is
  here, when it was first and last heard, its packets, and how many separate
  visits it has made.
- *Arrivals and departures* lists them, newest first.
- **Gone after** sets how long without a packet before a device counts as
  gone. Too short, and devices seem to leave and come back, because a burst
  receiver misses most packets. Gated capture should allow a shorter time.
- While the page is paused or disconnected nobody leaves, and after a pause
  every device gets a full "gone after" time to be heard again.

A count by radio is not exact, and the tab says so:

- *Addresses* is too many. A device that changes its address is counted
  again each time.
- **Join changed addresses** (off by default, as in Follow) joins an address
  to an earlier device when the advertising data is identical, the earlier
  address has fallen silent and stays silent, the new one was never heard
  before and is about as strong, and there is exactly one earlier device and
  one new address it could be. The line then reads "N devices after joining,
  M addresses in all". A changed address is not an arrival or a departure.
- Even joined, the count is still too many for devices that change their
  advertising data along with their address (many phones), and too few where
  several identical devices are about.
- **Unjoin**, beside any joined address, undoes a join when you know two
  devices are not the same. That address becomes its own device and is not
  joined to that one again until *Start again* or the page is reloaded.

With *Save a log* on, every arrival, departure, return, join and unjoin is a
line in the log, with stand-ins for addresses unless real ones were asked
for.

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

These work when no box, button or table row has the focus:

| Key | Does |
|---|---|
| `/` | jump to the packet filter |
| Space | pause or resume captures |
| `F` | follow the selected (or newest) packet's device; again to stop |
| ← → | while following: the packet before or after, as in the Track view |
| Esc | back to the newest packet; also closes the cell menu |

Firmware page tabs: arrow keys, Home, End. Packet table: Tab to a row, Enter
to open it. The cell menu is opened with a right-click (there is no key for
it yet).
