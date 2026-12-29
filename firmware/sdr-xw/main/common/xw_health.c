/* ya-esp32-sdr additions (not part of upstream ESP-SDR).
 * Copyright (C) 2026 LC Linkous. Licensed like the rest of ESP-SDR: GNU GPL version 3 or (at your option) any later version.
 *
 * XW_HEALTH?  one line about the board itself: why it last restarted, how long
 *             it has been up, the chip temperature, free memory and how many
 *             captures went out. Nothing here touches the receiver: the
 *             temperature sensor is read only when this command asks.
 * XW_LABEL    a short name kept in flash (NVS namespace "xw"), so that two
 *             boards of the same kind can say which is which. */
#include "xw_health.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs.h"
#include "soc/soc_caps.h"
#if SOC_TEMP_SENSOR_SUPPORTED
#include "driver/temperature_sensor.h"
#endif

static const char *reset_name(esp_reset_reason_t r) {
    switch (r) {
    case ESP_RST_POWERON: return "power-on";
    case ESP_RST_EXT: return "reset-pin";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "crash";
    case ESP_RST_INT_WDT: return "interrupt-watchdog";
    case ESP_RST_TASK_WDT: return "task-watchdog";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_DEEPSLEEP: return "deep-sleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    case ESP_RST_USB: return "usb";
    case ESP_RST_JTAG: return "jtag";
    case ESP_RST_EFUSE: return "efuse";
    case ESP_RST_PWR_GLITCH: return "power-glitch";
    case ESP_RST_CPU_LOCKUP: return "cpu-lockup";
    default: return "unknown";
    }
}

/* Tenths of a degree Celsius; false when this chip has no sensor or it would not start. */
static bool temperature_tenths(int *tenths) {
#if SOC_TEMP_SENSOR_SUPPORTED
    static temperature_sensor_handle_t sensor;
    static bool tried;
    if (!tried) {
        tried = true;
        temperature_sensor_config_t config = TEMPERATURE_SENSOR_CONFIG_DEFAULT(-10, 80);
        if (temperature_sensor_install(&config, &sensor) != ESP_OK)
            sensor = NULL;
        else if (temperature_sensor_enable(sensor) != ESP_OK) {
            temperature_sensor_uninstall(sensor);
            sensor = NULL;
        }
    }
    float celsius;
    if (!sensor || temperature_sensor_get_celsius(sensor, &celsius) != ESP_OK) return false;
    *tenths = (int)(celsius * 10.0f + (celsius < 0 ? -0.5f : 0.5f));
    return true;
#else
    (void)tenths;
    return false;
#endif
}

void xw_health_line(char *out, size_t size, unsigned long captures_sent, unsigned long send_failures) {
    esp_reset_reason_t reset = esp_reset_reason();
    char temp[16] = "null";
    int tenths;
    if (temperature_tenths(&tenths))
        snprintf(temp, sizeof(temp), "%s%d.%d", tenths < 0 ? "-" : "", (tenths < 0 ? -tenths : tenths) / 10,
                 (tenths < 0 ? -tenths : tenths) % 10);
    snprintf(out, size,
             "XW_HEALTH {\"v\":%u,\"reset\":\"%s\",\"reset_code\":%d,\"uptime_ms\":%" PRId64
             ",\"temp_c\":%s,\"heap_free\":%u,\"heap_min\":%u,\"captures_sent\":%lu,\"send_failures\":%lu,\"label\":\"%s\"}\n",
             (unsigned)XW_HEALTH_VERSION, reset_name(reset), (int)reset, esp_timer_get_time() / 1000, temp,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_DEFAULT),
             (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_DEFAULT), captures_sent, send_failures, xw_label_get());
}

bool xw_label_valid(const char *text) {
    size_t n = strlen(text);
    if (n < 1 || n > XW_LABEL_MAX) return false;
    for (size_t i = 0; i < n; i++) {
        char c = text[i];
        bool alnum = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
        if (!alnum && (i == 0 || (c != '.' && c != '_' && c != '-'))) return false;
    }
    return true;
}

static char label[XW_LABEL_MAX + 1];
static bool label_loaded;

const char *xw_label_get(void) {
    if (!label_loaded) {
        label_loaded = true;
        nvs_handle_t h;
        if (nvs_open("xw", NVS_READONLY, &h) == ESP_OK) {
            size_t size = sizeof(label);
            if (nvs_get_str(h, "label", label, &size) != ESP_OK || !xw_label_valid(label)) label[0] = '\0';
            nvs_close(h);
        }
    }
    return label;
}

bool xw_label_set(const char *text) {
    if (*text && !xw_label_valid(text)) return false;
    nvs_handle_t h;
    if (nvs_open("xw", NVS_READWRITE, &h) != ESP_OK) return false;
    esp_err_t e = *text ? nvs_set_str(h, "label", text) : nvs_erase_key(h, "label");
    if (!*text && e == ESP_ERR_NVS_NOT_FOUND) e = ESP_OK;
    if (e == ESP_OK) e = nvs_commit(h);
    nvs_close(h);
    if (e != ESP_OK) return false;
    snprintf(label, sizeof(label), "%s", text);
    label_loaded = true;
    return true;
}
