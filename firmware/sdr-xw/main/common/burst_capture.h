/* Modified from ESP-SDR (github.com/ESPARGOS/esp-sdr at 3ab3b65) by the yet-another-esp32-sdr project, December 2026. The changes are listed in CHANGES.md at the top of this source tree. */
#pragma once
/* Packing and sending a snapshot in IQ_BUFFER, shared by the burst receivers.
 * Include after defining IQ_BUFFER and send_bytes(). The packers work in place:
 * each output format is no larger than the 32-bit words it replaces. */
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include "esp_rom_crc.h"

static size_t packed_size(unsigned n) {
    return (n * 20u + 7u) / 8u;
}

/* IQ10 (CAP20): two complete samples occupy five bytes, an odd tail three. */
static void pack_iq(unsigned n) {
    uint8_t *p = (uint8_t *)IQ_BUFFER;
    for (unsigned j = 0; j < n; j += 2, p += 5) {
        uint32_t a = IQ_BUFFER[j] & 0xfffffu;
        uint32_t b = j + 1 < n ? IQ_BUFFER[j + 1] & 0xfffffu : 0;
        p[0] = a;
        p[1] = a >> 8;
        p[2] = (a >> 16) | (b << 4);
        if (j + 1 < n) {
            p[3] = b >> 4;
            p[4] = b >> 12;
        }
    }
}

/* IQ8 (CAP16): signed I then Q, the upper eight bits of each 10-bit field. */
static void pack_iq8(unsigned n) {
    uint8_t *p = (uint8_t *)IQ_BUFFER;
    for (unsigned j = 0; j < n; j++) {
        uint32_t w = IQ_BUFFER[j];
        p[2 * j] = (w >> 2) & 255;
        p[2 * j + 1] = (w >> 12) & 255;
    }
}

/* Format 16 = IQ8, 20 = IQ10, anything else = raw 32-bit words. */
static size_t wire_size(unsigned n, unsigned format) {
    return format == 16 ? n * 2 : format == 20 ? packed_size(n) : n * 4;
}

/* ya-esp32-sdr addition (XW_META): when a client has asked for it, the DATA line
 * also reports when the capture finished and which gain indices it was taken
 * at. Off after power-up and after INFO, so a client that does not know about
 * it sees exactly the upstream protocol. See docs/protocol.md. */
#ifdef ESP_PLATFORM
#include "esp_timer.h"
#define xw_now_us() esp_timer_get_time()
#else /* upstream's tests compile this file on a PC, without ESP-IDF: no clock, and nothing below is switched on */
#define xw_now_us() ((int64_t)0)
#endif
#define XW_META_VERSION 2
static bool xw_meta;
/* ya-esp32-sdr addition (XW_HEALTH?): how many captures went out whole, and how many did not. */
static unsigned long xw_captures_sent, xw_send_failures;

/* ya-esp32-sdr addition (XW_GATE): while a gate is running, a capture is looked
 * at here and only sent if it holds a signal; the command in burst_commands.h
 * then simply captures again. Every fourth sample is looked at: a packet
 * lasts thousands of samples, and the look has to cost less than the capture.
 * See docs/protocol.md. */
#define XW_GATE_STRIDE 4u
#define XW_GATE_MAG 1u  /* a sample counts when |I| or |Q| reaches the level (10-bit units, 1..511) */
#define XW_GATE_FLAG 2u /* a sample counts when bit 27 is set: seen only while a signal arrives */
static struct {
    bool active, hit, rise;
    unsigned test, level, count;
    unsigned attempts, hits, best, peak;
    int64_t start_us;
} xw_gate;

/* True when the capture in IQ_BUFFER passes the gate. Updates hits, best and peak. */
static bool xw_gate_look(unsigned n) {
    unsigned hits = 0, early = 0, peak = 0, lead = n / 8;
    for (unsigned j = 0; j < n; j += XW_GATE_STRIDE) {
        uint32_t w = IQ_BUFFER[j];
        int i = (int)((w & 1023u) ^ 512u) - 512, q = (int)(((w >> 10) & 1023u) ^ 512u) - 512;
        unsigned a = (unsigned)(i < 0 ? -i : i), b = (unsigned)(q < 0 ? -q : q), m = a > b ? a : b;
        if (m > peak) peak = m;
        if (xw_gate.test == XW_GATE_FLAG ? (w >> 27) & 1u : m >= xw_gate.level) {
            hits++;
            if (j < lead) early++;
        }
    }
    xw_gate.hits = hits;
    if (hits > xw_gate.best) xw_gate.best = hits;
    if (peak > xw_gate.peak) xw_gate.peak = peak;
    /* RISE: nothing in the first eighth, so the signal began inside this capture. */
    return hits >= xw_gate.count && !(xw_gate.rise && early);
}

/* Pack n captured samples and send "DATA <n> <crc32> <us>" plus the payload. */
static bool burst_send_capture(unsigned n, unsigned format, uint32_t elapsed_us) {
    if (xw_gate.active) {
        xw_gate.hit = xw_gate_look(n);
        if (!xw_gate.hit) return true; /* nothing in it: not sent, and not an error */
        char g[96];
        snprintf(g, sizeof(g), "XW_GATE HIT %u %" PRId64 " %u %u\n", xw_gate.attempts,
                 xw_now_us() - xw_gate.start_us, xw_gate.hits, xw_gate.peak);
        if (!send_bytes(g, strlen(g))) {
            xw_send_failures++;
            return false;
        }
    }
    /* Taken before packing: the IQ8 and IQ10 formats drop bits 20..27 of each
     * word. Bits 20..26 are the gain index that was active for the sample.
     * Bit 27 is set on some samples while a signal is arriving (measured on
     * the C3, C5 and S3: never in a quiet capture, and the other seven bits
     * then still read as a valid index); it is counted, not interpreted. */
    int64_t xw_done_us = xw_now_us();
    unsigned xw_first = 0, xw_min = 127, xw_max = 0, xw_changes = 0, xw_flagged = 0;
    if (xw_meta) {
        unsigned previous = (IQ_BUFFER[0] >> 20) & 127u;
        xw_first = previous;
        for (unsigned j = 0; j < n; j++) {
            unsigned b = (IQ_BUFFER[j] >> 20) & 255u, g = b & 127u;
            if (b & 128u) xw_flagged++;
            if (g < xw_min) xw_min = g;
            if (g > xw_max) xw_max = g;
            if (g != previous) xw_changes++;
            previous = g;
        }
    }
    size_t bytes = wire_size(n, format);
    if (format == 16)
        pack_iq8(n);
    else if (format == 20)
        pack_iq(n);
    uint32_t crc = esp_rom_crc32_le(0, (const uint8_t *)IQ_BUFFER, bytes);
    char h[160];
    if (xw_meta)
        snprintf(h, sizeof(h), "DATA %u %08" PRIx32 " %" PRIu32 " XW%u %" PRId64 " %u %u %u %u %u\n", n, crc, elapsed_us,
                 (unsigned)XW_META_VERSION, xw_done_us, xw_first, xw_min, xw_max, xw_changes, xw_flagged);
    else
        snprintf(h, sizeof(h), "DATA %u %08" PRIx32 " %" PRIu32 "\n", n, crc, elapsed_us);
    bool sent = send_bytes(h, strlen(h)) && send_bytes(IQ_BUFFER, bytes);
    if (sent)
        xw_captures_sent++;
    else
        xw_send_failures++;
    return sent;
}
