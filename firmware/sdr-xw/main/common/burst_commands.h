/* Modified from ESP-SDR (github.com/ESPARGOS/esp-sdr at 3ab3b65) by the yet-another-esp32-sdr project, December 2026. The changes are listed in CHANGES.md at the top of this source tree. */
#pragma once
/* Commands that every snapshot receiver answers the same way. Include after
 * defining BURST_ID (e.g. "C3SDR"), BURST_MAX_RATE (highest CAP rate code),
 * IQ_WORDS, and providing frequency_mhz, rx_ready, frequency_valid(), prepare_rx(),
 * reply() and capture(samples, rate, format). See docs/protocol.md. */
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "rx_tuning.h"
#ifdef ESP_PLATFORM /* ya-esp32-sdr additions: built for a chip only. Upstream's tests compile this file on a PC without them. */
#include "xw_health.h"
#include "xw_when.h"
#define XW_COMMANDS 1
#endif

/* Returns true if the line was one of these commands (answered or rejected). */
static bool burst_common_command(char *line) {
    unsigned n, rate, format, repeats;
    char extra;
    uint64_t nonce;
    bool iq8 = false;
    /* CAP16 is CAP20's capture packed as 8-bit I/Q. */
    if (!strncmp(line, "CAP16 ", 6)) {
        memcpy(line, "CAP20", 5);
        iq8 = true;
    }
    if (!strcmp(line, "TRANSPORT?")) {
        char answer[64];
        snprintf(answer, sizeof(answer), "TRANSPORT %s %u\n",
                 burst_serial_port() == BURST_SERIAL_UART ? "UART" : "USB", burst_serial_baud());
        reply(answer);
    } else if (sscanf(line, "SYNC %" SCNu64 " %c", &nonce, &extra) == 1) {
        char answer[48];
        snprintf(answer, sizeof(answer), "SYNC %" PRIu64 "\n", nonce);
        reply(answer);
    }
#ifdef XW_COMMANDS
    else if (!strcmp(line, "XW_META?")) {
        /* ya-esp32-sdr addition: state, then the version of the extended DATA line. */
        char answer[32];
        snprintf(answer, sizeof(answer), "XW_META %u %u\n", xw_meta ? 1u : 0u, (unsigned)XW_META_VERSION);
        reply(answer);
    } else if (!strcmp(line, "XW_META ON") || !strcmp(line, "XW_META OFF")) {
        xw_meta = line[9] == 'N';
        reply("OK\n");
    } else if (!strcmp(line, "XW_TIME?")) {
        /* The clock the extended DATA line reports: microseconds since power-up. */
        char answer[40];
        snprintf(answer, sizeof(answer), "XW_TIME %" PRId64 "\n", esp_timer_get_time());
        reply(answer);
    } else if (!strncmp(line, "XW_GATE ", 8)) {
        /* ya-esp32-sdr addition: capture again and again without sending, and send
         * the first capture that holds a signal. Ends on that capture, on the time
         * limit, or on any byte from the host. */
        unsigned ms, level, count;
        char test[8], option[8];
        int fields = sscanf(line, "XW_GATE %u %u %u %u %7s %u %u %7s %c", &n, &rate, &format, &ms, test, &level, &count,
                            option, &extra);
        bool mag = fields >= 7 && !strcmp(test, "MAG"), flag = fields >= 7 && !strcmp(test, "FLAG");
        if ((fields != 7 && !(fields == 8 && !strcmp(option, "RISE"))) || n < 256 || n > IQ_WORDS ||
            rate > BURST_MAX_RATE || (format != 16 && format != 20) || ms < 1 || ms > 60000 || (!mag && !flag) ||
            (mag && (level < 1 || level > 511)) || (flag && level != 0) || count < 1 ||
            count > n / XW_GATE_STRIDE) {
            reply("ERR xw_gate_args\n");
        } else {
            memset(&xw_gate, 0, sizeof(xw_gate));
            xw_gate.active = true;
            xw_gate.rise = fields == 8;
            xw_gate.test = mag ? XW_GATE_MAG : XW_GATE_FLAG;
            xw_gate.level = level;
            xw_gate.count = count;
            xw_gate.start_us = esp_timer_get_time();
            int64_t rested = xw_gate.start_us;
            const char *end = NULL;
            while (!end) {
                xw_gate.attempts++;
                if (!capture(n, rate, format) || xw_gate.hit) break; /* an error has been reported; a hit has been sent */
                int64_t now = esp_timer_get_time();
                if (now - xw_gate.start_us >= (int64_t)ms * 1000)
                    end = "TIMEOUT";
                else if (burst_serial_stop_requested())
                    end = "STOPPED";
                else if (now - rested >= 250000) {
                    vTaskDelay(1); /* let the idle task run: one tick in 250 ms */
                    rested = now;
                }
            }
            xw_gate.active = false;
            if (end) {
                char answer[96];
                snprintf(answer, sizeof(answer), "XW_GATE %s %u %" PRId64 " %u %u\n", end, xw_gate.attempts,
                         esp_timer_get_time() - xw_gate.start_us, xw_gate.best, xw_gate.peak);
                reply(answer);
            }
        }
    } else if (!strncmp(line, "XW_AT ", 6)) {
        /* ya-esp32-sdr addition: one capture, started when the board's clock (XW_TIME?) reaches a time. A time
         * already past starts it at once; the capture's own header says when it was really taken. */
        int64_t when;
        if (sscanf(line, "XW_AT %" SCNd64 " %u %u %u %c", &when, &n, &rate, &format, &extra) != 4 || n < 256 ||
            n > IQ_WORDS || rate > BURST_MAX_RATE || (format != 16 && format != 20) ||
            when - esp_timer_get_time() > XW_AT_MAX_AHEAD_US)
            reply("ERR xw_at_args\n");
        else {
            /* The receiver is made ready before the wait, not after it. capture() makes it ready too, and where
             * that means work (the first capture after a retune, or a calibration gone stale: milliseconds) the
             * capture would begin that much after the time asked for. Done here, capture() finds nothing to do. */
            prepare_rx();
            if (!xw_wait_until(when))
                reply("XW_AT STOPPED\n");
            else
                capture(n, rate, format);
        }
    } else if (!strncmp(line, "XW_TRIG ", 8)) {
        /* ya-esp32-sdr addition: one capture, started by an edge on a pin. The capture comes first (nothing is
         * sent between the edge and the capture), then a line with the board's clock at the edge. */
        unsigned pin, ms;
        char edge;
        if (sscanf(line, "XW_TRIG %u %c %u %u %u %u %c", &pin, &edge, &ms, &n, &rate, &format, &extra) != 6 ||
            (edge != 'R' && edge != 'F') || ms < 1 || ms > XW_WAIT_MAX_MS || n < 256 || n > IQ_WORDS ||
            rate > BURST_MAX_RATE || (format != 16 && format != 20) || !burst_gpio_free(pin)) {
            reply("ERR xw_trig_args\n");
        } else {
            const char *why;
            prepare_rx(); /* before the wait, as for XW_AT: nothing but the capture's own start lies between the edge and the samples */
            int64_t at = xw_wait_edge(pin, edge == 'R', ms, &why);
            char answer[48];
            if (at < 0) {
                snprintf(answer, sizeof(answer), "XW_TRIG %s\n", why);
            } else {
                capture(n, rate, format);
                snprintf(answer, sizeof(answer), "XW_TRIG EDGE %" PRId64 "\n", at);
            }
            reply(answer);
        }
    } else if (!strncmp(line, "XW_EDGE ", 8)) {
        /* ya-esp32-sdr addition: the board's clock at an edge on a pin. With XW_PULSE on another board and a wire
         * between the two pins, this ties the two clocks together. */
        unsigned pin, ms;
        char edge;
        if (sscanf(line, "XW_EDGE %u %c %u %c", &pin, &edge, &ms, &extra) != 3 || (edge != 'R' && edge != 'F') ||
            ms < 1 || ms > XW_WAIT_MAX_MS || !burst_gpio_free(pin)) {
            reply("ERR xw_edge_args\n");
        } else {
            const char *why;
            int64_t at = xw_wait_edge(pin, edge == 'R', ms, &why);
            char answer[48];
            if (at < 0)
                snprintf(answer, sizeof(answer), "XW_EDGE %s\n", why);
            else
                snprintf(answer, sizeof(answer), "XW_EDGE %" PRId64 "\n", at);
            reply(answer);
        }
    } else if (!strncmp(line, "XW_PULSE ", 9)) {
        unsigned pin, width;
        if (sscanf(line, "XW_PULSE %u %u %c", &pin, &width, &extra) != 2 || width < 10 || width > XW_PULSE_MAX_US ||
            !burst_gpio_free(pin)) {
            reply("ERR xw_pulse_args\n");
        } else {
            int64_t at = xw_pulse(pin, width);
            char answer[48];
            if (at < 0)
                snprintf(answer, sizeof(answer), "ERR xw_pulse_pin\n");
            else
                snprintf(answer, sizeof(answer), "XW_PULSE %" PRId64 "\n", at);
            reply(answer);
        }
    } else if (!strcmp(line, "XW_HEALTH?")) {
        /* ya-esp32-sdr addition: the board's own state. Does not touch the receiver. */
        static char answer[352]; /* static: the command task's stack is small */
        xw_health_line(answer, sizeof(answer), xw_captures_sent, xw_send_failures);
        reply(answer);
    } else if (!strcmp(line, "XW_LABEL?")) {
        char answer[XW_LABEL_MAX + 16];
        snprintf(answer, sizeof(answer), "XW_LABEL %s\n", xw_label_get()[0] ? xw_label_get() : "-");
        reply(answer);
    } else if (!strncmp(line, "XW_LABEL ", 9)) {
        /* "XW_LABEL -" removes the label; a label cannot be "-" itself. */
        const char *text = !strcmp(line + 9, "-") ? "" : line + 9;
        if (*text && !xw_label_valid(text))
            reply("ERR xw_label_args\n");
        else
            reply(xw_label_set(text) ? "OK\n" : "ERR xw_label_store\n");
    }
#endif
    else if (!strcmp(line, "INFO")) {
        char answer[48];
#ifdef XW_COMMANDS
        xw_meta = false; /* a client that starts with INFO gets the upstream protocol */
#endif
        snprintf(answer, sizeof(answer), BURST_ID " 6 burst %u\n", (unsigned)IQ_WORDS);
        reply(answer);
    } else if (!strcmp(line, "RANGE?")) {
        char answer[64];
        snprintf(answer, sizeof(answer), "RANGE %u %u 1\n", RX_FREQ_MIN, RX_FREQ_MAX);
        reply(answer);
    } else if (sscanf(line, "FREQ %u %c", &n, &extra) == 1 && frequency_valid(n)) {
        frequency_mhz = n;
        rx_ready = false;
        prepare_rx();
        reply("OK\n");
    } else if (sscanf(line, "RXRUN %u %u %u %u %c", &n, &rate, &repeats, &format, &extra) == 4 && n >= 256 &&
               n <= IQ_WORDS && rate <= BURST_MAX_RATE && repeats > 0 && repeats <= 1000 &&
               (format == 16 || format == 20)) {
        /* A series of separate captures, with RF gaps during each transfer. */
        bool ok = true;
        for (unsigned j = 0; j < repeats && ok; j++) {
            ok = capture(n, rate, format);
            vTaskDelay(1);
        }
        if (ok) reply("END\n");
    } else if (((!strncmp(line, "CAP ", 4) && sscanf(line, "CAP %u %u %c", &n, &rate, &extra) == 2) ||
                (!strncmp(line, "CAP20 ", 6) && sscanf(line, "CAP20 %u %u %c", &n, &rate, &extra) == 2)) &&
               n >= 256 && n <= IQ_WORDS && rate <= BURST_MAX_RATE) {
        capture(n, rate, !strncmp(line, "CAP20 ", 6) ? (iq8 ? 16 : 20) : 0);
    } else
        return false;
    return true;
}
