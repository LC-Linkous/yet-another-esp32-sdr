#pragma once
/* Not part of upstream ESP-SDR. Copyright (C) 2026 LC Linkous. Licensed like the rest of ESP-SDR: GNU GPL
 * version 3 or (at your option) any later version. */
/* ya-esp32-sdr addition (XW_WHEN): choosing when a capture is taken, and tying
 * the clocks of several boards together with a wire.
 *
 *   XW_AT     capture when the board's clock reaches a given time
 *   XW_TRIG   capture when a pin sees an edge
 *   XW_EDGE   report the board's clock at the moment a pin sees an edge
 *   XW_PULSE  put a pulse on a pin and report the board's clock at its start
 *
 * A pin can be used only while the GPIO commands have it free (state Z), and
 * is given back in that state. Include after esp_timer.h, with vTaskDelay()
 * and burst_serial_stop_requested() in scope. See docs/protocol.md. */
#include <stdbool.h>
#include <stdint.h>
#include "burst_gpio.h"
#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_err.h"

#define XW_AT_MAX_AHEAD_US 10000000LL /* XW_AT refuses a time further away than this */
#define XW_WAIT_MAX_MS     60000u     /* longest wait for an edge */
#define XW_PULSE_MAX_US    100000u

/* Set once by the interrupt on the edge; 0 until then. The board's clock never reads 0 by the time a command runs. */
static volatile int64_t xw_edge_us;
static void IRAM_ATTR xw_edge_isr(void *arg) {
    (void)arg;
    if (!xw_edge_us) xw_edge_us = esp_timer_get_time();
}

static void xw_pin_release(unsigned pin) {
    const gpio_config_t off = {
        .pin_bit_mask = UINT64_C(1) << pin,
        .mode = GPIO_MODE_DISABLE,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&off);
}

/* Sleep while the time is far off, spin once it is near, so the return is within
 * a few microseconds of it. False if the host sent a byte meanwhile. */
static bool xw_wait_until(int64_t when) {
    int64_t now;
    while ((now = esp_timer_get_time()) < when) {
        if (when - now > 30000) {
            if (burst_serial_stop_requested()) return false;
            vTaskDelay(1);
        }
    }
    return true;
}

/* Wait for an edge on a free pin: rising with the pin pulled down, or falling
 * with it pulled up. Returns the board's clock at the edge, taken in the
 * interrupt, or -1 with *why set to TIMEOUT, STOPPED or NOPIN. */
static int64_t xw_wait_edge(unsigned pin, bool rising, unsigned timeout_ms, const char **why) {
    static bool service;
    const gpio_config_t in = {
        .pin_bit_mask = UINT64_C(1) << pin,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = rising ? GPIO_PULLUP_DISABLE : GPIO_PULLUP_ENABLE,
        .pull_down_en = rising ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE,
        .intr_type = rising ? GPIO_INTR_POSEDGE : GPIO_INTR_NEGEDGE,
    };
    *why = "NOPIN";
    if (!service) {
        esp_err_t e = gpio_install_isr_service(0);
        if (e != ESP_OK && e != ESP_ERR_INVALID_STATE) return -1; /* INVALID_STATE: something else installed it already */
        service = true;
    }
    xw_edge_us = 0;
    if (gpio_config(&in) != ESP_OK) return -1;
    if (gpio_isr_handler_add((gpio_num_t)pin, xw_edge_isr, NULL) != ESP_OK) {
        xw_pin_release(pin);
        return -1;
    }
    int64_t start = esp_timer_get_time(), rested = start, got;
    *why = NULL;
    while (!(got = xw_edge_us)) {
        int64_t now = esp_timer_get_time();
        if (now - start >= (int64_t)timeout_ms * 1000) {
            *why = "TIMEOUT";
            break;
        }
        if (now - rested >= 250000) { /* now and then: look for a byte from the host, and let the idle task run */
            if (burst_serial_stop_requested()) {
                *why = "STOPPED";
                break;
            }
            vTaskDelay(1);
            rested = now;
        }
    }
    gpio_isr_handler_remove((gpio_num_t)pin);
    xw_pin_release(pin);
    return got ? got : -1;
}

/* Drive a free pin low, then high for width_us, then give it back. Returns the board's clock just before it went high, or -1. */
static int64_t xw_pulse(unsigned pin, unsigned width_us) {
    const gpio_config_t out = {
        .pin_bit_mask = UINT64_C(1) << pin,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_set_level((gpio_num_t)pin, 0);
    if (gpio_config(&out) != ESP_OK) return -1;
    int64_t settle = esp_timer_get_time();
    while (esp_timer_get_time() - settle < 100) {
    } /* low for a moment first, so the far end sees one clean rise */
    int64_t at = esp_timer_get_time();
    gpio_set_level((gpio_num_t)pin, 1);
    while (esp_timer_get_time() - at < (int64_t)width_us) {
    }
    gpio_set_level((gpio_num_t)pin, 0);
    xw_pin_release(pin);
    return at;
}
