// SPDX-License-Identifier: GPL-3.0-or-later
// PC test of this project's additions to ESP-SDR: the shared capture and
// command code in firmware/sdr-xw/main/common (burst_capture.h,
// burst_commands.h, xw_health.c, xw_when.h), compiled here with a made-up
// receiver around it. It includes ESP-SDR headers, so it carries ESP-SDR's
// licence. Run by firmware/test/run.sh and by the firmware workflow:
//
//   cc -std=gnu17 -Wall -Wextra -Werror -I firmware/test/fake_sdr -I firmware/sdr-xw/main/common firmware/test/sdrxw_host.c firmware/sdr-xw/main/common/xw_health.c -o /tmp/sdrxw_host && /tmp/sdrxw_host
//
// Add -DXW_TEST_NO_TSENS to both files for a chip without a temperature sensor.
#ifndef ESP_PLATFORM
#define ESP_PLATFORM 1 // the additions are compiled only for an ESP-IDF build; this stands in for one
#endif
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int checks;
#define CHECK(c) do { checks++; if (!(c)) { fprintf(stderr, "FAILED %s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

// ---- the receiver the shared code expects around it ----
static uint32_t words[16384];
#define IQ_BUFFER words
#define IQ_WORDS 16380u
static char out[70000]; static size_t out_len;
static bool send_fails_now(void);
static bool send_bytes(const void *d, size_t n) { if (send_fails_now()) return false; memcpy(out + out_len, d, n); out_len += n; out[out_len] = 0; return true; }
static void reply(const char *s) { memcpy(out + out_len, s, strlen(s)); out_len += strlen(s); out[out_len] = 0; }
static int64_t now_us = 123456789012LL;
// XW_WHEN waits on the clock, so here the clock can be made to run: each reading moves it on by tick_us, and the
// made-up pin (further down) gets its turn, as the hardware would between two instructions.
static int64_t tick_us; static void pin_world(void);
int64_t esp_timer_get_time(void) { now_us += tick_us; pin_world(); return now_us; }
uint32_t esp_rom_crc32_le(uint32_t crc, const uint8_t *p, uint32_t n) { crc = ~crc; while (n--) { crc ^= *p++; for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xedb88320u & -(crc & 1)); } return ~crc; }
typedef enum { BURST_SERIAL_USB, BURST_SERIAL_UART } burst_serial_port_t;
static burst_serial_port_t burst_serial_port(void) { return BURST_SERIAL_USB; }
static unsigned burst_serial_baud(void) { return 0; }
static int rests; static void vTaskDelay(int t) { rests++; if (tick_us) now_us += 10000 * t; }     // a tick is 10 ms, once the clock is running
// XW_GATE: the host can stop a running gate with a byte; here, after a set number of looks
static int stop_after = -1, stop_asked;
static bool burst_serial_stop_requested(void) { stop_asked++; return stop_after >= 0 && stop_asked > stop_after; }
// ---- the board around XW_HEALTH? and XW_LABEL: reset reason, memory, temperature sensor and one NVS namespace ----
#include "esp_system.h"
#include "esp_heap_caps.h"
#include "nvs.h"
#include "driver/temperature_sensor.h"
static esp_reset_reason_t reset_was = ESP_RST_POWERON;
esp_reset_reason_t esp_reset_reason(void) { return reset_was; }
size_t heap_caps_get_free_size(uint32_t caps) { (void)caps; return 123456; }
size_t heap_caps_get_minimum_free_size(uint32_t caps) { (void)caps; return 98765; }
static float chip_celsius = 41.46f; static int tsens_installs, tsens_reads; static bool tsens_broken;
esp_err_t temperature_sensor_install(const temperature_sensor_config_t *c, temperature_sensor_handle_t *out) { tsens_installs++; if (tsens_broken || c->range_min != -10 || c->range_max != 80) return ESP_FAIL; *out = (temperature_sensor_handle_t)&chip_celsius; return ESP_OK; }
esp_err_t temperature_sensor_uninstall(temperature_sensor_handle_t h) { (void)h; return ESP_OK; }
esp_err_t temperature_sensor_enable(temperature_sensor_handle_t h) { (void)h; return ESP_OK; }
esp_err_t temperature_sensor_get_celsius(temperature_sensor_handle_t h, float *out) { (void)h; tsens_reads++; *out = chip_celsius; return ESP_OK; }
static char flash_label[64]; static bool flash_has_label, flash_refuses; static int flash_commits, nvs_open_handles;
esp_err_t nvs_open(const char *name, nvs_open_mode_t mode, nvs_handle_t *out) { if (strcmp(name, "xw") || (flash_refuses && mode == NVS_READWRITE)) return ESP_FAIL; nvs_open_handles++; *out = mode == NVS_READWRITE ? 2 : 1; return ESP_OK; }
esp_err_t nvs_get_str(nvs_handle_t h, const char *key, char *out, size_t *size) { (void)h; if (strcmp(key, "label") || !flash_has_label) return ESP_ERR_NVS_NOT_FOUND; if (strlen(flash_label) + 1 > *size) return ESP_FAIL; strcpy(out, flash_label); return ESP_OK; }
esp_err_t nvs_set_str(nvs_handle_t h, const char *key, const char *value) { if (h != 2 || strcmp(key, "label")) return ESP_FAIL; snprintf(flash_label, sizeof flash_label, "%s", value); flash_has_label = true; return ESP_OK; }
esp_err_t nvs_erase_key(nvs_handle_t h, const char *key) { if (h != 2 || strcmp(key, "label")) return ESP_FAIL; if (!flash_has_label) return ESP_ERR_NVS_NOT_FOUND; flash_has_label = false; return ESP_OK; }
esp_err_t nvs_commit(nvs_handle_t h) { if (h != 2) return ESP_FAIL; flash_commits++; return ESP_OK; }
void nvs_close(nvs_handle_t h) { (void)h; nvs_open_handles--; }
static bool send_fails;
static bool send_fails_now(void) { return send_fails; }
static unsigned frequency_mhz = 2442; static bool rx_ready;
static bool frequency_valid(unsigned mhz) { return mhz >= 2400 && mhz <= 2500; }
// Making the receiver ready costs time when it is not (a retune, a stale calibration), as on a board; nothing when it is.
static int prepare_calls; static int64_t prepare_cost_us = 3200; static int64_t now_us_forward(int64_t us);
static void prepare_rx(void) { prepare_calls++; if (!rx_ready) { now_us_forward(prepare_cost_us); rx_ready = true; } }
#include "burst_capture.h"
// ---- the pins around XW_WHEN: one made-up pin world. A wire can be made to rise or fall at a set time, and what
// the firmware does to its own pins (direction, pulls, level, interrupt) is written down. ----
#include "driver/gpio.h"
static struct { gpio_mode_t mode; gpio_pullup_t up; gpio_pulldown_t down; gpio_int_type_t intr; int level; } pins[32];
static gpio_isr_t pin_isr[32]; static int isr_installs, isr_service_fails, in_isr;
static int64_t wire_edge_at = -1; static unsigned wire_pin; static bool wire_rises = true;       // the outside world: an edge on wire_pin at this time
static int64_t drove_high_at = -1, drove_low_at = -1; static int configs;
static bool free_pins[32] = { [4] = true, [5] = true, [6] = true };
bool burst_gpio_free(unsigned pin) { return pin < 32 && free_pins[pin]; }
esp_err_t gpio_config(const gpio_config_t *c) { configs++; for (unsigned p = 0; p < 32; p++) if (c->pin_bit_mask >> p & 1) { pins[p].mode = c->mode; pins[p].up = c->pull_up_en; pins[p].down = c->pull_down_en; pins[p].intr = c->intr_type; } return ESP_OK; }
esp_err_t gpio_set_level(gpio_num_t pin, uint32_t level) { if (pins[pin].mode == GPIO_MODE_OUTPUT) { if (level && !pins[pin].level) drove_high_at = now_us; if (!level && pins[pin].level) drove_low_at = now_us; } pins[pin].level = (int)level; return ESP_OK; }
esp_err_t gpio_install_isr_service(int flags) { (void)flags; if (isr_service_fails) return ESP_FAIL; return isr_installs++ ? ESP_ERR_INVALID_STATE : ESP_OK; }
esp_err_t gpio_isr_handler_add(gpio_num_t pin, gpio_isr_t fn, void *arg) { (void)arg; pin_isr[pin] = fn; return ESP_OK; }
esp_err_t gpio_isr_handler_remove(gpio_num_t pin) { pin_isr[pin] = NULL; return ESP_OK; }
static void pin_world(void) {
    if (in_isr || wire_edge_at < 0 || now_us < wire_edge_at) return;
    // the edge happens now; the interrupt runs only if the pin is listening for that kind of edge
    int64_t late = now_us; now_us = wire_edge_at + 3 - tick_us;                                  // the interrupt's reading of the clock comes out 3 µs after the edge
    wire_edge_at = -1;
    if (pin_isr[wire_pin] && pins[wire_pin].mode == GPIO_MODE_INPUT && pins[wire_pin].intr == (wire_rises ? GPIO_INTR_POSEDGE : GPIO_INTR_NEGEDGE)) { in_isr = 1; pin_isr[wire_pin](NULL); in_isr = 0; }
    now_us = late;
}
// A capture whose samples carry a known gain index in bits 20..26: 43, dipping to 41 for a while, then 44,
// with bit 27 set on 50 samples of the dip, as real boards do while a signal arrives.
// For XW_GATE the scene can be changed: quiet (small samples, no flag) for a number of captures, then a burst of large, flagged samples from `burst_from` on.
static int scene_quiet_for = -1, scene_seen; static unsigned burst_from = 4000, burst_amp = 300; static bool capture_fails;
static void fill_scene(unsigned n) { bool quiet = scene_seen++ < scene_quiet_for; for (unsigned j = 0; j < n; j++) { bool loud = !quiet && j >= burst_from; int i = loud ? (j & 1 ? (int)burst_amp : -(int)burst_amp) : (int)(j % 7) - 3, q = loud ? -40 : 2 - (int)(j % 5);
    words[j] = (43u << 20) | (loud ? 1u << 27 : 0) | (((unsigned)q & 1023u) << 10) | ((unsigned)i & 1023u) | 0x30000000u; } }
