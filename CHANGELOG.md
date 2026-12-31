# Changelog

## [Unreleased] — task-first layout

### The manual lists everything the firmware controls

- A new reference section in appendix B, *Everything the firmware controls
  on the chip*: the receiver's settings by command with whether the page
  uses each, what the firmware sets by itself (PLL, calibration, the
  capture source and clock), this project's additions, and what the tone,
  signal source and sniffer images can set.
- *Reaching other bands* in the same section: the 5/6 LO divider that
  ESP-SDR already has, harmonics of the LO, and a possible response at one
  fifth of the tuned frequency. Only the first has been seen here; the
  other two are marked as not tried.
- A short list of controls the firmware has and the page does not use yet
  (`FOFS`, `CAP20`, the raw capture word, `IQS`).

### A chart of boards against bands

- The README and the About page each start their *Boards* section with a
  chart: boards down the side, bands across the top (BLE, Wi-Fi 2.4 GHz,
  Zigbee / Thread, Wi-Fi 5 GHz, Wi-Fi 6 GHz, Sub-GHz).
- Each cell is one of six states: Decoded, Tried and none found, Not
  received, To test by harmonic, Not tested, No radio.
- Every Decoded, none-found and Not-received cell names the file in
  `hardware-log/` it rests on, with its date. A test checks the file exists
  and that a Decoded cell's count is the one in the file.
- The data is `docs/band-chart.json`. `node tools/band_chart.mjs --write`
  redraws both charts from it; without `--write` it checks they match.
- **An antenna table sits under the chart**: the two Seeed FPC antennas used
  with the XIAO boards and two bought for tests (YIC ATIF2458G-3010, Molex
  1461539150), with each maker's bands, gain, match and connector, and what
  each means here. Every figure is the maker's or seller's, linked to its
  page; none is measured here. It comes from the same data file.
- It starts from the self-test runs of December 6 to 22: the C3, S3 and C5
  have results, the C6 and the three Heltec boards have none yet.

### The "I want to" row is one bar

- The nine buttons sit in a bordered bar of their own, in three labeled
  groups: **Scan** (2.4 GHz, 5 GHz), **Decode** (BLE advertising, Zigbee /
  Thread, Wi-Fi / ESP-NOW, 5 GHz Wi-Fi) and **Tasks** (Follow a device,
  Survey a band, Compare boards).
- The buttons dropped the word their group label now says, so *Scan
  2.4 GHz* is the *2.4 GHz* button under *Scan*. Screen readers still hear
  the full name.
- The sidebar button stays at the left of the bar, and the summary line
  shown while the sidebar is hidden sits under the bar at the right.

### Packet export: pcapng in place of pcap

- The export's second format is now **pcapng**. One file holds every packet
  in the list, from every decoder, in time order.
- BLE, 802.15.4 and 802.11b are written as before, so Wireshark dissects
  them, and so are Wi-Fi OFDM frames that were read whole. Everything else goes on a private link type (USER0) as bytes, or as
  an empty entry when there are none.
- Every packet has a comment with what the page decoded, so the file works
  as a log.
- Before, choosing pcap with any other decoder on saved JSON and said so
  only in the console.
- The About page no longer says settings carry over from the old name.

### Getting around the plots

- **Minimize waterfall.** A button under the spectrum folds only the
  waterfall, to a 22 px strip that still runs; the spectrum keeps its
  height and the windows move up. The panel's own Minimize is unchanged.
- **Windows are cards with grouped views.** Each window has a border, its
  number, and its nine views in three labeled, joined groups (Signal,
  Devices, Bench), with Minimize at the right of the first row and a rule
  before the view's own controls. Those controls sit in one bar.
- **The Measure and Survey bars are grouped** (Tone, Measure, Result;
  Where, Run, Save), with each group on its own row in a narrow window.
- **Fixed: a minimized window kept its row of view buttons.** The spelling
  change of December 30 had turned the class name the style sheet looks
  for into another word. The name is back, with a note beside it.
- A new check, `tests/html_nesting_test.mjs`, fails when a tag on the page
  is closed out of order: a browser repairs that silently and puts controls
  in the wrong parent.

### Six things from the not-built list

None of these has run on a real board. Each is checked against made-up
boards or signals, and the two-board recording, its replay, the row view and
the gain calibration's start and stop were walked through in a browser with
simulated boards.

- **The self-test's decoder check runs seven decoders, not three.** BLE long
  range, ANT+, Bluetooth Classic and an LTE cell search are added; the LTE
  search walks the downlink bands the chip receives and counts the tunings
  it left out. Report format 10. The full test now takes about five minutes
  and the decoder check alone about two.
- **BLE long range uses 4 MS/s on a C5.** With *Long range* and *Optimize
  rate* on, a board that has 4 MS/s is put there and auto tune uses a 1 MHz
  offset. Nothing changes for other boards or with long range off.
- **Gain indices in dB** (*Calibrate gain*, Measure view). Each receiver
  walks every gain index at five tone levels; steps are trusted where the
  levels agree. The table is kept per board, shown in the readouts, and
  gives each packet a level as at one reference index (`rssiAtRefDbfs`).
- **Record all boards**, and replay. One `.tar` with a `.sigmf` archive per
  board; every capture carries its time on this computer's clock
  (`espsdr:host_time`, now in ordinary recordings too). Replay brings back a
  replayed board per recorded board, paced and timed as recorded.
- **Windows in a row.** Boards capture one after another, each where the one
  before ends; the Boards view's *In a row* shows the windows on one time
  axis and what each join came to.
- **Aiming the other boards at a followed device**, with a delay, and
  **boards on stock firmware marking their captures on the wire**: the pin
  is raised in the same write as the capture command and the pulsing board
  times the edge. Taken as ±0.5 ms; the 0.3 ms from pin to first sample is
  an estimate.
- Starting a board from a packet another board has just seen is not
  possible as such: a capture takes about 170 ms to reach the page. Aiming
  the other boards at the device's next packet is what was built in its
  place.
- The session report's list gained six lines for these.

### Receiver firmware: ESP-SDR's gain fix, and timed captures that start on time

- **Manual gain, from ESP-SDR's authors.** Two of their commits from
  December 27, 2026 (`4cd7b56`, `18edfec`) are taken into
  `firmware/sdr-xw`: on the C5, C6, C61, C2, H2 and the original ESP32 a
  board set to a manual gain index could report that index and use another
  gain. The code is theirs, taken as it is; change 9 in
  `firmware/sdr-xw/CHANGES.md` and a new section of `UPSTREAM.md` say so.
  The C3 and S3 were not affected. Nothing else of theirs since the pinned
  commit is taken.
- **Timed captures.** `XW_AT` and `XW_TRIG` made the receiver ready after
  their wait, so a capture straight after a retune began milliseconds late.
  They now make it ready before the wait (change 10). The PC test has a
  receiver that takes 3.2 ms to get ready and checks the capture still
  begins on time.
- The copy is now 157 files identical to ESP-SDR's at `3ab3b65`, 15 changed,
  5 added.
- Neither is in a published build yet, and neither has run on a board. The
  next build of the firmware workflow will carry both. Gain steps measured
  on a C5 or C6 before this are worth measuring again afterwards.

### The Heltec builds would have failed at the export step

- A build of the receiver for boards behind a USB-to-serial chip
  (`esp32s3bridge`, `esp32bridge`) recorded itself as the plain chip
  (`esp32s3`, `esp32`), and ESP-SDR's exporter refuses a build whose record
  names another profile than the one asked for. Found by reading the build
  scripts, before any Heltec build was published.
- The profile now comes from the settings file being built (change 8 in
  `firmware/sdr-xw/CHANGES.md`). Not yet built with ESP-IDF.

### American spelling on the page

- **The page, the About page, the README and the manual now use American
  spelling**: color, center, gray, minimize, labeled, canceled, neighbor,
  license and the rest. "Check" and "checked" for a box are now "check" and
  "checked", and a "checkbox" is a checkbox.
- Only words a reader sees were changed, and comments. Names inside the
  code, stored settings, file names and report fields are as they were, so
  nothing remembered in a browser or saved in a file stops working: the
  gray color map is still stored as `grey`, and minimized panels under
  `minimised`.
- **Dates read month first**: "December 30, 2026" in place of
  "30 December 2026", on the page and in every document.
- **The records and the tools follow**: this changelog, the hardware log's
  table, the protocol notes, the license notes, the firmware's provenance
  and change log, and the messages and comments of the tools in `tools/`.
- Left as they are: the report files in `hardware-log/` (they are evidence),
  ESP-SDR's own files in `firmware/sdr-xw`, the text of licenses where it
  is quoted, and this project's firmware sources.

### Heltec WiFi LoRa 32 V2, V3 and V4: the 2.4 GHz receiver

- **Two new builds of the receiver** for boards whose USB socket goes
  through a USB-to-serial chip: `esp32s3bridge` (Heltec V3) and
  `esp32bridge` (Heltec V2, the original ESP32, which this project had not
  built before). Their serial link starts at 921600 baud, the fastest a
  plain CP2102 offers; stock ESP-SDR starts at 2 Mbaud. No code is changed:
  they are build profiles in `firmware/sdr-xw` (change 7 in its
  `CHANGES.md`). The Heltec V4 is an ESP32-S3 on its own USB and takes the
  existing ESP32-S3 build.
- **The page connects through a serial chip.** When the port is not
  Espressif's own USB it tries 2 Mbaud, 921600 and 1 Mbaud until the board
  answers, says which in the console and on *Settings → Board*, and tries
  that one first the next time (kept in this browser as `linkbaud`). A
  board on its own USB connects exactly as before.
- **The flasher picks the build by chip and by port.** An ESP32-S3 behind
  a serial chip gets the 921600 build; on its own USB, the usual one. If
  the serial-chip build has not been made yet it says so and writes
  nothing.
- **A build that is missing no longer hides the others.** A profile added
  to `firmware/index.json` before the workflow has built it used to make
  the whole image unavailable on the Firmware tab. Now the card says which
  build is missing and offers the rest. The workflow's own check still
  refuses to publish anything short of the full set.
- `tools/hw_collect.py` tries the same three rates.
- **The diagnostics know these boards.** *Check a board* opened every
  port at 115200 baud, where a receiver behind a serial chip is silent: it
  now tries 115200, 2 Mbaud, 921600 and 1 Mbaud, says which answered and
  what capture rate to expect, compares the board with the build made for
  such boards, and explains an original ESP32. Its report (format 3), the
  hardware check, the self-test, *Collect sample* and the session report all
  record how the board is reached; the session report's list of what was
  put to use gains two entries.
- **Not run on a Heltec, and the two builds are not compiled yet.** The
  boards' LoRa chip, screen and battery circuit are not used. A sub-GHz
  sweep with the LoRa chip is planned and is not in this change.

### Four decoders, and a collection run for real boards

- **ANT+ sensors** (new decoder). Heart-rate straps, power meters and the
  like on 2457 MHz: the sensor's number and kind, heart rate, power and
  cadence. ANT's radio layer is unpublished; this follows what others have
  measured and tries the twelve bit orders that fit their descriptions,
  taking a packet only when its CRC is right in one. Which one is kept
  with the packet. Not yet met a real sensor.
- **Bluetooth Classic (presence)** (new decoder). Finds the access code
  that starts every packet, on every channel in the span, and shows the
  half of an address it is made from (`bt-5A11C3`), or that devices are
  looking for each other. Reads nothing after it. The sync word is checked
  against the specification's two printed values.
