///|
/// Emit one ASCII record: `R <id> <payload>`.
fn emit(id : String, payload : String) -> Unit {
  println("R " + id + " " + payload)
}

///|
fn hex4(code : Int32) -> String {
  let raw = code.to_string(radix=16)
  let mut out = ""
  let mut pad = 4 - raw.length()
  while pad > 0 {
    out = out + "0"
    pad -= 1
  }
  out + raw
}

///|
/// Encode a string as its UTF-16 code-unit length and exact code units.
/// This keeps newlines, combining marks and surrogate pairs unambiguous.
fn encode_utf16(s : String) -> String {
  let mut out = s.length().to_string() + ":"
  for unit in s.code_units() {
    out = out + hex4(unit.to_int())
  }
  out
}

///|
fn cmp_double(op : Int32, a : Double, b : Double) -> Bool {
  match op {
    0 => a < b
    1 => a <= b
    2 => a > b
    3 => a >= b
    4 => a == b
    _ => a != b
  }
}

///|
fn dcmp_direct(op : Int32, a : Double, b : Double) -> String {
  let result = cmp_double(op, a, b)
  result.to_string()
}

///|
fn dcmp_negated(op : Int32, a : Double, b : Double) -> String {
  let result = cmp_double(op, a, b)
  (!result).to_string()
}

///|
fn dcmp_branch(op : Int32, a : Double, b : Double) -> String {
  let mut out = 2
  if cmp_double(op, a, b) {
    out = 1
  }
  out.to_string()
}

///|
fn dcmp_loop(op : Int32, a : Double, b : Double) -> String {
  let mut count = 0
  while cmp_double(op, a, b) && count < 3 {
    count += 1
  }
  count.to_string()
}

///|
fn cmp_float(op : Int32, a : Float, b : Float) -> Bool {
  match op {
    0 => a < b
    1 => a <= b
    2 => a > b
    3 => a >= b
    4 => a == b
    _ => a != b
  }
}

///|
fn fcmp_direct(op : Int32, a : Float, b : Float) -> String {
  let result = cmp_float(op, a, b)
  result.to_string()
}

///|
fn fcmp_negated(op : Int32, a : Float, b : Float) -> String {
  let result = cmp_float(op, a, b)
  (!result).to_string()
}

///|
fn fcmp_branch(op : Int32, a : Float, b : Float) -> String {
  let mut out = 2
  if cmp_float(op, a, b) {
    out = 1
  }
  out.to_string()
}

///|
fn fcmp_loop(op : Int32, a : Float, b : Float) -> String {
  let mut count = 0
  while cmp_float(op, a, b) && count < 3 {
    count += 1
  }
  count.to_string()
}

///|
struct Labeled {
  text : String
  shows : Ref[Int32]
}

///|
impl Show for Labeled with fn output(self, logger) {
  self.shows.val += 1
  logger.write_string(self.text)
}

///|
fn next_labeled(evals : Ref[Int32], shows : Ref[Int32]) -> Labeled {
  evals.val += 1
  { text: evals.val.to_string(), shows: shows }
}

///|
fn observe_float_add() -> Unit {
  let exponents : Array[Int32] = [25, 64, 103, 126, 127, 128, 150, 200, 253]
  let mantissas : Array[Int32] = [0, 1, 0x7ffffe, 0x7fffff]
  let signs : Array[Int32] = [0, 1]
  let neighbors : Array[Int32] = [-1, 0, 1]
  for exp in exponents {
    for mantissa in mantissas {
      for base_sign in signs {
        for delta_sign in signs {
          for neighbor in neighbors {
            let base_int : Int32 =
              (base_sign << 31) | (exp << 23) | mantissa
            let delta_int : Int32 =
              (delta_sign << 31) | (((exp - 24) << 23) + neighbor)
            let a = @float.Float::reinterpret_from_uint(
              base_int.reinterpret_as_uint(),
            )
            let b = @float.Float::reinterpret_from_uint(
              delta_int.reinterpret_as_uint(),
            )
            let sum = a + b
            let id = "float.add." +
              exp.to_string() +
              "." +
              mantissa.to_string(radix=16) +
              "." +
              base_sign.to_string() +
              "." +
              delta_sign.to_string() +
              "." +
              neighbor.to_string()
            emit(id, sum.reinterpret_as_uint().to_string(radix=16))
          }
        }
      }
    }
  }
}

///|
fn observe_double_nan() -> Unit {
  let nan : Double = 0x7ff8000000000000UL.reinterpret_as_double()
  let negnan : Double = 0xfff8000000000000UL.reinterpret_as_double()
  let one : Double = 1.0
  let zero : Double = 0.0
  let labels : Array[String] = [
    "nan_one",
    "one_nan",
    "nan_nan",
    "negnan_one",
    "one_negnan",
    "one_zero",
  ]
  let lefts : Array[Double] = [nan, one, nan, negnan, one, one]
  let rights : Array[Double] = [one, nan, nan, one, negnan, zero]
  let ops : Array[String] = ["lt", "le", "gt", "ge", "eq", "ne"]
  for i in 0..<labels.length() {
    let a = lefts[i]
    let b = rights[i]
    for op in 0..<ops.length() {
      let base = "nan.dcmp." + labels[i] + "." + ops[op]
      emit(base + ".direct", dcmp_direct(op, a, b))
      emit(base + ".negated", dcmp_negated(op, a, b))
      emit(base + ".branch", dcmp_branch(op, a, b))
      emit(base + ".loop", dcmp_loop(op, a, b))
    }
  }
}