static void fill(unsigned n) { if (scene_quiet_for >= 0) { fill_scene(n); return; } for (unsigned j = 0; j < n; j++) { unsigned g = j < 100 ? 43 : j < 300 ? 41 : 44; if (j >= 150 && j < 200) g |= 128; words[j] = (g << 20) | ((j & 1023) << 10) | ((1023 - j) & 1023) | 0x30000000u; } }
static int64_t capture_began = -1;
static int64_t now_us_forward(int64_t us) { now_us += us; return now_us; }
static bool capture(unsigned n, unsigned rate, unsigned format) { (void)rate; prepare_rx(); capture_began = now_us;      /* as every receiver's capture() does: ready first, then the samples */ if (capture_fails) { reply("ERR capture_timeout\n"); return false; } fill(n); now_us += scene_quiet_for >= 0 ? 2000 : 50000; return burst_send_capture(n, format, 205); }
#define BURST_ID "C5SDR"
#define BURST_MAX_RATE 6
#include "burst_commands.h"

// Send a command; returns the first line of the reply and the number of payload bytes after it.
static const char *cmd(const char *text, size_t *payload)
{
    static char line[128], first[200];
    out_len = 0; out[0] = 0;
    snprintf(line, sizeof line, "%s", text);
    CHECK(burst_common_command(line));
    const char *nl = memchr(out, '\n', out_len); CHECK(nl);
    size_t n = (size_t)(nl - out); memcpy(first, out, n); first[n] = 0;
    if (payload) *payload = out_len - n - 1;
    printf("> %s\n< %s\n", text, first);
    return first;
}