- **BLE long range** (a checkbox on the BLE decoder). The Coded PHY at 8
  and at 2 symbols a bit, with a Viterbi decoder on the symbols' values:
  made-up packets at 8 symbols a bit read at 4 dB over the noise. A packet
  at 8 is 1.2 to 1.6 ms long, so it is read whole only on an ESP32-C5 at
  8 MS/s or less, and shown as cut off elsewhere.
- **LTE cell search** (new decoder). The two sync signals of a downlink:
  the cell's identity, FDD or TDD, the prefix, and how far the board's
  tuning is from the cell's frequency (in kHz and ppm). The carrier is
  looked for on the 100 kHz grid up to 0.5 MHz from the tuned megahertz.
- **All four are checked against made-up signals only.** The page says so
  under the decoder, and the manual's table of what was seen on real air
  lists them as not yet seen.
- **`tools/hw_collect.py`** (new): one run per board. Asks the board what
  it is, runs the receiver build's commands that had not run on hardware
  (captures at a set time, waits on a pin, the wait for a signal), records
  captures where each new decoder looks, scans the LTE downlink bands, and
  runs the decoders over all of it. The report in `hardware-log/` holds
  replies and counts and is safe to commit; the captures go to `captures/`
  (ignored by git), which holds whatever was on the air.
- **`tools/decode_recording.mjs`** (new): the page's decoders over any
  recording, from a terminal. Prints counts and names no sender unless
  asked with `--show`.
- **Stand-ins now cover every form a sender is written in.** `bt-…` and
  `ant-…` are replaced in the session report and the event log. The event
  log had been leaving `nrf-…` (nRF24 addresses) as they were since that
  decoder was added: fixed. A log of nRF24 devices made before today holds
  their addresses even though its first line says stand-ins.
- The session report's list of what a session put to use has entries for
  each of the four, and counts BLE long range apart from the 2M PHY.

### Tidying: doubled headers, and the firmware's build recorded

- **Packets and Devices tabs no longer repeat themselves.** On Packets the
  dock's own title, its *Collapse* button and its *Devices* choice are gone;
  Census, Diagnostics and Compare boards stay. On Devices the dock's header
  is gone altogether and the device list stands alone. A dock that was
  collapsed on the Plots tab is shown in full on these two, and is still
  collapsed when you go back.
- **`firmware/sdr-xw/CHANGES.md` and `firmware/PROVENANCE.md` no longer say
  "not yet built".** The workflow built the receiver from the copy in the
  repository on December 29, 2026 (18:42 UTC, commit `37d12ab`) for all four
  chips, and published it. Timed capture and the fix for ESP-SDR's tests
  are built but have not run on a board.

### README, About page and manual: how to start, and easier to read

- **Three ways in, stated the same way in all three places**: in the
  browser with a board, in the browser with no board, and on your own
  computer (clone, then `node tools/serve.mjs`).
- **About page rewritten to be scanned**: a short lead and six small cards
  for what the tool does; numbered steps to get started with a fold for
  "if the board does not answer"; tables for the parts of the page, the
  boards and the five firmware images; code on the same card as the steps
  it belongs to. The longest paragraph is 43 words. Two sections are new:
  *Finding your way around* and *What is kept, and where*.
- **README**: opens with what the tool is and a quick start; new *What it
  does* and *Finding your way around*; the boards table has the C6; the
  decoders are a table (nRF24 and 5 GHz included); the repository layout and
  the checks describe what is there now. Stale statements from version 1.0
  are gone.
- **Manual**: a *Getting started* section with the same three ways; button
  names corrected (*Connect board*, *Try simulator*).

### Everything that saves says where

- **One set of marks, used everywhere**: *kept in this browser*, *held in
  this tab*, *saved as a file*, *written to your folder*, *stored on the
  board*. Each explains itself on hover. They are on every group of
  Settings, General and of the Recordings tab, on the band table, and on
  the buttons that save a filter, freeze a baseline, download the event log
  or write to a board.
- **"Kept in this browser" is spelled out**: local storage, not a cookie,
  never sent anywhere, gone if the site's data is cleared, not shared with
  another browser or computer.
- **Saved setups can be a file**: *Export setups…* downloads them all as
  JSON, *Import setups…* adds a file's setups (same name replaces). A
  settings file offered there is refused with a pointer to the right
  button.
- Wording: *Save a log* is now *Keep a log* (it is held in the tab until
  downloaded), and the signal source's *Save* is *Save to the board*.

### Firmware is a tab of the tool; the sidebar button moved

- **The Firmware page is now the Firmware tab** of the main area, between
  Recordings and Settings: flashing, and the five tabs for a flashed board,
  unchanged inside. `firmware.html` remains only to forward old links, and
  a link to one of its parts (`firmware.html#hardware`) still opens that
  part. *About* and *Source* stay as links in the top bar.
- The tool's connection and the Firmware tab's connections are separate, as
  they were across two browser tabs: the tool can hold a receiver while a
  signal source or sniffer is driven on another port. Flashing a board the
  tool holds still needs a Disconnect in the top bar first.
- **The sidebar button** is an icon to the left of *I want to*, no longer
  *Hide controls* in the top bar.
- With the Firmware link and that button gone, the top bar fits on one row
  at 1500 px wide.
- **The sidebar is not shown on the Firmware tab**, nor its button: none of
  its controls act there. It comes back, as it was left, on the other tabs.
- `node tools/serve.mjs --page firmware` opens the tab.

### Look: tone, contrast, colors, text size

- **The page now follows the computer** until you choose: its light or dark
  setting, and its more or less contrast setting. Before, it always opened
  dark. A browser that had the dark or light button pressed keeps that.
- **Tone**: Dark, Light, and a new **Sepia** (warm paper, brown-black ink).
- **Contrast**: Soft, Standard, High. High is the palette of the last
  contrast change; Standard is now the default; Soft lifts the dark
  backgrounds, grays the light ones and quietens the accents.
- All nine combinations are measured, in the stylesheet by a test and in a
  browser on 457 text elements: text is 4.5:1 or better everywhere, 7:1 on
  High.
- **Waterfall colors**: Classic, Viridis, Cividis and Gray. The three new
  ones get lighter all the way up, so a stronger signal is never darker,
  and do not rely on telling red from green.
