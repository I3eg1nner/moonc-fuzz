# Float literals differ from Float::from_uint64 by 1 ULP

### Description

Should integer and decimal literals in a `Float` context round directly to binary32? Both forms give the same result as conversion via `Double` for these two inputs.

| Input | Nearest binary32 and `Float::from_uint64` | Literal with or without `.0` | Difference |
|---|---:|---:|---:|
| A · `9007199791611905` | `5A000001` | **`5A000000`** | **−1 ULP** |
| B · `9007200865353727` | `5A000001` | **`5A000002`** | **+1 ULP** |

The [overloaded literals documentation](https://docs.moonbitlang.com/en/stable/language/fundamentals.html#overloaded-literals) lists both forms for `Float`. I couldn't find a rounding rule for them.

### Code

- Targets: wasm-gc, wasm, js, native

`moon.mod`

```text
name = "local/rounding"
```

`moon.pkg`

```text
import { "moonbitlang/core/float" }
pkgtype(kind: "executable")
```

`main.mbt`

```moonbit
fn show(n : UInt64, integer : Float, decimal : Float) -> Unit {
  let direct = @float.Float::from_uint64(n)
  let via_double = @float.Float::from_double(n.to_double())
  for x in [integer, decimal, direct, via_double] {
    println(x.reinterpret_as_uint().to_string(radix=16))
  }
}

fn main {
  show(9007199791611905UL, 9007199791611905, 9007199791611905.0)
  show(9007200865353727UL, 9007200865353727, 9007200865353727.0)
}
```

```sh
moon run . --target wasm-gc
```

### Environment

- moonc: v1.0.0-rc2+ca74ebe6d (2026-12-04)
- moon and moonrun: 0.1.20261207 (454d7df 2026-12-07)
- OS: Ubuntu 22.04.5 LTS, Linux x86_64
- Same output on all four targets

### Error output

The program exits successfully. Each input prints four binary32 bit patterns in hex, in order: integer literal, decimal literal, direct conversion, conversion via `Double`.

```text
5a000000
5a000000
5a000001
5a000000
5a000002
5a000002
5a000001
5a000002
```

### Notes

For comparison, these are the decimal literals used in a single-precision context. `N` stands for the digits of A or B.

| Toolchain | Source form | A | B |
|---|---|---:|---:|
| **MoonBit RC2** | `Float` parameter, `N.0` | **`5A000000`** | **`5A000002`** |
| GCC 11.4 (C) | `N.0f` | `5A000001` | `5A000001` |
| Clang 14 (C) | `N.0f` | `5A000001` | `5A000001` |
| Rust 1.98 | `N.0f32` | `5A000001` | `5A000001` |
| Go 1.26.11 | `float32` element, `N.0` | `5A000001` | `5A000001` |
| OpenJDK 17.0.20 | `N.0f` | `5A000001` | `5A000001` |

Integer initializers also give `5A000001` for both inputs in C and Go (`N`) and Java (`N` with the `L` suffix). Rust rejects a bare integer initializer for `f32`.

All six toolchains agree on explicit integer conversions. Both inputs give `5A000001` directly. Via binary64, A gives `5A000000` and B gives `5A000002`.
