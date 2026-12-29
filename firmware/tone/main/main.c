// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 LC Linkous
//
// yet-another-esp32-sdr test tone: a steady, unmodulated carrier at a known frequency and
// a known step of attenuation, for measuring a receiver (its gain table, its
// frequency error, its filters). It can also send a continuous run of Wi-Fi or
// BLE test packets at a chosen rate.
//
// Written from scratch for this project. Everything it does to the radio goes
// through Espressif's published RF test functions (esp_phy_cert_test.h, the
// ones ESP-IDF's examples/phy/cert_test uses). Those take over the radio, so
// this image runs no Wi-Fi or Bluetooth stack and is separate from the signal
// source. Nothing here comes from ESP-SDR; see firmware/PROVENANCE.md.
//
// A carrier is a rude thing to leave on. Out of the box it never starts by
// itself and every output stops after HOLD seconds (60 unless changed, 600 at
// most). It can be told to run from a power supply alone: AUTOSTART ON with a
// saved output starts it at power-up, and REPEAT brings it back after each
// stop, so it is on for HOLD seconds, off for REPEAT seconds, and so on. That
// is a deliberate setting, stored with SAVE or written by the Firmware page.
//
// The console answers before the radio is ready: the RF test library is set
// up by its own task, and STATUS? says how far it got. Serial protocol:
// handle_line() and firmware/tone/README.md.
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/usb_serial_jtag.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "esp_partition.h"
#include "esp_phy_cert_test.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "sdkconfig.h"
#include "soc/soc_caps.h"

#ifndef XW_BUILD_REV
#define XW_BUILD_REV "unknown"
#endif
#define XW_TONE_VERSION 2
#define HOLD_MAX_S 600
#define REPEAT_MAX_S 3600

typedef enum { OUT_OFF, OUT_TONE_WIFI, OUT_TONE_BLE, OUT_PKT_WIFI, OUT_PKT_BLE } output_t;
static const char *const OUT_NAMES[] = { "off", "tone-wifi", "tone-ble", "pkt-wifi", "pkt-ble" };
// Everything that describes one output: what a command starts, what SAVE stores, what power-up brings back.
typedef struct { uint8_t kind, channel, atten_qdb, rate; uint16_t len, gap_us; } what_t;

typedef enum { RF_STARTING, RF_READY } rf_t;
static volatile rf_t rf = RF_STARTING;
static int64_t rf_ready_us;                // when the RF test library finished setting up
static output_t output = OUT_OFF;
static what_t now;                         // what is on the air, or was last
static what_t saved;                       // what power-up starts (kind OUT_OFF: nothing)
static bool autostart;                     // start `saved` at power-up
static unsigned hold_s = 60;               // an output stops by itself after this long
static unsigned repeat_s;                  // and comes back this long after stopping (0: stays off)
static int64_t stop_at_us, again_at_us;    // when the output stops; when it comes back (0: it does not)
static uint32_t starts, auto_stops;
static const char *settings_from = "defaults";

// The driver queues each write as one item in a ring buffer and refuses, whole, an item larger than the buffer
// (ESP-IDF's default buffer is 256 bytes). So: a buffer big enough for any line here, and lines written in pieces.
#define SERIAL_TX_BUFFER 4096
#define SERIAL_PIECE 256
static void serial_write(const char *data, int n)
{
    while (n > 0) {
        const int piece = n > SERIAL_PIECE ? SERIAL_PIECE : n;
        if (usb_serial_jtag_write_bytes(data, piece, pdMS_TO_TICKS(200)) != piece) return;   // nobody is reading: drop the rest of the line
        data += piece; n -= piece;
    }
}
static void say(const char *fmt, ...)
{
    char line[500];
    va_list ap; va_start(ap, fmt);
    int n = vsnprintf(line, sizeof line - 1, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n > (int)sizeof line - 2) n = sizeof line - 2;
    line[n++] = '\n';
    serial_write(line, n);
}