- **Text size** (Small, Normal, Large: the page scales, and click-to-tune
  lands on the same frequency at each), **Font** (the page's or the
  computer's) and **Reduce motion**.
- All of it is in Settings, General, Look, and applies to the Firmware and
  About pages too. The Firmware page used to forget the theme; it no longer
  does.
- New: `web/js/look.js` (loaded in each page's head before first paint),
  `tests/look_test.mjs`.

### A fuller Settings tab

- The settings tabs are now **General, Advanced, Board, Diagnostics**, with
  General first. General is in labeled groups, as on the Firmware page.
- **Saved setups**: the remembered controls under a name, with *Use* and
  *Delete*, up to 24. A setup holds what a settings file holds.
- **Open on**: the tab the page starts on, or the tab you were on.
- **Addresses in the files you make**: one checkbox that sets whether the
  event log and the device report start with stand-ins (the default) or
  real addresses.
- **What this browser keeps for the page**: every stored entry in plain
  words with its size, *Forget* for each, and *Forget everything…*, which
  also drops the choice of recordings folder.
- New: `web/js/ui/setups.js`, `web/js/ui/stored.js`, `web/js/ui/general.js`,
  `tests/general_test.mjs`.
- Not built: remembering frequency, rate and gain per board. With the
  decoder hopping channels it is not clear which frequency a board should
  come back to, so it needs a decision first.

### Recordings go into a folder you choose

- **Choose a folder once** on the Recordings tab (Chrome and Edge). Every
  recording is written into it when you press Stop. The choice survives a
  reload; after a browser restart the browser may ask again, and the tab
  has a button for that.
- **The tab lists the folder**, newest first, with *Replay* on recordings
  and a mark on every file: *addresses: keep private*, *safe to share*, or
  *not made by this page*. The marks follow the names the page gives its
  files; an event log is opened to read which kind it is; an unknown name
  is never called safe.
- **Without a folder** the recordings of this visit are listed and can be
  downloaded or replayed; they live in the tab only, up to 256 MB.
- **A note in each recording** (`espsdr:note` in the SigMF metadata), kept
  in the browser.
- The page never writes over a file and has no way to delete one. Only the
  browser's handle to the folder is stored, not recordings.
- New: `web/js/record/folder.js`, `web/js/ui/recordings.js`,
  `tests/recordings_test.mjs`.
- Checked in a browser against a stand-in folder (the browser's private
  file system), because the real folder dialog cannot be driven
  automatically. The dialog itself is untested here.

### A frame for the main page: top bar, sidebar, tabs (first step)

- **One bar across the top**, always in view: Hide controls, the ways in,
  the board's name, Record / Stop / Download, and the page links. The big
  title block is gone.
- **The controls are a sidebar** of cards (Boards, Tune, Display, Decode).
  A card folds when its title is pressed, and stays folded. *Hide controls*
  now hides the sidebar and gives the plots its width; the one-line summary
  moves to the right of the *I want to* row. It still hides by itself
  while a device is followed.
- **The main area has tabs**: Plots, Packets, Devices, Measure, Recordings,
  Settings. Each shows panels that were already on the page; nothing was
  rewritten inside them. *packets under the plots* keeps the table on the
  Plots tab. The tab is remembered and is in the address (`#packets`).
- **I want to** keeps its six buttons and gains three that open a tab:
  *Follow a device*, *Survey a band*, *Compare boards*.
- *Recording options* moved from the settings tabs to the Recordings tab.
- New module `web/js/ui/shell.js` and `tests/shell_test.mjs`. No control was
  renamed or removed.
- Still to come in this layout: saving recordings to a folder with a list of
  them, a fuller Settings tab, and a start screen. The manual's pictures
  show the earlier layout.

### Firmware page: controls in labeled groups

- Every tab under *Check a board* (Check a board, Check hardware, Signal
  source, Test tone, Sniffer) now has its controls in bordered groups with
  a short label and a slightly different background, so a tab can be
  scanned: for instance *Connection*, *Board health*, *Bands*, *Measure, and
  check the antenna* and *Tuning survey* on Check hardware. The flash tabs'
  button, progress bar and log are one group, *Flash*, and their settings
  box has the same look.
- Nothing was renamed or moved between tabs. On Test tone the status line
  now sits inside *Output*, beside the controls it reports on.

### Higher contrast, both themes

- **Text.** Every piece of text on the three pages now has at least 7:1
  against its background in both themes (measured on 464 elements with the
  simulator running). Before, 43 in the dark theme were under 4.5:1: panel
  headings, table headings, hints and readouts, at 3.6:1.
- **Borders.** Buttons, inputs and selects have a 3:1 border (dark 3.4,
  light 3.8; they were 1.7 and 2.0). Panel dividers went from about 1.3 to
  2:1.
- **Backgrounds** are a little further apart: darker in the dark theme,
  slightly greyer page behind white panels in the light one.
- **Status colors** (pass, caution, fail, on the Firmware page and in the
  board list) were fixed greens, ambers and reds that did not change with
  the theme; green was 3.4:1 and amber 2.5:1 on white. They are theme
  colors now, at 5.8:1 or better.
- **Plot grid lines** keep their own quieter color, so the trace stays on
  top. Disabled controls are less faded, and the keyboard focus ring is 3 px.
- The pictures in the manual were taken with the earlier colors.
- The controls panel and the spectrum panel below it now have the same
  14 px gap as every other pair of panels; they used to touch.

### README and About page: run it and build it yourself

- **README**: *Use it* now starts at this project's Firmware page. A new
  *Whose work this is* section credits ESP-SDR and says which parts of the
  repository are theirs. *Run your own copy* (was *Running locally*) starts
  with clone-and-serve and has the commands for running every test, in bash
  and PowerShell. A new *Build the firmware* section has the ESP-IDF set-up
  and the build and flash commands for the receiver and for this project's
  own images, and *Your own fork* has the steps for a fork that builds and
  hosts everything itself (not yet tried on a fork).
- **About page**: a *Run and build it yourself* section with the same
  commands in short form, and the credits say that the repository holds a
  modified copy of ESP-SDR's source.
- **The earlier page layout is removed** (`web/classic/`, 30 files), with
  its links in the footer and on the About page. The address `classic/` no
  longer exists.
- **About page, Links**: cut down to the manual, the source, the report
  form, and ESP-SDR's project page and source.
- **Manual**: a *Building the firmware yourself* section; the Firmware page
  section says where each receiver image's source is; two statements that
  timed captures and the wire had made untrue are corrected; the clone and
  serve commands are in *Running the site from your own copy*.
- The main page's footer points at this project's Firmware page for
  flashing.

### The receiver's source is in the repository

- **`firmware/sdr-xw/` now holds ESP-SDR's source**, at the pinned commit
  `3ab3b65`, with this project's changes applied. Until now only patches
  were stored and the build fetched ESPARGOS's repository and patched it.
  The image is built from the directory, so it can be built locally with
  nothing to fetch but ESP-IDF and one library, and a firmware change is an
  ordinary edit.
- **Credit and records, in the directory.** `UPSTREAM.md`: what was copied,
  from where, whose work it is, how the copy is checked. `CHANGES.md`: the
  change log, one entry per change with the files it touched and where it
  has run. ESP-SDR's `LICENSE`, README and every notice are kept; each
  changed file says at its top that it was changed, and when. The directory
  stays GPL-3.0-or-later; the rest of the repository stays GPL-3.0-only.
- **Three checks that the copy is what it says.** `upstream-files.json`
  holds a SHA-256 of all 172 upstream files: 162 must match, 10 are listed
  as changed, 3 as added, and nothing else may be there
  (`tools/xw_source.mjs`, `tests/sdrxw_source_test.mjs`). The firmware workflow
  fetches ESP-SDR from ESPARGOS and requires those hashes to be its files'
  hashes before it publishes. ESP-SDR's own tests run on the copy.
- **No patch files.** The six that were kept in `firmware/sdr-xw/patches/`
  are removed: nothing is applied to the source at build time, and
  `CHANGES.md` is the record of what was changed.
- **Found by running ESP-SDR's own tests for the first time: 11 of 59 had
  failed since the first change.** Nothing was wrong on a board: the tests
  compile the shared code on a PC without ESP-IDF, and the additions needed
  it. Fixed (the additions are compiled only in an ESP-IDF build); all 59
  pass.
- **The five `XW_` capability words moved to the end of the `CAPS` reply**,
  for the same reason: one upstream test reads the start of the reply into
  a short buffer. The page reads `CAPS` as a set of words and is unaffected.
- **The board's revision is now this repository's commit**, not ESP-SDR's
  commit followed by `-dirty`. The publish check requires it to be the
  commit being built, with no uncommitted changes. The page accepts the
  older builds until they are replaced.
- Espressif's esp-dsp, which ESP-SDR links as a submodule, is not stored:
  `python firmware/fetch_esp_dsp.py` fetches the pinned commit.
- The stock image is unchanged: still built from ESPARGOS's repository.
- Not yet built with ESP-IDF. The first run of the workflow is the test.

### More decoders

- **Wi-Fi OFDM frames are read whole at every legacy rate**, 6 to 54
  Mbit/s (BPSK to 64-QAM, all three coding rates), when a capture holds
  the frame and its check sum is right. A second fixture from the
  independent Python synthesiser has two frames at each rate; all 16 read.
- **BLE 2M PHY**: with *Extended (other channels)* checked, the other
  channels are searched at 2 Msym/s as well.
- **nRF24 Enhanced ShockBurst**, a new decoder, at 1 and 2 Mbit/s. Found
  by energy, preamble, a length that matches the burst, and the two-byte
  CRC. In 200000 random bursts and 30 captures of another signal it showed
  nothing.
- Not done, with the reason for each: the BLE coded PHY (its packets are
  several milliseconds long, so few fit a capture, and it is rare on
  the air); ANT+ (its on-air format is not published and I could not
  verify it); Bluetooth Classic (hops 1600 times a second over 79
  channels, a project of its own); LTE cell search (a different kind of
  receiver: correlation against synchronization signals 5 ms apart).

### Diagnostics tab

- **A Diagnostics tab in the dock.** A live row per board: captures a
  second and its range, wait/read/worst wait, retried captures and errors,
  how it is timed, its crystal, and temperature, free memory and uptime
  from the board. The session report and its summary moved here from
  Settings.
- **Put to use in this session**: a checked list of what the page has seen
  happen (boards, shared packets, timed captures, the wire, each kind of
  packet, survey, measurement, device report), so what is still untried
  on hardware is plain. It goes into the report.
- **Collect**: counts over a set time and saves a report with per-board
  captures, kB/s, worst wait, retries and errors for exactly that time.
- **What is being tested**: a line of your own in the report.
- The automatic check now reads every script as a module. Before, a name
  declared twice in a script with imports passed the check and the page
  did not start.

### Choosing when captures are taken (stage 6)

- **Firmware patch 0004** for the receiver build adds `XW_WHEN`: capture
  at a set time on the board's clock (`XW_AT`), capture on a pin's edge
  (`XW_TRIG`), and the board's clock at an edge it sees or a pulse it sends
  (`XW_EDGE`, `XW_PULSE`). Checked on a PC with a made-up pin and a running
  clock; not yet on a board.
- **Capture together**: boards take their captures at the same moments.
  With three fake boards the share of packets heard by more than one went
  from about a third to nearly all.
- **Tie clocks with a wire**: pulses from one board, timed by the others.
  Fake boards' clocks were tied to under a microsecond, crystal
  differences read to a tenth of a ppm.
- **Start a capture on a pin's edge**, for an external trigger.
- **Aim captures at the followed device**: captures are placed where the
  device is next due. On a fake device with a steady interval, 7 of 13
  aimed captures caught it against about 1 in 14 by chance.
- Every packet from the receiver build now carries its time on the board's
  own clock (`boardUs`).
- The session report and its summary gain a timed-captures section.

### Decoders: Wi-Fi contents at 6 Mbit/s, 802.11n and 802.11ac signal fields, Bluetooth extended advertising

- **Wi-Fi OFDM frames at 6 Mbit/s are read whole** when one capture holds
  them and their check sum is right: frame type, addresses, a beacon's
  network name, and the bytes. This is how beacons from OFDM-only networks
  (all of 5 GHz) become readable.
- **802.11n and 802.11ac signal fields are read** (MCS, modulation,
  streams, width, short guard interval and more), each only when its CRC is
  right. 802.11ax and 802.11be are still told apart but not read.
- **Bluetooth extended advertising**: the pointer on 37 to 39 says where
  the advertisement continues; with **Extended (other channels)** checked,
  the decoder also reads advertisements on the other 37 channels inside
  the span (1M PHY).
- A new fixture, `fixtures/wifiofdm_frames_15db`, written by an independent
  Python synthesiser (`tools/synth_80211_frames.py`): 12 frames with
  contents, 8 with HT-SIG, 8 with VHT-SIG-A. All 28 read correctly. The
  signal-field CRC is checked against the example in the standard.
- Not checked on real air. The check sums decide what is shown, so a
  mistake in a field layout would show as fields that never appear, not as
  wrong ones.

### Device report

- **Device report** in the Track view: one page on the followed device's
  transmitter. Carrier offset in kHz and ppm, drift per minute, frequency
  deviation (BLE), modulation error, level (per board when several heard
  it), power ramp at the start and end of a packet, sending interval and
  jitter, channels used.
- Saves as a printable page (.html) or as data (.json).
- The device is named by a stand-in unless **real address and name** is
  checked; the file says which.
- The sending interval is found from gaps that are several intervals long,
  and is not given when it cannot be told.
- Each tracked packet now also carries its deviation and ramp times.
- Checked on the BLE fixture (250 kHz reads about 270 kHz at 15 dB) and on
  two fake boards (a 980 ms interval read as 980.01 ms). Not checked on a
  real device.

### Session report

- **Settings → Diagnostics → Session report (.json)**: every board's chip,
  firmware, settings, link timing, retries and errors, captures a second
  over the last quarter hour, clock and health; the decoder's counters;
  coverage and the Compare boards tables; the survey; the last
  measurement; and the last 200 log lines.
- **Copy summary** gives it as a screenful of text for pasting.
- No device address is in it: addresses in the log become stand-ins and
  advertised names become their length.
- Each board now keeps link figures (wait, read, worst wait, kB/s,
  retried captures, errors). With several boards, a capture error in the
  log says which board it was.

### Measuring with a transmitting board

- **Measure view** and **+ Transmitter**: a board running the Test tone or
  Signal source image connects beside the receivers.
- **Four tone measurements**, run on every connected receiver at once:
  level and frequency, gain steps (dB per gain index and where it stops
  following), passband (3 dB width and flatness), and a sweep of 2402 to
  2480 MHz with an optional kept reference.
- **Signal source packets caught**: per source and receiver, caught, sent
  meanwhile, share, level, and level against the best receiver.
- Results download as JSON with no device address.
- The tone is turned off after every measurement, on Stop and on
  disconnect.
- Not checked on hardware. Checked against fake boards with a known gain
  law, loss, tuning error, passband and a notch between the boards, all of
  which the measurements recovered.

### Survey

- **Survey view**: steps the boards across a wide range and stitches one
  spectrum, mean and max hold. Ranges: 2.4 GHz band, 300 MHz around it,
  5 GHz Wi-Fi, 5.8 GHz video channels, everything the chip receives, or
  custom. One board is enough; several share the range.
- **Quietest channels** by busy share (Wi-Fi 1/6/11, 802.15.4 11 to 26),
  a per-channel table, and **what stands out** with a guess from width
  and position ("looks like Wi-Fi on channel 6").
- **Files**: the stitched spectrum as CSV, and busy share per channel by
  the minute for long runs.
- Runs at 16 MS/s or less on the middle four fifths of each capture, so
  the receivers' own spike and spur stay out.
- Not checked on hardware: how long a board needs to settle after each
  step (the first capture after a retune is not used).

### Boards compared on the packets they share

- **Compare boards** tab in the dock (with several boards). For each pair,
  over the packets both decoded: level difference, what is left of the
  time difference, and tuning difference in kHz and ppm, each with how
  much it varies, and a sentence reading the level.
- **Clocks lined up on shared packets.** Each board's offset from the
  first is worked out from the pairs, through a third board if needed.
  Packets carry `tcAligned`; the opened row shows the time difference
  before and after.
- **Download comparison (.json)**: counts and differences only, no device
  address.
- BLE packets carry `meanKHz`, the mean frequency over the packet, which
  is what the tuning comparison uses.
- **The crystal rate is fitted more carefully.** It now needs quick
  exchanges spanning a minute and reports how well it is known. Twenty
  seconds of ordinary exchanges could give a rate that was wrong by
  hundreds of ppm, which fake boards showed. Board time is carried over
  from the nearest quick exchange, not from a single distant one.
- Not built from this stage: recording and replay of a several-board
  session.

### Seeing and setting up several boards

- **Boards view**: every board's spectrum at once, as a row each or on one
  frequency axis. Boards tuned side by side make one wide spectrum; boards
  far apart get a stretch of axis each. Click a board to select it. **Show
  all** in the board list opens it.
- **Set up boards…**: five presets that tune every board in one step. BLE
  37/38/39, Wi-Fi 1/6/11, all on one frequency, side by side, and 2.4/5 GHz
  by chip. No board is sent where its chip has not been seen to receive.
- Selecting another board no longer empties the census: it is of every
  board now.

### One packet list across boards

- **Every board is decoded.** With a decoder on, packets from all connected
  boards go into the one list, with a **board** column that appears from the
  second board on.
- **A packet more than one board decoded is listed once**, with each
  board's letter, and in the opened row each board's level and the time
  difference. Same bytes, good checksum, same channel, different boards,
  times that agree within the clocks. Follow, the census and the log count
  it once.
- **Coverage line** under the counters: per board, how many it decoded and
  how many only it did; how many were shared; with two boards, an estimate
  of how many were sent.
- **Filter fields** `board` and `boards`.
- **A common time for every packet** (`tc`, `tcUnc`). On this project's
  receiver build the board's clock is read a few times at the start and
  every ten seconds after, and captures are placed from the board time they
  carry; once quick exchanges span a minute the crystal's rate is fitted too. Stock
  firmware and the simulator are timed by arrival, ±25 ms.
- Only the selected board's captures are kept: bursts, I/Q views and Track
  measurements are for its packets. Auto tune and Optimize rate act on it.
- Not checked on hardware yet: two real boards at once, and the clock
  reading on each chip.

### Several boards on one page

- **+ Board connects one more board and keeps the others**, up to ten.
  **+ Simulated** adds a simulated one. From the second board on, a list
  under the Source bar shows each: letter, chip, label, frequency,
  captures a second and peak level.
- **One board is selected**, and the views, controls, decoder, recorder,
  console, Board health and self-test belong to it. The others keep
  capturing with the settings they were left with. Selecting another moves
  the page there and sets the controls to what that board was running.
- Disconnecting the selected board moves the page to its neighbor. A
  board whose link fails is dropped without stopping the others. The
  self-test pauses the other boards while it times the link.
- With one board the page is as before, apart from the two small buttons.

### BLE advertisements that say something, and groundwork for several boards

- **Five advertising payloads are read**: BTHome v2 sensors, Ruuvi tags
  (formats 3 and 5), iBeacon, Eddystone (URL, UID, telemetry) and drone
  Remote ID (ID, position, operator, description). The Info column shows
  the readings ("BTHome: 21.5 °C, 45 %, battery 87 %"), the opened row
  lists each one, and the filter has a `payload` field. Checked against
  the examples each format publishes, and against two thousand malformed
  packets. Nothing new is needed from the radio: these are packets the
  BLE decoder already had.
- **The page's one connection is now a board in a rack**
  (`web/js/device/rack.js`). Nothing looks or behaves differently: it is
  the first step toward holding several boards at once, taken alone so
  that anything it broke would show. Each board has its own capture loop
  and its own measurements for waiting on a signal.

### Check hardware: three faults the first readings showed

- **Fixed: false peaks where two tunings met.** The receiver makes a spur
  of its own 7 to 8 MHz either side of wherever it is tuned (seen on an S3
  at 40 MS/s and a C5 at 20 MS/s on December 28). The sweep used 8 MHz
  either side, so the spur landed in the cells at every join and at the
  start of every band, several dB above the floor. It now uses 6 MHz. A
  band takes a third more tunings.
- **Fixed: the survey reporting the receiver's own products as signals.**
  A point that stands out is taken again from a tuning 3 MHz to one side.
  A signal on the air stays at its frequency. One that turns up the same
  distance from the new tuning instead is shown as "made by the receiver"
  and not counted. One that is in neither place came and went: it stays a
  signal, marked as seen on one look of two.
- **Fixed: "mid" and "high" gain hitting full scale.** On a band's first
  reading the gain now comes down in steps of 6 until nothing clips, and
  that gain is kept for the band until Clear, so later readings compare.
  The table says when it was lowered and from what. A gain typed as a
  number is used as typed, and only flagged. The survey does the same per
  point.
- Hardware-check reports are format 2, and are not comparable cell for
  cell with format 1.

### A new name: yet-another-esp32-sdr

- **The project is renamed from espsdr-web to yet-another-esp32-sdr**
  (short form ya-esp32-sdr), so that it is not taken for ESPARGOS's own
  browser viewer, ESP-WebSDR. Repository and site move to
  `LC-Linkous/yet-another-esp32-sdr` and
  `lc-linkous.github.io/yet-another-esp32-sdr/`. The entries below keep the
  name the project had when they were written.
- **Nothing you saved is lost.** What the browser remembered (theme,
  layout, settings, saved filters, baselines) is copied to the new name on
  the first visit. Settings files and baselines exported under the old
  name still load. Reports already in `hardware-log/` are left as written.
- New files are named `ya-esp32-sdr-…`, reports say
  `"tool": "yet-another-esp32-sdr"`, and the receiver image with the added
  commands is the "ya-esp32-sdr build". The `XW_` commands, the image ids
  and the `espsdr:` fields inside recordings are unchanged, so boards
  already flashed and recordings already made keep working.
- The local server's settings are `YA_ESP32_SDR_PORT` and so on; the
  `ESPSDR_` names of the day before are still read.

### A local option

- **`node tools/serve.mjs` runs the site from your own copy of the
  repository**: it serves `web/`, prints the address and opens it in the
  system's browser (or a named one, or none). Settings in `.env` or as
  flags: port, browser, starting page, and where the Firmware page's
  builds come from. Only this computer can open it unless `--host 0.0.0.0`
  is given; the README says what that opens up. It only hands out files,
  and the live site does not depend on it.

### A deploy can no longer be half old

- **Fixed: after a deploy, a browser could run the new page with old copies
  of some of its scripts.** Only the first script of each page carried a
  version in its address; the sixty files it imports did not, and a browser
  keeps each for a while. On December 28 this showed the new Firmware page
  with the old Check hardware and Check a board tabs. The deploy now puts
  the commit into every script and stylesheet address
  (`tools/stamp_site.mjs`), the decode worker included.
- **Every page says which build it is**, at its foot.

### The About page

- The page linked as *About & limits* is now just **About**, and is brought
  up to date: flashing from this site's Firmware page, the five images and
  what each is for, the ESP32-C6, following one device, the packet filter,
  the measured listening share, and a note on which files hold other
  people's device addresses.

### The antenna check says where it stands

- **A progress bar under the two Measure buttons**: a dot for every reading
  taken of each state against the number the earliest verdict takes, a
  line saying what to do next, and each reading as a chip that can be
  taken out. The button to press next carries the emphasis.
- **Good enough is said plainly.** Once one band passes, the bar and the
  verdict say so, and every band that has not passed is yellow, with "4 of
  5" against the readings it would take. The bar does not promise a verdict
  when no band is following the change.
- Reports gain the seconds each reading took.

### From the four-chip round (December 28, third round)

- **One connection for the Firmware page.** A tab left connected (Check
  hardware, in the report) kept the port, so the next tab could not open
  it. A tab that connects, and a flash, now make whichever tab holds the
  board let go; that tab says why, and Check hardware keeps its readings.
- **A connection strip at the top of the Firmware page**: connected or not,
  the chip, which tab holds it, and a Disconnect button. It stays in view
  while scrolling.
- **The antenna verdict is a list**, one entry per band: the result first,
  the figures underneath as short points.
- All four chips ran diagnostics and Check hardware on the new build.
  `hardware-log/README.md` has what they showed.

### From the S3 and C6 runs (December 28, second round)

- **Check a board: on to the next board.** After one board, the tab could not
  be pointed at another: its first button was hidden, and *Check again*
  only knew the old port. The button now stays, as *Check another board…*.
- **An unplugged board no longer leaves the tab looking connected.** The tab
  says the board went away and offers the choice again. Closing a port
  whose board has gone could hang; every step of closing now gives up after
  a second.
- **Check hardware: shorter instructions** for the antenna check, as three
  steps.
- Check hardware ran on an S3 for the first time, and the C6 answered the
  health command. `hardware-log/README.md` has what they showed.

### From the first S3 run of the new firmware (December 28)

- **Check a board lets the port go when the check ends.** It used to keep it
  until Disconnect, which blocked the main tool and the other tabs. *Check
  again* and the command box now reopen it by themselves; the command box
  lets go after ten quiet seconds.
- **Let the decoder tune again**: after *Take manual control* there was no
  button at hand tuning back. The note above the controls now always says
  who is tuning and offers the way to the other.
- **The gate no longer trusts the chip's signal flag blindly.** The S3
  recording showed 17 flagged samples in nearly every capture at 80 MS/s, so
  a fixed small count would pass everything. With hardware AGC the page now
  runs six short waits that nothing can pass, learns how many flagged looks
  quiet captures hold, and asks for clearly more. The self-test records the
  figure per rate (`steps.gate[].flag`).
- Health, label and gate commands all answered on the S3, and the
  temperature reading follows the chip. Free memory there is 32 kB.

### Documentation: one manual

- `docs/manual.md` replaces the five files that were in `docs/`. It has the
  guide to every part of the site, a new section on each settings tab, a
  table of which files are safe to share, and as reference the measured
  limits, how the firmware additions work, and what the automatic checks do
  and do not cover.
- `media/` holds its pictures, taken from the page running the simulator and
  the bundled recordings.
- Removed: `docs/roadmap.md` and `docs/test-plan.md`. What is not built yet
  is a short list at the end of the manual; the bench steps are no longer
  kept as a document. Earlier entries below still name the old files.

### Census: who is in range, who arrived, who left

- A third dock tab, *Census*: how many devices are here now, how many
  addresses were heard, arrivals and departures, and a row per device with
  its addresses, first and last heard, packets and visits.
- **Join changed addresses** (off by default): the strict rule from Follow,
  applied to everything heard, so a device that changes its address is one
  device and not an arrival and a departure. **Unjoin** beside a joined
  address undoes it for the session.
- **Gone after** (30 s to 15 min) sets when a quiet device counts as gone.
  Nobody leaves while the page is paused or disconnected.
- The tab states what the counts cannot tell: addresses overcount, joining
  still overcounts devices that change their data too, and identical devices
  count as one.
- Arrivals, departures, joins and unjoins go into the log when one is being
  saved.

### Possible causes for a flag

- Under each flag the page now offers the likeliest reason, with what it
  rests on: the receiver's own settings if you changed one just before; the
  receiver's side if the other devices changed the same way at the same
  moment; this device only if they did not; and matching rules for I/Q
  error, offset, gaps, silences and restarts. The guide has the table.
- A change gets a first answer at once and a second after fifteen seconds,
  when there is something on the far side to compare with. A silence is
  explained by the moment it was noticed.
- It says when it cannot tell. It only knows the causes in its table.
- Found while trying it: a silence made by pausing the page was first
  blamed on the device, because packets still in the decoder's queue looked
  like other devices carrying on. A silence is now judged by its most recent
  part, and a paused page is named as the cause.

### A log of what was followed and flagged

- *Save a log* under the track: one line per event (follow started and
  stopped, a carry-over, each flag with its numbers, baselines), as JSON
  Lines. Chrome and Edge add to a file you choose every five seconds;
  elsewhere it is kept in memory for *Download log*.
- Addresses are written as stand-ins (`device-1`, …) and advertised names
  left out, unless *with real addresses (my own devices)* is checked before
  the log starts. The file's first line says which it is.
- The page check now refuses an id used twice in a page. Writing this, the
  new Download button took the id of the console's, and drove that instead.

### Flags for interest on the followed device

- The Track view can flag when the followed device departs from what was
  normal for it: a change in level, offset or I/Q error that stays, being
  heard more or less often, going quiet and coming back, and a restart of a
  Signal source board. Flags are marks on the lanes, a clickable list under
  the track, and lines in the log. They are for interest, not alarms.
- **Flags**: off, low, medium, high.
- **Frozen baselines**: *Freeze baseline* keeps what is normal now under a
  name; a slow drift shows against it, which the always-on recent comparison
  cannot see. Several can be kept, chosen between, exported and imported. A
  baseline file holds no device address.
- Measured on made-up packet histories with planted changes
  (`tests/helpers/synth_track.mjs`); the guide has the table. Not yet tried
  on a real device over time.

### Main page: less to scroll, more said

- **Minimize**: the spectrum, dock and console panels fold down to their
  titles, and each window has a small – that folds it. Folded parts keep
  running and are remembered.
- **Hide controls** folds the tuning strip to one line that still shows the
  settings; it folds by itself while a device is followed.
- **Board health** button in the top bar (espsdr-web receiver build): press
  for restart cause, temperature, memory and captures sent; it then shows
  the temperature and a verdict. Reading every 30 s is a checkbox, off until
  checked, because each reading uses the chip's temperature sensor.
- **A status line** under the top bar says what the page is doing:
  capturing, waiting on the board for a signal, measuring the noise, paused,
  holding, decoding, following, filtering.
- **Jump to band** beside the channel list: the presets and the bands added
  under Check hardware.
- The board's stored **label** shows beside its name once connected.
- **Keys**: `/` to the filter, Space to pause, F to follow, ← → to step
  through a followed device's packets, Esc back to the newest. They are
  ignored while a box, button or row has the focus.

### Track view: the followed device over time

- A new view, *Track*, for any window. One point per packet from the
  followed device, in lanes for level, frequency offset, I/Q error and the
  gap since the previous packet.
- Click a point, or step with the left and right arrows, to put that packet
  in the Selection views and select its row; Esc or *Newest* returns to the
  newest. The window looks back 60 s, 5 min, 30 min or over everything.
- **Trail** on the I/Q scatter: the last 30 packets from the device stay
  faintly behind the current one. Live mode is unchanged.
- Offset and I/Q error are measured from each packet's own samples as it
  arrives (for Wi-Fi OFDM, taken from the decoder). The guide says what each
  number means and where it should not be trusted.
- Tried on the 802.15.4 and BLE recordings in a browser. The measurements
  are tested on made-up tones; they have not been compared with a
  reference instrument.

### Follow one device

- *Follow this device* in an opened packet row, or *Follow* on the Devices
  tab. A bar above the spectrum names the device, with its packet count, how
  long ago it was heard and how often.
- While following, the packet table, *Hold next* and the Selection views
  take only that device's packets, and the filter narrows them further. The
  spectrum, waterfall and Live views are unchanged.
- *Tune to it* tunes to where it was last heard and stops channel hopping;
  on the espsdr-web receiver build it also sends only captures where a
  signal starts. *Show its packets in the views* sets the I/Q scatter and
  time domain to Selection.
- **Carry over when its address changes** (a switch, off by default): for
  BLE devices with rotating addresses, the follow moves to a new address
  only when the advertising data is identical, the old address has fallen
  silent and stays so, and the new one was never heard before. The log says
  why each time. The bar says when this cannot work for a device.
- Tried on a recording; the carry-over rule is tested against made-up
  packets only, since none of the recordings has a device that rotates.

### Packet filter: expressions, filter on a cell, saved filters

- The dock's filter box still takes plain words, and now also expressions in
  the manner of a protocol analyzer: `proto == ble && rssi > -70`,
  `addr == aa:bb:cc:*`, `ch in 36..48`, `info contains "heart rate"`,
  `source`, `!crc`, `has name`, with `&&`, `||`, `!` and brackets.
- The box is green while an expression is in force and red, with the reason
  under it, for one that cannot be read. A filter that cannot be read changes
  nothing.
- **Right-click a cell** to filter on its value: show only this, hide this,
  and (when an expression is there) and / or / and not.
- **Saved filters** as buttons under the box, kept in the browser. Three to
  start with: my source, BLE, good checksum.
- The Devices tab filters on plain words only.

### Tabs read as tabs

- The tab rows on the Firmware page and the Advanced / Recording / Board /
  Settings / Diagnostics row on the main page sit on a darker strip; the
  selected tab takes the pane's color with an accent line on top.

### Documentation

- `docs/using-the-page.md`: a guide to every part of the site, including the
  filter language. `docs/roadmap.md`: what is agreed, what waits on bench
  results, and what needs planning (the anomaly detector among them).

### Build: one site deploy per firmware run, not five

- Each of the five publish jobs started the Pages deploy itself, so a push
  produced six deploy runs within minutes, some canceled while waiting.
  The firmware workflow now asks for one deploy when all publish jobs have
  ended, if at least one published. A push still deploys the site once
  straight away (without the new builds) and once after the builds.

### Receiver, espsdr-web build: wait for a signal on the board (gated capture)

- **`XW_GATE`** (third patch): the board captures again and again without
  sending, looks at each capture itself, and sends the first one that holds
  a signal. The 43 ms a capture takes to reach the computer is then spent
  only on captures worth having.
- **Send** control mostly tool, next to the gain: *every capture*,
  *only captures with a signal*, *only captures where a signal starts*.
  Enabled when the board lists `XW_GATE`. With hardware AGC the test is the
  chip's signal flag; with manual gain the page first takes six plain
  captures and sets a level clear of the quietest. The line under the
  control says how many looks each capture cost and what share of the wait
  the radio was listening.
- **Self-test** (format 9) measures it at every rate: the listening share
  while waiting, beside the share when every capture is sent, and how many
  captures with a signal arrive per second.
- Stock ESP-SDR and earlier espsdr-web builds do not list `XW_GATE`, are
  never asked, and keep the control disabled.
- Run on a PC against stand-ins (353 checks for the patched receiver code)
  and in a browser against a mock board. Not yet built or run on a board:
  the 13 to 53 % expectation is a bound, and the self-test will replace it
  with a measurement.

### Receiver, espsdr-web build: board health and a name for each board

- **`XW_HEALTH?`** (second patch, `firmware/sdr-xw/patches/0002-…`): why the
  board last restarted, uptime, chip temperature, free memory, and captures
  sent whole or not. *Check hardware* and *Check a board* show it in plain
  words: a brownout says to try another cable, a hot chip says so.
- **`XW_LABEL`**: a name of up to 24 characters stored on the board, set from
  *Check hardware*. The page reads it when it connects, and reports carry it,
  so two boards of the same kind can be told apart.
- Stock ESP-SDR and the earlier espsdr-web build list neither word in `CAPS`
  and are never asked.
- The temperature sensor is read only when `XW_HEALTH?` is asked, never
  during a capture and not when connecting.
- Run on a PC against stand-ins (220 checks). Not yet built with ESP-IDF or
  run on a board: the build adds a dependency (`esp_driver_tsens`), so the
  first CI run is the first real check.

### Check hardware: does the radio hear, where, and does the antenna work

- **New tab on the Firmware page**, for a board running either SDR receiver
  image. It uses stock ESP-SDR commands only (`FREQ`, `GAIN`, `CAP`, `GPIO`),
  so no board needs reflashing. Nothing is transmitted.
- **Bands.** The board is stepped across each band and the level in every
  megahertz is measured, giving a floor and a strongest signal per band.
  The table is editable (any 100 to 6000 MHz, up to 400 MHz a row) and
  remembered; presets cover 2.4 GHz, two cellular downlinks, 2.5 GHz and
  5 GHz Wi-Fi, and each row says whether it lies inside the range that chip
  has been seen to receive.
- **Antenna check.** Readings alternate between two states; a band passes
  when a signal is there in every first reading and gone in every second,
  more often than luck allows. The luck is worked out, because traffic that
  comes and goes passes a plain "every reading agrees" rule by itself: in
  the first version of this check the simulated receiver, with nothing
  changed, passed on two readings of each. On a XIAO ESP32-C6 the page can
  flip the antenna switch itself; elsewhere you move the antenna.
- **Tuning survey.** Floor and strongest signal at steps across any range,
  to find what a board receives beyond the usual bands.
- **Report** (JSON): levels and verdicts, no packets, safe to commit.
- `capture()` takes `samples`, for shorter captures; the default is unchanged.
- **Board health** heads the tab, for boards whose firmware reports it.
- `firmware.html?sim=1` puts the simulated receiver behind the tab.
- Written from the method, with this project's own band table and verdict
  rule. Not yet run on a board.

### Firmware page: the images are tabs too

- **Flash a board** is one card with a tab for each image instead of a grid
  of cards. A tab shows a dot while its image is being written, is dimmed
  when there is nothing to flash yet, and is remembered for next time;
  `firmware.html#img-<id>` opens one directly.
- The stock ESP-SDR tab now names its version (commit `3ab3b65`, burst
  protocol 6) and says the pin is this project's reference example.

### Test tone: answers before its radio is ready, and can run from a power supply alone

- **A board flashed with the test tone answered nothing**, so diagnostics
  could only call it silent. The first build set the radio up before
  starting its console, and printed nothing if it crashed. Now the console
  starts first and says `XWTONE 2 …`, the RF test library is set up by its
  own task with its state in `STATUS?`, and a crash prints its panic text on
  the port. Whether the radio set-up works on your board is the thing this
  build will finally show.
- **Running without a computer.** The tone can be set to start by itself at
  power-up and to repeat (on for the hold time, off for the repeat time):
  checkboxes on the Test tone card when flashing, or *Save to the board* in
  the Test tone panel, or `AUTOSTART`, `REPEAT`, `SAVE`. Out of the box it is
  still silent until told. Disconnecting the panel leaves a board that runs
  by itself running.
- **Firmware diagnostics** keeps asking for about eight seconds before
  calling a board silent (opening the port restarts many boards), recognizes
  crash text, reads the tone's radio state and power-up settings, and names
  the first tone build when it meets one. Report format 2.
- **Firmware page, less scrolling:** the four board tools (Check a board,
  Signal source, Test tone, Sniffer) are one tabbed card. Each tab keeps its
  own connection while hidden and shows a dot when connected; the tab is
  remembered. The troubleshooting text and each card's source and license
  particulars fold away, and each card shows its build date.

### Fixed: the site could go out with an old firmware build while every workflow was green

- On December 22 the espsdr-web receiver build was rebuilt with the ESP32-C6
  and published correctly, but the Firmware page still showed the build of
  December 16 and said "no build for esp32c6". The release was right; the
  site's copy was not. The deploy that followed the upload by a few seconds
  fetched the file being replaced.
- The firmware workflow now waits until the public download address serves
  the file it just uploaded before it starts the deploy
  (`tools/release_wait.mjs`).
- The deploy now fetches release files through the GitHub API by asset id,
  and afterwards checks what it unpacked against `firmware/index.json`: a
  mismatch shows as a warning on the run, so it cannot pass silently.
- The Pages workflow no longer cancels a deploy in progress when another is
  requested; the newer one runs after it.

### First hardware results: a serial fix, a gain fix, the C6, and firmware diagnostics

- **Fixed: the signal source never answered `STATUS?`** (seen on an ESP32-C3).
  ESP-IDF's USB serial driver refuses, whole, any write larger than its
  transmit buffer, and the default buffer is 256 bytes; the status reply is
  about 500. The signal source and test tone now use a 4096-byte buffer and
  all three images write lines in pieces. The PC test's stand-in driver now
  refuses over-long writes the way the real one does, and fails on the old
  source.
- **Fixed: reported gain was 128 too high while a signal arrived.** The first
  runs of the espsdr-web receiver build on the C3, S3 and C5 showed that the
  gain index is 7 bits and the eighth is a flag. The patch now reports the
  index and counts flagged samples separately (`XW2`); the page corrects
  values from boards still on the first build and marks them approximate.
  Self-test report format 8 adds `flaggedCaptures`.
- **Firmware diagnostics** on the Firmware page: connect to any board and it
  works out which image is running (stock or espsdr-web receiver, signal
  source, sniffer, test tone, nothing, or something else), asks that image
  its own questions, compares its build with the one on the site, and lists
  what is right and wrong in plain words, with every exchange, a command box
  and a downloadable report. It only asks questions, except that an idle
  sniffer listens for BLE for three seconds.
- **ESP32-C6** added to the stock receiver, the espsdr-web receiver, the
  signal source and the sniffer (not yet the test tone). It has an 802.15.4
  radio, so it can be a second 802.15.4 source or sniffer. Each image now has
  its own chip list in the build workflow.
- Hardware log: the four self-tests of December 22.

### Test tone image, and firmware research (not yet run on hardware)

- **Test tone** (`firmware/tone/`): this project's own firmware
  (GPL-3.0-only) on Espressif's published RF test functions. A steady carrier
  at any even MHz from 2402 to 2480 with attenuation in quarter-dB steps, or
  continuous Wi-Fi test packets at a chosen rate (802.11b, BPSK to 64-QAM,
  802.11n) or BLE test packets. It never starts by itself and stops by itself
  after a hold time. A separate image because the RF test functions take over
  the radio. A *Test tone* panel on the Firmware page drives it.
- **`docs/firmware-research.md`**: what reading upstream's capture code and
  ESP-IDF showed about a test tone, triggered capture, on-chip decimation and
  gain calibration, with a recommendation for each.
- Its source runs on a PC with the other two (`firmware/test/tone_host.c`),
  and its status replies are read by the page's code in
  `tests/firmware_host_test.mjs`.

### Coverage audit and test plan

- **`docs/test-plan.md`**: what the automatic tests cover and do not, and the
  bench plan for the three new firmware images (six steps, what to save, what
  passes, what each result decides).
- **The firmware's real source now runs on a PC** (`firmware/test/`): a
  stand-in for the ESP-IDF calls with a clock the test moves, a scripted
  serial port and radios that write down what they were asked. The signal
  source's schedule, one-at-a-time mode, every command, saved settings and
  failure counting, and the sniffer on all three radios, are checked this way
  in CI; `tests/firmware_host_test.mjs` then reads what they print with the
  page's own code. The receiver patch is tested against upstream's real
  shared code inside the firmware workflow.
- **Two sniffer faults found by it and fixed before any board ran it**: a BLE
  advertisement longer than the frame start reported the wrong length, and
  an old error code stayed in `STATUS?` after a later success.
- **Signal source control**: *Dense test pattern* and *Default pattern*
  buttons. A burst receiver hears a few percent of the time, so the default
  pattern is nearly invisible to it; the dense one is not.
- **Self-test**: a *decoder check* length choice (normal, or 4× longer for
  runs with a signal source), recorded in the report.
- **CI** runs every test script; several newer ones were never in its list.

### Receiver build with capture details, and a sniffer (first versions, not yet run on hardware)

- **SDR receiver, espsdr-web build** (`firmware/sdr-xw/`): ESP-SDR at the pin
  with one small patch. Boards running it list `XW_META` in `CAPS`; the page
  then asks for capture details and each capture reports the gain index it
  was actually taken at (first, lowest, highest, changes within the capture)
  and the board's clock. Other clients, and this page on a stock board, see
  the stock protocol. Only the patch is stored here.
- **Gain is now logged with level.** A "gain used" stat beside the peak
  level; `espsdr:gain_used` and `espsdr:board_time_us` on every capture of a
  recording; and in the self-test (report format 7) a gain summary on every
  rate, sweep channel and decoder channel row, next to its levels.
- **Sniffer** (`firmware/sniffer/`): this project's own firmware
  (GPL-3.0-only). The chip's own radio reports each frame it receives with a
  good checksum, with strength in dBm: Wi-Fi on one channel, BLE advertising,
  or 802.15.4 on one channel (ESP32-C5). It never transmits. A filter keeps
  only signal source packets for busy channels.
- **Sniffer panel** on the Firmware page: choose what to listen to, a live
  table, and per signal source how many numbered packets arrived and how
  strong. The summary download holds counts only; the frame log holds nearby
  devices' addresses and says so.
- **Build**: four more jobs in the firmware workflow (two per image),
  publishing `firmware-sdr-xw-3ab3b65` and `firmware-sniffer`.
- Untested until built and flashed: both firmware images, whether the gain
  bits read the same on all three chips, and every radio mode of the sniffer.

### Signal source firmware (first version, not yet run on hardware)

- **`firmware/sigsrc/`**: this project's own firmware (GPL-3.0-only, nothing
  from ESP-SDR) for the ESP32-C3, C5 and S3. It transmits short test packets
  on a schedule, each carrying a marker, source ID, sequence number, power and
  channel: BLE advertisements on every chip, 802.15.4 frames on the C5, and
  raw Wi-Fi frames (experimental, off by default; 1 / 6 / 24 / 54 Mbit/s).
  Never on 5 GHz channels that need radar detection.
- **Settings** live in their own flash partition. The Firmware page writes
  them when flashing, from boxes on the card: transmit from power-up or wait
  for `START`, which signal types, all at once or one at a time, ID, power,
  Wi-Fi country. Serial commands change them live; `SAVE` keeps them.
- **Signal source control** on the Firmware page: connect to a running source,
  see what each radio has sent and failed, change it, save it.
- **Build**: two new jobs in the firmware workflow, separate from the stock
  image's, publishing release `firmware-sigsrc`.
- **Receiver side**: the self-test's decoder check recognizes the source's
  packets and reports, per source, how many distinct ones it caught out of the
  stretch of sequence numbers they span (report format 6). Connecting the tool
  to a source board now says what it is instead of failing to sync.
- **Formats are checked both ways**: the firmware's C code is compiled and
  tested on a PC and writes `fixtures/xwsrc_vectors.json`; the page's
  JavaScript must produce and parse the same bytes (`tests/xwsource_test.mjs`).
- Untested until built and flashed: the firmware itself, all radios at once,
  and raw Wi-Fi transmit.

### BLE and 802.15.4 on the ESP32-C5: wrong capture rate

- The rate chooser picked 4 MS/s for BLE and 802.15.4 on the C5 (the lowest
  multiple of 4 MS/s). The radio is tuned 2 MHz off a channel's center to keep
  the DC spike out, and at 4 MS/s that puts the channel outside the span, so
  **the BLE and 802.15.4 presets decoded nothing on a C5**. The chooser now
  requires the span to hold the off-tuned channel: 8 MS/s on the C5. Other
  chips are unaffected (16 MS/s was already wide enough). Found by the
  self-test's decoder check: 0 access addresses in 198 captures on the C5
  against 89 and 123 on the C3 and S3.
- **C5 range**: upper edge 5805 MHz (was 5800), from frames decoded on
  channel 161.
- Hardware log: three format-5 self-test results (December 7). BLE is
  confirmed on live air on the C3 and S3; the corrected OFDM decoder on the C5.

### Firmware: directory, build pipeline, Firmware page

- **`firmware/`**: `index.json` (the images: what each is, license, source,
  chips, release), `PROVENANCE.md`, `LICENSE`, `README.md`. It holds no source
  or binaries yet.
- **Build firmware workflow** (`.github/workflows/firmware.yml`, run by hand
  or when the index changes): checks out ESPARGOS/esp-sdr at the pinned commit
  `3ab3b65`, **unchanged**, builds ESP32-C3, ESP32-C5 and ESP32-S3 with
  upstream's own build script and pinned ESP-IDF, checks the result
  (`tools/firmware_check.mjs`: parts, hashes, the stamped revision is the pin
  and not dirty), publishes it as a release, and starts a site deploy.
- **Pages deploy** copies each release into `web/firmware/` first
  (`tools/firmware_fetch.mjs`), so binaries are served from the site's own
  origin and never committed. A missing release is skipped.
- **Firmware page** (`web/firmware.html`, linked from the header): one card per
  image with what it is, chips, license, source links and build date. Flash
  detects the chip on the chosen port, refuses if there is no build for it
  before anything is erased, checks each part against its SHA-256, writes and
  verifies it, and resets the board. Cards for the three planned images.
- **`web/flasher/`** (Apache-2.0): adapted from the author's fox-bench flasher
  to write multi-part ESP-IDF builds, with esptool-js 0.7.0 vendored.
- **Upstream watch** is monthly and keeps one issue, rewriting it.
- **`docs/measured-limits.md`**: what the three boards were measured to do
  (USB throughput, capture rates, listening share, control timings, range).
- New tests: `tests/firmware_test.mjs`.

### Wi-Fi OFDM per subcarrier, frame format, and an export that keeps everything

- **I/Q scatter → "Selection, per subcarrier (Wi-Fi OFDM)"**: the selected
  frame's 48 data subcarriers for each data symbol in the capture, after
  equalizing, with circles where the rate's own constellation sits (BPSK,
  QPSK, 16-QAM or 64-QAM). The plain scatter of an OFDM frame is a disc; this
  is where the modulation shows. Nothing is decoded from the payload.
