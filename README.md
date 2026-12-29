# yet-another-esp32-sdr

> Yet another ESP32 SDR platform: an independent project, not affiliated with ESPARGOS, whose firmware it runs on and whose own browser viewer is [ESP-WebSDR](https://espargos.net/espsdr/app/). Until 28 December 2026 this project was called espsdr-web; it was renamed so that it would not be taken for theirs.

A browser SDR for ESP32 boards running [ESP-SDR](https://github.com/ESPARGOS/esp-sdr)
burst firmware: live spectrum, waterfall, time domain and raw I/Q over Web
Serial — no install, no server, nothing leaves the laptop. Plus packet
decoding — BLE advertising, 802.15.4 → Zigbee/Thread, Wi-Fi 802.11b →
ESP-NOW, and Wi-Fi 802.11a/g airtime — SigMF record & replay, and a
diagnostics panel.

**v1.0.0 — receive-only.**
Everything below works in the page and in CI: 
* the spectrum / waterfall / time-domain / I-Q views, 
* bit-exact SigMF record & replay, 
* the diagnostics panel, 
* and all four decoders (BLE, 802.15.4 → Zigbee/Thread, Wi-Fi 802.11b → ESP-NOW, Wi-Fi 802.11a/g airtime). 

Each decoder is validated against an independent synthetic signal generator. 
The next steps for this require hardware testing with the UI and to include
real data in the test set.

See [Scope and limits](#scope-and-limits).

## Use it

1. Flash a board from the [Firmware page](https://lc-linkous.github.io/yet-another-esp32-sdr/firmware.html)
   in Chrome or Edge. It offers two receiver images: ESPARGOS's ESP-SDR
   unchanged, and this project's build of it with a few added commands.
   ESPARGOS's own [browser installer](https://espargos.net/espsdr/app/flash.html)
   works too.
2. Open [the tool](https://lc-linkous.github.io/yet-another-esp32-sdr/),
   click **Connect board**, pick the port named *USB JTAG/serial*.
3. No board? **Try simulator** runs a simulated S3.

To run your own copy, or build the firmware yourself, see
[Run your own copy](#run-your-own-copy) and
[Build the firmware](#build-the-firmware).

## Whose work this is

The receiver firmware, and the discovery that an ESP32's radio can be read
as an SDR at all, is **ESP-SDR by [ESPARGOS](https://espargos.net/espsdr/)**
([source](https://github.com/ESPARGOS/esp-sdr), GPL-3.0-or-later). This
project is independent of them and builds on their work:

- **[`firmware/sdr-xw/`](firmware/sdr-xw/) is a copy of ESP-SDR's source**
  at one commit, with this project's additions.
  [`UPSTREAM.md`](firmware/sdr-xw/UPSTREAM.md) says exactly what was copied
  and how the copy is checked; [`CHANGES.md`](firmware/sdr-xw/CHANGES.md)
  lists every change. 162 of its 172 files are byte for byte theirs.
- **The serial client** the page talks to a board through is adapted from
  their browser viewer.
- **Everything else** (the page, the decoders, the signal source, sniffer
  and test tone firmware, the tests and tools) is this project's own.

The page's own [About page](web/about.html) (linked as *About*)
carries these steps, the limits and the links for people who never open this
repository.

## Boards

Any chip that speaks the ESP-SDR burst protocol connects; these are the
supported, tested ones. Every burst is 16 380 I/Q samples — the sample rate
sets how much time and bandwidth that covers.

| Board | Role | Burst rates (MS/s) | Longest burst |
|---|---|---|---|
| XIAO ESP32-S3 | default | 80, 40, 16 | 1.02 ms at 16 MS/s |
| XIAO ESP32-C5 | supported | 80, 40, 20, 10, 8, 4 | 4.10 ms at 4 MS/s — long 802.15.4 frames; also tunes 5 GHz |
| XIAO ESP32-C3 | supported | 80, 40, 16 | 1.02 ms (the [espsdr-demo](https://github.com/interactive-hardware-interfacing/espsdr-demo) board) |

The page fills its Span and Analog-filter menus from what the connected board
reports (`LIMITS?`), so other ESP-SDR chips mostly work too — they're just not
tested here.

## Recording real packets

To capture live 802.15.4 (Zigbee/Thread) with a known transmitter — an ESP32-C6
running an 802.15.4 TX sketch makes an unencrypted beacon/data source you
control:

1. **Connect** the receive board (for now, this works best with the S3 or C5) and set the decoder to
   **802.15.4 / Zigbee / Thread**. Leave **Optimize rate** on — on a C5 it drops
   to 4 MS/s, the longest window, which matters for full-length frames.
2. **Tune** to the C6's channel (channels 11–26 → 2405–2480 MHz, 5 MHz apart),
   or turn on **Auto** to hop every 3 s across all sixteen until packets land.
   The page tunes +2 MHz off-channel; the channelizer mixes it back, so the
   board's DC spike stays out of the signal.
3. Watch the **Decoder** panel: valid frames appear in the table with channel,
   addresses, SNR/RSSI and — for data frames — the Zigbee or Thread summary.
   The counters show detections vs valid vs CRC-fail, so a weak link is visible.
4. **Record** at the same time (Recording panel). Set it to keep **only bursts
   that decode** for a dense file, or **all bursts** for a faithful one. Stop to
   download the `.sigmf` archive.
5. **Export** the decoded packets as JSON, or as **pcap** to open in Wireshark
   (link type `IEEE802_15_4_WITHFCS`, so Wireshark dissects Zigbee/Thread too).

A recorded `.sigmf` reloads via **Replay a recording…**, which re-runs the
views and decoder offline — the way a captured fixture becomes a CI test once
its expected packets are known. (BLE works the same way; its transmitter is any
phone or beacon advertising on 37/38/39.)

**Wi-Fi / ESP-NOW** follow the same steps with the **Wi‑Fi 802.11b / ESP‑NOW**
decoder. Transmitters are everywhere: any 2.4 GHz access point beacons on its
channel (1/6/11 are the non-overlapping ones), and an ESP32 running an ESP-NOW
sketch is a payload source you control. Two caveats specific to Wi-Fi: it is
wide, so **Optimize rate** drops to the lowest rate that still spans the
channel (16 MS/s on the S3, 20 MS/s on the C5) and tunes the channel near
centre rather than well off it; and 1 Mbps frames are long, so a full beacon
only fits the burst window at those low rates — faster rates capture the start
of the frame (preamble, PLCP, MAC header, often the SSID) and mark it
truncated. Only legacy 1 Mbps DSSS is decoded here.

**Wi-Fi 802.11a/g (airtime)** is the OFDM counterpart: select it and point the
board at a busy 2.4 GHz channel (most modern traffic is OFDM — 6–54 Mbit/s).
It decodes each frame's L-SIG header and reports the airtime used per rate in
the counter line. It tunes the channel dead-centre (the OFDM DC subcarrier is
null) and prefers a 20/40 MS/s capture; the L-SIG is only ~20 µs in, so unlike
the DSSS frames the window never truncates it. It reads the header, not the
payload, so there is nothing to export as pcap — use JSON.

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

## On the page

- **Spectrum + waterfall** with click-to-tune, a band overlay (Wi-Fi channels,
  BLE, 802.15.4), trace averaging, peak/max hold and a persistence display.
- **Markers**: shift-click up to two; with two you get Δf, ΔdB, the power
  between them and the SNR over that band.
- **Time domain**: one capture sample by sample — envelope or I and Q — with an
  on-air share and a clipping warning.
- **Channel occupancy**: how often each channel of the chosen band was busy
  over recent captures.
- **Console**: every command and reply, plus a send box for typing firmware
  commands (`INFO`, `LIMITS?`, …) that prints their replies.
- **Recording**: bit-exact SigMF archives (`.sigmf`), one capture entry per
  burst, replayable in the page and readable by GNU Radio, inspectrum and
  friends. **Replay a recording…** runs the views and the decoder on a file —
  try it with `fixtures/ble_adv_15db.sigmf`.
- **Decoder**, running in a Web Worker as a composable engine (one shared
  channelizer, one decoder per PHY):
  - **BLE advertising** (LE 1M, channels 37/38/39) — all three advertising
    channels inside the span are checked per burst.
  - **802.15.4 / Zigbee / Thread** (O-QPSK/DSSS, 2.4 GHz channels 11–26) —
    every 802.15.4 channel inside the span is checked per burst; good-FCS data
    frames are then run through **Zigbee NWK** and **Thread 6LoWPAN**
    dissectors, which surface the protocol, addresses and header in the
    *info* column (encrypted payloads decode to headers only).
  - **Wi‑Fi 802.11b / ESP‑NOW** (1 Mbps DBPSK/Barker-11 DSSS, channels 1/6/11)
    — Barker despread → differential demod → descramble → PLCP CRC-16 → 802.11
    FCS → MAC. Beacons/probe-responses show their **SSID**; Espressif vendor
    action frames are dissected as **ESP‑NOW** with the payload pulled out.
    Wi-Fi is wide and 1 Mbps frames are long, so a whole frame only fits the
    burst window at a low capture rate; longer frames are marked truncated
    (header and addresses kept). Receive-only — this never transmits.
  - **Wi‑Fi 802.11a/g (airtime)** — decodes the OFDM **L-SIG** header (the one
    thing every OFDM frame sends in the clear: a BPSK, rate-1/2 coded SIGNAL
    symbol) to recover the **PHY rate** (6–54 Mbit/s) and frame length, and
    from those the **airtime** the frame occupies. STF/LTF sync → 64-FFT →
    equalize → deinterleave → Viterbi → parse + parity. The counter line shows
    **airtime by rate** (who is using the air, at what speed). It reads the
    header only, not the OFDM payload, so there are no MAC bytes to export and
    no pcap — JSON only.

  Each packet carries **SNR and RSSI** (RSSI reads dBm once calibrated).
  **Auto tune + hop** steps a live board across the active decoder's channels
  every 3 s (offset +2 MHz, clear of the DC spike). **Optimize rate** (on by
  default) drops a live board to the lowest sample rate the decoder can use — a
  longer listen window per burst (16 MS/s on the S3, 4 MS/s on the C5); with it
  off and a high rate, the counters say so and name the gain. The table shows
  only CRC-valid packets (truncated marked); counters keep the honest totals.
  Export is JSON (default) or pcap (`LINKTYPE_BLUETOOTH_LE_LL` for BLE,
  `LINKTYPE_IEEE802_15_4_WITHFCS` for 802.15.4, `LINKTYPE_IEEE802_11` for
  Wi-Fi — Wireshark's own dissectors then take over).
- **Spectrum tuning**: selectable FFT **window** (Hann / Blackman-Harris /
  flat-top / rectangular), optional **I/Q image rejection** (spectrum only —
  the raw scatter keeps the imbalance visible), **min-hold** alongside
  peak/max, and **dBm calibration** (one-point reference; only absolute
  readouts shift, never SNR/Δ). Export the trace as **CSV** or the plot as
  **PNG**.
- **Recording** can keep **all bursts** (faithful, default) or **only bursts
  that decode** — dense fixtures that still include failed-CRC hard cases.
- **Diagnostics** (bottom of the page): *Collect sample* records the board's
  raw replies to a fixed set of queries (with timing) plus three timed test
  captures, alongside browser and session details; *Download JSON* saves it to
  attach to a bug report. Changes nothing on the board.
- **Data-rate readouts**: `bursts / s` is the real capture cadence (link-bound
  — 15 to 19/s measured on an ESP32-C5 at 8-bit), and `% duty` is the share of wall-clock time
  spent listening (a fraction of a percent: one short window per burst, the
  link busy shipping it the rest of the time). The simulator paces itself to
  the same serial-transfer time, so these read like hardware rather than
  flattering it. Lower sample rate = longer window = higher duty — hence
  **Optimize rate**.
- Levels are uncalibrated dBFS, not dBm.

## Scope and limits

Decoders work on **burst captures** — ~1 ms windows with long gaps between
them — so they sample the air rather than hearing everything. The UI reports
that honestly: it marks frames the window truncated, never shows a failed CRC
as a valid packet, and counts detections vs valid vs CRC-fail so a weak link is
visible. Encrypted payloads (most Zigbee / Thread traffic) decode to headers
and addresses only, and OFDM Wi-Fi is read at the **header** (rate / length /
airtime), not demodulated.

Every decoder is validated in CI against an **independent synthetic signal
generator** — a separate numpy implementation of each PHY, so the generator and
the decoder cross-check each other — at the SNRs listed under [Checks](#checks).
The one piece still open is the **over-the-air hardware pass**: real recordings
to stand in for those synthetic fixtures. [Recording real packets](#recording-real-packets)
is the guide for making them.

**What this tool is not** — fundamental to the burst hardware, not a to-do
list. It is **receive-only**; a transmit tool would be a different project.
Because captures are short windows with long gaps, there is **no continuous
audio demod** (AM/FM/SSB) and **no real-time wideband monitoring** — the
*% duty* readout shows how little of the air any one burst sees.

## Repository layout

| Where | What |
|---|---|
| `web/` | The page; GitHub Pages deploys this directory as the site root. No build step, no framework. |
| `web/js/device/` | `ya-esp32-sdr.js` (Web Serial client for ESP-SDR), `sim.js` (simulated S3). |
| `web/js/plot/` | One module per view: `spectrum`, `waterfall`, `iq`, `timeview`, `occupancy`, `stats`, plus `bands.js` (channel tables) and `dom.js` (helpers). |
| `web/js/record/` | `sigmf.js`: the SigMF writer/parser (plus the tiny tar). |
| `web/js/decode/` | `worker.js` (the Web Worker), `pipeline.js` (registry, imported directly by tests), `dsp.js` (channelizer, FM discriminator), `ble.js`, `ieee802154.js` (O-QPSK/DSSS) with `zigbee.js` + `thread.js`, `ieee80211.js` (Wi-Fi DSSS) with `espnow.js`, `ieee80211g.js` (Wi-Fi OFDM L-SIG), `export.js` (JSON/pcap). |
| `web/js/ui/` | `recorder.js`, `packets.js` — the Recording and Decoder panels. |
| `fixtures/` | SigMF captures with expected-packets JSON, run by CI. `ble_adv_15db`, `ieee802154_15db`, `wifi_15db` and `wifiofdm_12db` are synthetic (`tools/synth_*.py`); real recordings join as the hardware pass makes them. |
| `firmware/` | The firmware images the project builds and where each comes from (`PROVENANCE.md`). `sdr-xw/` is a copy of ESPARGOS's ESP-SDR source with this project's additions (`UPSTREAM.md`, `CHANGES.md` inside it); `sigsrc/`, `sniffer/` and `tone/` are this project's own; `test/` runs them on a PC. |
| `tools/` | `synth_ble.py`, `synth_802154.py`, `synth_80211b.py`, `synth_80211g.py` — independent numpy generators of the synthetic fixtures (own modulators, so they cross-check the JS decoders). `hw_baseline.py <port>` replays the frozen protocol baseline against a real board; `upstream_watch.mjs` reports when upstream ESP-SDR changes the files that baseline came from (`PROTOCOL.md`). |
| `tests/` | Node tests run by `.github/workflows/check.yml` on every push. |

## Checks

| check | runs |
|---|---|
| page | `node tests/check_imports.mjs` — every module parses, every relative import exists, every `$('#id')` is in `index.html` |
| protocol baseline | `node tests/protocol_baseline_test.mjs` — the serial client sends exactly the frozen baseline's commands, in order, and reads the protocol version and firmware build |
| simulator | `node tests/sim_test.mjs` — S3 identity, rates, burst size, filter, clipping vs AGC |
| radio | `node tests/radio_send_test.mjs` — console send box, the board-I/O lock, cache invalidation |
| diag | `node tests/diag_test.mjs` — the diagnostics collector against a fake board: all queries asked, ERR replies kept as data, simulator path skips commands |
| sigmf | `node tests/sigmf_test.mjs` — 100 bursts record and replay bit-identically, via archive and player |
| rate-opt | `node tests/rate_opt_test.mjs` — the decoder picks the lowest usable sample rate (longest window), and only one the board offers |
| engine | `node tests/pipeline_test.mjs` — channelizer cache, decoder merge, the `interesting` flag record-on-decode uses |
| spectrum | `node tests/spectrum_test.mjs` — FFT windows place a tone correctly; I/Q correction suppresses an injected image |
| cal | `node tests/cal_test.mjs` — dBm offset on absolute levels; relative metrics invariant |
| ble | `node tests/ble_test.mjs` — ≥99 % of the committed 15 dB fixture decodes, fields match ground truth exactly, nothing invalid shown as valid; JSON and pcap exports checked |
| 802.15.4 | `node tests/ieee802154_test.mjs` — PN near-orthogonality, ≥99 % of the committed 15 dB fixture decodes, all MAC fields match, nothing invalid shown as valid |
| dissectors | `node tests/dissector_test.mjs` — Zigbee NWK and Thread 6LoWPAN parse crafted payloads and do not cross-match |
| wifi | `node tests/wifi_test.mjs` — ≥99 % of the committed 15 dB fixture decodes, a known SSID and a known ESP-NOW payload come back byte-for-byte, nothing invalid shown as valid |
| wifi-ofdm | `node tests/wifiofdm_test.mjs` — L-SIG parity on ≥90 % of detected OFDM packets, decoded rate + length + airtime match ground truth, a silent burst yields nothing |
| export | `node tests/export_test.mjs` — pcap link types and on-air byte order (BLE AA+CRC, 802.15.4 PSDU+FCS, Wi-Fi MAC+FCS), JSON stays free of raw byte arrays |
| synth | regenerates every fixture from scratch (BLE two seeds, 802.15.4 one, Wi-Fi DSSS two seeds, OFDM one) and decodes them — each Python generator and its JS decoder are independent implementations of the same spec, so this guards both |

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
node tools/serve.mjs --page firmware --firmware fetch    # the Firmware page, with the published builds downloaded
node tools/xw_source.mjs                                 # is firmware/sdr-xw still ESP-SDR plus the listed changes?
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
| `YA_ESP32_SDR_FIRMWARE` | `--firmware` | What the Firmware page offers: `fetch` downloads the published builds into `web/firmware/` first; a folder serves your own builds from it. | whatever is in `web/firmware/` |
| `YA_ESP32_SDR_HOST` | `--host` | Who can open the page. See below. | `127.0.0.1` |

```bash
node tools/serve.mjs --browser edge --page firmware --firmware fetch
```

The Firmware page has nothing to flash until the builds are there: they are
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

You do not need to: the Firmware page flashes builds made by this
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

The Firmware page offers an image only when it has a build for every chip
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
asks you to keep ESP-SDR's licence and notices and to say what you changed:
keeping `firmware/sdr-xw/UPSTREAM.md` and `CHANGES.md` up to date does that.

## License

**GPL-3.0-only** — see [`LICENSE`](LICENSE) and [`LICENSES.md`](LICENSES.md).
Copyright © 2026 LC Linkous.

Two parts are **GPL-3.0-or-later** because they are ESPARGOS's work or adapted
from it, and keep the licence they arrived with:

- [`firmware/sdr-xw/`](firmware/sdr-xw/) is a copy of ESPARGOS's
  [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) firmware source with this
  project's additions. [`UPSTREAM.md`](firmware/sdr-xw/UPSTREAM.md) says what
  was copied; [`CHANGES.md`](firmware/sdr-xw/CHANGES.md) lists every change.
- The serial client, below.

One core file, [`web/js/device/espsdr.js`](web/js/device/espsdr.js) (the serial
client the whole app talks to the board through), is **GPL-3.0-or-later**: it is
adapted from ESPARGOS/esp-web-sdr and keeps the licence it arrived with. Both
are GPL version 3, so the project as a whole is one work under GPLv3 and can be
redistributed under those terms. (Through v1.0.0 the author's files were
GPL-2.0-only; `LICENSES.md` has the history.)

## Manual

[docs/manual.md](docs/manual.md): how to use every part of the site and its settings, what the hardware was measured to do, and how this project's firmware additions work. Pictures are in `media/`.
