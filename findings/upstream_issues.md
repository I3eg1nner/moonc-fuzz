# Upstream issues

Submitted to `moonbitlang/moonbit-docs` on 2026-11-13 against
`moonc v0.10.20+65efd5b93`. Upstream titles and bodies are not copied here;
open the links for the current text. Status as of 2026-12-04 is below the table.

| Defect | Issue | Local PoC |
|---|---|---|
| F1 / F1b | [#1367](https://github.com/moonbitlang/moonbit-docs/issues/1367) | `poc/f1_moon_pkg_segv/`, `poc/f1b_pkg_map_segv/` |
| F2 / F2b | [#1365](https://github.com/moonbitlang/moonbit-docs/issues/1365) | `poc/f2_lex_escape_ice/`, `poc/f2b_zwsp_escape_t2_ice/` |
| F3 | [#1366](https://github.com/moonbitlang/moonbit-docs/issues/1366) | `poc/f3_parser_oom/` |
| F4 / F4b | [#1364](https://github.com/moonbitlang/moonbit-docs/issues/1364) | `poc/f4_invalid_utf8/`, `poc/f4b_invalid_utf8_2/` |
| F5 | [#1369](https://github.com/moonbitlang/moonbit-docs/issues/1369) | `poc/f5_prefix_plus/` |
| F6 | [#1368](https://github.com/moonbitlang/moonbit-docs/issues/1368) | `poc/f6_native_export_closure_min/` |
| P1 | [#1370](https://github.com/moonbitlang/moonbit-docs/issues/1370) | `poc/p1_fmt_interp/` |

## Status (2026-12-04)

- `#1364`, `#1365`, `#1366`, `#1367`, `#1368`, `#1369`, `#1376`: open.
- `#1370` (P1): closed as completed on 2026-12-04. Re-tested the same day:
  nightly `v1.0.0-rc1+83afb35d9-nightly` formats 512/1024/2048 interpolation
  segments in 4–6 ms (fixed), but the published `latest`
  `v1.0.0-rc1+3c0520448` (2026-11-26) still takes 130 ms / 1.61 s / 15.31 s
  (~9.5x for 1024→2048). See `p1_retest_1_0.md`.
- `#1372` (F10, LSP `format-nth` spin; not in the table above): closed as
  completed on 2026-12-04; the 1.0 replay no longer hangs
  (`findings/rebaseline_1_0.md`).
- `#1367` (F1): open. Stable 1.0 RC1 and the old 0.10.20 pin still SIGSEGV on
  F1/F1b; crash-stack dedup also isolated F1c (`parse_argument`, 100 B).
  Nightly 2026-12-04 returns rc 2 for F1/F1b/F1c, so the parser fix is in
  nightly but not in the published `latest`.
  See `poc/f1c_pkg_parse_argument_segv/`.

Issue bodies include the pinned toolchain, exact commands, observed exit codes,
and controls. They are consistent with the locally corrected claims:

- F1: 49 literals clean, 50 literals SIGSEGV; impact limited to explicit
  `moonc syncheck`.
- F4: 40 B file, not 22 B.
- F6: 10-line minimal package; diagnostic/tooling defect, not a miscompile.
- P1: two measured sizes; no asymptotic complexity class claimed. The 1.0
  stable re-test still shows ~9.5x; nightly 2026-12-04 is flat.