- **Frame format** in the readout and the export: legacy 802.11a/g, 802.11n,
  802.11ac, 802.11ax or 802.11be, read from the two symbols after the legacy
  header (a repeated header, or BPSK turned 90 degrees). On a real 5 GHz
  recording the frames it calls 802.11ax all announce a length that is not a
  multiple of 3, which is that format's own rule and was not used to pick them.
- **Export packet data** (I/Q scatter): one JSON for the selected packet with
  every stage as measured and nothing normalized: the samples as captured, the
  channel after filtering, which samples the scatter kept and the factor it
  scaled them by, and for OFDM the frequency offset, the channel estimate, and
  per symbol the raw FFT bins, the pilot phase and the equalized subcarriers.
  A test rebuilds each stage from the one before it.
- The fixture `fixtures/wifiofdm_12db` now carries real BPSK / QPSK / 16-QAM /
  64-QAM payloads with pilots (regenerated).
- New: `tests/ofdm_constellation_test.mjs`.

### BLE decoder: wrong whitening seed

- **No real BLE packet had ever passed its CRC.** The whitening register was
  seeded with `0x40 | channel`; the specification puts a 1 in position 0 and
  the channel index, most significant bit first, in positions 1 to 6, which
  for this register is the channel bit-reversed. The fixture generator
  (`tools/synth_ble.py`) had the same seed, so the tests passed. The first
  decoder check on an ESP32-S3 showed it: 100 access addresses found, 0 good
  CRCs. With the seed fixed, the same recording holds 30 packets with a good
  CRC-24 from 22 addresses, and the whitening sequence for channel 37 matches
  the published one (`8D D2 57 A1 3D A7 66 B0`), now a test.
