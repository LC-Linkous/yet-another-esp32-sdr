// Stand-in for the PC test of firmware/sdr-xw.
#pragma once
#include <stddef.h>
#include <stdint.h>
#define MALLOC_CAP_DEFAULT 1u
size_t heap_caps_get_free_size(uint32_t caps);
size_t heap_caps_get_minimum_free_size(uint32_t caps);
