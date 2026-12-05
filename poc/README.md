# PoC index

All findings are against the same pinned toolchain:

```
moon 0.1.20261104 (940aa18 2026-11-04)
moonc v0.10.20+65efd5b93 (2026-11-05)
moonrun 0.1.20261104
```

Set `MOONC`/`MOON`/`MOONFMT` or use `$HOME/.moon/bin/...`.

| ID | PoC | canonical command | expected |
|---|---|---|---|
| F1 | [`f1_moon_pkg_segv/`](f1_moon_pkg_segv/) | `moonc syncheck moon.pkg` | SIGSEGV, rc 139 |
| F1b | [`f1b_pkg_map_segv/`](f1b_pkg_map_segv/) | `moonc syncheck moon.pkg` | SIGSEGV, same top frames as F1 |
| F1c | [`f1c_pkg_parse_argument_segv/`](f1c_pkg_parse_argument_segv/) | `moonc syncheck moon.pkg` | SIGSEGV, rc 139, top frame `parse_argument`; nightly returns rc 2 |
| F2 | [`f2_lex_escape_ice/`](f2_lex_escape_ice/) | `rm -rf _build && moon check` | rc 1, `Invalid_argument("Char.chr")` |
| F2b | [`f2b_zwsp_escape_t2_ice/`](f2b_zwsp_escape_t2_ice/) | build-package command in README | rc 199, `Char.chr` |
| F3 | [`f3_parser_oom/`](f3_parser_oom/) | `prlimit --as=6442450944 -- moonc syncheck cmd/main.mbt` | OOM / SIGABRT under cap |
| F4 | [`f4_invalid_utf8/`](f4_invalid_utf8/) | `moonc syncheck doc.mbt.md` | rc 199, `Basic_utf8_decode.MalFormed` |
| F4b | [`f4b_invalid_utf8_2/`](f4b_invalid_utf8_2/) | `moonc syncheck doc.mbt.md` | rc 199, same decoder exception class |
| F5 | [`f5_prefix_plus/`](f5_prefix_plus/) | `moonc syncheck u.mbt`; `moonfmt`; re-syncheck | 0; then rc 2 `E3001` |
| F6-min | [`f6_native_export_closure_min/`](f6_native_export_closure_min/) | `moon build --target native` | rc 255, export-closure ICE |
| F6 | [`f6_native_export_closure/`](f6_native_export_closure/) | `scripts/fetch_assets.sh`, then native test | rc 1, same signature |
| F7 | [`f7_valtype_array_ice/`](f7_valtype_array_ice/) | `moon run repro.mbt --target native` | native debug link ICE, `lower_array_make` |
| F8 | [`f8_async_raise_ice/`](f8_async_raise_ice/) | `moon test --target js` (also wasm/native) | `link-core` assertion after async suspension |
| F9 | [`f9_native_v128_stub_ice/`](f9_native_v128_stub_ice/) | `moon test --target native` | native debug stub-wrapper ICE for `V128` |
| F10 | [`f10_lsp_format_nth_hang/`](f10_lsp_format_nth_hang/) | `python3 replay.py hang.json` | LSP `format-nth` never returns, 100% CPU |
| F11 | [`f11_lsp_scalar_params_deadlock/`](f11_lsp_scalar_params_deadlock/) | `python3 replay.py hang_null.json 3` | LSP deadlocks on any request with scalar `params` (`null`/number/string/bool) |
| F12 | [`f12_lsp_frame_wedge/`](f12_lsp_frame_wedge/) | `python3 replay.py array` | one unparsable frame wedges the LSP stdio loop permanently (also `bom`) |
| F13 | [`f13_fmt_nested_minus/`](f13_fmt_nested_minus/) | `moonfmt main.mbt -o f.mbt`; `moon run f.mbt` | formatter emits `--2147483648`; formatted file fails `E4095` |
| P1 | [`p1_fmt_interp/`](p1_fmt_interp/) | `./generate.sh 2048` then 5x `moonfmt` | ~10x per doubling |

Run all local PoCs:

```
./scripts/reproduce_all.sh
```

F6's 12 MB third-party package is intentionally **not committed**; fetch it
with `scripts/fetch_assets.sh` (uses `moon add WeiR-h/moonldif@0.7.6`).


## Open upstream defects reproduced here

F7–F12 are **not** part of the original F1–F6 set.  They reproduce open
upstream reports on the pinned toolchain and are kept as regression evidence:

- F7 matches [#1322](https://github.com/moonbitlang/moonbit-docs/issues/1322)
  (`lower_array_make` / `uninitialized non-null GC ref arrays are not lowered`).
- F8 matches [#1340](https://github.com/moonbitlang/moonbit-docs/issues/1340)
  (`link-core` assertion when an async function calls a `raise?` parameter
  after a suspension).
- F9 matches [#1344](https://github.com/moonbitlang/moonbit-docs/issues/1344)
  (`finish_stub_wrapper_shell` for an `extern "C"` taking `V128`).

F7/F8/F9 are compiler/link-time crashes, not claims of miscompilation. F10,
F11 and F12 are LSP-level failures whose oracle is a timeout or a missing
response, not a crash signature:

- F10 matches [#1372](https://github.com/moonbitlang/moonbit-docs/issues/1372)
  (`moon-lsp` `format-nth` hangs at 100% CPU when the last block has no
  trailing newline).
- F11 and F12 are the same defect with two decoder entry points: an exception
  raised while converting an input frame escapes `Lsp__Io.Make.read`, after
  which the process stays alive at ~0% CPU, stdout stays open (not EOF), and
  later complete requests are never read. F11 raises `invalid structured
  value` in `Jsonrpc.Packet.t_of_fields` when `params` is a JSON scalar; F12
  raises `invalid packet` in `Jsonrpc.Packet.t_of_yojson` for a non-object
  body such as `[1,2]`, or `content length absent` in
  `Lsp__Io.Make.read_header` for a UTF-8 BOM. Upstream coverage is
  [#1376](https://github.com/moonbitlang/moonbit-docs/issues/1376) (both
  entry points, one defect); a dependency-level report exists at
  [ocaml-lsp#1330](https://github.com/ocaml/ocaml-lsp/issues/1330).

Independent Codex runs (three repeats each, with negative controls) are
archived in `findings/codex_open_ice_review.md` (F7–F9) and
`findings/codex_lsp_review.md` (F10–F12). The former also corrected the F9
README claim about `moon test --build-only`.

F13 is a **new local candidate**, not an upstream issue: `moonfmt` turns
`-(-2147483648)` into `--2147483648`, and the formatted file no longer
typechecks (`E4095`). It is 3/3 reproducible on the pin, but it is not yet
triaged as independent of F5 (unary plus → `~+`). See
[`findings/fmt_nested_minus.md`](../findings/fmt_nested_minus.md).

They are excluded from `scripts/reproduce_all.sh` because that script asserts the
expected F1–F6 behavior; run the commands in each PoC README directly.