- `fixtures/ble_adv_15db` regenerated. `web/classic/` gets the corrected seed
  and nothing else.
- **802.11b is confirmed on real air** by the same run: ACK, RTS and CTS
  frames with a good FCS. Beacons are recognized but are longer than one
  capture (1.02 ms at 16 MS/s), so they can never be checked.
- Self-test format 5: the decoder check reports packets cut off by the end of
  the capture separately from checksum failures, and the capture length.

### Self-test: decoder check

- New step, and a **Decoder check only** button that runs just this step in
  about 35 s with no reset: BLE advertising on 37 / 38 / 39, Wi-Fi 802.11b on
  1 / 6 / 11 and 802.15.4 on channels 11 to 26, each at the rate and tuning
  offset the page's own Decode presets use. Per decoder and per channel it
  logs captures, things found, packets with a good checksum and packets that
  failed it, plus a count of distinct addresses (never the addresses).
- Captures that held something are kept (up to 50 per decoder, plus a few
  quiet ones) as one recording per decoder.
- All recordings of a run now download as **one `.tar`** holding a `.sigmf`
  archive each. Report format 4: `steps.decoders`, `scope`, `recordings`.
- The test plays the committed BLE and 802.15.4 fixtures through a fake radio,
  so the check itself is checked against known packets.

