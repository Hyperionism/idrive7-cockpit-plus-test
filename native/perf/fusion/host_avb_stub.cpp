// SPDX-License-Identifier: GPL-3.0-only
#include "fake_va.h"

// A solid-colour sample correctly triggers the service's blank-map guard.
namespace {
struct Pattern {
    Pattern() { fake_va::patterned = true; }
} pattern;
}
extern "C" {
void *ias_avbbridge_create_receiver(const char *, const char *) { return nullptr; }
int ias_avbbridge_register_H264_cb(void *, void (*)(void *, const void *, void *), void *) { return 0; }
void ias_avbbridge_destroy_receiver(void *) {}
}