///|
fn observe_float_nan() -> Unit {
  let nan : Float = @float.Float::reinterpret_from_uint(0x7fc00000U)
  let one : Float = 1.0
  let labels : Array[String] = ["nan_one", "one_nan", "nan_nan"]
  let lefts : Array[Float] = [nan, one, nan]
  let rights : Array[Float] = [one, nan, nan]
  let ops : Array[String] = ["lt", "le", "gt", "ge", "eq", "ne"]
  for i in 0..<labels.length() {
    let a = lefts[i]
    let b = rights[i]
    for op in 0..<ops.length() {
      let base = "nan.fcmp." + labels[i] + "." + ops[op]
      emit(base + ".direct", fcmp_direct(op, a, b))
      emit(base + ".negated", fcmp_negated(op, a, b))
      emit(base + ".branch", fcmp_branch(op, a, b))
      emit(base + ".loop", fcmp_loop(op, a, b))
    }
  }
}

///|
fn observe_integer_radix() -> Unit {
  let radices : Array[Int32] = [2, 3, 5, 8, 10, 12, 16, 36]
  let i32_values : Array[Int32] = [
    0, 1, -1, 123456789, -123456789, 2147483647, -2147483647 - 1, 255, -255,
  ]
  for i in 0..<i32_values.length() {
    let value = i32_values[i]
    for radix in radices {
      let id = "int.radix.i32." + i.to_string() + "." + radix.to_string()
      emit(id, encode_utf16(value.to_string(radix=radix)))
    }
  }

  let u32_values : Array[UInt32] = [
    0U, 1U, 0xffffffffU, 0x80000000U, 123456789U, 0x12345678U,
  ]
  for i in 0..<u32_values.length() {
    let value = u32_values[i]
    for radix in radices {
      let id = "int.radix.u32." + i.to_string() + "." + radix.to_string()
      emit(id, encode_utf16(value.to_string(radix=radix)))
    }
  }

  let i64_values : Array[Int64] = [
    0L,
    1L,
    -1L,
    9223372036854775807L,
    -9223372036854775807L - 1L,
    1234567890123456789L,
    -1234567890123456789L,
    0x123456789abcdefL,
  ]
  for i in 0..<i64_values.length() {
    let value = i64_values[i]
    for radix in radices {
      let id = "int.radix.i64." + i.to_string() + "." + radix.to_string()
      emit(id, encode_utf16(value.to_string(radix=radix)))
    }
  }

  let u64_values : Array[UInt64] = [
    0UL,
    1UL,
    0xffffffffffffffffUL,
    0x8000000000000000UL,
    1234567890123456789UL,
    0x123456789abcdefUL,
  ]
  for i in 0..<u64_values.length() {
    let value = u64_values[i]
    for radix in radices {
      let id = "int.radix.u64." + i.to_string() + "." + radix.to_string()
      emit(id, encode_utf16(value.to_string(radix=radix)))
    }
  }
}

///|
fn observe_strings() -> Unit {
  let evals : Ref[Int32] = Ref(0)
  let shows : Ref[Int32] = Ref(0)
  let interp = "\{next_labeled(evals, shows)}|\{next_labeled(evals, shows)}|\{next_labeled(evals, shows)}"
  emit("str.interp.evals", evals.val.to_string())
  emit("str.interp.shows", shows.val.to_string())
  emit("str.interp.content", encode_utf16(interp))

  let evals2 : Ref[Int32] = Ref(0)
  let shows2 : Ref[Int32] = Ref(0)
  let mixed = "中\{next_labeled(evals2, shows2)}|\{next_labeled(evals2, shows2)}🙂"
  emit("str.interp.mixed.evals", evals2.val.to_string())
  emit("str.interp.mixed.shows", shows2.val.to_string())
  emit("str.interp.mixed.content", encode_utf16(mixed))

  let empty : String = ""
  let newline : String = "x\ny"
  let combining : String = "e\u{0301}"
  let emoji : String = "\u{1F642}"
  let with_empty = "\{empty}"
  let with_newline = "A\{newline}B"
  let with_combining = "C\{combining}D"
  let with_nonbmp = "前\{emoji}后"
  emit("str.unicode.empty", encode_utf16(with_empty))
  emit("str.unicode.newline", encode_utf16(with_newline))
  emit("str.unicode.combining", encode_utf16(with_combining))
  emit(
    "str.unicode.combining_distinct",
    (combining != "\u{00E9}").to_string(),
  )
  emit("str.unicode.nonbmp", encode_utf16(with_nonbmp))
  emit(
    "str.unicode.nonbmp.codepoints",
    with_nonbmp.to_array().length().to_string(),
  )
}

///|
fn main {
  observe_float_add()
  observe_double_nan()
  observe_float_nan()
  observe_integer_radix()
  observe_strings()
}