### Wi-Fi OFDM decoder: it had never decoded a real frame

- **The convolutional code was wrong.** The generators 133/171 (octal) were
  used unreversed in a shift register that keeps the newest bit as the least
  significant one. The generator of the test fixture
  (`tools/synth_80211g.py`) had the same mistake, so the tests agreed with
  each other. Every header decoded from real hardware before this change
  (including the 5 GHz "frames" reported on December 6) was nonsense that
  happened to pass one parity bit. Found from a recording made by the
  self-test on an ESP32-C5; confirmed against the worked SIGNAL-field example
  in the 802.11 standard, which the corrected encoder reproduces bit for bit.
- **Headers are now checked against the air.** A header is accepted only if
  the airtime it announces matches how long the signal was measured to last
  (within 8 µs, or at least as long when the capture ends first), and the
  reserved bit is zero. The old "BPSK confidence" gate is gone: it rejected
  good frames and passed bad ones.
- **Every frame in a capture is decoded**, not only the first: a capture
  often holds a data frame and its ACK.
- Level and SNR are measured over the whole frame, which ends the negative
  SNR values.
- On the C5 recording (channel 36, 50 captures): 36 frames, all with
  matching airtime, where the old decoder reported 4 wrong ones.
- The fixture `fixtures/wifiofdm_12db` is regenerated with the right code and
  with payloads of the announced length. `web/classic/` gets the two
  corrected constants and nothing else.
