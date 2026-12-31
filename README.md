# yet-another-esp32-sdr

A browser tool that turns an ordinary ESP32 board into a small, receive-only
radio bench: spectrum and waterfall, packet decoding, recording and replay,
over USB, with nothing to install.

- **Live site:** <https://lc-linkous.github.io/yet-another-esp32-sdr/>
- **Manual:** [docs/manual.md](docs/manual.md)
- **Independent project.** The receiver firmware is
  [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) by ESPARGOS; this project is
  not affiliated with them. Their own browser viewer is
  [ESP-WebSDR](https://espargos.net/espsdr/app/). (Until December 28, 2026
  this project was called `espsdr-web`.)

## Quick start

There are three ways in. Pick one.

### 1. In the browser, with a board

Nothing to install. You need Chrome or Edge on a laptop or desktop, and an
ESP32-C3, C5, C6 or S3 board on a USB cable.

1. Open <https://lc-linkous.github.io/yet-another-esp32-sdr/>.
2. Go to the **Firmware** tab and flash *SDR receiver*. This replaces
   whatever is on the board. Hold the board's BOOT button while plugging it
   in if it cannot be reached.
3. Press the board's reset button, or unplug and replug it.
4. Click **Connect board** in the top bar and pick the port named
   *USB JTAG/serial* (on Windows, *USB Serial Device*).
5. Press **2.4 GHz** under *Scan*, or one of the *Decode* buttons, in the
   *I want to* row.

### 2. In the browser, with no board

Works in any modern browser.

1. Open <https://lc-linkous.github.io/yet-another-esp32-sdr/>.
2. Click **Try simulator** for a simulated ESP32-S3, or **Open recording…**
   to play a `.sigmf` file (there are some in [`fixtures/`](fixtures/)).

### 3. On your own computer

