# Test tone (`tone`)

Firmware that makes an ESP32-C3, ESP32-C5 or ESP32-S3 send a steady,
unmodulated carrier at a chosen frequency and attenuation, so a receiver
can be measured against something simple and known. Written from scratch
for this project; licence GPL-3.0-only. Nothing from ESP-SDR.

Everything it does to the radio goes through Espressif's published RF test
functions (`esp_phy_cert_test.h`, used the way ESP-IDF's
`examples/phy/cert_test` uses them). Those take over the radio, so this
image runs no Wi-Fi or Bluetooth stack, and it is a separate image from the
signal source for that reason.

**A carrier occupies its frequency completely.** Out of the box it never
starts by itself, every output stops after the hold time (60 s unless
changed, 600 s at most), and any reset stops it. Use high attenuation at
short range, and stay within your local rules.

## Running it from a power supply alone

A measurement often needs the computer's attention on the receiver. The
board can be told to transmit whenever it has power:

- when flashing: tick *start by itself at power-up* on the Test tone image's tab and
  choose what it sends; or
- later, from the Test tone panel: start the output you want, tick the box,
  *Save to the board*; or by hand: `TONE MHZ 2440 80`, `HOLD 60`, `REPEAT 5`,
  `AUTOSTART ON`, `SAVE`.

It is then on for the hold time, off for the repeat time, and on again, for
as long as it has power (with repeat 0: one run after power-up). `AUTOSTART
OFF` and `SAVE`, or `DEFAULTS`, or flashing with the box unticked, makes it
silent again. The settings are 24 bytes in the `xwcfg` flash partition.

## Serial commands

USB Serial/JTAG, one command per line, one reply line each.

| Command | Does |
|---|---|
| `INFO` | `XWTONE <protocol> <chip>` (protocol 2 from 27 December 2026) |
| `CAPS`, `VERSION?` | what it can do; the build |
| `STATUS?` | JSON: `rf` (`starting` until the RF test library is set up, then `ready`, with `rf_ms`), what is on the air and for how much longer, repeat, and what power-up will start |
| `TONE MHZ <even MHz 2402..2480> [atten]` | a carrier at that frequency |
| `TONE BLE <channel 0..39> [atten]` | the same, by BLE RF channel: 2402 + 2 x channel MHz |
| `TONE WIFI <channel 1..14> [atten]` | a carrier at the Wi-Fi channel's centre |
| `PKT WIFI <channel> <rate> [atten] [bytes] [gap us]` | Wi-Fi test packets without pause. Rate: `1 2 5.5 11 6 9 12 18 24 36 48 54 MCS0`..`MCS7`. Defaults 100 bytes, 1000 us |
| `PKT BLE <channel 0..39>` | BLE test packets (PRBS9, 37 bytes, 1 Mbit/s) at about 0 dBm |
| `OFF` | stop the output, and cancel a repeat that was waiting |
| `HOLD <1..600>` | seconds before an output stops by itself; restarts the count if one is on |
| `REPEAT <0..3600>` | seconds after a stop before the same output starts again; 0: it stays off |
| `AUTOSTART ON\|OFF` | at power-up, start the saved output, or stay silent |
| `SAVE` | keep for power-up: the output on now (or the last one), hold, repeat and autostart |
| `DEFAULTS` | silent at power-up, hold 60, no repeat; stored at once |
| `RESET` | stop the output and restart |
| `SYNC <text>` | echoed, as the other images do |

`atten` is in quarter dB below the chip's full power, 0 to 160 (0 to 40 dB).

## What is known and not known about the output

- Espressif's example prints the Wi-Fi carrier's power as "20 - attenuation",
  so full power is nominally about 20 dBm. This project has not measured it,
  and it will differ by chip and board. What a calibration can rely on is
  the *steps*: 4 units are 1 dB.
- The two `TONE` forms use different functions (`esp_phy_wifi_tx_tone`,
  `esp_phy_bt_tx_tone`); `TONE MHZ` uses the BLE one. Whether both give the
  same power at the same attenuation is something to measure.
- The test packets' contents are Espressif's, not ours: use them to look at
  a modulation, not to check a decoder's bytes.
- 5 GHz: the published functions document Wi-Fi channels 1 to 14 only, so
  this version is 2.4 GHz only, on the ESP32-C5 too.

## How it starts

The console comes up first and prints `XWTONE 2 <chip> settings=…`; the RF
test library is set up by a separate task, and commands that transmit answer
`ERR … the radio is still starting` until it is done. The first build did it
the other way round: on 27 December 2026 a freshly flashed board answered
nothing at all, not even `SYNC`, and there was no way to tell a slow set-up
from a hang or a crash. For the same reason ESP-IDF's console is now pointed
at the USB port with logging off: if the firmware crashes, the panic text
appears there and Firmware diagnostics shows it.

## Known limits

- **No transmission has been confirmed on hardware.** The one board it was
  flashed to (first build) stayed silent on its serial port; why is not
  known. Its source is run on a PC against a stand-in
  (`firmware/test/tone_host.c`), which checks the commands, the settings
  and the timing, not the radio.
- ESP-IDF's example also sets `CONFIG_ESP_PHY_INIT_DATA_IN_PARTITION`; this
  image does not, because it flashes no PHY data partition. If the first
  build or run complains about PHY init data, that is the setting to add.
- The RF test library is a binary from Espressif linked only into this
  image (`CONFIG_ESP_PHY_ENABLE_CERT_TEST`).
