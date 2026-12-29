#pragma once
/* ya-esp32-sdr additions (not part of upstream ESP-SDR): XW_HEALTH? and XW_LABEL.
 * Copyright (C) 2026 LC Linkous. Licensed like the rest of ESP-SDR: GNU GPL version 3 or (at your option) any later version.
 * See docs/protocol.md, "ya-esp32-sdr additions". */
#include <stdbool.h>
#include <stddef.h>

#define XW_HEALTH_VERSION 1
#define XW_LABEL_MAX 24

/* Writes "XW_HEALTH {...}\n" into out. The two counts come from the capture code. */
void xw_health_line(char *out, size_t size, unsigned long captures_sent, unsigned long send_failures);

/* A label is 1..XW_LABEL_MAX of A-Z a-z 0-9 . _ - and starts with a letter or digit. */
bool xw_label_valid(const char *text);
/* The stored label, "" when there is none. */
const char *xw_label_get(void);
/* Stores a valid label, or removes it when text is "". False when the flash refused. */
bool xw_label_set(const char *text);