- Self-test format 3: the sweep uses a capture rate the decoder can use on
  every chip (40 MS/s on the C3 and S3, where it had run at 16 MS/s and so
  could not have found a frame).
- Hardware log: the three format-2 self-test results of December 6.

### Self-test: pick the active channel, not the tallest peak

- The 5 GHz sweep now decodes OFDM headers on every capture as it passes
  (8 captures per channel, was 4) and ranks channels by frame headers, then
  by how much of the span is above the floor. The first C5 run chose channel
  132 for a narrow spur 24 dB over the floor and decoded noise for 20 s.
  Report format 2: `frames` per sweep channel, `sweep.frames5`.
- Capture-rate text corrected from "about 6/s" to the measured 15 to 19/s.

### Devices tab: steady rows

- The Devices table is now updated in place instead of being rebuilt
  several times a second, and rows stay in the order devices were first
  heard (traced ones first) instead of re-sorting by last heard. Buttons no
  longer move or get replaced under the pointer mid-click, and the tab costs
  much less main-thread time.

### Markers and a taller spectrum

- **Up to eight markers** (was two), numbered M1 to M8, with a **marker
  table** under the spectrum: editable frequency, live level, held level,
  difference to a reference marker, channel, and Tune / To peak / Remove.
  *Add at peak* walks down the strongest signals; the table downloads as CSV
  and markers are remembered between visits.
- The **shaded range** and its power / SNR readout stay. With more than two
  markers the Range boxes choose which two bound it.
- Spectrum + waterfall **Size** gains a taller default (*normal*), with
  *compact* (the previous size) and a larger *tall*; the two now share the
  height equally.
- New: `web/js/ui/markers.js`, `tests/markers_test.mjs`.

### Hardware self-test

- **Diagnostics tab → Run self-test**: a fixed sequence on the connected
  board, written to one JSON file. Capture rate at every sample rate and
  both sample depths with a per-capture time split (controls, waiting for
  the board, reading the link, DSP); the same through the page's own loop;
  a sweep of three 2.4 GHz and all 5 GHz Wi-Fi channels (it runs on boards
  without 5 GHz too, to show the sweep completes without errors); OFDM
  header decoding on one 5 GHz channel with up to 50 raw captures kept as a
  SigMF recording; then Interrupt and Reset. It retunes the radio and
  reboots the board.
- `capture()` now returns `timing` (`setupMs`, `waitMs`, `readMs`, `dspMs`).
- New: `web/js/ui/selftest.js`, `tests/selftest_test.mjs`.

### Workspaces, traces and the packet dock

- **Spectrum + waterfall are always on**, in their own panel above
  everything else, with a Size control (compact / tall). They are no longer
  a window view.
- **Two workspaces** share the area below, switched with *Windows / Trace*:
  - *Windows* keeps the 1 / 2 / 4 layout. Views: Occupancy, Time domain,
    I/Q scatter, Signal level, When heard. The time domain and the scatter
    each have a *Live / Selection* switch; on Selection they show the packet
    selected in the dock (or the newest that passes its filter).
  - *Trace* shows up to four traces (A to D, each a color and a dash
    pattern) as packet-only scatters with envelope and readings, beside the
    two comparison plots.
- **A trace is a device plus a mode**: follow its newest packet, or stay on
  one. Several traces can be on the same device, so several packets of one
  device sit side by side (*Keep this one too* on a trace, or *Keep this
  packet in a trace* on a packet row). A trace holds its burst itself, so a
  kept packet outlives the burst memory.
- **Packet dock** under both workspaces, collapsible, with two tabs:
  *Packets* (the table; clicking a row selects it) and *Devices* (one row
  per address: packets, last heard, usual gap, channels, level and level
  history, with a Trace button). Packets without an address are grouped by
  type and channel.
- **Waterfall ticks**: captures that held a packet from a traced device are
  marked at the waterfall's left edge in the trace's color.
- New: `web/js/ui/{devices,traces,tracepanel}.js`,
  `web/js/plot/tracesview.js`, `tests/traces_devices_test.mjs`.

### License

- The author's files are relicensed from GPL-2.0-only to **GPL-3.0-only**.
  `web/js/device/espsdr.js` stays GPL-3.0-or-later, so the project is now one
  work under GPLv3 and the documented v1.0 incompatibility is gone. `LICENSE`
  is the GPLv3 text; `LICENSES.md` has the table and the history.

### Protocol baseline (containing drift from upstream ESP-SDR)

- The protocol the page relies on is frozen at **ESP-SDR burst protocol 6,
  upstream commit `3ab3b65`**: `PROTOCOL.md` states it,
  `fixtures/protocol_baseline.json` is the conversation, and
  `tests/protocol_baseline_test.mjs` replays it against the serial client.
- `tools/hw_baseline.py <port> --label "…"` replays the same conversation
  against a real board (needs pyserial) and saves the result, with link
  timing, under `hardware-log/`.
- Issue forms: bug report, hardware test report, upstream protocol change,
  idea. The weekly watch labels its issue `upstream`.
- `tools/upstream_watch.mjs` and a weekly workflow compare upstream's protocol
  files with pinned hashes and open an issue when they change. Nothing updates
  itself.
- The page reads the protocol number from `INFO` and the build from
  `VERSION?`, shows both on the Board tab, and warns when the board's protocol
  number is not the baseline's.
- `XW_` is reserved as the prefix for commands this project adds.

### Page

- **About page** (`web/about.html`, linked as About & limits): what the tool
  is, how to put ESP-SDR on a board with ESPARGOS's installer, the boards and
  which have passed the protocol baseline, the limits, the firmware and
  protocol baseline, links (including hackrf-web) and credits. The header no
  longer links hackrf-web directly; the empty state links to the setup steps.
- **5 GHz Wi-Fi (ESP32-C5).** *Scan 5 GHz* and *Decode 5 GHz Wi-Fi* presets,
  grayed out unless the connected board receives there. Channels 36 to 165
  are in the channel picker, the Wi-Fi overlay and a new *Wi-Fi 5 GHz*
  occupancy band; the OFDM airtime decoder checks every 20 MHz channel in the
  span at 5 GHz, and auto-hop steps the 5 GHz channels when the radio is tuned
  there. A 40 or 80 MHz frame, which repeats its legacy header on each channel
  it covers, is reported once with its width when the span shows more than
  one of its channels (`mergeWide`); a note under the counters explains what
  is and is not read.
- **Measured reception ranges** per chip family (`web/js/device/ranges.js`,
  from upstream's own measurements): tuning outside the connected board's
  range shows a note, because the firmware accepts any frequency.
- Presets now belong to a band: a 2.4 GHz preset brings the radio back from
  5 GHz, and the reverse; within its band a preset leaves the tuning alone.
- **I/Q scatter, packet only.** A *Show* control on the scatter switches from
  the whole capture to one packet's own samples: its channel isolated the way
  its decoder does it, and only the part where that channel was on the air.
  It follows the newest packet that passes the Packets filter (or the held
  packet), so filtering the table to one address shows that device's
  constellation (`web/js/ui/constellation.js`).
- **Hold one packet's burst.** *Hold next packet* in the Packets toolbar
  freezes the spectrum, time domain and I/Q views (and the table) on the burst
  the next packet is decoded from; every expanded row also has *Show this
  burst in the views*. The waterfall and occupancy keep running. *Save burst
  I/Q* writes that one burst as a `.sigmf` archive with the packet in its
  metadata; it replays through Open recording… and loads in numpy. The page
  keeps the last 120 bursts that decoded (`web/js/ui/bursts.js`). Packets now
  carry `burst`, the capture number they came from, which also appears in the
  JSON export.
- **Waterfall:** a size control (normal / tall / only) and a row thickness
  (1 / 2 / 4 px per capture), with a line saying how many captures and how
  many seconds are on screen. Both are remembered with the other settings.
- After a disconnect the windows stay usable: the invitation overlay now only
  appears before the first source has run, so packets can still be inspected
  and exported.
- Board tab: the GPIO buttons are laid out in columns (the S3 exposes 29
  pins), and boot-mode pins on the C3 and S3 are marked.

The page is reorganised around what the visitor wants to do; no decoder, DSP
or protocol code changed.

- **Desktop-first:** the page fills a wide window, with a one-line header.
- **Windows 1 / 2 / 4:** the plot area shows one, two or four views at once
  (Spectrum + waterfall, Occupancy, Time domain, I/Q scatter, Packets), the same idea
  as nanovna-web. Each window picks its view; choosing one that is already
  open swaps the two. Layout and views are remembered (`web/js/ui/panes.js`).
- **Tune**, **Display** and **Decode** are one control strip above the
  windows, with ±5 MHz steps and a channel picker; the readouts sit under
  the windows.
- **Packets is a view:** turning a decoder on opens the packet table in a
  window beside the plots (a second window if only one was open).
- **Light theme:** a toggle in the header next to About & limits; dark stays
  the default and the choice is remembered. The plots follow the theme; the
  console keeps its dark terminal look.
- One **Source** bar: Connect board, Try simulator and Open recording… sit
  together, with Record / Stop / Download beside the status.
- **Presets** (Scan 2.4 GHz, Decode BLE / Zigbee-Thread / Wi-Fi-ESP-NOW) set
  the decoder, band overlay and occupancy band in one click.
- When a decoder's auto tune + hop or optimize rate is driving a live board,
  the strip says so, locks frequency / span, and offers "Take manual
  control".
- **Packets**: a text filter, and click (or Enter) on a row to see every
  decoded field and the raw bytes. Resume redraws what arrived while paused.
- **Console** is open by default and five lines taller. A Log selector shows
  everything, commands + replies, or commands only; Download saves what is
  shown as a `.txt` with a header (version, source, firmware, settings); Copy,
  Clear and Hide sit beside it. ↑ / ↓ recall earlier commands, and the view
  stops following new lines while you are scrolled up.
- **Pause captures** keeps the connection and quiets the link so typed
  commands are the only traffic. **Interrupt** abandons a stuck exchange,
  drops unread bytes and resyncs, leaving captures paused. **Reset board**
  reboots the chip through the serial control lines (RTS), then syncs and
  negotiates again (`EspSdr.interrupt()` / `reset()`; not yet tried on
  hardware).
- The console also has a timestamps toggle, a drag handle to resize it
  (height remembered), quick-command buttons for the read-only queries the
  connected firmware supports, and a link health line (timeouts, damaged
  captures, resyncs, interrupts, resets, last error).
- Advanced, Recording options, Board, Settings and Diagnostics share one
  tabbed panel.
- **Board tab:** what the board reported when it was negotiated (firmware
  reply, capabilities, sample rates and depth, gain range, analog filter),
  plus Float / Low / High controls for the GPIO pins the firmware exposes.
- **Settings tab:** the page's controls are remembered between visits (can be
  turned off), with Reset to defaults and Export / Import as a JSON file.
  Imported files are checked: unknown keys and wrong types are ignored.
