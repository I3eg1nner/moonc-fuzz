---
title: "ICE: js/debug link-core raises Not_found at In_channel.input_all from Js_printer.with_sloc"
labels: bug, ICE, moonc
tracker: moonbitlang/moonbit-docs (ice.md)
filed:
---

### Description

A single-file package (29 lines including blank lines) builds and prints `5`
on wasm, wasm-gc and native in both debug and release, but
`moon run . --target js` (debug) fails at link time with an internal compiler
error:

```
Oops, the compiler has encountered an unexpected situation.
...
Error: Not_found
```

With `OCAMLRUNPARAM=b` the exception is raised at
`Stdlib__In_channel.input_all` (`in_channel.ml`, line 151) and called from
`Moonc.Js_printer.with_sloc` (`moonc.ml`, line 555204), which is called from
`Moonc.Print_js.print_stmt`.

Changing one token — `|| false` to `&& false` in the condition — makes the
same package build and print `5` on all eight target/mode combinations.
Nothing else changes.

Expected: the package builds for js as it does for the other targets and
prints `5`, or the compiler reports a diagnostic. An ICE is not actionable
from a user package.

This is a link-stage tooling defect, not a miscompile: the failing link step
exits non-zero and leaves a truncated, unparsable `.js` file behind
(`_build/js/debug/build/js_debug_link_not_found.js`, 1719 bytes; `node --check`
reports `SyntaxError: Unexpected end of input`) instead of a runnable
artifact, and the other three targets print the expected value.

### Code

- Target: js, debug. (js/release fails differently, see Notes.)

`moon.mod`

```toml
name = "local/js_debug_link_not_found"
```

`moon.pkg`

```
pkgtype(kind: "executable")
```

`main.mbt`

```moonbit
fn[T] fold_int_array(a : Array[Int32], init : T, f : (T, Int32) -> T) -> T {
  let mut acc : T = init
  let mut i = 0
  while i < a.length() {
    acc = f(acc, a[i])
    i += 1
  }
  acc
}

fn case_0(p_b : Bool) -> Int32 {
  if (if p_b { true } else { (fn(f : Bool) -> Bool { f })(true) || false }) {
    ({
      let mut acc : Int32 = 5
      let mut i = 0
      let n = fold_int_array([0], ({
        let mut a : Int32 = 0
        while false { a = a }
        a
      }), fn(_x : Int32, _y : Int32) -> Int32 { -1 })
      while i < n { acc = acc; i += 1 }
      acc
    })
  } else { 0 }
}

fn main {
  println(case_0(true))
}
```

```sh
moon run . --target js
# rc 1, ICE (see below)

moon build --target js
# rc 255, same ICE
```

Control: replace `|| false` with `&& false`; `moon run . --target js` then
prints `5`.

### Environment

- moonc: v1.0.0-rc3+59b6157b9 (2026-12-22)
- moon and moonrun: 0.1.20261218 (6ec65ea 2026-12-18)
- OS: Ubuntu 22.04.5 LTS, Linux x86_64
- CPU Architecture: x86_64
- 3/3 reproductions on js/debug with a fresh `_build` each time; also with
  `moon build --target js` (rc 255) and with the source file renamed
- Not reproduced with moonc v0.10.20+65efd5b93 (moon 0.1.20261104) or
  v1.0.0-rc2+ca74ebe6d (moon 0.1.20261207): all eight target/mode
  combinations print `5`, for the reproducer and for the control, and
  `moon build --target js` exits 0. On these three versions it appears
  between rc2 and rc3.
- Still reproduced on the current nightly, moonc
  v1.0.0-rc3+c15c49a0e-nightly (2026-12-25, moon 0.1.20261224): js/debug
  fails 3/3 with `Not_found` raised at `Stdlib__In_channel.input_all` from
  `Moonc.Js_printer.with_sloc`; js/release fails at `Stdlib__Sys.getenv_opt`
  from `Moonc.Driver_util.link_core`; the other six combinations print `5`;
  the control prints `5` on all eight; `moon build --target js` exits 255.
  The `latest` channel currently serves the rc3 build above.
- dev builds: not tested

`moon version --all`

```
moon 0.1.20261218 (6ec65ea 2026-12-18) ~/.moon/bin/moon
moonc v1.0.0-rc3+59b6157b9 (2026-12-22) ~/.moon/bin/moonc
moonrun 0.1.20261218 (6ec65ea 2026-12-18) ~/.moon/bin/moonrun
```

### Error output

`OCAMLRUNPARAM=b moon run . --target js`:

```
Error: failed to link local/js_debug_link_not_found (js): ... moonc link-core ...
...
Oops, the compiler has encountered an unexpected situation.
This is a bug in the compiler.
A bug report containing the error description and relevant code would be
greatly appreciated. You can submit the bug report here:
  https://github.com/moonbitlang/moonbit-docs/issues/new?template=ice.md
Error: Not_found
Backtrace:
Raised by primitive operation at Stdlib__In_channel.input_all in file "in_channel.ml", line 151, characters 10-30
Called from Stdlib__In_channel.input_all in file "in_channel.ml", line 151, characters 10-30
...
Re-raised at Stdlib__Fun.protect in file "fun.ml", line 38, characters 6-52
Called from Moonc.Js_printer.with_sloc in file "moonc.ml", line 555204, characters 7-101
Called from Moonc.Print_js.print_stmt.(fun) in file "moonc.ml", line 555351, characters 12-33
...
Compiler args: ... moonc link-core ... -target js -g -O0 -source-map
moonc version: v1.0.0-rc3+59b6157b9
```

### Notes

- In js/release the same program fails with a different ICE: `Not_found`
  raised at `Stdlib__Sys.getenv_opt` from `Moonc.Driver_util.link_core`. On
  this toolchain the minimal sample from issue #1416
  (<https://github.com/moonbitlang/moonbit-docs/issues/1416>) fails in
  js/release at the same two frames (3/3); the debug failure above has a
  different raise site. That sample currently prints `2` on 7 of 8
  configurations and still fails in js/release.
- The program was reduced from a generated test program. Each of the following
  is required for the js/debug ICE (this is what was tested, not a claim of
  completeness); removing any one of them stops it:
  - the condition is itself an `if` expression whose else-branch holds the
    `||` (using only that else-branch, or `p_b` alone, prints `5`);
  - the `||` has a constant right operand (`false` and `true` both reproduce;
    `|| p_b` and `&& false` do not);
  - the outer loop's bound comes from a call that folds over an array (a
    literal bound does not reproduce; a named function instead of the closure,
    and a fold specialized to `Int32`, both still reproduce);
  - the fold's initial value is a block containing a `while` loop (a plain
    block does not reproduce; the loop body does not have to assign anything);
  - the outer `while` loop exists (its body does not have to assign the
    accumulator);
  - the function is called from `main`.

  Outcomes: the variants of the first four that stop the ICE print `5`.
  Removing the outer loop prints `5` once the then-unused `mut` on `acc` is
  dropped as well; with `mut` kept it does not compile (`unused_mut` is an
  error on this toolchain). With `case_0` no longer called from `main` the
  package builds and prints nothing.
- This report does not claim a root cause; it does not say what `with_sloc` is
  reading.
