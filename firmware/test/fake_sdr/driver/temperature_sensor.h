// Stand-in for the PC test of firmware/sdr-xw.
#pragma once
#include "esp_system.h"
typedef struct { int range_min, range_max; } temperature_sensor_config_t;
typedef struct fake_tsens *temperature_sensor_handle_t;
#define TEMPERATURE_SENSOR_CONFIG_DEFAULT(min, max) { .range_min = min, .range_max = max }
esp_err_t temperature_sensor_install(const temperature_sensor_config_t *config, temperature_sensor_handle_t *out);
esp_err_t temperature_sensor_uninstall(temperature_sensor_handle_t h);
esp_err_t temperature_sensor_enable(temperature_sensor_handle_t h);
esp_err_t temperature_sensor_get_celsius(temperature_sensor_handle_t h, float *out);