// Wi-Fi rates by the name a person would type. The index is what the settings store: add at the end only.
static const struct { const char *name; esp_phy_wifi_rate_t rate; } RATES[] = {
    { "1", PHY_RATE_1M }, { "2", PHY_RATE_2M }, { "5.5", PHY_RATE_5M5 }, { "11", PHY_RATE_11M },
    { "6", PHY_RATE_6M }, { "9", PHY_RATE_9M }, { "12", PHY_RATE_12M }, { "18", PHY_RATE_18M },
    { "24", PHY_RATE_24M }, { "36", PHY_RATE_36M }, { "48", PHY_RATE_48M }, { "54", PHY_RATE_54M },
    { "MCS0", PHY_RATE_MCS0 }, { "MCS1", PHY_RATE_MCS1 }, { "MCS2", PHY_RATE_MCS2 }, { "MCS3", PHY_RATE_MCS3 },
    { "MCS4", PHY_RATE_MCS4 }, { "MCS5", PHY_RATE_MCS5 }, { "MCS6", PHY_RATE_MCS6 }, { "MCS7", PHY_RATE_MCS7 },
};
#define N_RATES ((unsigned)(sizeof RATES / sizeof RATES[0]))

static unsigned mhz_of(const what_t *w)
{
    if (w->kind == OUT_TONE_BLE || w->kind == OUT_PKT_BLE) return 2402 + 2 * w->channel;
    return w->channel == 14 ? 2484 : 2407 + 5 * w->channel;
}
// Is this something the radio can be asked for? The same rule for commands, saved settings and settings from flash.
static bool what_ok(const what_t *w)
{
    const bool wifi = w->kind == OUT_TONE_WIFI || w->kind == OUT_PKT_WIFI, ble = w->kind == OUT_TONE_BLE || w->kind == OUT_PKT_BLE;
    if (!wifi && !ble) return false;
    if (wifi ? (w->channel < 1 || w->channel > 14) : w->channel > 39) return false;
    if (w->atten_qdb > 160) return false;
    if (w->kind == OUT_PKT_WIFI && (w->rate >= N_RATES || w->len < 24 || w->len > 1500)) return false;
    return true;
}

// ---- settings: 24 bytes in the xwcfg partition. The Firmware page writes the same bytes (web/js/ui/tonepanel.js). ----
//   0..3 "XWT1" | 4 flags (bit 0: start at power-up) | 5 kind | 6 channel | 7 attenuation, quarter dB | 8 rate index
//   9 zero | 10..11 hold s | 12..13 repeat s | 14..15 packet bytes | 16..17 packet gap us | 18..19 zero | 20..23 CRC-32 of 0..19
#define CFG_LEN 24
static uint32_t crc32_of(const uint8_t *p, size_t n)
{
    uint32_t c = 0xffffffffu;
    while (n--) { c ^= *p++; for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1u))); }
    return ~c;
}
static void cfg_encode(uint8_t b[CFG_LEN])
{
    memset(b, 0, CFG_LEN);
    memcpy(b, "XWT1", 4);
    b[4] = autostart ? 1 : 0; b[5] = saved.kind; b[6] = saved.channel; b[7] = saved.atten_qdb; b[8] = saved.rate;
    b[10] = (uint8_t)hold_s; b[11] = (uint8_t)(hold_s >> 8); b[12] = (uint8_t)repeat_s; b[13] = (uint8_t)(repeat_s >> 8);
    b[14] = (uint8_t)saved.len; b[15] = (uint8_t)(saved.len >> 8); b[16] = (uint8_t)saved.gap_us; b[17] = (uint8_t)(saved.gap_us >> 8);
    const uint32_t c = crc32_of(b, 20);
    b[20] = (uint8_t)c; b[21] = (uint8_t)(c >> 8); b[22] = (uint8_t)(c >> 16); b[23] = (uint8_t)(c >> 24);
}
// Returns false, changing nothing, for bytes that are not a valid block (blank flash, damage, nonsense values).
static bool cfg_decode(const uint8_t b[CFG_LEN])
{
    if (memcmp(b, "XWT1", 4)) return false;
    const uint32_t c = crc32_of(b, 20);
    if (b[20] != (uint8_t)c || b[21] != (uint8_t)(c >> 8) || b[22] != (uint8_t)(c >> 16) || b[23] != (uint8_t)(c >> 24)) return false;
    const what_t w = { .kind = b[5], .channel = b[6], .atten_qdb = b[7], .rate = b[8], .len = (uint16_t)(b[14] | (b[15] << 8)), .gap_us = (uint16_t)(b[16] | (b[17] << 8)) };
    const unsigned hold = b[10] | (b[11] << 8), repeat = b[12] | (b[13] << 8);
    if (hold < 1 || hold > HOLD_MAX_S || repeat > REPEAT_MAX_S) return false;
    if (w.kind != OUT_OFF && !what_ok(&w)) return false;
    saved = w; hold_s = hold; repeat_s = repeat;
    autostart = (b[4] & 1) && w.kind != OUT_OFF;
    return true;
}
static const esp_partition_t *cfg_part(void) { return esp_partition_find_first((esp_partition_type_t)0x40, ESP_PARTITION_SUBTYPE_ANY, "xwcfg"); }
static void cfg_load(void)
{
    uint8_t b[CFG_LEN];
    const esp_partition_t *p = cfg_part();
    if (p && esp_partition_read(p, 0, b, CFG_LEN) == ESP_OK && cfg_decode(b)) settings_from = "stored";
}
static bool cfg_save(void)
{
    uint8_t b[CFG_LEN];
    const esp_partition_t *p = cfg_part();
    cfg_encode(b);
    return p && esp_partition_erase_range(p, 0, p->size) == ESP_OK && esp_partition_write(p, 0, b, CFG_LEN) == ESP_OK;
}

