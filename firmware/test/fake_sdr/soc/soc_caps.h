// Stand-in for the PC test of firmware/sdr-xw. Build with -DXW_TEST_NO_TSENS for a chip without a temperature sensor.
#pragma once
#ifndef XW_TEST_NO_TSENS
#define SOC_TEMP_SENSOR_SUPPORTED 1
#endif