- An empty state replaces the blank plots before a source is running.
- The previous layout is kept, unchanged, at `web/classic/` (served as
  `classic/`), linked from the footer.

## [1.0.0] — 2026-12-04

First tagged release. A browser SDR for ESP32 boards running ESP-SDR burst
firmware: live spectrum / waterfall / time-domain / raw-I-Q over Web Serial,
selectable FFT window and I/Q image rejection, dBm calibration, SigMF record &
replay, a diagnostics panel, and four packet decoders — BLE advertising,
802.15.4 (→ Zigbee / Thread), Wi-Fi 802.11b (→ ESP-NOW), and Wi-Fi 802.11a/g
airtime-by-rate — each validated in CI (15 gates) against an independent
synthetic signal generator. Receive-only.

License settled: **GPL-2.0-only** (`web/js/device/espsdr.js` stays
GPL-3.0-or-later; see `LICENSES.md`). Open for the next release: real
over-the-air hardware capture to turn the synthetic fixtures into recorded
ones, and reconciling the GPLv2/GPLv3 split if redistribution is wanted.

The sections below record the work by phase, newest first.

### phase 6: Wi-Fi OFDM (airtime by rate)

- **802.11a/g OFDM L-SIG decoder** (`web/js/decode/ieee80211g.js`): recovers
  the PHY rate (6–54 Mbit/s) and length from the SIGNAL field, and the airtime
  each frame occupies. L-STF autocorrelation detect + coarse CFO → L-LTF fine
  timing/CFO/channel estimate → 64-FFT → equalize + pilot phase → 48 BPSK soft
  bits → deinterleave → Viterbi (K=7, 133/171, rate 1/2) → parse + parity.
  Reads the header only (not the OFDM payload). Per-packet SNR/RSSI.
- A frame is emitted only when the STF plateau (>0.5), BPSK confidence (>0.85)
  and L-SIG parity all agree — noise-only bursts yield nothing (0/300 measured).
- Decoder selectable in the UI; the counter line shows **airtime by rate**.
  Auto-hop reuses the 1/6/11 plan but tunes OFDM dead-centre (its DC subcarrier
  is null). The rate optimizer learns a "lowest multiple of 20 MHz" rule for
  OFDM (clean 20 MS/s baseband): 40 MS/s on the S3, 20 MS/s on the C5. OFDM has
  no MAC bytes, so export falls back from pcap to JSON for it.
- `tools/synth_80211g.py`: independent numpy OFDM L-SIG generator (own STF/LTF,
  interleaver, conv encoder, IFFT modulator) across all 8 rates; only the
  preamble + L-SIG are modulated (payload left as noise). CI regenerates and
  decodes it. New gate `wifiofdm_test`; `rate_opt_test` extended.
- README: OFDM decoder section, roadmap phase 6 done, hardware-recording note.

### phase 5: Wi-Fi 802.11b / ESP-NOW

- **802.11b DSSS decoder** (`web/js/decode/ieee80211.js`): 1 Mbps DBPSK with
  the 11-chip Barker sequence. Channelises each Wi-Fi channel (1/6/11) to
  baseband at the capture rate (one symbol = 11 chips = 1 µs = `rate/1e6`
  samples, so the symbol clock is integer at any rate), recovers chip timing by
  Barker correlation, differential-DBPSK demods, self-sync descrambles
  (x^7+x^4+1), locks the SFD, CRC-16 checks the PLCP header, reads the PSDU and
  checks the 802.11 FCS, then dissects the MAC. Adapts samples-per-symbol to
  the burst rate; per-packet SNR/RSSI; frames that overrun the burst window are
  marked truncated with header/addresses kept.
- **SSID** extraction from beacons/probe-responses; **ESP-NOW** dissector
  (`espnow.js`) parses the Espressif vendor action frame (OUI 0x18fe34) and
  pulls the payload byte-for-byte.
- Decoder selectable in the UI; **Auto tune + hop** adds the Wi-Fi 1/6/11 plan.
  The rate optimizer learns a "lowest rate ≥ 16 MHz" rule for Wi-Fi (it
  channelises without decimation, so it needs span, not an exact ratio) —
  16 MS/s on the S3, 20 MS/s on the C5. pcap export gains
  `LINKTYPE_IEEE802_11` (105): the MAC frame with its FCS re-appended.
- `tools/synth_80211b.py`: independent numpy DSSS generator (own Barker,
  scrambler, CRC-16/FCS-32, chip-rate modulator) emitting beacons with known
  SSIDs, ESP-NOW frames with known payloads, and data frames, at 20 MS/s so a
  short frame fits the burst window. CI regenerates it (two seeds) and decodes
  it. New gate `wifi_test`; `export_test` and `rate_opt_test` extended.
- README: Wi-Fi section, roadmap phase 5 done, hardware-recording notes for
  capturing beacons and ESP-NOW (channels, rate/window caveats, 1 Mbps only).

### phase 4: 802.15.4 / Zigbee / Thread

- **802.15.4 O-QPSK/DSSS decoder** (`web/js/decode/ieee802154.js`): preamble +
  SFD sync, 32-chip PN despread, PHR/PSDU read, FCS (CRC-16) check, and MAC
  dissection (frame type, PAN, short/extended addresses, seq). Scans every
  2.4 GHz channel (11–26) that falls inside the span; per-packet SNR/RSSI like
  the BLE path. ≥99 % on the committed 15 dB fixture in CI (80/80), zero
  false packets.
- **Zigbee** (`zigbee.js`) and **Thread/6LoWPAN** (`thread.js`) dissectors run
  on good-FCS data frames and surface protocol, addresses and header in the
  packet table's info column. Encrypted payloads resolve to headers only.
- Decoder selectable in the UI; **Auto tune + hop** now follows the active
  decoder's channel plan (BLE 37/38/39 or 802.15.4 11–26). pcap export gains
  `LINKTYPE_IEEE802_15_4_WITHFCS` (195) — the MPDU with FCS re-appended in
  on-air order, so Wireshark dissects Zigbee/Thread.
- `tools/synth_802154.py`: independent numpy O-QPSK generator (own PN table and
  modulator) → SigMF fixture; CI regenerates it and decodes it, cross-checking
  the two implementations. New gates: `ieee802154_test`, `dissector_test`,
  `export_test`.
- README: hardware-recording walkthrough for capturing live 802.15.4 with a
  C6 transmitter; phase 4 marked done.

### instrument & engine pass (after the audit)

- Decoder runs as a composable engine: a DecodeContext memoizes channelize()
  per sub-band (phase 4–6 PHYs share it), decodeFrame merges decoders and flags
  `interesting` on any detection. The FFT/spectrum and recording stay on the
  main thread on purpose — the worker drops bursts under load, which must never
  thin the faithful paths.
- Per-packet SNR/RSSI in the BLE output and packet table (measured SNR tracks
  the 15 dB fixture to within a dB). RSSI reads dBm when calibrated.
- Record-on-decode: keep all bursts (default) or only bursts the decoder finds
  interesting (detection, CRC pass or fail — so hard cases are kept).
- FFT window selection (Hann / Blackman-Harris / flat-top / rectangular) and
  optional blind I/Q-imbalance correction for image rejection (spectrum only;
  the scatter stays raw).
- dBm calibration: one-point reference offset; only absolute readouts shift,
  relative metrics are invariant.
- Min-hold trace; spectrum trace export (CSV) and plot export (PNG).
- Decoder counters warn when a high sample rate gives poor duty and Optimize
  rate is off. Header states receive-only and the no-audio/no-wideband limits.

### data-rate & display audit

- Capture, record and decode no longer wait on `requestAnimationFrame`, so they
  keep running when the tab is backgrounded (rAF suspends there, which used to
  halt capture and recording). Drawing is throttled to the display separately;
  under load, frames are draw-skipped, never data-dropped.
- Waterfall scrolls with a GPU self-blit (`drawImage`) instead of a full-canvas
  `getImageData`/`putImageData` readback every frame — the audit's biggest
  per-frame cost.
- New data-rate readouts: `bursts / s` (real cadence) and `% duty` (duty cycle
  = air time × cadence). Occupancy shows its window in seconds as well as
  captures. The simulator now paces itself to the real serial-transfer time
  (~164 ms/burst at 8-bit), so the readouts read like hardware instead of ~3.6×
  fast.
- Auto-hop dwell is time-based (3 s/channel) rather than a burst count, so it
  means the same on hardware and the simulator.
- New **Optimize rate** toggle (on by default): drops a live board to the
  lowest sample rate the active decoder can use, for a longer listen window per
  burst (better duty cycle). `tests/rate_opt_test.mjs` covers the choice.

### phases 2 and 3 (unreleased)

- SigMF recording (`.sigmf` archives, ci8/ci16, one capture entry per burst,
  bit-exact) and in-page replay of recordings through the same views.
- BLE advertising decoder in a Web Worker: channelizer + FM discriminator +
  matched filter, access-address search with per-candidate unbiased
  thresholds, dewhitening, CRC-24; dissects PDU type, AdvA, names,
  manufacturer IDs. ~4 ms per burst.
- Packet table (CRC-valid only; truncated marked; honest counters), JSON and
  pcap export (LINKTYPE_BLUETOOTH_LE_LL — verified against scapy's dissector),
  auto tune + hop across channels 37/38/39.
- Diagnostics card: Collect sample → Download JSON (board query replies with
  timing, three timed test captures, browser/session details) for bug reports;
  changes nothing on the board.
- Synthetic fixture generator `tools/synth_ble.py` (independent Python
  implementation); CI decodes the committed 15 dB fixture (gate: ≥99 %,
  currently 100/100) and a from-scratch regeneration.

### phase 1 scaffold

- Repo layout: `web/` is the GitHub Pages root; `tests/` run in CI on every push.
- Live spectrum, waterfall, time-domain and I/Q views over Web Serial, for any
  board running ESP-SDR burst firmware. Span, analog filter, FFT size, bit
  depth, gain/AGC, band overlay (Wi-Fi / BLE / 802.15.4), trace averaging,
  peak/max hold, persistence, two markers with Δ/power/SNR math, channel
  occupancy.
- "Try without hardware": a simulated ESP32-S3 (spectrum views only).
- Console with a send box that reads its replies; board I/O is serialized.
- Carried over from espsdr-demo v0.3 (same author); the beacon board, guided
  labs, data-logging zip and presenter mode stayed behind in the demo.
