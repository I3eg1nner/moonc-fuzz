# F1c: `parse_argument` SIGSEGV on a malformed `moon.pkg`

Discovered 2026-12-05 while adding faulting-stack hashes to crash signatures.
The old `crash|SIG|rc=-11` signature merged this with F1; it is a distinct
crash site (different top frame), so it stayed hidden until the signature
included the backtrace.

Input: 100 B, sha1 `8ae80d5237abb9b02ca69a685fbc1fc547f9e2f9`.  The original
fuzz input was 124 B, sha1 `5788bd2b657dbeeec5478ab4145fb63a60277f9d`.

```bash
cd poc/f1c_pkg_parse_argument_segv
moonc syncheck moon.pkg
```

## Observed

| toolchain | result |
|---|---|
| `latest` 1.0 RC1, `v1.0.0-rc1+3c0520448` (2026-11-26) | 3/3 SIGSEGV, rc 139, `parse_argument_66709` |
| old pin, `v0.10.20+65efd5b93` | 3/3 SIGSEGV, rc 139, `parse_argument_72906` |
| nightly `v1.0.0-rc1+83afb35d9-nightly` (2026-12-04) | 3/3 rc 2, normal parse error (fixed) |

gdb stack on 1.0 RC1:

```text
#0  camlMoonc__parse_argument_66709
#1  camlMoonc__loop_65528
#2  camlMoonc__fun_436636
#3  camlMoonc__surround_65471
#4  camlMoonc__fun_436746
#5  camlMoonc__parse_apply_66683
#6  camlMoonc__parse_statement_66782
#7  camlMoonc__loop_65528
```

## Relationship to F1

- Same surface: explicit `moonc syncheck moon.pkg`.
- Different top frame: F1 is `next_segment_head_65113`; F1c is
  `parse_argument_66709`.
- The nightly 2026-12-04 build fixes F1, F1b and F1c together (all return rc 2);
  the published `latest` stable and the old 0.10.20 pin still crash.
- This is therefore a distinct **crash site/witness** on stable, not a claim of
  a second independent root cause.  It is kept as a PoC so future dedup and
  regression work does not collapse it back into F1.