// ---- the radio ----
static void output_stop(void)
{
    if (output == OUT_TONE_WIFI) esp_phy_wifi_tx_tone(0, now.channel, now.atten_qdb);
    else if (output == OUT_TONE_BLE) esp_phy_bt_tx_tone(0, now.channel, now.atten_qdb);
    else if (output == OUT_PKT_WIFI || output == OUT_PKT_BLE) esp_phy_test_start_stop(0);
    output = OUT_OFF;
}
// The packet functions do not return while they send, so each run gets its own task (as in ESP-IDF's example).
static what_t pkt;
static void wifi_pkt_task(void *arg)
{
    (void)arg;
    esp_phy_test_start_stop(3);
    esp_phy_wifi_tx(pkt.channel, RATES[pkt.rate].rate, (int8_t)pkt.atten_qdb, pkt.len, pkt.gap_us, 0);
    vTaskDelete(NULL);
}
static void ble_pkt_task(void *arg)
{
    (void)arg;
    esp_phy_test_start_stop(3);
    // power level 8 is about 0 dBm; 37 bytes of PRBS9, the usual test sync word, 1 Mbit/s, until stopped
    esp_phy_ble_tx(8, pkt.channel, 37, PHY_BLE_TYPE_prbs9, 0x71764129, PHY_BLE_RATE_1M, 0);
    vTaskDelete(NULL);
}
// Start an output that what_ok() accepted. One output at a time: whatever was on stops first.
static void output_start(const what_t *w)
{
    output_stop();
    now = *w;
    if (w->kind == OUT_TONE_WIFI) esp_phy_wifi_tx_tone(1, w->channel, w->atten_qdb);
    else if (w->kind == OUT_TONE_BLE) esp_phy_bt_tx_tone(1, w->channel, w->atten_qdb);
    else { pkt = *w; xTaskCreate(w->kind == OUT_PKT_WIFI ? wifi_pkt_task : ble_pkt_task, "xw_pkt", 10240, NULL, 4, NULL); }
    output = (output_t)w->kind; starts++;
    stop_at_us = esp_timer_get_time() + (int64_t)hold_s * 1000000;
    again_at_us = 0;
}