For working offline, or trying a change. You need git and
[Node](https://nodejs.org) 22 or newer; nothing else is installed.

```bash
git clone https://github.com/LC-Linkous/yet-another-esp32-sdr
cd yet-another-esp32-sdr
node tools/serve.mjs
```

It prints an address, opens it in your browser, and serves the pages until
you press Ctrl+C. A board connects exactly as on the live site. More in
[Run your own copy](#run-your-own-copy); to build the firmware too, see
[Build the firmware](#build-the-firmware).

## What it does

- **Views**: spectrum and waterfall, channel occupancy, time domain and I/Q
  scatter, in one, two or four windows.
- **Decoders**: BLE advertising, 802.15.4 with Zigbee and Thread, Wi-Fi
  802.11b with ESP-NOW, Wi-Fi OFDM airtime at 2.4 and 5 GHz, nRF24, ANT+
  sensors, Bluetooth Classic presence, BLE long range, and LTE cell search.
- **Packets**: a table with a filter language like Wireshark's. Any packet
  can show the capture it came from, or save its I/Q.
- **Devices**: follow one device over time, see changes flagged, keep a log,
  and count what comes and goes.
- **Several boards at once**: one packet list from all of them, a
  comparison of what each heard, captures at the same moment or one after
  another so their windows join, and all of them recorded into one file
  that replays with the boards lined up.
- **Measure**: survey a range of frequencies, or measure a receiver with a
  test-tone board, including each gain index in dB.
- **Recordings**: SigMF files, written straight into a folder you choose,
  that replay in the page and open in GNU Radio and inspectrum. Packets
  export as JSON or pcapng.
- **Firmware**: flash a board from the browser and check it afterwards.

It is **receive-only**, and it samples the air in short captures; see
[Scope and limits](#scope-and-limits).

## Finding your way around

| Part of the page | What is there |
|---|---|
| Top bar | Connect, simulator, open a recording; Record, Stop, Download; About and Source |
| *I want to* row | One press sets the page up for a job. The icon at its left hides the sidebar |
| Sidebar | The controls, as cards: Boards, Tune, Display, Decode |
| **Plots** | Spectrum, waterfall and the windows, with the packet table underneath |
| **Packets** | The packet table at full height |
| **Devices** | Every device heard, to pick one and follow it |
| **Measure** | Survey, measuring with a tone, all boards at once, comparing boards |
| **Recordings** | The folder recordings go to, and the list of them |
| **Firmware** | Flash a board; check or drive a flashed one |
| **Settings** | Look (theme, contrast, text size), saved setups, what the browser keeps |

Everything that saves says where it is kept: in this browser, in a file, in
your folder, or on the board.

## Whose work this is

The receiver firmware, and the discovery that an ESP32's radio can be read
as an SDR at all, is **ESP-SDR by [ESPARGOS](https://espargos.net/espsdr/)**
([source](https://github.com/ESPARGOS/esp-sdr), GPL-3.0-or-later). This
project builds on their work:

- **[`firmware/sdr-xw/`](firmware/sdr-xw/) is a copy of ESP-SDR's source**
  at one commit, with this project's additions.
  [`UPSTREAM.md`](firmware/sdr-xw/UPSTREAM.md) says exactly what was copied
  and how the copy is checked; [`CHANGES.md`](firmware/sdr-xw/CHANGES.md)
  lists every change. 157 of its 172 files are byte for byte theirs, and
  four more are theirs as of a later fix of their own (manual gain).
- **The serial client** the page talks to a board through is adapted from
  their browser viewer.
- **Everything else** (the page, the decoders, the signal source, sniffer
  and test tone firmware, the tests and tools) is this project's own.
- **The ANT+ decoder's packet layout** comes from other people's
  measurements, since ANT's radio layer is not published: R. Cayre and
  others, *ESPwn32* (WOOT 2023), and the description of ANT in the
  [WHAD](https://github.com/whad-team/whad-client) project. Their findings
  are used; none of their code is.

## Boards

### What has been received, by board and band

<!-- band-chart:start -->
| Board | BLE<br><sub>2402 to 2480 MHz</sub> | Wi-Fi 2.4 GHz<br><sub>2412 to 2472 MHz</sub> | Zigbee / Thread<br><sub>2405 to 2480 MHz</sub> | Wi-Fi 5 GHz<br><sub>5180 to 5825 MHz</sub> | Wi-Fi 6 GHz<br><sub>5955 to 7115 MHz</sub> | Sub-GHz<br><sub>433, 868, 915 MHz</sub> |
|---|---|---|---|---|---|---|
| **ESP32-C3** | **Decoded**<br><sub>53 packets, 33 devices, December 8, 2026</sub> | Tried, none found<br><sub>802.11b, 4 runs, December 22, 2026</sub> | Tried, none found<br><sub>4 runs, December 22, 2026</sub> | Not received<br><sub>0 frames in 5 runs; 2nd harmonic to test, December 22, 2026</sub> | To test by harmonic<br><sub>3rd</sub> | No radio |
| **Seeed XIAO ESP32-S3** | **Decoded**<br><sub>60 packets, 42 devices, December 8, 2026</sub> | **Decoded**<br><sub>802.11b, 6 frames, December 6, 2026</sub> | Tried, none found<br><sub>4 runs, December 22, 2026</sub> | Not received<br><sub>0 frames in 5 runs; 2nd harmonic to test, December 22, 2026</sub> | To test by harmonic<br><sub>3rd</sub> | No radio |
| **Seeed XIAO ESP32-C5** | **Decoded**<br><sub>58 packets, 39 devices, December 8, 2026</sub> | **Decoded**<br><sub>802.11b, 1 frame, December 22, 2026</sub> | Tried, none found<br><sub>3 runs, December 22, 2026</sub> | **Decoded**<br><sub>416 frame headers on channel 44, December 8, 2026</sub> | To test by harmonic<br><sub>3rd</sub> | No radio |
| **Seeed XIAO ESP32-C6** | Not tested<br><sub>connects; no decoder run recorded</sub> | Not tested | Not tested | To test by harmonic<br><sub>2nd</sub> | To test by harmonic<br><sub>3rd</sub> | No radio |
| **Heltec WiFi LoRa 32 V4** | Not tested<br><sub>not run yet</sub> | Not tested | Not tested | To test by harmonic<br><sub>2nd</sub> | To test by harmonic<br><sub>3rd</sub> | Not tested<br><sub>LoRa radio, not in the page yet</sub> |
| **Heltec WiFi LoRa 32 V3** | Not tested<br><sub>not run yet</sub> | Not tested | Not tested | To test by harmonic<br><sub>2nd</sub> | To test by harmonic<br><sub>3rd</sub> | Not tested<br><sub>LoRa radio, not in the page yet</sub> |
| **Heltec WiFi LoRa 32 V2** | Not tested<br><sub>not run yet</sub> | Not tested | Not tested | To test by harmonic<br><sub>2nd</sub> | To test by harmonic<br><sub>3rd</sub> | Not tested<br><sub>LoRa radio, not in the page yet</sub> |

- **Decoded**: packets with a good checksum (5 GHz Wi-Fi: frame headers whose announced airtime matches) on this board.
- **Tried, none found**: the decoder ran on this board and found nothing; often there was no such device nearby.
- **Not received**: tuned there and captured, nothing decoded; the chip is not known to receive there.
- **To test by harmonic**: outside the chip's tuning range; a 2nd or 3rd harmonic response may reach it. Not tried yet.
- **Not tested**: nothing recorded for this board and band.
- **No radio**: the board has no radio for this band.

### Antennas

| Antenna | Used with | Bands | Gain | Match | Connector and size | For this project |
|---|---|---|---|---|---|---|
| [Seeed FPC Antenna A-01](https://www.seeedstudio.com/FPC-Antenna-A-01-for-XIAO-ESP32C3-C5-p-6439.html) | XIAO ESP32-C3, XIAO ESP32-C5 | 2400 to 2500 MHz, 5100 to 5900 MHz | 2.16 dBi at 2450 MHz, 2.80 dBi at 5420 MHz | VSWR 3:1 at most | I-PEX 1, 80 mm cable, 40 × 20 mm | Covers 5 GHz, so it suits the C5 and a 2nd-harmonic test at 5 GHz. Nothing is stated above 5.9 GHz. |
| [Seeed FPC Antenna A-02](https://www.seeedstudio.com/2-4GHz-FPC-Antenna-1-16dBi-for-XIAO-ESP32S3-p-6440.html) | XIAO ESP32-S3 | 2400 to 2500 MHz | 0.32 dBi at 2450 MHz, 1.16 dBi at 2500 MHz | VSWR 4.5:1 at most | I-PEX 1, 65 mm cable, 37.4 × 17.5 mm | 2.4 GHz only: for a harmonic test on the S3, fit one of the antennas below, or the result is mostly the antenna's. |
| [YIC ATIF2458G-3010](https://www.digikey.com/en/products/detail/yic/ATIF2458G-3010/21804188) | Bought for tests, not run yet | 2400 to 2500 MHz, 5150 to 5850 MHz | 3 dBi (one figure for both bands) | VSWR 2 | I-PEX MHF1 (U.FL), 60 mm cable | A second 2.4 and 5 GHz antenna, to tell an antenna's effect from a board's. |
| [Molex 1461539150](https://www.digikey.com/en/products/detail/molex/1461539150/17630204) | Bought for tests, not run yet | 2400 to 2500 MHz, 5150 to 5850 MHz, 5925 to 7125 MHz | 2.4 dBi (one figure for all bands) | Return loss -10 dB | MHF1, 150 mm cable, adhesive | The only one here specified for 6 GHz: the antenna for 3rd-harmonic tests (5925 to 7125 MHz). |

Every figure is the maker's or the seller's, from the linked page; none has been measured here. Pages read December 31, 2026.

Updated December 31, 2026, from the runs in [`hardware-log/`](hardware-log/README.md). The data is [`docs/band-chart.json`](docs/band-chart.json); `node tools/band_chart.mjs --write` redraws this chart from it.
<!-- band-chart:end -->

### The boards

Any chip that speaks the ESP-SDR burst protocol connects. These four have
been run with this project; the runs are in
[`hardware-log/`](hardware-log/README.md).

| Board | Capture rates (MS/s) | Longest capture | Notes |
|---|---|---|---|
| XIAO ESP32-S3 | 80, 40, 16 | 1.02 ms at 16 MS/s | |
| XIAO ESP32-C5 | 80, 40, 20, 10, 8, 4 | 4.10 ms at 4 MS/s | Also tunes 5 GHz; fits long 802.15.4 frames |
| ESP32-C3 | 80, 40, 16 | 1.02 ms at 16 MS/s | |
| XIAO ESP32-C6 | 80, 40, 16 | 1.02 ms at 16 MS/s | The newest here, and the least tried |

Every capture is 16,380 I/Q samples; the sample rate sets how much time and
bandwidth that covers. The page fills its menus from what the board reports.

Three more are built for and **not yet run**: the Heltec WiFi LoRa 32
boards. They receive at 2.4 GHz like the others. Their LoRa chip, screen
and battery circuit are not used.

| Board | Chip | USB socket goes to | Build | Expect |
|---|---|---|---|---|
| Heltec WiFi LoRa 32 V4 | ESP32-S3R2 | the chip itself | the ESP32-S3 build, as for a XIAO S3 | the same as a XIAO S3 |
| Heltec WiFi LoRa 32 V3 | ESP32-S3FN8 | a CP2102 serial chip | ESP32-S3, serial link at 921600 baud | 2 to 3 captures a second in place of 15 to 20 |
| Heltec WiFi LoRa 32 V2 | ESP32-D0 (the original ESP32) | a CP2102 serial chip | ESP32, serial link at 921600 baud | the same slow link, and none of this project's added commands |

The flasher tells which build a board needs from its chip and from whether
the port is a serial chip, and the page tries 2 Mbaud, 921600 and 1 Mbaud
when it connects through one.

Two receiver images can be flashed from the Firmware tab:

- **SDR receiver, stock ESP-SDR**: ESPARGOS's firmware, built unchanged.
- **SDR receiver, ya-esp32-sdr build**: the same firmware with a few added
  commands (capture details, board health, a stored name, waiting for a
  signal, timed captures). The page uses one only when the board lists it.

## Recording real packets

To capture live 802.15.4 (Zigbee/Thread) with a known transmitter — an ESP32-C6
running an 802.15.4 TX sketch makes an unencrypted beacon/data source you
control:

1. **Connect** the receive board (the S3 or C5 work best for this) and set the decoder to
   **802.15.4 / Zigbee / Thread**. Leave **Optimize rate** on — on a C5 it drops
   to 4 MS/s, the longest window, which matters for full-length frames.
2. **Tune** to the C6's channel (channels 11–26 → 2405–2480 MHz, 5 MHz apart),
   or turn on **Auto** to hop every 3 s across all sixteen until packets land.
   The page tunes +2 MHz off-channel; the channelizer mixes it back, so the
   board's DC spike stays out of the signal.
3. Watch the **packet table**: valid frames appear in the table with channel,
   addresses, SNR/RSSI and — for data frames — the Zigbee or Thread summary.
   The counters show detections vs valid vs CRC-fail, so a weak link is visible.
4. **Record** at the same time (top bar). On the Recordings tab, set it to
   keep **only bursts that decode** for a dense file, or **all bursts** for a
   faithful one. **Stop** writes the `.sigmf` archive to your recordings
   folder, or keeps it in the tab to download.
5. **Export** the decoded packets as JSON, or as **pcapng** to open in Wireshark
   (link type `IEEE802_15_4_WITHFCS`, so Wireshark dissects Zigbee/Thread too).

A recorded `.sigmf` reloads via **Open recording…** (or *Replay* on the
Recordings tab), which re-runs the
views and decoder offline — the way a captured fixture becomes a CI test once
its expected packets are known. (BLE works the same way; its transmitter is any
phone or beacon advertising on 37/38/39.)

**Wi-Fi / ESP-NOW** follow the same steps with the **Wi‑Fi 802.11b / ESP‑NOW**
decoder. Transmitters are everywhere: any 2.4 GHz access point beacons on its
channel (1/6/11 are the non-overlapping ones), and an ESP32 running an ESP-NOW
sketch is a payload source you control. Two caveats specific to Wi-Fi: it is
wide, so **Optimize rate** drops to the lowest rate that still spans the
channel (16 MS/s on the S3, 20 MS/s on the C5) and tunes the channel near
center rather than well off it; and 1 Mbps frames are long, so a full beacon
only fits the burst window at those low rates — faster rates capture the start
of the frame (preamble, PLCP, MAC header, often the SSID) and mark it
truncated. Only legacy 1 Mbps DSSS is decoded here.

**Wi-Fi 802.11a/g (airtime)** is the OFDM counterpart: select it and point the
board at a busy 2.4 GHz channel (most modern traffic is OFDM — 6–54 Mbit/s).
It decodes each frame's L-SIG header and reports the airtime used per rate in
the counter line. It tunes the channel dead-centre (the OFDM DC subcarrier is
null) and prefers a 20/40 MS/s capture; the L-SIG is only ~20 µs in, so unlike
the DSSS frames the window never truncates it. It reads the header, not the
payload, unless the frame was sent at a rate it can read whole; in a pcapng
export a header-only packet is a comment with no bytes. JSON has every field.

## One packet's burst

The packet list moves quickly. *Hold next packet* (Packets toolbar) freezes
the spectrum, time domain and I/Q views on the burst the next packet is
decoded from; *Show this burst in the views* in an expanded row does the same
for a packet already listed. *Save burst I/Q* writes that burst as a one-burst
`.sigmf` archive, with the decoded packet under `espsdr:packet` in its
metadata. To work on it yourself:

```python
import json, tarfile, numpy as np
t = tarfile.open("ya-esp32-sdr-burst-32-adv-nonconn-ind.sigmf")
meta = json.load(t.extractfile(next(n for n in t.getnames() if n.endswith("-meta"))))
raw = t.extractfile(next(n for n in t.getnames() if n.endswith("-data"))).read()
dtype = np.int8 if meta["global"]["core:datatype"] == "ci8" else "<i2"
iq = np.frombuffer(raw, dtype).astype(np.float32).reshape(-1, 2)
x = iq[:, 0] + 1j * iq[:, 1]                      # 16,380 complex samples
fs = meta["global"]["core:sample_rate"]            # samples per second
fc = meta["captures"][0]["core:frequency"]         # Hz
packet = meta["global"].get("espsdr:packet")       # what the page decoded from it
```

## 5 GHz

An ESP32-C5 also receives 5 GHz Wi-Fi (5180 to 5805 MHz: upstream measured to 5800, this project decoded frames at 5805).
With one connected, *Scan 5 GHz* and *Decode 5 GHz Wi-Fi* are enabled, and
channels 36 to 165 appear in the channel picker, the overlay and occupancy.
5 GHz Wi-Fi is all OFDM, so the decoder there is the airtime one: it reads
each frame's legacy header (rate, length, airtime) on every 20 MHz channel in
the span. Wider frames repeat that header on each channel they use; with a
span of 40 or 80 MS/s the copies are folded into one frame marked 40 or 80
MHz. The C3 and S3 do not receive 5 GHz and the page says so if you tune
them there.

## How the decoders work

The decoders run in a Web Worker, sharing one channelizer. The table shows
only packets whose checksum passed (a truncated one is marked); the counters
keep the totals of detections, valid packets and failures.

| Decoder | What it reads | Export |
|---|---|---|
| BLE advertising | LE 1M on channels 37, 38, 39; every advertising channel inside the span is checked. Extended advertising on the data channels is optional | JSON, pcapng (dissected) |
| 802.15.4 / Zigbee / Thread | O-QPSK on channels 11 to 26. Frames with a good checksum go on to the Zigbee and Thread dissectors; encrypted payloads give headers and addresses only | JSON, pcapng (dissected) |
| Wi-Fi 802.11b / ESP-NOW | 1 Mbit/s DSSS. Beacons show their SSID; Espressif action frames are read as ESP-NOW with the payload | JSON, pcapng (dissected) |
| Wi-Fi OFDM airtime | The header every OFDM frame sends in the clear: rate, length, and so airtime, at 2.4 and 5 GHz. Payloads of the legacy rates where the capture holds them | JSON, pcapng (dissected where the frame was read whole) |
| nRF24 | Enhanced ShockBurst packets with a 16-bit checksum | JSON, pcapng (bytes and comment) |
| ANT+ sensors | Heart-rate straps, power meters and the like on 2457 MHz: the sensor's number and kind, and heart rate or power | JSON, pcapng (bytes and comment) |
| Bluetooth Classic (presence) | The access code that starts every packet, on every channel in the span: the lower half of one device's address. Nothing after it | JSON, pcapng (bytes and comment) |
| BLE long range | A checkbox on the BLE decoder: the Coded PHY at 8 and at 2 symbols a bit. A packet at 8 lasts 1.2 to 1.6 ms, so it is read whole only on an ESP32-C5 at 8 MS/s or less | JSON, pcapng (dissected) |
| LTE cell search | A cell's identity (0 to 503), FDD or TDD, and how far the board's tuning is from the cell's frequency | JSON, pcapng (comment only) |

The last four were added on December 30, 2026, and have been checked against
made-up signals only. `tools/hw_collect.py` records what is needed to check
them on real air; the [manual](docs/manual.md#collecting-for-a-check-on-real-air)
says how.

Things that apply to all of them:

- **Auto tune + hop** steps a live board across the decoder's channels every
  3 s, tuned a little off-channel so the board's DC spike stays clear.
- **Optimize rate** (on by default) drops a live board to the lowest sample
  rate the decoder can use, which gives the longest capture: 16 MS/s on the
  S3, 4 MS/s on the C5.
- **SNR and RSSI** are on every packet. RSSI reads dBm once you calibrate.
- **Wi-Fi is wide and its slow frames are long**, so a whole 1 Mbit/s frame
  fits a capture only at a low rate. Longer ones are marked truncated, with
  the header and addresses kept.

Two readouts explain what a capture-based radio sees:

- **`bursts / s`** is the real capture rate, set by the USB link: 15 to 20
  per second measured.
- **`% duty`** is the share of time spent listening. It is small, because
  each capture is short and sending it takes about 43 ms.

## Scope and limits

These come from how the hardware captures, so they are not a to-do list.

- **It samples the air; it does not hear everything.** A capture is a fifth
  of a millisecond to four milliseconds long, followed by a gap.
- **Receive-only.** The tool and both receiver images never transmit. The
  *Signal source* and *Test tone* images exist to transmit known signals for
  testing, and are flashed on purpose.
- **No continuous audio, no real-time wideband monitoring.** AM, FM and SSB
  need an unbroken stream.
- **Decoders report what they could prove.** A failed checksum is never
  shown as a valid packet.
- **Levels are uncalibrated** dBFS until you set a one-point calibration.
- **Tuning range depends on the chip.** The page says so when you tune
  outside what your board was measured to receive.

How it is checked: every decoder is tested against an independent synthetic
signal generator (a separate implementation of each signal, in
[`tools/`](tools/)), and runs on real boards are recorded in
[`hardware-log/`](hardware-log/README.md).

## Repository layout

| Where | What |
|---|---|
| `web/` | The site. GitHub Pages deploys this directory. No build step, no framework |
| `web/index.html` | The tool: every tab, including Firmware |
| `web/about.html` | The About page |
| `web/js/device/` | Talking to a board: the serial client (`espsdr.js`), the simulator, several boards at once, timed captures |
| `web/js/decode/` | The decoders and dissectors, and the worker they run in |
| `web/js/plot/` | One module per view |
| `web/js/record/` | SigMF writing and reading; the recordings folder |
| `web/js/ui/` | The panels: packets, devices, settings, recordings, the firmware tabs |
| `firmware/` | The firmware images and where each comes from. `sdr-xw/` is ESP-SDR's source with this project's additions; `sigsrc/`, `sniffer/` and `tone/` are this project's own; `test/` runs them on a PC |
| `fixtures/` | Recordings with their expected packets, used by the tests |
| `tools/` | The local server, the signal generators behind the fixtures, the checks on the firmware source, and the two tools that collect from a real board and decode what was collected |
| `tests/` | The tests |
| `docs/manual.md` | The manual. Its pictures are in `media/` |
| `hardware-log/` | What was run on real boards, and the reports |

## Checks

72 tests run on every push ([`.github/workflows/check.yml`](.github/workflows/check.yml)).
To run them yourself, see [Run your own copy](#run-your-own-copy). In groups:

| Group | What is checked |
|---|---|
| The page | Every module parses, every import exists, every control the code names is in the page, no id is used twice |
| The serial protocol | The client sends exactly the commands of the frozen baseline, in order |
| Decoders | Each decodes its fixture (99 % or better for BLE, 802.15.4 and Wi-Fi DSSS), fields match the generator's ground truth, and nothing invalid is shown as valid. The newest four (ANT+, Bluetooth Classic, BLE long range, LTE) are checked against signals made in the test itself |
| Collecting from hardware | `tools/hw_collect.py` runs against a made-up board; its recordings open as the page's own; the summary of what was decoded names no sender |
| Fixtures | Every fixture is regenerated from scratch and decoded, so generator and decoder check each other |
| Recording | 100 captures record and replay bit for bit; the recordings folder never writes over a file |
| Several boards | Clocks, matching the same packet across boards, timed captures |
| The frame and settings | Tabs, the address, saved setups, the nine color palettes' contrast |
| Firmware | The receiver's source differs from ESP-SDR only in the files its change log lists; the images' real source runs on a PC against stand-in headers |

## Run your own copy

The live site at <https://lc-linkous.github.io/yet-another-esp32-sdr/> is the whole
tool and needs nothing below. This is for running the same pages from your
own copy of the repository: to try a change before pushing it, or to work
without the hosted site. It needs git and [Node](https://nodejs.org) 22 or
newer, and nothing else. The commands are the same in PowerShell, bash and
zsh.

```bash
git clone https://github.com/LC-Linkous/yet-another-esp32-sdr
cd yet-another-esp32-sdr
node tools/serve.mjs
```

Other things you may want from the same folder:

```bash
node tools/serve.mjs --browser edge                      # open in Edge, whatever the system browser is
node tools/serve.mjs --page firmware --firmware fetch    # the Firmware tab, with the published builds downloaded
node tools/xw_source.mjs                                 # is firmware/sdr-xw still ESP-SDR plus the listed changes?
python tools/hw_collect.py COM7 --label "XIAO ESP32-C5"   # with a board: check the newest firmware commands and record for the newest decoders
node tools/decode_recording.mjs captures/NAME.sigmf      # the page's decoders over a recording, counts only
```

Every test, as the repository's own check runs them:

```bash
# bash or zsh
for t in tests/*.mjs; do node "$t" || break; done
sh firmware/test/run.sh        # the firmware's source on a PC: needs a C compiler; runs ESP-SDR's own tests too
```

```powershell
# PowerShell
Get-ChildItem tests\*.mjs | ForEach-Object { node $_.FullName; if ($LASTEXITCODE) { throw "$($_.Name) failed" } }
```

### What the server does

It prints an address (`http://localhost:8000/`), opens it in your system's
browser, and serves the files in `web/` until you press Ctrl+C. A board
connects exactly as on the live site, because browsers allow Web Serial on
`localhost`. The foot of each page says `build dev`, so a local copy cannot
be mistaken for the deployed one, and a refresh always shows your files as
they are now. The server only hands out files: it has no other function and
writes nothing.

Connecting a board needs Chrome or Edge. If your system browser is another
one, name the browser to open (below) or paste the address into Chrome or
Edge yourself.

### Settings

Copy `.env.example` to `.env` (which is not committed) and change what you
need, or give the same thing as a flag, which wins over the file.

| In `.env` | Flag | What it does | Default |
|---|---|---|---|
| `YA_ESP32_SDR_PORT` | `--port` | The port. If it is taken, the next free one is used and printed. | `8000` |
| `YA_ESP32_SDR_BROWSER` | `--browser` | `edge`, `chrome` or `firefox`, the full path of a program, or `none` to only print the address. | your system's default browser |
| `YA_ESP32_SDR_PAGE` | `--page` | The page that opens: `tool`, `firmware` or `about`. | `tool` |
| `YA_ESP32_SDR_FIRMWARE` | `--firmware` | What the Firmware tab offers: `fetch` downloads the published builds into `web/firmware/` first; a folder serves your own builds from it. | whatever is in `web/firmware/` |
| `YA_ESP32_SDR_HOST` | `--host` | Who can open the page. See below. | `127.0.0.1` |

```bash
node tools/serve.mjs --browser edge --page firmware --firmware fetch
```

The Firmware tab has nothing to flash until the builds are there: they are
made by this repository's workflow and kept as GitHub releases, not in the
repository. `--firmware fetch` downloads them (that needs GitHub, but not
the hosted site); after that they stay in `web/firmware/`.

### Letting other devices open it

By default the server listens on `127.0.0.1`, which means only the computer
it runs on can open the page. To open it from a phone, a tablet or a second
computer on the same network, ask for that:

```bash
node tools/serve.mjs --host 0.0.0.0
```

It then prints the addresses to use from the other devices. Know what this
does and does not do:

- **A board still connects only from the computer running the server.**
  Browsers allow Web Serial on `localhost` and on https, and an address such
  as `http://192.168.1.20:8000/` is neither. On other devices the simulator
  and recordings work; *Connect board* does not.
- **Everyone on that network can read the files in `web/`** while the
  server runs. They are the same files the public site serves, so that is
  harmless on its own, but do not keep recordings or logs inside `web/`.
- The server still only hands out files; nobody can change anything
  through it.
- Use it on a network you trust, and stop the server when you are done.
  Your computer's firewall may ask whether to allow Node; without that the
  other devices cannot reach it.

Without Node, any static file server does the basic job
(`python3 -m http.server 8000 -d web`); opening `index.html` straight from
the disk does not, because browsers will not load the page's scripts that
way.

## Build the firmware

You do not need to: the Firmware tab flashes builds made by this
repository's workflow. This is for changing the firmware, or for building
exactly what you flash.

**1. ESP-IDF, once.** Each image is built with the ESP-IDF commit named for
its chip in [`firmware/sdr-xw/firmware-targets.json`](firmware/sdr-xw/firmware-targets.json).
For the four chips built here (ESP32-C3, C5, C6, S3) that is one commit.
Espressif's [prerequisites](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/get-started/)
(git, Python, CMake, Ninja) come first.

```bash
# bash or zsh
git clone https://github.com/espressif/esp-idf ~/esp/esp-idf
cd ~/esp/esp-idf
git checkout 25fe69f946311abdaf9ad56591f25fedbc20ac98
git submodule update --init --recursive
./install.sh esp32c3,esp32c5,esp32c6,esp32s3
```

```powershell
# PowerShell
git clone https://github.com/espressif/esp-idf C:\esp\esp-idf
cd C:\esp\esp-idf
git checkout 25fe69f946311abdaf9ad56591f25fedbc20ac98
git submodule update --init --recursive
.\install.ps1 esp32c3,esp32c5,esp32c6,esp32s3
```

**2. In every new terminal**, switch ESP-IDF on:

```bash
. ~/esp/esp-idf/export.sh          # bash or zsh
```

```powershell
C:\esp\esp-idf\export.ps1          # PowerShell
```

**3. The receiver** ([`firmware/sdr-xw/`](firmware/sdr-xw/), ESP-SDR with
this project's additions). From the top of this repository:

```bash
python firmware/fetch_esp_dsp.py      # once: Espressif's esp-dsp, the one library the copy does not store
cd firmware/sdr-xw
idf.py -B build-c5 -DIDF_TARGET=esp32c5 -DSDKCONFIG=build-c5/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.esp32c5 build
idf.py -B build-c5 -p /dev/ttyACM0 flash        # on Windows: -p COM5, or whichever port the board is
```

For another chip, change the three places that say `c5`:

| Chip | `-DIDF_TARGET=` | `-DSDKCONFIG_DEFAULTS=` |
|---|---|---|
| ESP32-C3 | `esp32c3` | `sdkconfig.defaults.esp32c3` |
| ESP32-C5 | `esp32c5` | `sdkconfig.defaults.esp32c5` |
| ESP32-C6 | `esp32c6` | `sdkconfig.defaults.esp32c6` |
| ESP32-S3 | `esp32s3` | `sdkconfig.defaults.esp32s3` |

That is ESP-SDR's own build procedure, unchanged. If the board does not take
the flash, hold its BOOT button while plugging it in. Then open the tool and
connect: the *Board* tab shows the revision, which is the commit of your
copy of this repository (with `-dirty` if you had uncommitted changes).

**4. This project's own images** (signal source, sniffer, test tone) build
the same way, without the defaults file:

```bash
cd firmware/sigsrc        # or firmware/sniffer, firmware/tone
idf.py -B build-c5 -DIDF_TARGET=esp32c5 -DSDKCONFIG=build-c5/sdkconfig build
idf.py -B build-c5 -p /dev/ttyACM0 flash
```

**After changing the receiver's source**, add an entry to
[`firmware/sdr-xw/CHANGES.md`](firmware/sdr-xw/CHANGES.md) and run the
checks; that file's last section has the steps.

```bash
node tools/xw_source.mjs
sh firmware/test/run.sh
```

The Firmware tab offers an image only when it has a build for every chip
the image lists, made from a commit with nothing uncommitted. For one board
and one build, `idf.py flash` is the way.

## Your own fork, with its own site and builds

The workflows use the repository they run in, so a fork can build and host
everything itself. This has not been tried on a fork yet; these are the
steps the workflows expect.

1. Fork the repository on GitHub.
2. *Settings → Pages → Build and deployment → Source*: **GitHub Actions**.
3. *Actions* tab: allow workflows to run.
4. *Actions → Build firmware → Run workflow*. It builds every image,
   publishes each as a release in your fork, and deploys the site with them.

Your site is then at `https://<your-name>.github.io/<repository-name>/`.
The links on its Firmware and About pages to source and documents still
point at this repository. If you publish builds of the receiver, GPL v3
asks you to keep ESP-SDR's license and notices and to say what you changed:
keeping `firmware/sdr-xw/UPSTREAM.md` and `CHANGES.md` up to date does that.

## License

**GPL-3.0-only** — see [`LICENSE`](LICENSE) and [`LICENSES.md`](LICENSES.md).
Copyright © 2026 LC Linkous.

Two parts are **GPL-3.0-or-later** because they are ESPARGOS's work or adapted
from it, and keep the license they arrived with:

- [`firmware/sdr-xw/`](firmware/sdr-xw/) is a copy of ESPARGOS's
  [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) firmware source with this
  project's additions. [`UPSTREAM.md`](firmware/sdr-xw/UPSTREAM.md) says what
  was copied; [`CHANGES.md`](firmware/sdr-xw/CHANGES.md) lists every change.
- The serial client, below.

One core file, [`web/js/device/espsdr.js`](web/js/device/espsdr.js) (the serial
client the whole app talks to the board through), is **GPL-3.0-or-later**: it is
adapted from ESPARGOS/esp-web-sdr and keeps the license it arrived with. Both
are GPL version 3, so the project as a whole is one work under GPLv3 and can be
redistributed under those terms. (`LICENSES.md` has the history.)

## Manual

[docs/manual.md](docs/manual.md): how to use every part of the site and its settings, what the hardware was measured to do, and how this project's firmware additions work. Pictures are in `media/`.
