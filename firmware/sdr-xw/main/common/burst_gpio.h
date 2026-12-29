/* Modified from ESP-SDR (github.com/ESPARGOS/esp-sdr at 3ab3b65) by the yet-another-esp32-sdr project, December 2026. The changes are listed in CHANGES.md at the top of this source tree. */
#pragma once
#include <stdbool.h>

/* Initialize once after the radio and transports have claimed their pins. */
void burst_gpio_init(void);
/* Dispatch after the receiver's serial ownership check, between captures. */
bool burst_gpio_command(const char *line);
/* ya-esp32-sdr addition (XW_WHEN): true when the pin is one the GPIO commands manage and they have it in state Z (not in use). */
bool burst_gpio_free(unsigned pin);