// Up to four unsigned numbers after the words of a command; returns how many were read, -1 for a bad one.
static int numbers(char *s, unsigned *out, int max)
{
    int n = 0;
    for (char *tok = strtok(s, " "); tok; tok = strtok(NULL, " ")) {
        char *end; unsigned long v = strtoul(tok, &end, 10);
        if (*end || end == tok || n == max || tok[0] == '-') return -1;
        out[n++] = (unsigned)v;
    }
    return n;
}

static void handle_line(char *line)
{
    char *arg = strchr(line, ' ');
    if (arg) *arg++ = 0; else arg = line + strlen(line);
    if (!strcmp(line, "SYNC")) { say("SYNC %s", arg); return; }             // the resync ESP-SDR clients send on connecting: echo it
    if (!strcmp(line, "INFO")) { say("XWTONE %d %s", XW_TONE_VERSION, CONFIG_IDF_TARGET); return; }
    if (!strcmp(line, "CAPS")) { say("CAPS TONE_WIFI TONE_BLE PKT_WIFI PKT_BLE HOLD REPEAT AUTOSTART SAVE"); return; }
    if (!strcmp(line, "VERSION?")) { say("VERSION {\"image\":\"tone\",\"proto\":%d,\"target\":\"%s\",\"revision\":\"%s\",\"idf\":\"%s\"}", XW_TONE_VERSION, CONFIG_IDF_TARGET, XW_BUILD_REV, esp_get_idf_version()); return; }
    if (!strcmp(line, "STATUS?")) {
        const int64_t t = esp_timer_get_time();
        const int64_t left = output == OUT_OFF ? 0 : (stop_at_us - t) / 1000000, back = output == OUT_OFF && again_at_us ? (again_at_us - t) / 1000000 + 1 : 0;
        say("STATUS {\"rf\":\"%s\",\"rf_ms\":%d,\"output\":\"%s\",\"channel\":%u,\"mhz\":%u,\"atten_qdb\":%u,\"rate\":\"%s\",\"hold_s\":%u,\"left_s\":%d,\"repeat_s\":%u,\"back_in_s\":%d,"
            "\"autostart\":%s,\"saved\":{\"output\":\"%s\",\"mhz\":%u,\"atten_qdb\":%u,\"rate\":\"%s\"},\"settings\":\"%s\",\"uptime_ms\":%" PRId64 ",\"starts\":%" PRIu32 ",\"auto_stops\":%" PRIu32 "}",
            rf == RF_READY ? "ready" : "starting", rf == RF_READY ? (int)(rf_ready_us / 1000) : -1,
            OUT_NAMES[output], now.channel, output == OUT_OFF ? 0 : mhz_of(&now), now.atten_qdb, output == OUT_PKT_WIFI ? RATES[now.rate].name : "", hold_s, (int)(left < 0 ? 0 : left), repeat_s, (int)(back < 0 ? 0 : back),
            autostart ? "true" : "false", OUT_NAMES[saved.kind], saved.kind == OUT_OFF ? 0 : mhz_of(&saved), saved.atten_qdb, saved.kind == OUT_PKT_WIFI ? RATES[saved.rate].name : "", settings_from, t / 1000, starts, auto_stops);
        return;
    }
    if (!strcmp(line, "OFF")) { output_stop(); again_at_us = 0; say("OK OFF"); return; }      // also cancels a repeat that was waiting
    if (!strcmp(line, "HOLD")) {
        unsigned v[1];
        if (numbers(arg, v, 1) != 1 || v[0] < 1 || v[0] > HOLD_MAX_S) { say("ERR HOLD 1..%d", HOLD_MAX_S); return; }
        hold_s = v[0];
        if (output != OUT_OFF) stop_at_us = esp_timer_get_time() + (int64_t)hold_s * 1000000;
        say("OK HOLD %u", hold_s); return;
    }
    if (!strcmp(line, "REPEAT")) {
        unsigned v[1];
        if (numbers(arg, v, 1) != 1 || v[0] > REPEAT_MAX_S) { say("ERR REPEAT 0..%d", REPEAT_MAX_S); return; }
        repeat_s = v[0]; if (!repeat_s) again_at_us = 0;
        say("OK REPEAT %u", repeat_s); return;
    }
    if (!strcmp(line, "AUTOSTART")) {
        if (strcmp(arg, "ON") && strcmp(arg, "OFF")) { say("ERR AUTOSTART ON|OFF"); return; }
        if (arg[1] == 'N' && now.kind == OUT_OFF && saved.kind == OUT_OFF) { say("ERR AUTOSTART start an output first: that is what power-up will repeat"); return; }
        autostart = arg[1] == 'N';
        say("OK AUTOSTART %s", arg); return;
    }
    if (!strcmp(line, "SAVE")) {
        // what power-up will do: the output now on the air (or the last one), with the hold and repeat times
        if (now.kind != OUT_OFF) saved = now;
        if (saved.kind == OUT_OFF) autostart = false;
        if (!cfg_save()) { say("ERR SAVE flash"); return; }
        settings_from = "stored";
        say("OK SAVE %s", autostart ? "starts at power-up" : "stays off at power-up"); return;
    }
    if (!strcmp(line, "DEFAULTS")) {
        output_stop(); again_at_us = 0; autostart = false; saved = (what_t){ 0 }; now = (what_t){ 0 }; hold_s = 60; repeat_s = 0;
        say(cfg_save() ? "OK DEFAULTS" : "ERR DEFAULTS flash"); settings_from = "defaults"; return;
    }
    if (!strcmp(line, "RESET")) { output_stop(); say("OK RESET"); vTaskDelay(pdMS_TO_TICKS(50)); esp_restart(); }

    // TONE MHZ <even MHz 2402..2480> [attenuation, quarter dB]  a carrier at that frequency
    // TONE BLE <channel 0..39> [attenuation]                    the same, by BLE RF channel: 2402 + 2 ch MHz
    // TONE WIFI <channel 1..14> [attenuation]                   a carrier at the Wi-Fi channel's centre
    // PKT WIFI <channel> <rate> [attenuation] [bytes] [gap us]  Wi-Fi test packets without pause: rate 1 2 5.5 11 6 .. 54 MCS0 .. MCS7
    // PKT BLE <channel 0..39>                                   BLE test packets (PRBS9, 37 bytes) at about 0 dBm
    const bool tone = !strcmp(line, "TONE"), packets = !strcmp(line, "PKT");
    if (tone || packets) {
        char *rest = strchr(arg, ' ');
        if (rest) *rest++ = 0; else rest = arg + strlen(arg);
        const bool wifi = !strcmp(arg, "WIFI"), ble = !strcmp(arg, "BLE"), by_mhz = tone && !strcmp(arg, "MHZ");
        if (!wifi && !ble && !by_mhz) { say("ERR %s WIFI|BLE%s", line, tone ? "|MHZ" : ""); return; }
        what_t w = { .kind = (uint8_t)(tone ? (wifi ? OUT_TONE_WIFI : OUT_TONE_BLE) : (wifi ? OUT_PKT_WIFI : OUT_PKT_BLE)), .len = 100, .gap_us = 1000 };
        if (packets && wifi) {
            // the channel comes first, then the rate's name, then numbers again
            char *r = strchr(rest, ' ');
            if (!r) { say("ERR PKT WIFI <channel> <rate> [atten] [bytes] [gap_us]"); return; }
            *r++ = 0;
            char *after = strchr(r, ' ');
            if (after) *after++ = 0;
            int found = -1;
            for (unsigned i = 0; i < N_RATES; i++) if (!strcmp(r, RATES[i].name)) found = (int)i;
            if (found < 0) { say("ERR PKT rate"); return; }
            w.rate = (uint8_t)found;
            static char joined[80];                                // channel and the remaining numbers as one list again
            snprintf(joined, sizeof joined, "%s %s", rest, after ? after : "");
            rest = joined;
        }
        unsigned v[4] = { 0, 0, 0, 0 };
        const int n = numbers(rest, v, packets && wifi ? 4 : packets ? 1 : 2);
        if (n < 1) { say("ERR %s args", line); return; }
        if (by_mhz) { if (v[0] < 2402 || v[0] > 2480 || (v[0] & 1)) { say("ERR TONE MHZ even 2402..2480"); return; } v[0] = (v[0] - 2402) / 2; }
        if (v[0] > 255 || v[1] > 255 || v[2] > 65535 || v[3] > 65535) { say("ERR %s args", line); return; }
        w.channel = (uint8_t)v[0]; w.atten_qdb = (uint8_t)(n > 1 ? v[1] : 0);
        if (n > 2) w.len = (uint16_t)v[2];
        if (n > 3) w.gap_us = (uint16_t)v[3];
        if (!what_ok(&w)) { say("ERR %s: channel %s, attenuation 0..160 (quarter dB)%s", line, wifi ? "1..14" : "0..39", packets && wifi ? ", bytes 24..1500" : ""); return; }
        if (rf != RF_READY) { say("ERR %s: the radio is still starting, ask again in a moment (STATUS? shows rf)", line); return; }
        output_start(&w);
        say("OK %s %u MHz, stops in %u s%s", tone ? "TONE" : "PKT", mhz_of(&now), hold_s, repeat_s ? ", then repeats" : "");
        return;
    }
    say("ERR command");
}