int main(void)
{
    size_t bytes; unsigned long long t; unsigned n, us, g0, lo, hi, changes, flagged; char crc[16], tail[8];

    // ---- off after power-up: exactly the stock header ----
    CHECK(!strcmp(cmd("XW_META?", NULL), "XW_META 0 2"));
    const char *h = cmd("CAP16 16380 0", &bytes);
    CHECK(sscanf(h, "DATA %u %8s %u%7s", &n, crc, &us, tail) == 3 && n == 16380 && us == 205);
    CHECK(bytes == 16380 * 2);
    static char stock_payload[40000]; memcpy(stock_payload, strchr(out, '\n') + 1, bytes);
    char stock_crc[16]; strcpy(stock_crc, crc);

    // ---- on: the header gains the board time and the gain indices; the samples and their CRC do not change ----
    CHECK(!strcmp(cmd("XW_META ON", NULL), "OK")); CHECK(!strcmp(cmd("XW_META?", NULL), "XW_META 1 2"));
    h = cmd("CAP16 16380 0", &bytes);
    CHECK(sscanf(h, "DATA %u %8s %u XW2 %llu %u %u %u %u %u%7s", &n, crc, &us, &t, &g0, &lo, &hi, &changes, &flagged, tail) == 9);
    CHECK(n == 16380 && us == 205 && t == (unsigned long long)now_us && g0 == 43 && lo == 41 && hi == 44 && changes == 2 && flagged == 50);   // the flag is counted and kept out of the index
    CHECK(bytes == 16380 * 2 && !strcmp(crc, stock_crc) && !memcmp(strchr(out, '\n') + 1, stock_payload, bytes));
    CHECK(strlen(h) < 120);
    // the 10-bit format and the raw format too
    h = cmd("CAP20 16380 0", &bytes); CHECK(strstr(h, " XW2 ") && bytes == (16380u * 20 + 7) / 8);
    h = cmd("CAP 1024 0", &bytes); CHECK(strstr(h, " 43 41 44 2 50") && bytes == 1024 * 4);
    h = cmd("CAP16 256 0", &bytes); CHECK(strstr(h, " 43 41 43 1 50"));          // a short capture ends inside the dip: first 43, lowest 41, highest 43, one change
    // a run of captures: every one carries its own time
    out_len = 0; { char run[] = "RXRUN 512 0 3 16"; CHECK(burst_common_command(run)); }
    {   // the reply is three headers with binary samples between them: search by length, not as text
        int seen = 0; unsigned long long last = 0;
        for (size_t i = 0; i + 5 < out_len; i++) if (!memcmp(out + i, " XW2 ", 5)) { unsigned long long v = strtoull(out + i + 5, NULL, 10); CHECK(v > last); last = v; seen++; }
        CHECK(seen == 3 && out_len > 3 * 1024 && !memcmp(out + out_len - 4, "END\n", 4));
    }
    CHECK(!strncmp(cmd("XW_TIME?", NULL), "XW_TIME ", 8));

    // ---- INFO returns to the stock protocol; OFF does too ----
    CHECK(!strcmp(cmd("INFO", NULL), "C5SDR 6 burst 16380"));
    CHECK(!strcmp(cmd("XW_META?", NULL), "XW_META 0 2"));
    h = cmd("CAP16 16380 0", &bytes); CHECK(!strstr(h, "XW") && sscanf(h, "DATA %u %8s %u%7s", &n, crc, &us, tail) == 3);
    cmd("XW_META ON", NULL); CHECK(!strcmp(cmd("XW_META OFF", NULL), "OK"));
    h = cmd("CAP16 16380 0", &bytes); CHECK(!strstr(h, "XW"));
    // near-misses are not the command
    { char a[] = "XW_META ONX", b[] = "XW_META", c[] = "XW_META  ON"; CHECK(!burst_common_command(a)); CHECK(!burst_common_command(b)); CHECK(!burst_common_command(c)); }
    // the commands it sits beside still work
    CHECK(!strncmp(cmd("SYNC 1796512345678", NULL), "SYNC 1796512345678", 18)); CHECK(!strcmp(cmd("FREQ 2450", NULL), "OK"));

    // ---- XW_HEALTH?: the board's own state, on one line of JSON ----
    {
        unsigned v, code, heap, low; unsigned long long up; unsigned long sent, failed; char reset[32], temp[16], label[40];
        const char *fmt = "XW_HEALTH {\"v\":%u,\"reset\":\"%31[^\"]\",\"reset_code\":%u,\"uptime_ms\":%llu,\"temp_c\":%15[^,],\"heap_free\":%u,\"heap_min\":%u,\"captures_sent\":%lu,\"send_failures\":%lu,\"label\":\"%39[^\"]";
        h = cmd("XW_HEALTH?", NULL);
        CHECK(sscanf(h, fmt, &v, reset, &code, &up, temp, &heap, &low, &sent, &failed, label) == 9);          // the label is empty, so the last field does not match
        CHECK(v == 1 && !strcmp(reset, "power-on") && code == 1 && up == (unsigned long long)(now_us / 1000) && heap == 123456 && low == 98765 && failed == 0);
        CHECK(strstr(h, "\"label\":\"\"}") && strlen(h) < 300 && h[strlen(h) - 1] == '}');
        unsigned long before = sent; CHECK(before >= 9);                                                        // every capture above went out
#ifdef XW_TEST_NO_TSENS
        CHECK(!strcmp(temp, "null") && tsens_installs == 0);
#else
        CHECK(!strcmp(temp, "41.5") && tsens_installs == 1 && tsens_reads == 1);                               // rounded to a tenth; the sensor is started once, at the first question
        chip_celsius = -3.26f; CHECK(strstr(cmd("XW_HEALTH?", NULL), "\"temp_c\":-3.3,")); chip_celsius = -0.04f; CHECK(strstr(cmd("XW_HEALTH?", NULL), "\"temp_c\":0.0,"));
        chip_celsius = 63.0f; CHECK(strstr(cmd("XW_HEALTH?", NULL), "\"temp_c\":63.0,") && tsens_installs == 1 && tsens_reads == 4);
        cmd("CAP16 256 0", NULL); CHECK(tsens_reads == 4);                                                      // a capture never reads the sensor
        before++;
#endif
        // the counts follow the captures, and a transfer that fails is counted as that
        cmd("CAP16 256 0", NULL); h = cmd("XW_HEALTH?", NULL); CHECK(sscanf(h, fmt, &v, reset, &code, &up, temp, &heap, &low, &sent, &failed, label) == 9 && sent == before + 1 && failed == 0);
        send_fails = true; out_len = 0; { char c[] = "CAP16 256 0"; CHECK(burst_common_command(c)); } send_fails = false;
        h = cmd("XW_HEALTH?", NULL); CHECK(sscanf(h, fmt, &v, reset, &code, &up, temp, &heap, &low, &sent, &failed, label) == 9 && sent == before + 1 && failed == 1);
        // every reset reason has a word, and an unknown number does not break the line
        static const char *words[] = { "unknown", "power-on", "reset-pin", "software", "crash", "interrupt-watchdog", "task-watchdog", "watchdog", "deep-sleep", "brownout", "sdio", "usb", "jtag", "efuse", "power-glitch", "cpu-lockup" };
        for (int r = 0; r < 16; r++) { reset_was = (esp_reset_reason_t)r; h = cmd("XW_HEALTH?", NULL); CHECK(sscanf(h, fmt, &v, reset, &code, &up, temp, &heap, &low, &sent, &failed, label) == 9 && !strcmp(reset, words[r]) && (int)code == r); }
        reset_was = (esp_reset_reason_t)99; CHECK(strstr(cmd("XW_HEALTH?", NULL), "\"reset\":\"unknown\",\"reset_code\":99,")); reset_was = ESP_RST_POWERON;
        // it does not disturb capture details or the stock protocol
        CHECK(!strcmp(cmd("XW_META?", NULL), "XW_META 0 2")); h = cmd("CAP16 16380 0", &bytes); CHECK(!strstr(h, "XW") && bytes == 16380 * 2);
        { char a[] = "XW_HEALTH", b[] = "XW_HEALTH? ", c[] = "XW_HEALTH?x"; CHECK(!burst_common_command(a)); CHECK(!burst_common_command(b)); CHECK(!burst_common_command(c)); }

        // ---- XW_LABEL: a name kept in flash ----
        CHECK(!strcmp(cmd("XW_LABEL?", NULL), "XW_LABEL -"));
        CHECK(!strcmp(cmd("XW_LABEL c5-a", NULL), "OK") && flash_has_label && !strcmp(flash_label, "c5-a") && flash_commits == 1);
        CHECK(!strcmp(cmd("XW_LABEL?", NULL), "XW_LABEL c5-a")); CHECK(strstr(cmd("XW_HEALTH?", NULL), "\"label\":\"c5-a\"}"));
        CHECK(!strcmp(cmd("XW_LABEL Bench_2.4GHz-left-window", NULL), "OK") && !strcmp(flash_label, "Bench_2.4GHz-left-window") && strlen(flash_label) == 24);
        const char *bad[] = { "XW_LABEL Bench_2.4GHz-left-windowX", "XW_LABEL -a", "XW_LABEL .a", "XW_LABEL a b", "XW_LABEL a\"b", "XW_LABEL a\\b", "XW_LABEL a{", "XW_LABEL \xc3\xa9", "XW_LABEL  a", "XW_LABEL a " };
        for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) CHECK(!strcmp(cmd(bad[i], NULL), "ERR xw_label_args"));
        CHECK(!strcmp(flash_label, "Bench_2.4GHz-left-window") && flash_commits == 2);                         // a refused label changes nothing
        { char a[] = "XW_LABEL "; CHECK(burst_common_command(a)); }                                             // nothing after the space: taken as "no label", like "-"
        CHECK(!flash_has_label); cmd("XW_LABEL keep", NULL);
        flash_refuses = true; CHECK(!strcmp(cmd("XW_LABEL other", NULL), "ERR xw_label_store")); CHECK(!strcmp(cmd("XW_LABEL?", NULL), "XW_LABEL keep")); flash_refuses = false;
        CHECK(!strcmp(cmd("XW_LABEL -", NULL), "OK") && !flash_has_label); CHECK(!strcmp(cmd("XW_LABEL?", NULL), "XW_LABEL -")); CHECK(!strcmp(cmd("XW_LABEL -", NULL), "OK"));   // removing twice is fine
        CHECK(nvs_open_handles == 0);                                                                           // every handle opened was closed
        CHECK(xw_label_valid("a") && !xw_label_valid("") && !xw_label_valid("_a"));
        CHECK(!strcmp(cmd("INFO", NULL), "C5SDR 6 burst 16380"));
    }

    // ---- XW_GATE: capture without sending until a capture holds a signal ----
    {
        unsigned attempts, hits, peak; unsigned long long waited; char crc2[16];
        const char *second;   // the line after the first one
        #define SECOND() (second = strchr(out, '\n') + 1)
        #define SCENE(quiet, from, amp) do { scene_quiet_for = (quiet); scene_seen = 0; burst_from = (from); burst_amp = (amp); stop_after = -1; stop_asked = 0; rests = 0; } while (0)
        unsigned long sent_before = xw_captures_sent;
        // five quiet captures, then one with a burst: only that one is sent, and it is sent as CAP16 would send it
        SCENE(5, 4000, 300);
        h = cmd("XW_GATE 16380 0 16 1000 MAG 100 8", &bytes);
        CHECK(sscanf(h, "XW_GATE HIT %u %llu %u %u%7s", &attempts, &waited, &hits, &peak, tail) == 4);
        CHECK(attempts == 6 && waited == 6 * 2000 && peak == 300 && hits == (16380 - 4000) / 4);              // every fourth sample of the burst
        SECOND(); CHECK(sscanf(second, "DATA %u %8s %u", &n, crc, &us) == 3 && n == 16380 && !strstr(h, "XW2"));
        size_t payload = out_len - (size_t)(strchr(second, '\n') + 1 - out); CHECK(payload == 16380 * 2);
        CHECK(xw_captures_sent == sent_before + 1);                                                              // the five quiet ones were not sent, and not counted as sent
        // the samples are the same bytes a plain capture of the same scene gives
        scene_seen = 5; h = cmd("CAP16 16380 0", &bytes); CHECK(sscanf(h, "DATA %u %8s %u", &n, crc2, &us) == 3 && !strcmp(crc, crc2));
        // capture details ride along when they are on
        cmd("XW_META ON", NULL); SCENE(2, 4000, 300); h = cmd("XW_GATE 16380 0 16 1000 MAG 100 8", NULL); SECOND();
        CHECK(!strncmp(h, "XW_GATE HIT 3 ", 14) && strstr(second, " XW2 ") && strstr(second, " 43 43 43 0 12380\n") == strchr(second, '\n') - 17); cmd("XW_META OFF", NULL);
        // the 10-bit format, and a short capture
        SCENE(1, 100, 300); h = cmd("XW_GATE 1024 0 20 1000 MAG 100 8", &bytes); SECOND(); CHECK(!strncmp(h, "XW_GATE HIT 2 ", 14) && !strncmp(second, "DATA 1024 ", 10) && out_len - (size_t)(strchr(second, '\n') + 1 - out) == (1024u * 20 + 7) / 8);
        // nothing ever passes: it ends at the time limit, having rested the idle task, and says the largest sample it saw
        SCENE(1000000, 0, 0); h = cmd("XW_GATE 16380 0 16 1000 MAG 100 8", &bytes);
        CHECK(sscanf(h, "XW_GATE TIMEOUT %u %llu %u %u%7s", &attempts, &waited, &hits, &peak, tail) == 4 && attempts == 500 && waited == 1000000 && hits == 0 && peak == 3 && bytes == 0);
        CHECK(rests == 3 && stop_asked == 499);                                                                  // one tick in every 250 ms; the host is looked for after every miss but the last
        // a level below the noise passes at once; a level above the burst never does
        SCENE(1000000, 0, 0); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 1000 MAG 3 8", NULL), "XW_GATE HIT 1 2000 ", 19));
        SCENE(0, 4000, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 301 8", NULL), "XW_GATE TIMEOUT 10 20000 0 300", 30));
        SCENE(0, 4000, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 300 8", NULL), "XW_GATE HIT 1 ", 14));
        // count: a burst shorter than asked for is not enough (40 samples = 10 looked at)
        SCENE(0, 16340, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 100 11", NULL), "XW_GATE TIMEOUT 10 20000 10 300", 31));
        SCENE(0, 16340, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 100 10", NULL), "XW_GATE HIT 1 2000 10 300", 25));
        // negative samples count by their size: the burst's I alternates +300 / -300, and with a stride of 4 only the negative ones are looked at when it starts on an odd sample
        SCENE(0, 4001, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 300 8", NULL), "XW_GATE HIT 1 ", 14));
        // FLAG: bit 27, whatever the level of the samples
        SCENE(3, 4000, 2); h = cmd("XW_GATE 16380 0 16 1000 FLAG 0 8", NULL); CHECK(sscanf(h, "XW_GATE HIT %u %llu %u %u", &attempts, &waited, &hits, &peak) == 4 && attempts == 4 && hits == 3095 && peak == 40);
        SCENE(1000000, 0, 0); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 30 FLAG 0 1", NULL), "XW_GATE TIMEOUT 15 30000 0 3", 28));
        // RISE: a capture that is loud from its first sample is passed over; one where the signal starts inside is taken
        SCENE(0, 0, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 100 8 RISE", NULL), "XW_GATE TIMEOUT 10 20000 4095 300", 33));
        SCENE(0, 2044, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 100 8 RISE", NULL), "XW_GATE TIMEOUT ", 16));      // the last sample looked at inside the first eighth is loud
        SCENE(0, 2045, 300); CHECK(!strncmp(cmd("XW_GATE 16380 0 16 20 MAG 100 8 RISE", NULL), "XW_GATE HIT 1 ", 14));
        // the host stops it: after three looks
        SCENE(1000000, 0, 0); stop_after = 2; h = cmd("XW_GATE 16380 0 16 60000 MAG 100 8", &bytes); CHECK(!strncmp(h, "XW_GATE STOPPED 3 6000 0 3", 26) && bytes == 0);
        // a capture that fails ends it with the capture's own error, and the gate is off afterwards
        SCENE(0, 4000, 300); capture_fails = true; CHECK(!strcmp(cmd("XW_GATE 16380 0 16 1000 MAG 100 8", &bytes), "ERR capture_timeout") && bytes == 0); capture_fails = false;
        // the hit line cannot be sent: counted as a failure, and the loop ends
        { unsigned long f0 = xw_send_failures; SCENE(0, 4000, 300); send_fails = true; out_len = 0; char c[] = "XW_GATE 16380 0 16 1000 MAG 100 8"; CHECK(burst_common_command(c)); send_fails = false; CHECK(xw_send_failures == f0 + 1 && out_len == 0); }
        // afterwards a plain capture is sent whatever it holds: the gate does not linger
        SCENE(1000000, 0, 0); h = cmd("CAP16 16380 0", &bytes); CHECK(!strncmp(h, "DATA 16380 ", 11) && bytes == 16380 * 2);
        h = cmd("XW_GATE 256 0 16 1 FLAG 0 64", NULL); CHECK(!strncmp(h, "XW_GATE TIMEOUT 1 2000 0 3", 26));                // the smallest of everything
        // arguments
        const char *bad[] = { "XW_GATE 16380 0 16 1000 MAG 0 8", "XW_GATE 16380 0 16 1000 MAG 512 8", "XW_GATE 16380 0 16 1000 FLAG 1 8", "XW_GATE 16380 0 16 1000 MAG 100 0", "XW_GATE 16380 0 16 1000 MAG 100 4096",
            "XW_GATE 255 0 16 1000 MAG 100 8", "XW_GATE 16381 0 16 1000 MAG 100 8", "XW_GATE 16380 7 16 1000 MAG 100 8", "XW_GATE 16380 0 8 1000 MAG 100 8", "XW_GATE 16380 0 16 0 MAG 100 8", "XW_GATE 16380 0 16 60001 MAG 100 8",
            "XW_GATE 16380 0 16 1000 LOUD 100 8", "XW_GATE 16380 0 16 1000 MAG 100", "XW_GATE 16380 0 16 1000 MAG 100 8 FALL", "XW_GATE 16380 0 16 1000 MAG 100 8 RISE x", "XW_GATE ", "XW_GATE 256 0 16 1 FLAG 0 65" };
        for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) CHECK(!strcmp(cmd(bad[i], &bytes), "ERR xw_gate_args") && bytes == 0);
        CHECK(!strncmp(cmd("XW_GATE 16380 0 16 60000 MAG 511 4095", NULL), "XW_GATE TIMEOUT ", 16));                           // the largest of everything is accepted
        { char a[] = "XW_GATE", b[] = "XW_GATE?"; CHECK(!burst_common_command(a)); CHECK(!burst_common_command(b)); }
        scene_quiet_for = -1;
        CHECK(!strcmp(cmd("INFO", NULL), "C5SDR 6 burst 16380")); h = cmd("CAP16 16380 0", &bytes); CHECK(!strstr(h, "XW") && bytes == 16380 * 2);
    }


    // ---- XW_WHEN: a capture at a set time ----
    { long long done; size_t pay; tick_us = 7; stop_after = -1; stop_asked = 0; scene_quiet_for = -1; capture_fails = false; send_fails = false; xw_gate.active = false;
      CHECK(!strcmp(cmd("XW_META ON", NULL), "OK"));
      int64_t t0 = now_us, when = t0 + 180000; char line[96]; rests = 0;
      snprintf(line, sizeof line, "XW_AT %lld 16380 0 16", (long long)when); h = cmd(line, &pay);
      CHECK(sscanf(h, "DATA %u %8s %u XW2 %lld", &n, crc, &us, &done) == 4 && n == 16380 && pay == 32760);
      CHECK(capture_began >= when && capture_began - when <= 2 * tick_us);          // began at the time, within two readings of the clock
      // The receiver not ready (as after a retune, or with a calibration gone stale): it is made ready before the wait,
      // so the capture still begins at the time. Before 30 December 2026 it began 3.2 ms late here.
      { rx_ready = false; int before = prepare_calls; when = now_us + 50000; snprintf(line, sizeof line, "XW_AT %lld 16380 0 16", (long long)when); h = cmd(line, &pay);
        CHECK(!strncmp(h, "DATA 16380 ", 11) && pay == 32760); CHECK(capture_began >= when && capture_began - when <= 2 * tick_us); CHECK(prepare_calls == before + 2 && rx_ready);
        // a time nearer than getting ready takes: late by what was left of that, never early, and never by more than getting ready costs
        rx_ready = false; when = now_us + 1000; snprintf(line, sizeof line, "XW_AT %lld 16380 0 16", (long long)when); h = cmd(line, &pay);
        CHECK(!strncmp(h, "DATA 16380 ", 11)); CHECK(capture_began > when && capture_began - when < prepare_cost_us);
        // arguments that are refused leave the receiver alone
        rx_ready = false; before = prepare_calls; CHECK(!strcmp(cmd("XW_AT 5 100 0 16", NULL), "ERR xw_at_args")); CHECK(prepare_calls == before && !rx_ready); rx_ready = true; }
      CHECK(rests >= 10 && rests <= 30);                                           // slept through most of the wait, and spun only at the end
      // a time already past: at once
      snprintf(line, sizeof line, "XW_AT %lld 4096 0 20", (long long)(now_us - 5000)); int64_t asked = now_us; h = cmd(line, &pay);
      CHECK(!strncmp(h, "DATA 4096 ", 10) && pay == 10240 && capture_began - asked < 100);
      // too far ahead, and malformed
      snprintf(line, sizeof line, "XW_AT %lld 16380 0 16", (long long)(now_us + 10000001 + 100)); CHECK(!strcmp(cmd(line, NULL), "ERR xw_at_args"));
      CHECK(!strcmp(cmd("XW_AT 5 16380 0 12", NULL), "ERR xw_at_args")); CHECK(!strcmp(cmd("XW_AT 5 100 0 16", NULL), "ERR xw_at_args")); CHECK(!strcmp(cmd("XW_AT 5 16380 9 16", NULL), "ERR xw_at_args")); CHECK(!strcmp(cmd("XW_AT soon 16380 0 16", NULL), "ERR xw_at_args")); CHECK(!strcmp(cmd("XW_AT 5 16380 0 16 x", NULL), "ERR xw_at_args"));
      // a byte from the host ends the wait, and nothing is captured
      stop_after = 2; stop_asked = 0; capture_began = -1; snprintf(line, sizeof line, "XW_AT %lld 16380 0 16", (long long)(now_us + 2000000)); CHECK(!strcmp(cmd(line, NULL), "XW_AT STOPPED")); CHECK(capture_began == -1); stop_after = -1; }

    // ---- XW_WHEN: the clock at an edge, and a pulse ----
    { long long at; char line[96]; tick_us = 7; stop_after = -1;
      // a rising edge 40 ms from now on pin 5: the time is the interrupt's, 3 µs after the edge, however long the loop took to notice
      wire_pin = 5; wire_rises = true; wire_edge_at = now_us + 40000; int64_t edge = wire_edge_at;
      CHECK(sscanf(cmd("XW_EDGE 5 R 1000", NULL), "XW_EDGE %lld", &at) == 1 && at == edge + 3);
      CHECK(pins[5].mode == GPIO_MODE_DISABLE && pin_isr[5] == NULL);                // given back
      // while it waited the pin was an input pulled away from the edge: checked by looking mid-wait through a second edge that is the wrong way
      wire_rises = false; wire_edge_at = now_us + 10000; CHECK(!strcmp(cmd("XW_EDGE 5 R 50", NULL), "XW_EDGE TIMEOUT"));        // a falling edge does not count as a rising one
      wire_rises = false; wire_edge_at = now_us + 10000; edge = wire_edge_at; CHECK(sscanf(cmd("XW_EDGE 5 F 50", NULL), "XW_EDGE %lld", &at) == 1 && at == edge + 3);
      // an edge on another pin is not this pin's
      wire_pin = 6; wire_rises = true; wire_edge_at = now_us + 10000; CHECK(!strcmp(cmd("XW_EDGE 5 R 50", NULL), "XW_EDGE TIMEOUT")); wire_edge_at = -1;
      // no edge: the time limit, to within the loop's own step; a byte from the host: stopped
      int64_t began = now_us; CHECK(!strcmp(cmd("XW_EDGE 4 R 300", NULL), "XW_EDGE TIMEOUT")); CHECK(now_us - began >= 300000 && now_us - began < 311000);
      stop_after = 0; stop_asked = 0; began = now_us; CHECK(!strcmp(cmd("XW_EDGE 4 R 60000", NULL), "XW_EDGE STOPPED")); CHECK(now_us - began < 600000); stop_after = -1;
      // pins that are not free, and malformed lines
      CHECK(!strcmp(cmd("XW_EDGE 7 R 100", NULL), "ERR xw_edge_args")); CHECK(!strcmp(cmd("XW_EDGE 40 R 100", NULL), "ERR xw_edge_args")); CHECK(!strcmp(cmd("XW_EDGE 5 X 100", NULL), "ERR xw_edge_args")); CHECK(!strcmp(cmd("XW_EDGE 5 R 0", NULL), "ERR xw_edge_args")); CHECK(!strcmp(cmd("XW_EDGE 5 R 60001", NULL), "ERR xw_edge_args")); CHECK(!strcmp(cmd("XW_EDGE 5 R 100 x", NULL), "ERR xw_edge_args"));
      // a pulse: low first, high for the width, and the time reported is just before it went high
      drove_high_at = drove_low_at = -1; CHECK(sscanf(cmd("XW_PULSE 4 500", NULL), "XW_PULSE %lld", &at) == 1);
      CHECK(drove_high_at >= at && drove_high_at - at <= tick_us); CHECK(drove_low_at - drove_high_at >= 500 && drove_low_at - drove_high_at < 500 + 3 * tick_us); CHECK(pins[4].mode == GPIO_MODE_DISABLE && pins[4].level == 0);
      CHECK(!strcmp(cmd("XW_PULSE 4 9", NULL), "ERR xw_pulse_args")); CHECK(!strcmp(cmd("XW_PULSE 4 100001", NULL), "ERR xw_pulse_args")); CHECK(!strcmp(cmd("XW_PULSE 9 500", NULL), "ERR xw_pulse_args")); CHECK(!strcmp(cmd("XW_PULSE 4", NULL), "ERR xw_pulse_args"));
      (void)line; }

    // ---- XW_WHEN: a capture started by an edge ----
    { long long at, done; size_t pay; tick_us = 7; stop_after = -1; capture_began = -1;
      wire_pin = 6; wire_rises = true; wire_edge_at = now_us + 25000; int64_t edge = wire_edge_at;
      h = cmd("XW_TRIG 6 R 2000 16380 0 16", &pay);
      CHECK(sscanf(h, "DATA %u %8s %u XW2 %lld", &n, crc, &us, &done) == 4 && n == 16380);
      CHECK(capture_began >= edge && capture_began - edge <= 4 * tick_us + 3);       // the capture began right after the edge: nothing was sent in between
      // after the capture's 32760 bytes comes the line with the edge's time
      const char *after = memchr(out, '\n', out_len) + 1 + 32760; CHECK(sscanf(after, "XW_TRIG EDGE %lld", &at) == 1 && at == edge + 3 && pay == 32760 + strlen(after));
      // the receiver not ready when the command arrives: made ready before the pin is watched, so the edge still starts the capture at once
      { rx_ready = false; int before = prepare_calls; wire_pin = 6; wire_rises = true; wire_edge_at = now_us + 25000; int64_t edge2 = wire_edge_at; capture_began = -1;
        const char *h2 = cmd("XW_TRIG 6 R 2000 16380 0 16", NULL); CHECK(!strncmp(h2, "DATA 16380 ", 11)); CHECK(capture_began >= edge2 && capture_began - edge2 <= 4 * tick_us + 3); CHECK(prepare_calls == before + 2);
        // a pin that cannot be used, or bad arguments: the receiver is left alone
        rx_ready = false; before = prepare_calls; CHECK(!strcmp(cmd("XW_TRIG 7 R 100 16380 0 16", NULL), "ERR xw_trig_args")); CHECK(prepare_calls == before); rx_ready = true; }
      CHECK(pins[6].mode == GPIO_MODE_DISABLE);
      // no edge: no capture
      capture_began = -1; CHECK(!strcmp(cmd("XW_TRIG 6 F 100 16380 0 16", NULL), "XW_TRIG TIMEOUT")); CHECK(capture_began == -1);
      // the capture fails: its error, and still the edge's time
      wire_edge_at = now_us + 5000; capture_fails = true; h = cmd("XW_TRIG 6 R 100 16380 0 16", NULL); CHECK(!strcmp(h, "ERR capture_timeout")); CHECK(strstr(out, "\nXW_TRIG EDGE ")); capture_fails = false;
      CHECK(!strcmp(cmd("XW_TRIG 7 R 100 16380 0 16", NULL), "ERR xw_trig_args")); CHECK(!strcmp(cmd("XW_TRIG 6 R 100 16380 0 12", NULL), "ERR xw_trig_args")); CHECK(!strcmp(cmd("XW_TRIG 6 R 100 16380 9 16", NULL), "ERR xw_trig_args")); CHECK(!strcmp(cmd("XW_TRIG 6 R 100 100 0 16", NULL), "ERR xw_trig_args")); CHECK(!strcmp(cmd("XW_TRIG 6 R 100", NULL), "ERR xw_trig_args"));
      tick_us = 0; CHECK(!strcmp(cmd("XW_META OFF", NULL), "OK")); }

    printf("sdr-xw host test ok: %d checks\n", checks);
    return 0;
}
