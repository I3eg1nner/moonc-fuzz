/*
 * High-precision reference adapter for MoonBit @math comparisons, using the
 * system libmpfr when available. Original harness code; no MPFR source is
 * bundled. Higher-precision values are rounded to binary64 or binary32 only
 * for comparison with a documented ULP tolerance.
 */
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <gmp.h>
#include <mpfr.h>

static double bits_to_double(uint64_t bits) {
    double d;
    memcpy(&d, &bits, sizeof(d));
    return d;
}

static uint32_t float_to_bits(float f) {
    uint32_t u;
    memcpy(&u, &f, sizeof(u));
    return u;
}

static uint64_t double_to_bits(double d) {
    uint64_t u;
    memcpy(&u, &d, sizeof(u));
    return u;
}

static void put_result(const char *prec, const mpfr_t r) {
    if (prec[1] == '3') {
        uint32_t bits;
        if (mpfr_nan_p(r)) {
            bits = 0x7fc00000U;
        } else if (mpfr_inf_p(r)) {
            bits = 0x7f800000U | (mpfr_signbit(r) ? 0x80000000U : 0U);
        } else if (mpfr_zero_p(r)) {
            bits = mpfr_signbit(r) ? 0x80000000U : 0U;
        } else {
            float f = mpfr_get_flt(r, MPFR_RNDN);
            bits = float_to_bits(f);
        }
        printf("%08" PRIx32 "\n", bits);
    } else {
        uint64_t bits;
        if (mpfr_nan_p(r)) {
            bits = 0x7ff8000000000000ULL;
        } else if (mpfr_inf_p(r)) {
            bits = 0x7ff0000000000000ULL |
                (mpfr_signbit(r) ? 0x8000000000000000ULL : 0ULL);
        } else if (mpfr_zero_p(r)) {
            bits = mpfr_signbit(r) ? 0x8000000000000000ULL : 0ULL;
        } else {
            double d = mpfr_get_d(r, MPFR_RNDN);
            bits = double_to_bits(d);
        }
        printf("%016" PRIx64 "\n", bits);
    }
}

int main(int argc, char **argv) {
    if (argc > 1 && strcmp(argv[1], "--version") == 0) {
        puts(mpfr_get_version());
        return 0;
    }
    mpfr_set_default_prec(256);
    char line[256];
    while (fgets(line, sizeof(line), stdin) != NULL) {
        char prec[8], op[32];
        unsigned long long a = 0, b = 0;
        int n = sscanf(line, "%7s %31s %llx %llx", prec, op, &a, &b);
        if (n < 3) {
            puts("ERR");
            continue;
        }
        mpfr_t x, y, r;
        mpfr_init2(x, 256);
        mpfr_init2(y, 256);
        mpfr_init2(r, 256);
        mpfr_set_d(x, bits_to_double((uint64_t)a), MPFR_RNDN);
        mpfr_set_d(y, bits_to_double((uint64_t)b), MPFR_RNDN);

        int ok = 1;
        if (strcmp(op, "sin") == 0) mpfr_sin(r, x, MPFR_RNDN);
        else if (strcmp(op, "cos") == 0) mpfr_cos(r, x, MPFR_RNDN);
        else if (strcmp(op, "tan") == 0) mpfr_tan(r, x, MPFR_RNDN);
        else if (strcmp(op, "exp") == 0) mpfr_exp(r, x, MPFR_RNDN);
        else if (strcmp(op, "ln") == 0) mpfr_log(r, x, MPFR_RNDN);
        else if (strcmp(op, "log2") == 0) mpfr_log2(r, x, MPFR_RNDN);
        else if (strcmp(op, "log10") == 0) mpfr_log10(r, x, MPFR_RNDN);
        else if (strcmp(op, "pow") == 0) mpfr_pow(r, x, y, MPFR_RNDN);
        else if (strcmp(op, "hypot") == 0) mpfr_hypot(r, x, y, MPFR_RNDN);
        else if (strcmp(op, "cbrt") == 0) mpfr_cbrt(r, x, MPFR_RNDN);
        else if (strcmp(op, "sinh") == 0) mpfr_sinh(r, x, MPFR_RNDN);
        else if (strcmp(op, "cosh") == 0) mpfr_cosh(r, x, MPFR_RNDN);
        else if (strcmp(op, "tanh") == 0) mpfr_tanh(r, x, MPFR_RNDN);
        else if (strcmp(op, "asin") == 0) mpfr_asin(r, x, MPFR_RNDN);
        else if (strcmp(op, "acos") == 0) mpfr_acos(r, x, MPFR_RNDN);
        else if (strcmp(op, "atan") == 0) mpfr_atan(r, x, MPFR_RNDN);
        else if (strcmp(op, "atan2") == 0) mpfr_atan2(r, x, y, MPFR_RNDN);
        else if (strcmp(op, "expm1") == 0) mpfr_expm1(r, x, MPFR_RNDN);
        else if (strcmp(op, "ln_1p") == 0) mpfr_log1p(r, x, MPFR_RNDN);
        else ok = 0;

        if (!ok) {
            puts("ERR");
        } else {
            put_result(prec, r);
        }
        mpfr_clear(x);
        mpfr_clear(y);
        mpfr_clear(r);
    }
    return 0;
}
