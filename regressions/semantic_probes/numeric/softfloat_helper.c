/*
 * Batch adapter for Berkeley SoftFloat 3e, used only by the numeric semantic
 * probe as an independent reference. This file is original harness code; the
 * SoftFloat sources are fetched separately into a temporary cache and are not
 * part of this repository.
 */
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "softfloat.h"

static float32_t mk32(uint32_t bits) {
    float32_t x;
    x.v = bits;
    return x;
}

static float64_t mk64(uint64_t bits) {
    float64_t x;
    x.v = bits;
    return x;
}

static void put32(uint32_t bits) {
    printf("%08" PRIx32 "\n", bits);
}

static void put64(uint64_t bits) {
    printf("%016" PRIx64 "\n", bits);
}

int main(void) {
    char line[256];
    softfloat_roundingMode = softfloat_round_near_even;
    softfloat_detectTininess = softfloat_tininess_afterRounding;
    softfloat_exceptionFlags = 0;

    while (fgets(line, sizeof(line), stdin) != NULL) {
        char op[48];
        unsigned long long a = 0, b = 0, c = 0;
        int n = sscanf(line, "%47s %llx %llx %llx", op, &a, &b, &c);
        if (n < 2) {
            printf("ERR\n");
            continue;
        }
        uint32_t a32 = (uint32_t)a;
        uint32_t b32 = (uint32_t)b;
        uint32_t c32 = (uint32_t)c;
        uint64_t a64 = (uint64_t)a;
        uint64_t b64 = (uint64_t)b;
        uint64_t c64 = (uint64_t)c;
        softfloat_exceptionFlags = 0;

        if (strcmp(op, "f32_add") == 0) {
            put32(f32_add(mk32(a32), mk32(b32)).v);
        } else if (strcmp(op, "f32_sub") == 0) {
            put32(f32_sub(mk32(a32), mk32(b32)).v);
        } else if (strcmp(op, "f32_mul") == 0) {
            put32(f32_mul(mk32(a32), mk32(b32)).v);
        } else if (strcmp(op, "f32_div") == 0) {
            put32(f32_div(mk32(a32), mk32(b32)).v);
        } else if (strcmp(op, "f32_sqrt") == 0) {
            put32(f32_sqrt(mk32(a32)).v);
        } else if (strcmp(op, "f32_rem") == 0) {
            put32(f32_rem(mk32(a32), mk32(b32)).v);
        } else if (strcmp(op, "f32_mulAdd") == 0) {
            put32(f32_mulAdd(mk32(a32), mk32(b32), mk32(c32)).v);
        } else if (strcmp(op, "f64_add") == 0) {
            put64(f64_add(mk64(a64), mk64(b64)).v);
        } else if (strcmp(op, "f64_sub") == 0) {
            put64(f64_sub(mk64(a64), mk64(b64)).v);
        } else if (strcmp(op, "f64_mul") == 0) {
            put64(f64_mul(mk64(a64), mk64(b64)).v);
        } else if (strcmp(op, "f64_div") == 0) {
            put64(f64_div(mk64(a64), mk64(b64)).v);
        } else if (strcmp(op, "f64_sqrt") == 0) {
            put64(f64_sqrt(mk64(a64)).v);
        } else if (strcmp(op, "f64_rem") == 0) {
            put64(f64_rem(mk64(a64), mk64(b64)).v);
        } else if (strcmp(op, "f64_mulAdd") == 0) {
            put64(f64_mulAdd(mk64(a64), mk64(b64), mk64(c64)).v);
        } else if (strcmp(op, "f32_to_f64") == 0) {
            put64(f32_to_f64(mk32(a32)).v);
        } else if (strcmp(op, "f64_to_f32") == 0) {
            put32(f64_to_f32(mk64(a64)).v);
        } else if (strcmp(op, "i32_to_f32") == 0) {
            put32(i32_to_f32((int32_t)(int64_t)a64).v);
        } else if (strcmp(op, "u32_to_f32") == 0) {
            put32(ui32_to_f32((uint32_t)a64).v);
        } else if (strcmp(op, "i64_to_f32") == 0) {
            put32(i64_to_f32((int64_t)a64).v);
        } else if (strcmp(op, "u64_to_f32") == 0) {
            put32(ui64_to_f32(a64).v);
        } else if (strcmp(op, "i32_to_f64") == 0) {
            put64(i32_to_f64((int32_t)(int64_t)a64).v);
        } else if (strcmp(op, "u32_to_f64") == 0) {
            put64(ui32_to_f64((uint32_t)a64).v);
        } else if (strcmp(op, "i64_to_f64") == 0) {
            put64(i64_to_f64((int64_t)a64).v);
        } else if (strcmp(op, "u64_to_f64") == 0) {
            put64(ui64_to_f64(a64).v);
        } else {
            printf("ERR\n");
        }
    }
    return 0;
}
