# yet-another-esp32-sdr manual

How to use the site: every part of the page, what each setting does, and what
the hardware was measured to do. The board protocol is in `PROTOCOL.md`;
where each firmware image comes from is in `firmware/PROVENANCE.md`, and the
receiver's source and change log are in `firmware/sdr-xw/`; the raw
results from real boards are in `hardware-log/`.

The manual is updated with each feature. If something here is not on the
page, the page is older than the manual: reload it. Pictures are in
`media/` and were taken from the page running its simulator and the bundled
recordings, so the addresses in them are made up.

![The main page on the simulated board, in the earlier layout: controls, spectrum and waterfall](../media/main-overview.png)

> The pictures in this manual were taken before the page got its sidebar and tabs. Every control in them is still there, under the same name; where it sits is described in [The top of the page](#the-top-of-the-page).

> This project was called espsdr-web until December 28, 2026. Reports, recordings and settings files saved under that name still open, and what your browser remembered carries over. The short form of the name, used in file names and for the firmware build, is ya-esp32-sdr.

## Contents

**Using the page**

0. [Getting started](#getting-started)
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
11. [Settings](#settings)
12. [Diagnostics and the self-test](#diagnostics-and-the-self-test)
13. [The Firmware tab](#the-firmware-tab)
14. [Keyboard](#keyboard)
15. [What to keep private](#what-to-keep-private)

**Reference**

- [A. What the hardware was measured to do](#a-what-the-hardware-was-measured-to-do)
- [B. How the firmware additions work](#b-how-the-firmware-additions-work)
- [C. What is checked automatically](#c-what-is-checked-automatically)
- [D. Not built yet](#d-not-built-yet)

## Getting started

There are three ways to run the tool.

### In the browser, with a board

Nothing is installed. You need Chrome or Edge on a laptop or desktop, and an
ESP32-C3, C5, C6 or S3 on a USB cable.

1. Open <https://lc-linkous.github.io/yet-another-esp32-sdr/>.
2. On the **Firmware** tab, flash *SDR receiver*. This replaces whatever is
   on the board.
3. Press the board's reset button, or unplug and replug it.
4. Click **Connect board** in the top bar and pick the port named *USB
   JTAG/serial* (on Windows, *USB Serial Device*).
5. Press **2.4 GHz** under *Scan*, or one of the *Decode* buttons, in the *I want to*
   row.

If the board cannot be reached to flash, hold its BOOT button while plugging
it in. If you are not sure what a board is running, *Check a board* on the
Firmware tab tells you.

### In the browser, with no board

- **Try simulator** runs a simulated ESP32-S3.
- **Open recording…** plays a `.sigmf` file through the same views and
  decoders. The repository's `fixtures/` folder has some.

Both work in any modern browser.

### On your own computer

For working offline, or trying a change. You need git and Node 22 or newer.

```sh
git clone https://github.com/LC-Linkous/yet-another-esp32-sdr
cd yet-another-esp32-sdr
node tools/serve.mjs
```

It prints an address, opens it in your browser, and serves the pages until
you press Ctrl+C. A board connects as it does on the live site.
[Running the site from your own copy](#running-the-site-from-your-own-copy)
has the options.

## Connecting

*Connect board* asks for the board's serial port; only Chrome and Edge can
do that. *Try simulator* and *Open recording…* need no board.

### Boards with a USB-to-serial chip (Heltec WiFi LoRa 32 V3 and V2)

On a XIAO the USB socket goes to the chip itself and there is no serial
rate to agree on. On a Heltec V3 or V2 it goes through a CP2102 serial
chip to the chip's UART, and both ends must use the same rate.

- **What the page does.** When the port is a serial chip (any USB vendor but
  Espressif's) it tries 2 Mbaud, then 921600, then 1 Mbaud, waiting up to
  3 s at each, and connects at the first the board answers at. The console
  says which, and so does *Settings → Board → Link*. The rate that worked
  is tried first the next time.
- **Which firmware.** Flash *SDR receiver, ya-esp32-sdr build*. For a
  board behind a serial chip the flasher writes the build whose link starts
  at 921600 baud, the fastest a plain CP2102 offers. Stock ESP-SDR starts
  at 2 Mbaud, which that chip cannot do.
- **How fast.** A full capture is 32 kB, so it takes about 0.36 s to arrive
  at 921600 baud: 2 to 3 captures a second in place of 15 to 20. Decoding
  works as on any board, on fewer captures.
- **The Heltec V4** has no serial chip: it is an ESP32-S3 on its own USB,
  and takes the same build as a XIAO S3.
- **The V2 is an original ESP32.** Its receiver comes from ESP-SDR as it
  is, without this project's added commands, so the page works with it as
  with stock firmware. Its rates are 80, 40 and 16 MS/s.
- **Not used:** the LoRa chip, the screen and the battery circuit.
- **None of the three has been run with this project yet.** The two new
  builds have not been compiled yet either; the workflow makes them when
  this change is pushed.
- From a terminal: `tools/hw_collect.py` tries the same three rates;
  `tools/hw_baseline.py` takes `--baud 921600`.

Every diagnostic knows about these boards:

| Diagnostic | What it does for a board behind a serial chip |
|---|---|
| *Check a board* (Firmware tab) | Tries 115200, 2 Mbaud, 921600 and 1 Mbaud until the board answers; says the rate, the capture rate to expect, and compares with the build for such boards. Up to 25 s on a board that never answers |
| *Check hardware*, the self-test, *Collect sample* | Connect at whichever rate answers; the report's `link` gives the kind of port and the rate |
| Session report | Each board's `port`; two entries in the list of what the session put to use (a board through a serial chip; an original ESP32) |
| `tools/hw_collect.py` | Tries the three receiver rates; the report's `baud` says which |

Through a serial chip only the receiver can be checked. The signal source,
sniffer and test tone talk on the chip's own USB, which a V3's or V2's
socket is not wired to; *Check a board* says so when nothing answers.

### Several boards

With a board connected, **+ Board** connects one more and keeps the first;
**+ Simulated** adds a simulated one, to try this without the hardware. The
page holds up to ten. From the second board on, a *Boards* card appears at
the top of the sidebar with one entry per board: its letter, the chip and its label, the
frequency it is on, how many captures a second it delivers, and the peak
level of its last capture.

- **One board is selected.** The views, the controls, the decoder, the
  recorder, the console, Board health and the self-test all belong to it.
  Click another entry to move them there.
- **The others keep capturing**, each with the settings it had when it was
  left. The list shows that they are alive and at what rate, and their
  packets join the packet list (below).
- **Selecting a board starts the views again** and sets the controls to
  what that board was running with. A recording in progress stops, since a
  recording is of one board, and so does a Follow. The packet list and the
  census are of every board, and continue.
- **Pause, Interrupt and Reset act on the selected board.** The self-test
  pauses the other boards while it runs, because it times the USB link.
- **Disconnect** (or the × on an entry) removes one board; if it was the
  selected one, the page moves to its neighbor. *Disconnect all* removes
  them all. Opening a recording replaces every board.

#### One packet list

With a decoder on, every board's captures are decoded, and all the packets
go into the one list. A **board** column appears, with the letter of the
board that decoded each packet.

- **A packet two boards both decoded is listed once.** The second board's
  letter is added to the row ("A B"), and the opened row says at what level
  each heard it and how far apart their clocks put it. The level in the
  table is the first board's. Follow, the census, the log and the counters
  see that packet once.
- **What counts as the same packet:** the same bytes with a good checksum,
  on the same channel, from different boards, at times that agree within
  what the two clocks can tell. The same bytes again from the same board is
  a new transmission.
- **The line under the counters** says how many packets each board decoded,
  how many only it decoded, and how many more than one did. With exactly
  two boards on the same channel it also estimates how many were sent
  (first × second ÷ shared). That estimate holds when the boards capture at
  unrelated moments, which two free-running boards do.
- **Filter fields:** `board == b` shows packets board B decoded (alone or
  not), `boards > 1` shows those more than one board has.
- **Only the selected board's captures are kept**, so *Show this burst*,
  *Save burst I/Q*, the I/Q views and the Track measurements work for its
  packets. A packet from another board has its bytes, level and time; select
  that board to hold its bursts.
- **Auto tune and Optimize rate act on the selected board.** Set each of the
  others to its channel before leaving it.

#### One clock for several boards

Each packet has a time on this computer's clock (`tc`, in the opened row
and in exports) and how well that is known (`tcUnc`, ms).

- **This project's receiver build** reports board time with every capture.
  The page asks the board for its clock a few times after connecting and
  then every ten seconds, keeps the quickest exchanges, and places board
  time on the computer's clock from them. A quick exchange takes 1–4 ms, so
  times are good to about a millisecond or two. Once quick exchanges
  span a minute the page also works out how fast the board's crystal runs
  against the computer, and says how well it knows that.
- **Stock ESP-SDR and the simulator** report no board time. Their captures
  are timed by when they reached the page, taken as ±25 ms.
- Hover a board in the list to see which applies and what its clock rests on.

That is the first of three steps: enough to tell that two boards heard the
same packet. The second step uses those shared packets as the reference,
and the third is a wire between boards (both below).

#### Choosing when captures are taken

These need the ya-esp32-sdr receiver build with `XW_WHEN` (change 4 in
`firmware/sdr-xw/CHANGES.md`). A board without it is left to capture as before.

- **Capture together** (in the board list). Every board that can takes
  its captures at the same moments, 80 ms apart. A packet in one board's
  capture is then in the others' too, so nearly every packet is shared and
  the Compare boards tables fill quickly; with *One spectrum* the boards'
  traces are of the same instant. How well the moments line up is how well
  the clocks are tied: about a millisecond from the boards' own clocks,
  better once shared packets have lined them up, a few microseconds with
  the wire below. At 4 or 8 MS/s a capture is 2 to 4 ms long, so a
  millisecond is enough; at 16 MS/s and above use the wire.
- **Tie clocks with a wire** (Compare boards tab). Connect one free pin of
  one board to one free pin of each other board, and all grounds. Choose
  the board that sends the pulses and the pin numbers, and check the box.
  That board sends a pulse every 2 s and each other board notes its own
  clock at the edge. The table shows each board's offset, how well the
  pulses fit (µs) and the two crystals' difference (ppm). Captures of wired
  boards are then timed on the pulsing board's clock. These are 3.3 V
  pins: use boards' free pins only (Advanced, GPIO, state Z), and put
  about 1 kΩ in the wire.
- **Start a capture on a pin** (*Send* control: *when a pin rises* / *falls*,
  and a pin number). Each capture of the selected board starts on that
  edge: for an external trigger. The status line says how long after the
  edge the capture began.
- **Aim captures at this device** (Track view, with a device followed).
  The page works out when the device sends next from its sending interval
  and has the board capture at that moment. A device heard once in twenty
  intervals by chance is then heard most times. It needs a steady interval
  (the device report's *Sending interval*) and the board on one channel.
  For Bluetooth the random 0 to 10 ms delay limits it: expect roughly a
  third of aimed captures to catch the device at 4 MS/s.
- The Compare boards table has a *timed captures* column: how many each
  board took at a set moment, and how long after the moment its receiver
  starts (learned per board and taken off the next request).
- A timed capture straight after a retune used to begin some milliseconds
  late, because the receiver was made ready after the wait. Receiver builds
  made after December 30, 2026 make it ready before the wait (change 10 in
  `firmware/sdr-xw/CHANGES.md`). Not yet measured on a board.
- **In a row** (in the board list). The boards capture one after another,
  each starting where the one before ends, so their windows join end to
  end: four boards at 16 MS/s cover about 4 ms in a row, where one covers
  1 ms. Put the boards on one frequency first. The Boards view's *In a
  row* draws each window where its board's clock puts it and says what
  every join came to: *joined*, so many microseconds *missing*, or so many
  *twice*. A join is as good as the clocks are tied: about a millisecond
  from the boards' own clocks, better with shared packets, a few
  microseconds with the wire. Each board has its own phase and frequency
  error, so nothing is decoded across a join; decoding stays per window.
  *In a row* and *Capture together* exclude each other.
- **…and the other boards'** (next to *Aim captures at this device*). The
  other boards capture at the moments the selected board aims at: its
  packets say when the device is next due, and that moment is carried to
  each other board's clock. *This much later* delays the other boards, for
  a board on the next channel a device sends on (Bluetooth: 37, then 38,
  then 39, a fraction of a millisecond to a few milliseconds apart). The
  line under the checkbox counts, per board, captures aimed and how many
  caught the device.
  - This is as near as the page comes to starting one board from a packet
    another board saw. A capture takes about 170 ms to reach the page, so
    the packet that was seen is long over; what can be caught is the
    device's next one.
- **Boards on stock firmware mark their captures** (Compare boards tab,
  beside the wire). Stock ESP-SDR cannot time a pulse, but it can raise a
  pin. Wire such a board's pin (*the others' pin*) to the pulsing board's
  line. It then raises the pin just before each capture, the pulsing board
  times that edge, and the capture is placed on the pulsing board's clock.
  - It is taken as ±0.5 ms, against ±25 ms without. The capture begins
    about 0.3 ms after the pin rises; that figure is an estimate from
    reading the firmware, not a measurement. The Compare boards *time*
    column shows what is really left.
  - It costs speed: each marked capture waits until the pulsing board is
    between captures.
  - One board with the ya-esp32-sdr build is enough to pulse for stock
    boards.
- Not checked on hardware: *In a row*, aiming the other boards, and marked
  captures. Each is checked against made-up boards only.

#### Comparing boards on the packets they share

With several boards, the dock gains a **Compare boards** tab. Put the boards
on one channel (*Set up boards… → All on the selected board's frequency*)
with a decoder on. Every packet two boards both decode is one comparison
of those two boards; the tab shows the middle of the last 400 and how much
they vary (±).

| Column | What it tells you |
|---|---|
| level | How much less (or more) the second board hears the same packets. With the same fixed gain on both, this is the antenna, the cable or the placement. A small ± means a fixed loss; a large ± means it changes from packet to packet, which is placement or fading. |
| time | What is left of the two clocks' disagreement. The ± here is how well the two boards can be lined up in time. |
| frequency | The second board's tuning against the first, in kHz and in parts per million. The sender's own error and the packet's contents cancel, because both boards heard the same packet. BLE packets only. |
| reading | The level difference in a sentence. |

- **This is the antenna check for boards in place:** both boards measure
  the same packets at the same moment, so nothing else differs.
- **Lining the clocks up.** The top table gives each board's clock against
  the first board's, taken from the time column, through a third board
  where two share no packets directly. Each packet then also carries
  `tcAligned` and `tcAlignedUnc`. The opened row of a shared packet shows
  both: how far apart the boards put it by their own clocks, and once
  lined up. The second figure is the one to trust.
- **Levels are each board's own dBFS.** Automatic gain differs between
  boards and over time; set the same fixed gain on each before reading
  the level column as an antenna comparison.
- **Start again** forgets the comparisons, for instance after moving a
  board. **Download comparison** saves both tables as a file. It holds
  counts and differences and no device address, so it is safe to keep
  with the project.
- Eight shared packets are needed before a pair says anything.
- **Recording every board at once.** *● Record all boards* in the board
  list records each connected board into one file,
  `ya-esp32-sdr-boards-recording-<time>.tar`: an ordinary `.sigmf` archive
  per board and `boards.json`, which says which is which. Every capture
  carries when it was taken on this computer's clock, so the boards line up
  again. It goes to the recordings folder when you stop, or stays in the
  tab. It stops by itself at 400 MB of samples.
- **Replaying it.** *Replay* in the Recordings tab (or *Open recording…*)
  brings back one replayed board per recorded board. Their captures return
  in the order and at the pace they were taken, each with the time it had
  against the others, so shared packets, the Compare boards tables and
  the Boards view work as they did live. The recording loops.
- Each archive in the file is also a recording of one board: unpack the
  `.tar` to replay one by itself.
- Like every recording, the file holds whatever was on the air: keep it
  private.
- Every board added opens the browser's port picker, where all boards look
  alike. A name stored on the board (Check hardware, on the Firmware tab)
  is what tells them apart in the list.
- Only boards running the SDR receiver can be added here. A signal source,
  test tone or sniffer is still driven from the Firmware tab.

The captures-per-second figure is also the quickest check of a USB hub: if
it falls on every board as boards are added, they are sharing one link.

Which firmware a board runs decides what is available:

| | stock ESP-SDR | ya-esp32-sdr build |
|---|---|---|
| Spectrum, waterfall, decoding, recording | yes | yes |
| Gain the capture was really taken at | no | yes |
| Send only captures with a signal | no | yes |
| Board health and a stored name | no | yes |

#### Seeing every board: the Boards view

**Show all** in the board list opens the **Boards** view in a window (it is
also in every window's row of views). It draws each board's newest
spectrum, in that board's color.

- **One row each:** a row per board with its chip, frequency, sample rate
  and captures a second, each on its own frequency axis. All rows share one
  level scale. A paused board, or one that has stopped delivering, is dimmed.
- **One spectrum:** every board on one frequency axis, each trace where its
  board is tuned. Boards tuned next to each other make one wide spectrum.
  Boards far apart (2.4 GHz and 5 GHz) get a stretch of axis each, with ⋯
  where the axis skips. Boards differ in gain, so compare shapes rather
  than heights where two traces meet.
- **In a row:** for boards capturing one after another (*In a row* in the
  board list): their windows on one time axis, in milliseconds from the
  start of the row, each drawn as its level against time. Under the axis
  each join is marked *joined*, *missing* or *twice* with its size.
- **Click a row or a trace** to put the page on that board.

The other views (spectrum, waterfall, time domain, I/Q, occupancy) remain
the selected board's.

#### Setting the boards up in one step

**Set up boards…** in the board list tunes every board for a common job.
The log says where each board went.

| Preset | What it does |
|---|---|
| BLE: one advertising channel each | Boards go to channels 37, 38, 39 in turn (a fourth starts again at 37), each at the lowest sample rate the decoder takes. Turns the BLE decoder on. |
| Wi-Fi: channels 1, 6 and 11 | The same for Wi-Fi channels 1, 6, 11 and the 802.11b decoder. |
| All on the selected board's frequency | Every board joins the selected one. More packets from one channel, and the coverage line's estimate of how many were sent. |
| Side by side, upward from the selected board | Each board is tuned next to the one before, spans overlapping by a fifth. With *One spectrum* this is a wide view: three boards at 80 MS/s show about 200 MHz. |
| 2.4 GHz and 5 GHz by chip | Boards that receive 5 GHz (ESP32-C5) go to channels 36, 40, 44, 48; the rest spread over 2.4 GHz channels 1, 6, 11. |

- Presets that turn a decoder on also turn **Auto tune** and **Optimize
  rate** off, because each board now has a channel and a rate of its own.
  Turn them back on for single-board use.
- A board is never sent where its chip has not been seen to receive; it
  stays where it is and the log says so.
- A preset is a starting point. Select a board and change anything
  afterwards; the others keep what they were given.

#### Survey: one spectrum over a wide range

The **Survey** view (in every window's row of views) steps the boards
across a range much wider than one capture and stitches what they see.
It works with one board. With several, the boards share the range and
it fills in faster.

1. Choose a **Range**: the 2.4 GHz band, 300 MHz around it, 5 GHz Wi-Fi,
   the 5.8 GHz video channels, everything the selected board's chip has
   been seen to receive, or a custom range (up to 1200 MHz).
2. Press **Start survey**. It runs until stopped; the longer it runs, the
   more it has seen. Boards return to where they were when it stops.

What it shows:

- **The plot.** Filled: the mean over every look. Line: the highest
  level seen (max hold). A colored bar along the bottom shows where each
  board is looking now. Click the plot to tune the selected board there
  (when no survey is running).
- **Quietest channels**, for choosing one: Wi-Fi among 1, 6 and 11, and
  802.15.4 among all sixteen, ranked by how often each was busy (more
  than 10 dB over the floor), then by mean level.
- **What stands out**, numbered on the plot: each stretch well above the
  floor, how wide it is, whether it was there on most looks, and what it
  looks like from its width and position. That is a guess, never an
  identification. A steady narrow carrier may be made by a receiver.
- **Channels** (open the list): looks, busy share, mean and max per
  channel.
- **Spectrum (.csv)** saves the stitched spectrum. **Busy by minute
  (.csv)** saves one row per minute with each channel's busy share, for
  runs of hours.

What to keep in mind:

- A board looks at one step at a time, for about a millisecond per
  capture. A signal that comes and goes is seen only if it is on while a
  board is there. Run longer to catch more.
- Surveys run at 16 MS/s or less and use the middle four fifths of each
  capture. That keeps the receivers' own center spike and the spur 7 to
  8 MHz off center out of the result.
- Levels are each board's own dBFS. Where two boards' shares meet, a
  step in the floor is a difference in gain. Use the same fixed gain.
- While a survey runs, the selected board's other views, the decoder and
  any recording follow it from step to step. The frequency box does not
  change. A board added during a survey joins at the next Start.
- 5 GHz ranges need an ESP32-C5, and reach 5805 MHz. Boards whose chip
  has not been seen to receive a range sit it out.
- Not built: classes beyond width and position (a microwave oven or
  analog video is only suggested, not recognized).

#### Measuring with a board that transmits

The **Measure** view uses a board running this project's *Test tone* or
*Signal source* image (flash them from the Firmware tab). **+ Transmitter**
connects one beside the receivers. It takes no captures: the page tells it
what to send while every connected receiver measures.

With a **tone board** connected, set the tone's frequency (even, 2402 to
2480 MHz) and its attenuation (0 to 40 dB), then choose:

| Measurement | What happens | What it tells you |
|---|---|---|
| Level and frequency | Each receiver measures the tone once | Its level, how far over the floor, and how far off frequency (the receiver's crystal against the tone board's). With several receivers: their difference on one signal at one moment. |
| Gain steps | The tone stays put; each receiver steps through its gain indices | How many dB one gain index really is, over which indices that holds, and where the level stops following (compression, or an index with no further effect). |
| Calibrate gain | Each receiver walks every gain index while the tone is sent at five levels (40, 30, 20, 10 and 0 dB attenuation). About two minutes a receiver | A table for that board: every gain index in dB against one reference index. See *Gain in dB* below. |
| Passband | The tone stays put; each receiver is tuned so the tone lands across its span | The receiver's own response: where it is 3 dB down, and how flat the middle is. |
| Sweep the band | The tone steps from 2402 to 2480 MHz and the receivers follow | Level against frequency of whatever is between the two boards. |

- **Keep as reference** stores a sweep; later sweeps are also drawn against
  it. Connect the boards directly through an attenuator for the reference,
  then put the cable, filter or antennas between them and sweep again.
- **Every result is a difference.** The tone board's output is not
  calibrated, so nothing here is in dBm. Compare gain settings,
  frequencies, boards, or before and after.
- **Each receiver is held at a fixed gain** (its own gain slider's index)
  and at 16 MS/s or less while it measures, and returns to its own
  settings afterwards.
- **If the tone is not found**, lower the attenuation, raise the gain, or
  move the boards closer. **If the top of Gain steps goes flat early**, the
  tone is overloading the receiver: raise the attenuation.
- The tone goes off when a measurement ends, when it is stopped, and when
  the transmitter is disconnected. The board also turns it off by itself
  two minutes after the page last asked for it.
- **Results (.json)** saves the last measurement: levels and settings, no
  device address.
- Not checked on hardware: any of the five on real boards. The tone image
  has been seen to transmit at one frequency.

**Gain in dB.** A gain index is a position in the chip's gain table, not
dB, and the steps need not be equal. *Calibrate gain* measures them.

- **Why five tone levels.** One level cannot cover the table: at low gain
  the tone is in the floor, at high gain it overloads. Each step between
  two neighboring indices is taken from every walk in which both ends were
  usable (12 dB or more over the floor, below −8 dBFS).
- **What is trusted.** A real gain step is the same at every tone level;
  compression is not. A step is *measured* when two or more walks agree to
  1.5 dB, flagged when they disagree or only one walk reached it, and
  *assumed typical* when none did. The note under the plot counts each.
- **What you get.** The plot shows every index in dB against the board's
  reference index (the middle of the measured stretch). The table is kept
  in this browser under the board's label, or its model if it has none: two
  boards of one model differ, so label them first. *Forget* removes the
  selected board's table.
- **Where it is used.** *Gain used* in the readouts adds the gain in dB.
  Each decoded packet's opened row adds *level at gain index N*: the level
  as it would have read at the reference index, so levels taken under
  automatic gain can be compared. The packet export carries it as
  `rssiAtRefDbfs`. The Compare boards level column still uses each board's
  own dBFS.
- **What it is not.** It is relative to one index of one board. It is not
  dBm, and it does not make two boards comparable.
- **On a C5, C6 or original ESP32** use a receiver build made after
  December 30, 2026: before ESP-SDR's fix a manual index could be reported
  while another gain was in use, and a table measured that way is wrong.
- Checked against a made-up receiver with unequal steps only.

**Signal source packets caught.** A Signal source sends numbered packets.
With a decoder on, the table at the bottom of the view shows, for each
source and receiver, how many were caught, how many were sent meanwhile,
the share, the level, and the level against the receiver that hears that
source best. A burst receiver listens a few percent of the time, so the
share is mostly that; compare receivers with each other. The source does
not need to be connected to the page. If it is, **Start** and **Stop**
are on its entry.

## The top of the page

The page is one frame: a bar across the top, the *I want to* row under it,
then the controls in a sidebar on the left and the main area, with its
tabs, on the right.

- **The top bar** stays in view as you scroll. Left to right: the ways in (board, simulator, recording), the board's name
  once connected with its stored label if it has one, then *Record*, *Stop*
  and *Download*, and the links to About and the source.
- **I want to**: one press sets the page up for a job. The solid buttons
  tune, choose a decoder and bring the plots back. The three with a dashed
  edge open a tab instead: *Follow a device* (Devices), *Survey a band*
  (Measure, with the Survey view) and *Compare boards* (Measure, with every
  board's spectrum).
- **The sidebar** holds the controls as cards: *Boards* (with two or more
  boards), *Tune*, *Display* and *Decode*. Press a card's title to fold it;
  what is folded is remembered. The sidebar keeps its place while the main
  area scrolls. On a narrow window it moves above the main area.
- **The tabs** of the main area:

  | Tab | What it shows |
  |---|---|
  | Plots | spectrum and waterfall, the windows, and the packet table under them while *packets under the plots* is checked |
  | Packets | the packet table at full height |
  | Devices | the device list, then the windows (where the Track view opens when you follow a device) |
  | Measure | buttons that open the Survey, Measure and Boards views, Compare boards and the self-test, then the windows and the dock |
  | Recordings | the folder recordings are written into, the list of them with replay, a note for each, and what goes into one |
  | Firmware | flashing a board, and the tabs for a flashed board: Check a board, Check hardware, Signal source, Test tone, Sniffer |
  | Settings | General (remembered controls, saved setups, the tab to open on, addresses by default, what the browser keeps), Advanced, Board and Diagnostics |

  The console is under every tab. The tab is remembered, and is in the
  page's address (`…/#packets`), so a link or a reload lands on it.
- **Board health** (ya-esp32-sdr build): press it for why the board last
  restarted, its temperature, memory, and captures sent. The button then
  shows the temperature and *ok*, *look* or *problem*. Check *keep reading
  every 30 s* to have it stay current; it is off until you check it.
- **The line under the bar** says what the page is doing right now:
  capturing, waiting on the board for a signal, measuring the noise, paused,
  holding one capture, which decoder is running, whether a device is
  followed and whether a filter is on.
- **The sidebar button**, the small icon to the left of *I want to*, takes
  the sidebar away and gives the plots its width. A line at the right of the *I want to* row then still shows
  the frequency, rate, gain, send mode and decoder. The sidebar hides by
  itself while a device is followed and comes back when the follow ends.
- **Minimize** on a panel (spectrum, dock, console) folds it down to its
  title; **Minimize** on a window folds that window. Everything keeps
  running while folded, and what is folded is remembered.
- **Minimize waterfall**, under the spectrum, folds only the waterfall, to
  a thin strip that still shows activity. The spectrum stays as it is and
  the windows below move up. *Restore waterfall* brings back the size it
  had. It is the *minimized* choice of the *Waterfall* size menu, so it is
  remembered with the other controls when those are remembered.
- **Each window is a card.** Its top row has the window's number, its views
  in three labeled groups, and Minimize. *Signal*: Occupancy, Time domain,
  I/Q scatter. *Devices*: Signal level, When heard, Track. *Bench*: Boards,
  Survey, Measure. Under a rule comes the view's own bar of controls, then
  the view. The Measure and Survey bars are grouped the same way (Tone,
  Measure, Result; Where, Run, Save); in a narrow window each group takes a
  row.

## Tuning, gain and what gets sent

- **Frequency, span, filter**: the firmware accepts 100 to 6000 MHz; each
  chip receives over part of that (the *Board* tab says which).
- **Jump to band**: tunes to the middle of a band and stops channel
  hopping. The list holds the presets and any bands you added under *Check
  hardware* on the Firmware tab; a band outside the chip's measured range
  says so.
- **Hardware AGC / manual gain**: AGC follows the signal. Manual gain holds
  still, which is what level comparisons need. On stock ESP-SDR `3ab3b65`
  and on ya-esp32-sdr receiver builds made before December 30, 2026, a C5,
  a C6 or an original ESP32 could report the index asked for while using
  another gain. ESP-SDR's authors fixed that on December 27; receiver builds
  from this source made after December 30 carry their fix (change 9 in
  `firmware/sdr-xw/CHANGES.md`). The C3 and S3 were not affected.
- **Send** (ya-esp32-sdr build): *every capture*, *only captures with a
  signal*, or *only captures where a signal starts*. With the last two the
  board keeps capturing by itself and sends only what passes, so far less air
  time is lost while a capture travels to the computer. The line under the
  control says how many looks each capture cost and what share of the wait
  the radio was listening. Before it starts, the page measures the quiet
  air for a moment: with manual gain, six plain captures to set a level; with
  hardware AGC, six short waits that nothing can pass, to learn how many
  samples the chip flags when there is no signal, and it then asks for
  clearly more than that. Changing the frequency, rate, filter or gain
  measures again.
- **When a decoder is on**, a note above the controls says who is tuning.
  *Take manual control* stops the decoder hopping between its channels and
  choosing the sample rate; *Let the decoder tune again* hands both back.

## The views

*Windows* shows general views in one, two or four windows: spectrum and
waterfall, occupancy, time domain, I/Q scatter, signal level, when heard.
*Trace* shows up to four traced packets side by side. The spectrum has
markers with a table, hold and averaging, and band overlays.

Three more views are described under [Several boards](#several-boards),
though two of them work with one board: **Boards** (every board's
spectrum), **Survey** (one spectrum over a wide range, with quietest
channels) and **Measure** (measurements with a tone or signal source
board).

## Packets and the dock

On the Plots and Measure tabs the dock sits under the plots, with its own
title, its tabs (Packets, Devices, Census, Diagnostics, and Compare boards
with two or more boards) and a *Collapse* button. On the **Packets** tab it
fills the tab: the title, *Collapse* and the *Devices* choice are not shown
there, since the tab itself says what it is and Devices has a tab of its
own. On the **Devices** tab only the device list is shown.

Pick a decoder (BLE advertising, 802.15.4, Wi-Fi) or a *Decode…* preset. The
dock under the views lists what was decoded: *Packets* one row each,
*Devices* one row per sender, *Census* who is in range and who came and went.

- Click a row to open it: every field, the bytes, and buttons to show that
  packet's capture in the views or save its I/Q.
- *Pause table* stops the list moving. *Hold next* freezes the views on the
  next packet that passes the filter.
- *Export* writes JSON or a **pcapng** file for Wireshark. Both hold every
  packet in the list, whichever decoder made it.
  - In the pcapng file, BLE, 802.15.4 and 802.11b packets, and Wi-Fi OFDM
    frames that were read whole, are in their standard formats, so
    Wireshark dissects them.
  - Packets Wireshark has no format for (nRF24, ANT+, a Bluetooth Classic
    access code) are written as plain bytes.
  - Packets with no bytes (an LTE cell sighting, a Wi-Fi OFDM frame of
    which only the header was read, a packet cut off before its end) are
    an empty entry.
  - Every packet carries a comment with what the page decoded: decoder,
    type, address, channel, level, board, and a failed checksum. In
    Wireshark, add the comment as a column (*frame.comment*) to read the
    file as a log.
  - Times are each packet's capture-timed moment, to the microsecond.
  - Read back here by an independent pcapng reader; not yet opened in
    Wireshark itself.

**What the Wi-Fi OFDM decoder reads past the first header.** Every OFDM
frame starts with a header saying its rate and length. Where that header
is a plain frame's (any of the eight rates from 6 to 54 Mbit/s) or the
6 Mbit/s wrapper of a newer format, the decoder reads on:

| What follows | What the page shows | Shown only when |
|---|---|---|
| A plain frame at 6, 9, 12, 18, 24, 36, 48 or 54 Mbit/s | The frame itself: its type, sender and receiver, the network name of a beacon, and its bytes. Type reads `OFDM 6M Beacon`, `OFDM 54M Data`. | the frame's own check sum is right |
| An 802.11n frame | Its signal field: MCS, modulation, streams, 20 or 40 MHz, length, short guard interval, aggregation. Type reads `OFDM HT MCS 7`. | the field's CRC is right |
| An 802.11ac frame | Its signal field: MCS, modulation, streams, 20/40/80/160 MHz, short guard interval, beamformed. Type reads `OFDM VHT MCS 9`. | the field's CRC is right |
| An 802.11ax or 802.11be frame | Which of the two it is. Its fields are not read. | |

- **A whole frame has to be inside one capture** for its contents to be
  read. At 20 MS/s a capture is 0.8 ms, which holds a beacon; at 40 MS/s
  (the only suitable rate on a C3, S3 or C6) it is 0.4 ms, which holds a
  short one. A frame that does not fit, or does not check, is listed with
  its header only, as before.
- This works on 2.4 GHz and, with an ESP32-C5, on 5 GHz.
- Senders of frames read this way appear in *Devices* and the census.
- The faster the rate, the stronger the signal has to be: 54 Mbit/s wants
  about 25 dB. Payloads of 802.11n and newer frames are not read.

**Bluetooth extended advertising.** Bluetooth 5 devices can send a short
pointer on channel 37, 38 or 39 and the advertisement itself on one of the
other 37 channels.

- The pointer (`ADV_EXT_IND`) is always read: the Info column says which
  channel the advertisement continues on, on which PHY, and how much later.
- Check **Extended (other channels)** beside the decoder to also look on
  every other channel inside the span. Advertisements found there read
  `AUX_ADV_IND`, with their address, name and payload like any other. Tune
  so the channel the pointer named is inside the span; a wider sample rate
  holds more channels (seven at 16 MS/s).
- It is off by default because each channel looked at costs decoding
  time, and a decoder slower than the captures arrive drops captures.
- With the box checked, the other channels are searched at both 1 Msym/s
  and 2 Msym/s (the 2M PHY), which needs a sample rate of 8 MS/s or a
  multiple of it. A packet read at 2 Msym/s says so (`phy: 2M`). The I/Q
  views and the device report's sample measurements are for 1 Msym/s only.
- **Long range (coded)**, a second checkbox, also looks for the Coded PHY
  on the channels being looked at. Each bit is sent as 8 or 2 symbols, and
  the decoder takes that coding off before reading the packet as usual; a
  packet read this way says `phy: coded S=8` or `coded S=2`.
- A packet at 8 symbols a bit lasts 0.4 ms before its contents begin and
  64 µs for each byte after, so a typical one is 1.2 to 1.6 ms long. It is
  read whole only where a capture is that long: an ESP32-C5 at 8 MS/s
  (2.05 ms) or 4 MS/s (4.1 ms). On a 1.02 ms capture (the C3, S3 and C6 at
  16 MS/s) it is found, named from its header where that fits, and shown
  as cut off. Packets at 2 symbols a bit fit everywhere.
- **With long range on and *Optimize rate* checked, a board that has
  4 MS/s (the C5) is put there**, and *Auto tune* tunes 1 MHz above the
  channel, not 2, so the channel still fits in the 4 MHz span. Ordinary
  advertising decodes there too. With long range off the C5 stays at
  8 MS/s as before. Tuning by hand at 4 MS/s: 2403, 2427 or 2481 MHz.
- Checked against made-up signals only: no real long-range advertiser has
  been decoded yet.

**nRF24 (Enhanced ShockBurst).** Older wireless mice and keyboards, radio
control and many hobby links use Nordic's format at 1 or 2 Mbit/s on any
whole megahertz from 2400 to 2525.

- These packets have no fixed marker: the address is the marker, and it is
  not known beforehand. The decoder goes by energy. A burst is shown only
  when its preamble alternates, its length field makes the packet exactly
  as long as the burst lasted, and its two-byte CRC is right.
- Each row gives the address (written `nrf-E73C5A1142`), the channel, the
  payload length and bytes, the packet number and whether an
  acknowledgement was asked for. An empty packet is an acknowledgement.

**ANT+ sensors.** Heart-rate straps, bike power meters, speed and cadence
sensors and trainers send one short packet a few times a second on
2457 MHz.

- Each row gives the sensor's number (written `ant-4660`), its kind, and
  what it says where that is read: the heart rate of a heart-rate sensor,
  power and cadence from a power meter's main page. Other kinds show their
  eight bytes.
- ANT's radio layer is not published by its owner. The decoder follows what
  others have measured (the ESPwn32 paper, WOOT 2023, and the WHAD
  project's description): one preamble byte, two bytes worked out from the
  network key (`A6 C5` for ANT+), device number, device type, transmission
  type, a flags byte, eight payload bytes and a CRC-16.
- Those descriptions do not say which bit goes on the air first. The
  decoder tries the twelve orders that fit them and shows a packet only
  when its CRC is right in one. The order that fitted is in the packet's
  details (`variant`). **No real sensor has been decoded yet**: the first
  one settles the order, and the others can then be taken out.
- ANT on other networks and frequencies, and ANT-FS file transfer, are not
  read.

**Bluetooth Classic (presence).** Headsets, speakers, car kits and older
keyboards.

- Every packet begins with an access code made from the lower half of one
  device's address (the link's master). No address has to be known
  beforehand: at each bit position the decoder takes the 24 bits where
  that half would be, works out the code it would give, and compares. A
  match is shown as `bt-5A11C3`.
- `bt-9E8B33` is not a device: it is the code devices use while looking
  for others. Type *Inquiry* marks these; *ID* is an access code alone
  (searching, calling); *Packet* is one with more after it.
- Nothing after the access code is read. The header is scrambled with the
  master's clock and checked with more of its address, neither of which is
  in the packet.
- These links change channel 1600 times a second across 79 MHz, so a
  capture catches about span / 79 of the packets: a fifth at 16 MS/s.
  *Optimize rate* picks 16 MS/s (20 on a C5), and *Auto tune* walks the
  band in six steps.
- The sync word arithmetic is checked against the two values printed in
  the Bluetooth specification. No real device has been decoded yet.

**LTE cell search.** Tune to the middle of an LTE downlink, to the nearest
whole megahertz. The Survey view shows downlinks as flat blocks 5 to 20 MHz
wide, in North America near 1.9, 2.1 and 2.5 GHz.

- Every cell sends two sync signals every 5 ms in the middle 0.93 MHz of
  its carrier. The first gives the cell's number within its group and
  where a symbol begins; the second, one or three symbols earlier, gives
  the group. Together: the cell's identity, 0 to 503.
- A capture is one window and the signals come every 5 ms, so a 1.02 ms
  capture holds them about one time in five. An ESP32-C5 at 4 MS/s
  (4.1 ms) holds them most times.
- Shown: the identity, FDD or TDD, the prefix length, and the carrier's
  frequency. Carriers sit on a 100 kHz grid and a base station holds its
  frequency to 0.05 parts in a million, so what is left between the
  carrier and the grid is this board's own tuning error. That is shown in
  kHz and in parts per million, and is a better reference than anything
  else the board can receive.
- The carrier is looked for up to 0.5 MHz either side of where the board
  is tuned. When only the first signal is in the capture the row says
  *LTE sync* and names no cell.
- Not read: what the cell broadcasts (its operator, its bandwidth), and
  5G, whose sync block is a different signal. Checked against made-up
  signals only.
- Up to 8 MS/s every whole megahertz in the span is searched; above that,
  only the three busiest, so tune near the link.
- Not read: the older fixed-length ShockBurst format, 250 kbit/s, and
  links set to the one-byte CRC (eight bits are too few to tell a packet
  from noise when the address is unknown).
- Addresses are treated like any other: stand-ins in the event log and
  session report.

**What a BLE advertisement says.** For five open formats the Info column
shows the contents instead of just the maker's name, and the opened row lists
each reading:

| Format | What is shown |
|---|---|
| BTHome v2 | Sensor readings: temperature, humidity, battery, pressure, doors, buttons and the rest of its object table. Encrypted ones are marked as such and not read |
| Ruuvi (formats 3 and 5) | Temperature, humidity, pressure, acceleration, battery |
| iBeacon | Its UUID, major and minor |
| Eddystone | The URL, the UID, or its telemetry (battery, temperature, uptime) |
| Drone Remote ID | The aircraft's ID and type, its position, height and speed, its operator's ID and position, its free-text description |

These need no setting: they are read from BLE advertising packets as they
are decoded. `payload == bthome` in the filter shows one format, `has
payload` all five. Remote ID carries the position of an aircraft and of the
person flying it; it is broadcast for anyone to read, and it is still someone
else's data, so exports that hold it belong with the files you keep private.

## The packet filter

![The packet dock with an expression in the filter box and the saved filters under it](../media/packets-filter.png)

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
`rssi`, `snr`, `len`, `crc`, `info`, `name`, `company`, `payload` (`bthome`,
`ruuvi`, `ibeacon`, `eddystone` or `remoteid`), `raw` (the bytes as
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

![The follow bar](../media/follow-bar.png)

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
decoder hopping between channels. On the ya-esp32-sdr build of the receiver it
also sets *Send* to "only captures where a signal starts".

**When the address changes.** Many BLE devices change their address every
few minutes so that they cannot be tracked. By default the follow stays on
the one address and says when it has gone quiet. Check *carry over when its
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
advertises too little to be recognized by.

A follow ends with *Stop following*, or when you connect again.

### The Track view

![The Track view beside the I/Q scatter with its trail](../media/track-view.png)

*Track* is one of the views a window can show. It needs a follow. Time runs
left to right and every packet from the followed device is a point, in four
lanes:

| Lane | What it is |
|---|---|
| level | the packet's strength, in the unit the table shows |
| offset | how far its carrier sat from the channel center, kHz |
| I/Q error | how clean the packet was, dB; lower is cleaner |
| gap | seconds since the previous packet from the device |

- **Click a point** to select that packet: the I/Q scatter and time domain
  (on Selection) show it, and its row is selected in the table. **Left and
  right arrows** step packet by packet while the track has the focus, as do
  the *← earlier* and *later →* buttons. **Esc** or *Newest* goes back to
  following the newest packet.
- *Last* sets how far back the track looks: 60 s, 5 min, 30 min, or
  everything since the follow began (up to 2000 packets).
- **Trail** (a checkbox on the I/Q scatter): the last 30 packets from the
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

### The device report

With a device followed, **Device report** in the Track view puts everything
the track holds about its transmitter on one page. **Report as a page
(.html)** saves it as a page to open and print; **Report (.json)** saves the
figures.

| Line | What it is | How to read it |
|---|---|---|
| Carrier offset | How far the device sits from its channel's center, in kHz and ppm | Includes the receiver's own crystal error. Compare devices on one receiver, or one device on two. |
| Drift | Change of that offset per minute | A device warming up drifts; so does the receiver. |
| Deviation | How far the frequency swings either side (BLE only; nominal 250 kHz) | Reads up to a tenth high on a weak signal. |
| Modulation error | How far the samples sit from where they should, in dB and percent | Includes the receiver's noise: the stronger the signal, the truer. |
| Level | The device's level, and per board when several heard it | The board's own dBFS. Use a fixed gain. |
| Power ramp | Time from 10 % to 90 % of the packet's power at its start, and back at its end | The receiver's channel filter sets a floor of about a microsecond. |
| Sending interval | The interval behind the packets that were caught, and its jitter | See below. |
| Channels | How many packets on each channel | |

- **The sending interval** is worked out from the gaps between caught
  packets, which are mostly several intervals long. Bluetooth adds a
  random 0 to 10 ms to every advertising interval, so a device set to
  100 ms reads about 105 ms with about 3 ms of jitter when nothing is
  wrong. When so many intervals pass between catches that no interval can
  be told (a fast advertiser, rarely caught), none is given. Putting the
  board on one channel with auto tune off, or adding boards on the same
  channel, catches more.
- **Stand-in or real address.** By default the device is called device-1
  and its name is replaced by its length: safe to show. Check **real address
  and name** for your own devices; the file name then says `real`, and the
  report should stay private.
- **Measured on the selected board's captures.** Frequency, deviation,
  quality and ramp need the samples, which are kept for the selected board
  only. Level is listed for every board that heard the device.
- It is an indication from an uncalibrated receiver, not a compliance
  test. The Measure view's gain steps and passband say how far the
  receiver itself can be trusted.
- The start of a packet is in a capture only by chance, unless *Aim
  captures at this device* (Track view) is on: it has the board capture at
  the moment the device is expected to send.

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
of 300 to 400 packets each, December 27, 2026). Real devices will differ:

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

*Keep a log*, under the track, keeps a record of what was followed and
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
- **With real addresses (my own devices)**: check this before starting a log
  to have addresses and names written as they are. The first line of the
  file then says so. Such a log holds other people's addresses too if their
  devices were followed: keep it out of the repository.
- The file is JSON Lines: each line is one JSON object. The first says what
  the file is, when it began, which kind of addresses it holds, and the
  tuning and decoder at that moment.

The page's serial console log (*Download log* in the Console panel) is a
different thing: it is the conversation with the board.

## The census

![The Census tab](../media/census.png)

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

With *Keep a log* on, every arrival, departure, return, join and unjoin is a
line in the log, with stand-ins for addresses unless real ones were asked
for.

## Traces

A trace follows one device or keeps one packet, with its own color in the
table and its own column in the *Trace* workspace. Start one from an opened
packet row or from the Devices tab.

## Recording and replay

*Record* in the top bar saves captures as SigMF; *Stop* ends the recording.
Recordings hold other people's device addresses: keep them private.

The **Recordings** tab decides where they go.

- **Choose a folder…** Pick a folder on this computer once. From then on
  every recording is written into it the moment you press *Stop*, and the
  tab lists what is in the folder. Chrome and Edge can do this; other
  browsers cannot, and the tab says so.
- **Pick a folder that is not inside a public repository.** The page sees
  only the folder you choose. It never writes over a file (a second file of
  the same name gets `-2`), and it cannot delete one.
- **After the browser restarts** it may ask before letting the page use the
  folder again: press *Allow this folder again*.
- **Without a folder**, recordings stay in the tab and are listed as *this
  tab only*, each with a *Download* button. They are gone when the tab
  closes. If they pass 256 MB together the oldest is dropped, and the
  console says which.
- **The list** shows every file in the folder, newest first, with a mark:
  *addresses: keep private* for recordings, packet exports and logs with
  real addresses; *safe to share* for reports that hold counts and levels
  only; *not made by this page* for anything else. An event log is read to
  see which it is. A name the page does not know is never called safe.
- **Replay** on a recording plays it through the views and decoders in
  place of a board, so disconnect first. *Open recording…* in the top bar
  does the same for a file from anywhere.
- **Several boards in one file**: *● Record all boards* in the board list
  (see *Comparing boards on the packets they share*). The file is listed
  here with *Replay* like any other.
- **Every capture's time** is in each recording as `espsdr:host_time`
  (seconds on this computer's clock, the first sample), with
  `espsdr:time_unc_ms` and how it was timed.
- **A note in each recording**: one line (where, which antenna), written
  into the metadata of every recording made from then on as `espsdr:note`.
- *What goes into a recording*: every capture, or only those where
  something decodes.

*Stop using this folder* forgets the choice; the files stay where they are.
The browser keeps only its handle to the folder, not the recordings.

## Settings

The **Settings** tab has four parts: *General*, *Advanced*, *Board* and
*Diagnostics*.

**General**

- **Remembered controls**: the page remembers the Tune, Display, Decode,
  Advanced and recording controls between visits. Uncheck *Remember settings
  on this device* to stop and remove what was stored. *Export* and *Import*
  move them between computers as a small file; *Reset* puts them back.
- **Look**: how the page is drawn, on every page of the site.

  | Choice | Options |
  |---|---|
  | Tone | *Follow this computer* (its light or dark setting), Dark, Light, or Sepia, a warm paper color |
  | Contrast | *Follow this computer* (its more or less contrast setting, otherwise Standard), Soft, Standard, High |
  | Waterfall colors | Classic (blue, green, yellow, red); Viridis and Cividis, which get steadily lighter from dark blue to yellow and suit eyes that confuse red and green; Gray |
  | Text size | Small, Normal, Large. The whole page scales, plots included |
  | Font | the page's own (Atkinson Hyperlegible) or the computer's |
  | Reduce motion | no transitions or blinking, whatever the computer says |

  Soft is for eyes that find strong contrast glaring. Every combination
  keeps text at 4.5:1 against its background or better, and 7:1 on High.
  The button in the top bar still flips between dark and light. Until you
  choose, the page follows the computer.
- **Where things are kept.** Everything on the page that saves says where,
  with one of these marks beside it. Hover over a mark for the detail.

  | Mark | Where that is |
  |---|---|
  | *kept in this browser* | the browser's local storage on this computer. Not a cookie: it is never sent to a website. Gone if you clear this site's data; another browser or computer does not have it |
  | *held in this tab* | in memory, until the tab closes |
  | *saved as a file* | a file the browser downloads; the page keeps no copy |
  | *written to your folder* | files in the recordings folder you chose |
  | *stored on the board* | the board's own flash memory; it travels with the board |

- **Saved setups**: type a name and press *Save the controls as they are*.
  The setup appears in the list with what it sets (frequency, rate, gain,
  decoder). *Use* sets the controls from it; *Delete* removes it. Saving
  under a name that exists replaces that setup. Up to 24 are kept. A setup
  holds the same controls as the settings file.
  Setups are kept in this browser. *Export setups…* downloads them all as
  one JSON file (`ya-esp32-sdr-setups-….json`), to keep or to carry to
  another browser; *Import setups…* adds a file's setups to the list, where
  one of the same name replaces yours. The file holds control values only.
- **When the page opens**: *Open on* is the tab the page starts on. The
  default is the tab you were on. A link that names a tab still wins.
- **Addresses in the files you make**: off, the event log and the device
  report start with stand-ins such as `device-1`, safe to show. On, they
  start with real addresses and names, for your own devices. Either checkbox
  can still be changed where it sits. Recordings and packet exports always
  hold real addresses.
- **What this browser keeps for the page**: every stored entry in plain
  words, with its size and a *Forget* button. *Forget everything…* (press
  twice) removes them all and the choice of recordings folder; reload to
  start as new. Nothing here leaves the browser, and files on your computer
  are never touched.

The row of tabs under the dock.

**Display** (in the control strip, not a tab)

| Control | What it does |
|---|---|
| Floor, Range | the bottom of the level scale and how many dB it spans, for the spectrum and waterfall |
| Trace averaging | off, short, medium or high: how many captures the spectrum trace is averaged over |
| Band overlay | channel marks for Wi-Fi, BLE or 802.15.4 on the spectrum |
| Trace | live alone, or with a peak hold that decays, a frozen maximum, or a frozen minimum; *Reset hold* starts the hold again |
| persistence | colors each point by how often the spectrum has been there lately, so rare bursts stay visible under the trace |

**Advanced**

| Control | What it does |
|---|---|
| Analog filter | the radio's low-pass filter before the converter. *Auto* leaves the chip's calibrated setting alone |
| FFT bins | how finely the spectrum is divided: more bins, narrower bins, slower drawing |
| FFT window | trades sharpness against leakage. Hann is the default; Blackman-Harris for dynamic range; flat-top for accurate amplitude; rectangular is sharpest and leakiest |
| Image reject | estimates the mismatch between I and Q over each capture and suppresses the mirror image in the spectrum. The I/Q scatter stays uncorrected, so the imbalance can still be seen there |
| Sample depth | 8-bit or 10-bit samples. 10-bit is about a fifth slower over USB |
| Level units | raw dBFS, or approximate dBm after a one-point calibration: point a known signal at the radio, enter its level under *cal to*, and press *set from peak*. Differences (SNR, marker deltas) never change |

**Recordings tab**: keep *all bursts* (a faithful capture, the default)
or *only bursts that decode* (smaller, but it drops the misses and needs a
decoder on).

**Board**: what the connected board reports about itself, and its spare
GPIO pins. *Float* leaves a pin unconnected. Check what is wired to a pin
before driving it, and leave pins marked *boot* alone unless you know the
board: a level left on one can stop it starting.

**Settings**: *Remember settings on this device* keeps the Tune, Display,
Decode, Advanced and Recording controls and the options inside the windows.
*Export* and *Import* move them between browsers; *Reset to defaults* puts
them back. Kept separately, and not in the exported file: the theme, the
window layout, which panels are minimized, saved filters, baselines, the
band table from Check hardware, and the census and follow switches.

**Diagnostics**: the next section.

## Diagnostics and the self-test

### The session report

The **Diagnostics** tab of the dock (beside Packets, Devices and Census)
is where to look while a test runs and where to get its data from.

- **The table** has a row per board, refreshed every second: chip and
  firmware; captures a second now and its range over the last quarter
  hour; wait, read and worst wait per capture; retried captures and
  errors (hover for the last error); how its captures are timed and its
  crystal's rate; temperature, free memory and uptime from the board
  itself (asked every 15 s while the tab is open); and what its firmware
  can do beyond stock.
- **Put to use in this session** ticks each thing off once the page has
  seen it happen: a real board, two at once, shared packets, a crystal
  rate, timed captures, the wire, each kind of packet, a survey, a
  measurement, a device report. What is not checked has not been tried in
  this session. Hover a checked one for the figure behind it.
- **Decoded in this session** counts packets by kind.
- **What is being tested**: a line of your own that goes into the report.
- **Session report (.json)** writes down everything the page is doing at
  that moment. It is the file to save after each test and to send with a
  question. **Copy summary** gives the same as about a screenful of text.
- **Collect** counts what happens over 30 s to 15 minutes from the moment
  it is pressed, then saves a session report with those figures in it:
  per board, captures, captures a second, kB/s, worst wait, retries and
  errors over exactly that time, and what was decoded in it. Set the test
  up, write what it is, press Collect, and leave it alone.

| Part | What is in it |
|---|---|
| Each board | Chip, label, firmware and its capability words, settings, captures a second now and sampled every 5 s over the last quarter hour, and whether it is paused or surveying |
| Its link | Average wait and read time per capture, the worst wait, kB/s, how many captures had to be retried, errors and the last one |
| Its clock | Whether captures are timed by the board's clock or by arrival, how many readings, the best round trip, the crystal's rate once known |
| Its health | Temperature, free memory, uptime and last reset reason, where the firmware reports them |
| The decoder | Which, its counters, coverage per board |
| Comparison | The Compare boards tables |
| Survey | Range, coverage, floor, quietest channels, what stands out, the channel table |
| Measurement | The last one from the Measure view |
| Timed captures | Capture together, the wire and aiming: how many, how well they fit |
| Put to use, decoded | The checked list and the counts by kind |
| Collection | The figures of a timed collection, when the report came from Collect |
| Log | The last 200 lines, including ones the log is set not to show |

- **No device address is in it.** The tables hold none. In the log, every
  address is replaced by a stand-in (device-1, device-2, the same one for
  the same address) and advertised names by their length. Board labels you
  set yourself are kept.
- **For boards that misbehave together**, compare two reports: one board
  alone, then all of them. Look at captures a second (and dips), worst
  wait, retried captures and errors per board.
- Making the report asks each board for its health once. It changes
  nothing.

The older *Collect sample* below records one board's raw replies to a fixed
set of commands; it is still the thing to attach to a bug report about the
protocol.

The *Diagnostics* tab has the link's error counts and the hardware
self-test, which measures capture rates, sweeps the bands, checks the
decoders (BLE, 802.11b, 802.15.4 and, since report format 10, BLE long
range, ANT+, Bluetooth Classic and an LTE cell search over the bands the
chip receives; the full test takes about five minutes, the decoder check
alone about two) and, on the ya-esp32-sdr build, measures how much of the time the
radio listens while it waits for a signal. Its JSON report holds counts only
and is safe to share.

## The Firmware tab

The firmware tools are the **Firmware** tab of the main area. The sidebar is not shown on this tab, because none of its controls act here. They were a page of their own until December 29, 2026; a link to the old page, `firmware.html`, lands on the tab. The tool's own connection (the top bar) and the connections these tabs make are separate, so the tool can hold a receiver while a tab here drives a signal source or a sniffer on another port. To flash a board the tool is connected to, disconnect it in the top bar first.

![Flash a board: one tab per firmware image](../media/firmware-flash.png)

- **Flash a board**: one tab per firmware image. The chip is detected and
  its build is written, each file checked against its SHA-256. Each tab
  names its source: the stock receiver is ESPARGOS's ESP-SDR, built
  unchanged from their repository; the ya-esp32-sdr build comes from the copy
  of that source in `firmware/sdr-xw/`, with its change log beside it. To
  build an image yourself, see
  [appendix B](#building-the-firmware-yourself).
The strip at the top of the page says whether the page holds a board right
now, which chip it is and which tab has it, with a Disconnect button. Only one
tab holds the board at a time: connecting in one tab, or starting a flash,
makes whichever tab had it let go, and that tab says why. Readings already
taken in *Check hardware* stay on the page. The main tool is a different
browser tab and has to be disconnected by hand.

- **Check a board**: works out what a board is running and whether it
  answers as it should, including restart cause and temperature where the
  firmware reports them. The port is let go as soon as the check ends, so
  the main tool or another tab can use the board straight away; *Check
  again* and the command box open it again by themselves, and the command
  box lets go after ten quiet seconds. *Check another board…* moves on to
  the next board on the bench. If a board is unplugged, the tab says so and
  offers the choice again.
- **Check hardware**: for a receiver board. Board health, a name for the
  board, the level in each band, an antenna check and a tuning survey across
  any range. Gain set to *mid* or *high* is a starting point: on a band's
  first reading it is lowered until no sample hits full scale, and kept there
  until *Clear*. A survey point that stands out is measured a second time
  from a slightly different tuning. A signal on the air stays at its
  frequency; the receiver's own products move with the tuning and are
  marked as such; traffic that was gone the second time is marked as seen
  once.
  For the antenna check: measure with the antenna near a signal,
  move it well away or cover it and measure again, and repeat both in turn
  until the page gives a verdict (three or four rounds is usual). A progress
  bar under the buttons shows the readings taken of each state as dots, what
  to do next and how many readings the earliest verdict still takes, and
  every reading as a chip whose × takes it out again (for one made with the
  antenna in the wrong place). The count is not fixed: a band with one
  signal settles in three readings of each, a busy band takes five or six.
  One band passing is good enough, and the bar says so; bands that have not
  passed stay yellow, with the readings they have against the readings they
  would take. The verdict
  is a list with one entry per band: the result in a few words, then how
  large the change was and where, how many readings went into it, and how
  often luck alone would have done the same. Do not
  unplug the antenna to make the change: U.FL connectors wear out after a
  few dozen uses.
- **Signal source**, **Test tone**, **Sniffer**: control boards running
  those images. Each tab has its own connection, so several boards can be
  connected at once.

![Check hardware, on the simulated board](../media/check-hardware.png)

## Keyboard

These work when no box, button or table row has the focus:

| Key | Does |
|---|---|
| `/` | jump to the packet filter |
| Space | pause or resume captures |
| `F` | follow the selected (or newest) packet's device; again to stop |
| ← → | while following: the packet before or after, as in the Track view |
| Esc | back to the newest packet; also closes the cell menu |

Firmware tab's tabs: arrow keys, Home, End. Packet table: Tab to a row, Enter
to open it. The cell menu is opened with a right-click (there is no key for
it yet).

## What to keep private

Other people's devices have addresses, and an address identifies a device.

| File | Holds | Share it? |
|---|---|---|
| Self-test JSON, sniffer summary, firmware diagnostics, hardware-check report | counts, levels, the board's replies | yes |
| Baseline file | levels and spreads | yes |
| Session report (`…-session-….json`) | every board's settings, link and clock, counters, the log with addresses replaced | yes |
| Board comparison (`…-boards-….json`), measurement results (`…-level/gain/gaincal/passband/sweep-….json`), survey spectrum and busy-by-minute CSV | counts, levels, differences between boards | yes |
| Event log whose first line says `"addresses":"stand-ins"` | stand-ins such as device-1 | yes |
| Event log whose first line says `"addresses":"real"` | real addresses and names | no |
| Device report whose `addresses` says `stand-ins` | figures about one device, named device-1 | yes |
| Device report whose `addresses` says `real` (file name has `real`) | the device's address and name | no |
| Collection report (`hardware-log/…-collect-….json`, from `tools/hw_collect.py`) and the summary `tools/decode_recording.mjs` prints or saves | the board's replies; counts of packets and of different senders; LTE cells by number | yes |
| Recordings (`.sigmf`, self-test `.tar`, recordings of several boards `…-boards-recording-….tar`, everything in `captures/`), packet exports (JSON, pcapng), sniffer frame logs | whatever was on the air | no |

"Yes" means it can go in the repository or be shown in a demo.

Senders are written in several forms, and stand-ins replace all of them:
addresses like `C6:BA:4D:F7:89:50`, 802.15.4 short addresses, `nrf-…`,
`bt-…` (half of a Bluetooth Classic address) and `ant-…` (an ANT+ sensor's
number). Until December 30, 2026, the event log left `nrf-…` as it was: a log
of nRF24 devices made before then holds their addresses even when its first
line says stand-ins. LTE cells (`cell-301`) are masts, not people's devices,
and are left as they are.

---

# Reference

## A. What the hardware was measured to do

Measured, as opposed to what a datasheet says. Every number comes from a
file in `hardware-log/`. The tables are from the self-test runs of 6 and 7
December 2026 on stock ESP-SDR `3ab3b65` (Edge 158 on Windows, native USB
Serial/JTAG). Later runs are listed in `hardware-log/README.md`.

### The USB link is the ceiling on capture rate

| | ESP32-C3 | ESP32-S3 | ESP32-C5 |
|---|---|---|---|
| Captures per second, 8-bit (32,760 bytes each) | 17.9 to 18.4 | 18.6 to 20.7 | 17.7 to 19.1 |
| Captures per second, 10-bit (40,950 bytes each) | 14.9 to 15.0 | 14.9 to 16.6 | 14.6 to 15.5 |
| Time reading one 8-bit capture off the link | 44 ms | 43 to 46 ms | 45 ms |
| Time the board spends capturing and answering | 7.5 to 8.6 ms | 3.8 to 5.5 ms | 4.3 to 8.1 ms |
| Page DSP per capture | about 4 ms | 1 to 4 ms | 2 to 4 ms |
| Through the page's own loop, drawing | 18.4 /s | 19.4 to 19.8 /s | 15.1 to 18.2 /s |

- **Throughput is about 730 kB/s on all three chips** (32,760 bytes in about
  45 ms), whatever the sample rate. That is the full-speed USB Serial/JTAG
  port, not the chip.
- Roughly 80 % of every capture cycle is transfer. A faster chip does not
  help; fewer bytes per capture, or a high-speed USB or Ethernet path, does.
- Gap-free I/Q over this link is limited to about 365 kS/s at 8 bits.

### How much of the air a burst receiver sees

| Capture rate | Length of one capture (16,380 samples) | Share of time listening at 20 captures/s |
|---|---|---|
| 80 MS/s | 0.20 ms | 0.4 % |
| 40 MS/s | 0.41 ms | 0.8 % |
| 20 MS/s (C5) | 0.82 ms | 1.6 % |
| 16 MS/s (C3, S3) | 1.02 ms | 2.0 % |
| 4 MS/s (C5) | 4.10 ms | 8.2 % |

- A frame longer than one capture can be recognized but never checked: a
  1 Mbit/s Wi-Fi beacon (2 to 4 ms) does not fit at 16 MS/s.
- On a busy 5 GHz channel, 23 of 50 captures held any signal.

### What the decoders were seen to do on real air

| Decoder | Confirmed on | Result |
|---|---|---|
| Wi-Fi OFDM headers | ESP32-C5, 5 GHz | 416 frame headers in 20 s on channel 44, each matching its measured airtime |
| BLE advertising | ESP32-C3, ESP32-S3, ESP32-C5 | 38, 54 and 58 packets with a good CRC-24 in 10 s, from 31, 33 and 39 addresses (the C5 at 8 MS/s, a 2.05 ms capture). About half of what is found passes; a fifth to a quarter runs past the 1.02 ms capture |
| Wi-Fi 802.11b | ESP32-S3 | ACK, RTS and CTS frames with a good FCS. Beacons are found but never fit in one capture |
| 802.15.4 | none yet | Nothing was on the air in any run |
| nRF24, BLE extended and 2M, Wi-Fi OFDM payloads and 802.11n/ac fields | none yet | Checked against made-up signals only |
| ANT+, Bluetooth Classic, BLE long range, LTE cell search | none yet | Added December 30, 2026. Checked against made-up signals only; `tools/hw_collect.py` records what a check on real air needs |

### Levels

- With hardware AGC on, frames arrive at about -10 dBFS regardless of how
  strong they were on the air. Stock ESP-SDR does not report the gain it
  used, so levels cannot be compared between captures. The ya-esp32-sdr build
  reports the gain index of every capture (an index into the chip's gain
  table, not dB), which makes a comparison possible once it is calibrated.

### Control path

| | ESP32-C3 | ESP32-S3 | ESP32-C5 |
|---|---|---|---|
| A text command and its reply | about 155 ms | about 160 ms | about 160 ms |
| Interrupt: resynchronised after | 24 ms | 39 to 41 ms | 12 ms |
| Reset: board answering again after | 1.6 s | 1.6 to 1.7 s | 1.7 s (2.9 s once) |
| Port survives a reset | yes | yes | yes |

### Reception range

| Chip | Measured to receive |
|---|---|
| ESP32-C3, ESP32-S3 | 1850 to 2750 MHz. Nothing at 5 GHz: captures succeed and hold noise. |
| ESP32-C5 | 2200 to 2650 MHz and 5180 to 5805 MHz. Frames were decoded on channel 161 (5805 MHz) on December 7. Channel 165 (5825 MHz) shows signal but no confirmed frame. |
- How the chips reach below 2210 MHz, and what harmonics may add, is in
  *Everything the firmware controls on the chip* (appendix B).

## B. How the firmware additions work

Background for the parts of this project's own firmware that change what
the page can do. The commands themselves are in `PROTOCOL.md`.

### Where the receiver's source is

The ya-esp32-sdr build of the receiver is ESPARGOS's ESP-SDR with this
project's additions. Its source is in `firmware/sdr-xw/`: a copy of ESP-SDR
at the pinned commit, changed in ten files, with three files added. It is
their work and carries their license.

- **`UPSTREAM.md`** in that directory says what was copied, from which
  commit, and how the copy is checked.
- **`CHANGES.md`** is the change log: one entry per change, with the files
  it touched and where it has run.
- **Build it** with `python firmware/fetch_esp_dsp.py` once, then ESP-SDR's
  own `idf.py` command inside the directory (`UPSTREAM.md` has it).
- **The board's revision** (`VERSION?`, shown on the *Board* tab) is the
  commit of this repository the image was built from. Builds made before 29
  December 2026 report ESP-SDR's commit followed by `-dirty`.
- **The stock image** is still built from ESPARGOS's repository, unchanged,
  for comparison.

### Building the firmware yourself

Not needed to use the site: the Firmware tab flashes builds made by the
repository's workflow. For changing the firmware, or building exactly what
you flash.

1. **Install ESP-IDF** at the commit `firmware/sdr-xw/firmware-targets.json`
   names for your chip, and switch it on in the terminal (`export.sh`, or
   `export.ps1` on Windows). The README's *Build the firmware* section has
   the commands for both.
2. **Fetch one library, once.** ESP-SDR uses Espressif's esp-dsp, which the
   repository does not store:

   ```sh
   python firmware/fetch_esp_dsp.py
   ```

3. **Build and flash the receiver**, here for an ESP32-C5:

   ```sh
   cd firmware/sdr-xw
   idf.py -B build-c5 -DIDF_TARGET=esp32c5 -DSDKCONFIG=build-c5/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.esp32c5 build
   idf.py -B build-c5 -p /dev/ttyACM0 flash
   ```

   For a C3, C6 or S3 change `c5` in three places. On Windows the port is
   `COM5` or similar. Hold BOOT while plugging in if the board does not
   take the flash.
4. **This project's own images** build the same way in `firmware/sigsrc`,
   `firmware/sniffer` and `firmware/tone`, without the
   `-DSDKCONFIG_DEFAULTS` part.

A board flashed this way reports the commit of your copy of the repository
as its revision, with `-dirty` if you had uncommitted changes. The Firmware
page offers an image only when it has a build for every chip the image
lists, from a commit with nothing uncommitted, so for one board `idf.py
flash` is the way.

After changing the receiver's source, add an entry to
`firmware/sdr-xw/CHANGES.md` and run `node tools/xw_source.mjs` and `sh
firmware/test/run.sh`.

### Why the board waits for a signal itself (`XW_GATE`)

A capture is one snapshot: the chip writes 16,380 samples into a memory
bank and raises a "done" bit. The hardware appears to have trigger inputs,
but none is documented, so this project does not use them. What costs the
time is not the capture but sending it: the radio is idle for the 43 ms a
capture takes to reach the computer, so it listens 2 to 8 % of the time.

| Chip | Rate | Capture itself | Board answers after | USB transfer | Listening share, every capture sent |
|---|---|---|---|---|---|
| C5 | 4 MS/s | 4.1 ms | 7.8 ms | 43.7 ms | 8 % |
| C5 | 8 MS/s | 2.1 ms | 5.7 ms | 43.8 ms | 4 % |
| S3 | 16 MS/s | 1.0 ms | 5.0 ms | 43.9 ms | 2 % |
| C3 | 16 MS/s | 1.0 ms | 8.1 ms | 42.5 ms | 2 % |

With the gate, the board captures again and again, looks at each capture
itself, and sends only one that holds a signal. Worked out from the table,
the listening share while waiting should be at least 53 % on the C5 at
4 MS/s, 36 % at 8 MS/s, 21 % on the S3 and 13 % on the C3. Those are bounds
from the stock firmware, not measurements of the gate; the self-test
measures the real figure on your board.

Two tests decide whether a capture holds a signal. With a fixed gain it is
the size of the samples against a level. With automatic gain the level says
little, so it is a flag the chips set on samples taken while a signal
arrives (bit 27 of each sample). That flag was found by measurement on the
C3, S3 and C5 on December 22, 2026, and is not documented by Espressif. It is
not silent on quiet air everywhere: an ESP32-S3 at 80 MS/s showed 17
flagged samples in 105 of 109 captures on December 28, with the gain moving
several times inside every capture. So the page first asks the board what
its quiet captures hold and sets the count clear of that, and the self-test
records the figure for each rate. If the flag turns out not to separate
signal from quiet on a chip, use manual gain there. A strong signal that never stops
passes every time, and the gate then gains nothing.

### The test tone

Espressif publishes a small set of RF test functions for certification
(`esp_phy_cert_test.h`): a carrier at a chosen frequency, and Wi-Fi and BLE
test packets. The *Test tone* image is a thin command layer over them. It
is the only image here that can hold a steady carrier, which is what a
calibration needs. A carrier blocks its frequency completely: keep it
attenuated, short, and off channels in use.

### Sample rates

The chips differ. The C5 offers 80, 40, 20, 10, 8 and 4 MS/s. The C3 and S3
offer 80, 40 and 16 MS/s through two divider bits; a further division to
8 MS/s looks possible from the register layout and has not been tried. The
S3 alone has a continuous narrowband stream in stock ESP-SDR (`IQS`, up to
about 250 kS/s), which the page does not use yet.

### Gain

The ya-esp32-sdr receiver build reports, with each capture, the gain index
it was taken at. The index is a position in the chip's gain table, not dB.
Turning it into relative dB needs a steady signal at each index, which the
test tone supplies: *Calibrate gain* in the Measure view captures the same
carrier at every index, at five tone levels, and keeps a table for the
board (*Measuring with a board that transmits*, *Gain in dB*). It gives
relative dB, not dBm, since nothing here knows the absolute power at the
antenna. It has not been run on a real board yet.

### Everything the firmware controls on the chip

A reference for what can be set on a board, and whether the page uses it.
It is drawn from the commands the firmware accepts and from ESP-SDR's own
notes in `firmware/sdr-xw/docs/` (`protocol.md`, `rx-controls.md`,
`how-it-works.md`, `iq-stream.md`), read on December 31, 2026. Where this
project has not tried something, it says so.

**The receiver, by command**

| Part | What can be set | Command | The page |
|---|---|---|---|
| LO frequency | Whole MHz; 100 to 6000 is accepted, which is not the same as received | `FREQ` | uses it |
| LO divider | 5/6 of the PLL below 2210 MHz, on the ESP32, C2, C3, C6, S2 and S3 | inside `FREQ` | uses it, unseen |
| LO fine offset | ±1000 kHz in 1 kHz steps, from the next tune. ESP32-S3 only | `FOFS` | does not use it |
| Gain | Hardware AGC, or a manual index into the chip's gain table | `GAIN` | uses it |
| Analog bandwidth | About 11 to 69 MHz depending on the chip; 0 is the widest, not a bypass | `BANDWIDTH` | uses it |
| Sample rate | 80, 40, 16 MS/s; the C5 has 80, 40, 20, 10, 8, 4 | the rate code in a capture | uses it |
| Sample depth | 8 bits or 10 bits for each of I and Q | `CAP16`, `CAP20` | 8 bits only |
| The raw capture word | I, Q and the gain index of every sample | `CAP` | does not use it |
| Capture length | Up to 16380 samples | a capture's argument | uses it |
| Continuous I/Q | A gapless, filtered, decimated stream (about 15 to 250 kS/s). ESP32-S3, native USB | `IQS` | does not use it |
| Continuous spectrum | The board computes spectra from a ring that never stops. C6, C61, S3 and S31, over native USB | `SPEC` | does not use it |
| Spare pins | Driven high, driven low, or released | `GPIO` | uses it |
| Limits and range | Gain range, bandwidth range, rates, depths; the tuning range it accepts | `LIMITS?`, `RANGE?` | uses it |

**What the firmware sets by itself**

- **The PLL.** Most chips are calibrated on a Wi-Fi channel and the PLL is
  then programmed directly, so a frequency off the channel grid is not
  rounded. The C5 goes through the vendor's channel call for every
  frequency.
- **The lock window.** Two bits say whether the VCO's control voltage is
  inside its window. ESP-SDR does not report them as "locked": some chips
  received outside the window. So there is no lock indicator, here or in
  the page.
- **IQ calibration.** Once at startup, reused across retunes. The chip's
  own library can still calibrate in the background, and that can
  transmit: the receiver is not guaranteed RF-silent.
- **DC offset calibration.** Redone at each new frequency and when it has
  gone stale. This is the work that timed captures now do before their
  wait (change 10).
- **The C5's filter mode.** Two modes, chosen from the bandwidth asked for;
  changing mode reruns the channel calibration.
- **What the capture records** ("lane select"). A register picks which
  internal signal goes to memory. The firmware uses the value that gives
  I/Q from the ADC side. ESP-SDR's notes say what most other values record
  is unknown.
- **The capture clock.** Divider bits give the lower rates. The C6's can
  also give 26.7 MS/s, which has no rate code. On the S2 and H2 the lower
  rates skip samples with no filter, so they alias.

**What this project added** (the `XW_` commands; appendix B above)

| Part | What it gives |
|---|---|
| The board's clock | Microseconds since power-up, and a capture at a set time |
| Pins as timing | A capture on an edge, the time of an edge, a pulse |
| The gate | The board waits for a signal before sending a capture |
| Capture details | Its time, the gain it was taken at, how many samples clipped |
| Health | Temperature, the reason for the last reset, memory, send failures |
| A label | A name for the board, kept in flash |

**The other three images**

| Image | What can be set |
|---|---|
| Test tone | A carrier at an even MHz from 2402 to 2480, by BLE channel or by Wi-Fi channel, with attenuation. Wi-Fi test packets at a chosen rate, length and gap; BLE test packets. How long an output holds, whether it repeats, and what starts at power-up |
| Signal source | BLE, 802.15.4 and Wi-Fi packets, each on or off with its interval. Channels (2.4 GHz, and 5 GHz where the chip has it), Wi-Fi rate, transmit power from −24 to 20 dBm, a source ID |
| Sniffer | The chip's own receiver on one Wi-Fi channel, BLE advertising, or one 802.15.4 channel (C5 and C6). How many bytes of each frame it reports, and a filter for signal-source packets only |

**Reaching other bands**

Three ways a board can hear outside its tuning range. Only the first has
been seen here.

- **The 5/6 divider** is already in the firmware, from ESP-SDR, which
  credits the eSpDR project for it. It is how six of the chips receive
  from 1850 or 1950 MHz up to 2210 MHz: `FREQ 2001` programs the PLL to
  2401.2 MHz. The C5, C61, H2 and S31 have no equivalent.
- **Harmonics of the LO.** A receiver tuned to F also responds, more
  weakly, at 2 × F and 3 × F. With F from 1850 to 2950 MHz that is 3700 to
  5900 MHz and 5550 to 8850 MHz, which take in 5 GHz Wi-Fi, 6 GHz Wi-Fi
  and the 5 cm amateur band. How much weaker is not known: the antenna and
  input stage are made for 2.4 GHz. A signal's order can be proven by
  retuning 1 MHz: it moves 1 MHz if it is really at F, 2 MHz at the 2nd
  harmonic, 3 MHz at the 3rd. Not tried here yet.
- **A response at one fifth of the tuned frequency.** With the 5/6 divider
  on, the LO is made from a clock at one sixth of the PLL, which is one
  fifth of F. If the mixer responds there, tuning 2001 to 2209 MHz also
  listens at about 400 to 442 MHz. This is an inference from ESP-SDR's
  notes and from another project's report of a response at one sixth of
  the PLL on a C6; it has not been tried here.
- The antennas matter as much as the chip: see the antenna table in the
  README. The S3's own antenna is specified for 2.4 GHz only.

**Not used by the page yet, cheapest first**

- `FOFS` on the S3: tuning in 1 kHz steps, to center a narrow signal and to
  sharpen the harmonic test.
- `CAP20`: 10-bit samples, for 12 dB more range at 25% more bytes.
- The raw `CAP` word: the gain index of every sample, which would show the
  AGC moving inside one capture exactly.
- `IQS` on the S3: a continuous narrow stream, for signals that last longer
  than one capture.

## C. What is checked automatically

So that you know what a green run of the repository's checks means.

| Layer | What is exercised |
|---|---|
| Decoders | BLE, 802.15.4, 802.11b and OFDM against made-up signals with known contents |
| Serial client | the stock conversation, interrupts, and every `XW_` addition, against a stand-in board |
| Page logic | the filter language, follow and its carry-over rule, the track's measurements, the flags, the causes, the census, the log, each with made-up data |
| Recording | SigMF written and read back, bit for bit |
| Firmware images | the real source of the signal source, sniffer and test tone, and this project's additions to the receiver, run on a PC against stand-in headers; ESP-SDR's own tests, run on the copy in `firmware/sdr-xw/` |
| Firmware pipeline | the index, manifests and the flasher against a stand-in ROM |
| Receiver source | that `firmware/sdr-xw/` differs from ESP-SDR only in the files its change log lists, by a SHA-256 of every upstream file; the build workflow repeats that against ESPARGOS's repository |

What only a board can show: that the images compile and link with the real
ESP-IDF (the build workflow does this), that the radios do what the calls
ask, how the gate and the temperature sensor behave on each chip, and the
page itself in a browser, which is checked by hand during development and
not in the automatic run.

### Collecting for a check on real air

The newest decoders and the newest firmware commands have been checked on a
PC only. Two tools collect what a check on real hardware needs. Run them
from your copy of the repository, with the web page closed (one program per
port).

```
python -m pip install pyserial
python tools/hw_collect.py COM7 --label "XIAO ESP32-C5"            (Windows)
python3 tools/hw_collect.py /dev/ttyACM0 --label "XIAO ESP32-S3"   (Linux)
```

One run per board takes about five minutes and does four things:

1. **Asks the board what it is**: `INFO`, `CAPS`, the build, its rates,
   its health report.
2. **Runs the receiver build's commands that have not run on hardware**:
   eight captures at a set time (and how long after that time each began),
   a wait on a pin with nothing connected (the right answer is a timeout),
   a pulse on a pin, and the wait for a signal with a level nothing
   reaches and one everything reaches. On stock ESP-SDR these are skipped.
3. **Records captures where each new decoder looks**: 2457 MHz for ANT+,
   six tunings across 2.4 GHz for Bluetooth Classic, the three advertising
   channels for BLE long range (at 4 MS/s on a C5, the longest capture),
   and for LTE a scan of the downlink bands from 1805 to 2690 MHz, then
   more captures on up to four carriers it found.
4. **Runs the page's own decoders over them** with node, and prints the
   counts.

It leaves two kinds of file:

| File | Holds | Share it? |
|---|---|---|
| `hardware-log/<label>-collect-<time>.json` | the board's replies, the firmware checks, and for each decoder how many captures held something, how many packets of which kind, from how many different senders | yes: commit it |
| `captures/<label>-<time>-<what>.sigmf` and `…-kept.sigmf` | the captures; the *kept* file has only those in which something was found | no: send privately. `captures/` is in `.gitignore` |

The recordings are the page's own format: *Open recording…* plays them.

The firmware checks wait on one spare pin and put a 0.2 ms pulse on it.
Leave that pin unconnected, or name another with `--pin`.

Worth having switched on while it runs: a heart-rate strap or bike sensor
(ANT+), and headphones or a speaker playing over Bluetooth (Classic).

| Option | Does |
|---|---|
| `--only firmware,ant,bt,coded,lte` | some parts only |
| `--lte 1960,2145` | record these LTE carriers (whole MHz) in place of the scan |
| `--scale 0.5` | half as many captures; `2` for twice as many |
| `--pin 5` | the spare pin the firmware checks wait on and pulse (default: the first the board lists) |
| `--no-decode` | record only; for a computer without node |
| `--selftest` | run against a made-up board, to check the script itself |

To decode a recording again later, or one the page made:

```
node tools/decode_recording.mjs captures/xiao-esp32-c5-…-bt.sigmf
node tools/decode_recording.mjs my-recording.sigmf --decoder ble-adv
```

It prints counts and names no sender. `--show` adds every packet with its
sender, for your own eyes. `--json FILE` saves the counts; `--keep FILE`
writes the smaller recording.

### Running the site from your own copy

```sh
git clone https://github.com/LC-Linkous/yet-another-esp32-sdr
cd yet-another-esp32-sdr
node tools/serve.mjs
```

serves the pages from the repository folder, prints the address and opens it
in your browser; a board connects as on the live site. It needs Node 22 or
newer. `node tools/serve.mjs --page firmware --firmware fetch` opens the
Firmware tab with the published builds downloaded. The README's *Run your own copy* section has the settings, the `.env`
file, and what opening it to other devices on your network means. The live
site never depends on it.

### Which build am I looking at?

The foot of every page says `build` and seven characters: the commit that
copy of the site was made from (`dev` on a local copy). Compare it with the
newest commit on GitHub when something you expect is not there. At each
deploy that same mark is put into the address of every script and
stylesheet (`tools/stamp_site.mjs`), so a browser cannot run a new page
with an older copy of one of its files. A page that is still the old build
ten minutes after a green deploy wants a hard reload (Ctrl+F5).

## D. Not built yet

- Watching a frequency or band for changes, to narrow where to capture.
- The board's temperature in the offset cause; a chart of how many devices
  are here over time; a checkbox to leave the census out of the log.
- Band presets taken from your own tuning surveys.
- Compare boards' level column using gain-calibrated levels; decoding across the joins of windows in a row; a capture started on one board by a signal another board is hearing at that moment (it needs a firmware command that pulses a pin when the gate opens).
- A harmonic check (prove a signal's order by retuning, measure the loss at 2 × and 3 × the tuned frequency); `FOFS`, `CAP20`, the raw capture word and the continuous I/Q stream, which the firmware has and the page does not use. See *Everything the firmware controls on the chip*.
- The test tone on the ESP32-C6; faster
  sample rates on the C3 and S3; the board's own spectrum (`SPEC`) and the
  S3's continuous stream (`IQS`) in the page.
- Coloring rules for the packet table; dragging a time span on the
  waterfall; aligning several captures of one packet type; measurement
  cursors on a time axis.
- Payloads of 802.11n and newer; following an extended advertisement's pointer to its channel by itself; a Bluetooth Classic packet's header; what an LTE cell broadcasts, and 5G; a timed start and BLE transmit power for
  the signal source.
- Remembering frequency, rate and gain for each board by its label.
- A browser test in the automatic checks; a key for the cell menu.