// Stops an output that has been on for its hold time, and brings it back when REPEAT says so.
static void watch_task(void *arg)
{
    (void)arg;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(100));
        const int64_t t = esp_timer_get_time();
        if (output != OUT_OFF && t >= stop_at_us) {
            output_stop(); auto_stops++;
            again_at_us = repeat_s ? t + (int64_t)repeat_s * 1000000 : 0;
        } else if (output == OUT_OFF && again_at_us && t >= again_at_us) output_start(&now);
    }
}

// Sets the RF test library up (as ESP-IDF's examples/phy/cert_test does before anything else), then starts the
// saved output if this board was told to run by itself. In its own task so the console answers meanwhile.
static void rf_task(void *arg)
{
    (void)arg;
#if SOC_WIFI_SUPPORTED
    esp_wifi_power_domain_on();
#endif
    esp_phy_rftest_config(1);
    esp_phy_rftest_init();
    rf_ready_us = esp_timer_get_time();
    rf = RF_READY;
    if (autostart && saved.kind != OUT_OFF) output_start(&saved);
    vTaskDelete(NULL);
}

static void console_task(void *arg)
{
    (void)arg;
    static char line[96];
    size_t n = 0;
    for (;;) {
        uint8_t ch;
        if (usb_serial_jtag_read_bytes(&ch, 1, pdMS_TO_TICKS(50)) != 1) continue;
        if (ch == '\r') continue;
        if (ch == '\n') { line[n] = 0; if (n) handle_line(line); n = 0; continue; }
        if (n < sizeof line - 1) line[n++] = (char)ch; else n = 0;      // an over-long line is dropped whole
    }
}

void app_main(void)
{
    esp_log_level_set("*", ESP_LOG_NONE);                    // the serial port carries the command protocol, not logs
    usb_serial_jtag_driver_config_t uc = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    uc.tx_buffer_size = SERIAL_TX_BUFFER;
    usb_serial_jtag_driver_install(&uc);
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) { nvs_flash_erase(); nvs_flash_init(); }
    cfg_load();
    // the console first: whatever the radio set-up does, the board says what it is and answers STATUS?
    say("XWTONE %d %s settings=%s%s", XW_TONE_VERSION, CONFIG_IDF_TARGET, settings_from, autostart ? " autostart" : "");
    xTaskCreate(console_task, "xw_console", 6144, NULL, 4, NULL);
    xTaskCreate(watch_task, "xw_watch", 3072, NULL, 5, NULL);
    xTaskCreate(rf_task, "xw_rf", 8192, NULL, 3, NULL);
}
