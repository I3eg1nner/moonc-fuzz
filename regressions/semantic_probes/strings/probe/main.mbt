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
fn encode_utf16(s : String) -> String {
  let mut out = s.length().to_string() + ":"
  for unit in s.code_units() {
    out = out + hex4(unit.to_int())
  }
  out
}

///|
fn scalars_of(s : String) -> String {
  let arr = s.to_array()
  if arr.length() == 0 {
    return "none"
  }
  let mut out = ""
  for i in 0..<arr.length() {
    if i > 0 {
      out = out + ","
    }
    out = out + arr[i].to_int().to_string(radix=16)
  }
  out
}

///|
fn meta_of(s : String) -> String {
  s.length().to_string() +
  ":" +
  s.char_length().to_string() +
  ":" +
  s.to_array().length().to_string()
}

///|
fn fnv1a32(s : String) -> String {
  let mut h : UInt64 = 0x811c9dc5UL
  for u in s.code_units() {
    h = ((h ^ u.to_uint64()) * 0x01000193UL) % 0x100000000UL
  }
  h.to_string(radix=16)
}

///|
fn double_tag(d : Double) -> String {
  let bits = d.reinterpret_as_uint64()
  let exp = (bits >> 52) & 0x7ffUL
  let frac = bits & 0xfffffffffffffUL
  if exp == 0x7ffUL {
    if frac != 0UL {
      "nan"
    } else if (bits >> 63) != 0UL {
      "-inf"
    } else {
      "+inf"
    }
  } else {
    "bits:" + bits.to_string(radix=16)
  }
}

///|
fn float_tag(f : Float) -> String {
  let bits = f.reinterpret_as_uint()
  let exp = (bits >> 23) & 0xffU
  let frac = bits & 0x7fffffU
  if exp == 0xffU {
    if frac != 0U {
      "nan"
    } else if (bits >> 31) != 0U {
      "-inf"
    } else {
      "+inf"
    }
  } else {
    "bits:" + bits.to_string(radix=16)
  }
}

///|
fn parse_double_token(s : String) -> String {
  let res : Result[Double, String] = Result::Ok(@string.parse_double(s)) catch {
    Failure::Failure(msg) => Err(msg)
    err => Err(err.to_string())
  }
  match res {
    Ok(d) => double_tag(d)
    Err(_) => "err"
  }
}

///|
fn parse_float_token(s : String) -> String {
  let res : Result[Float, String] = Result::Ok(
    Float::from_double(@string.parse_double(s)),
  ) catch {
    Failure::Failure(msg) => Err(msg)
    err => Err(err.to_string())
  }
  match res {
    Ok(f) => float_tag(f)
    Err(_) => "err"
  }
}

///|
fn next_u64(state : Ref[UInt64]) -> UInt64 {
  let mut x = state.val
  x = x ^ (x << 13)
  x = x ^ (x >> 7)
  x = x ^ (x << 17)
  state.val = x
  x
}

///|
fn random_decimal_string(
  state : Ref[UInt64],
  max_digits : Int32,
  min_exp : Int32,
  span : Int32,
) -> String {
  let sign = if (next_u64(state) & 1UL) == 1UL { "-" } else { "" }
  let digit_count = (
    (next_u64(state) % max_digits.to_uint64()) + 1UL
  ).to_int()
  let mut digits = (((next_u64(state) % 9UL) + 1UL).to_int()).to_string()
  for _ in 1..<digit_count {
    let d = ((next_u64(state) % 10UL).to_int())
    digits = digits + d.to_string()
  }
  let dot_pos = (
    next_u64(state) % (digit_count + 1).to_uint64()
  ).to_int()
  let mantissa = if dot_pos == 0 {
    "0." + digits
  } else if dot_pos == digit_count {
    digits
  } else {
    digits[:dot_pos].to_owned() +
    "." +
    digits[dot_pos:].to_owned()
  }
  let exp = (next_u64(state) % span.to_uint64()).to_int() + min_exp
  sign +
  mantissa +
  "e" +
  (if exp >= 0 { "+" } else { "" }) +
  exp.to_string()
}

///|
fn observe_curated_double() -> Unit {
  let bits : Array[UInt64] = [
    0x0000000000000000UL,
    0x8000000000000000UL,
    0x0000000000000001UL,
    0x8000000000000001UL,
    0x000fffffffffffffUL,
    0x0010000000000000UL,
    0x8010000000000000UL,
    0x3ff0000000000000UL,
    0xbff0000000000000UL,
    0x3fb999999999999aUL,
    0x3fe0000000000000UL,
    0x4000000000000000UL,
    0x400921fb54442d18UL,
    0x3fd3333333333334UL,
    0x3eb0c6f7a0b5ed8dUL,
    0x3e7ad7f29abcaf48UL,
    0x4415af1d78b58c40UL,
    0x444b1ae4d6e2ef50UL,
    0x4340000000000000UL,
    0x4340000000000001UL,
    0x43e0000000000000UL,
    0x7fefffffffffffffUL,
    0xffefffffffffffffUL,
    0x7fe1ccf385ebc8a0UL,
    0x7ff0000000000000UL,
    0xfff0000000000000UL,
    0x7ff8000000000000UL,
    0xfff8000000000000UL,
    0x7ff0000000000001UL,
    0xffffffffffffffffUL,
  ]
  for i in 0..<bits.length() {
    let d = bits[i].reinterpret_as_double()
    let text = d.to_string()
    let base = i.to_string()
    emit("d.ts." + base, text)
    emit("d.rt." + base, parse_double_token(text))
  }
}

///|
fn observe_curated_float() -> Unit {
  let bits : Array[UInt32] = [
    0x00000000U,
    0x80000000U,
    0x00000001U,
    0x80000001U,
    0x007fffffU,
    0x00800000U,
    0x80800000U,
    0x3f800000U,
    0xbf800000U,
    0x3dcccccdU,
    0x3f000000U,
    0x40000000U,
    0x4048f5c3U,
    0x42f6e979U,
    0x4b800000U,
    0x4b800001U,
    0x4f000000U,
    0x4f800000U,
    0x60ad78ecU,
    0x6258d727U,
    0x358637bdU,
    0x33d6bf95U,
    0x7f7fffffU,
    0xff7fffffU,
    0x430e3400U,
    0x43463400U,
    0x7f800000U,
    0xff800000U,
    0x7fc00000U,
    0xffc00000U,
    0x7f800001U,
    0xffffffffU,
  ]
  for i in 0..<bits.length() {
    let f = Float::reinterpret_from_uint(bits[i])
    let text = f.to_string()
    let base = i.to_string()
    emit("f.ts." + base, text)
    emit("f.rt." + base, parse_float_token(text))
  }
}

///|
fn observe_random(seed_text : String) -> Unit {
  let parsed_seed = @string.parse_uint64(seed_text) catch { _ => 1UL }
  let state = Ref(
    if parsed_seed == 0UL { 0x9e3779b97f4a7c15UL } else { parsed_seed },
  )
  for i in 0..<16 {
    let bits = next_u64(state)
    let d = bits.reinterpret_as_double()
    let text = d.to_string()
    let base = i.to_string()
    emit("d.rnd." + base + ".ts", text)
    emit("d.rnd." + base + ".rt", parse_double_token(text))
  }
  for i in 0..<16 {
    let bits = next_u64(state).to_uint()
    let f = Float::reinterpret_from_uint(bits)
    let text = f.to_string()
    let base = i.to_string()
    emit("f.rnd." + base + ".ts", text)
    emit("f.rnd." + base + ".rt", parse_float_token(text))
  }
  for i in 0..<12 {
    let text = random_decimal_string(state, 18, -360, 721)
    let base = i.to_string()
    emit("parse.rnd.d." + base, parse_double_token(text))
    emit("parse.rnd.f." + base, parse_float_token(text))
  }
  for i in 0..<8 {
    let text = random_decimal_string(state, 9, -50, 101)
    let base = i.to_string()
    emit("parse.rndf.d." + base, parse_double_token(text))
    emit("parse.rndf.f." + base, parse_float_token(text))
  }
}

///|
fn parse_double_inputs() -> Array[String] {
  let arr : Array[String] = [
    "0", "-0", "+0", "0.0", "-0.0", "0e0", "-0e0",
    "0e+999999999999999999999999999999999999",
    "-0e-999999999999999999999999999999999999",
    "1", "-1", "+1", "0.1", "-0.1", "1.5", "123.456", ".5",
    "1e5", "1E5", "1e+5", "1e-5", "1.2e-3", "6.62607015e-34",
    "1_234.5", "1_23.50_0_0e+1_2",
    "inf", "Inf", "+Infinity", "-INFINITY", "NaN", "nan", "-NaN",
    "1.7976931348623157e308", "-1.7976931348623157e308",
    "1.7976931348623158e308",
    "2.2250738585072014e-308", "2.2250738585072012e-308",
    "2.2250738585072011e-308",
    "5e-324", "4e-324", "3e-324", "2e-324", "1e-400",
    "9007199254740992", "9007199254740993", "9007199254740995",
    "1.9999999999999999", "9007199254740991.5",
  ]
  arr.push("1" + String::make(400, '0') + "e-400")
  arr.push("-1" + String::make(800, '0') + "e-800")
  arr.push("1." + String::make(800, '0'))
  arr.push("0." + String::make(2000, '0') + "1")
  let tail : Array[String] = [
    "1e400", "1e999999999999999999999999999999999999",
    "1e-999999999999999999999999999999999999",
    "-1e-999999999999999999999999999999999999",
    "", " ", " 1", "1 ", "1x", "1.1.", "1e", "1e+", "1e-", ".e-1", ".",
    "+", "-", "++1", "1__2", "_1", "+_1", "-_1", "1_.5", "1._5",
    "1.5_e2", "1e_2", "1e+_2", "1e2_", "1_", "abc", "0x1p2",
    "infinityx", "nan1", "1,5", "2e308",
    "1.7976931348623159e308", "-1.7976931348623159e308",
  ]
  for s in tail {
    arr.push(s)
  }
  arr
}

///|
fn observe_parse() -> Unit {
  let ds = parse_double_inputs()
  for i in 0..<ds.length() {
    emit("parse.d." + i.to_string(), parse_double_token(ds[i]))
  }
  let fs : Array[String] = [
    "0", "-0", "0.1", "-0.1", "1", "1e21", "1e-7",
    "3.4028235e38", "3.4028236e38", "3.5e38", "1e39", "-1e39",
    "1e-45", "7e-46", "8e-46", "1e-46", "1.17549435e-38",
    "2.2250738585072014e-308",
    "1.000000059604644775390625",
    "1.000000059604644775390626",
    "nan", "inf", "-inf", "1e400", "bad",
  ]
  for i in 0..<fs.length() {
    emit("parse.f." + i.to_string(), parse_float_token(fs[i]))
  }
}

///|
fn observe_literals() -> Unit {
  let ds : Array[Double] = [
    0.0, -0.0, 0.1, 1.5, 1.0e21, 1.0e-7,
    1.7976931348623157e308, 5.0e-324, 2.2250738585072014e-308,
    9007199254740993.0, 9007199254740995.0, 0.30000000000000004,
    123456789.123456789, 1.2345678901234567e-200, 4.9e-324,
  ]
  for i in 0..<ds.length() {
    emit(
      "lit.d." + i.to_string(),
      "bits:" + ds[i].reinterpret_as_uint64().to_string(radix=16),
    )
  }
  let fs : Array[Float] = [
    0.0, -0.0, 0.1, 1.5, 3.1415927, 1.0e-45,
    1.1754944e-38, 3.4028235e38, 16777217.0,
    9007199791611905.0, 9007200865353727.0,
    16777217, 9007199791611905, 9007200865353727,
    1.0e21, 1.0e-7, 0.30000000000000004,
  ]
  for i in 0..<fs.length() {
    emit(
      "lit.f." + i.to_string(),
      "bits:" + fs[i].reinterpret_as_uint().to_string(radix=16),
    )
  }
}

///|
struct Counted {
  tag : String
  shows : Ref[Int32]
}

///|
impl Show for Counted with fn output(self, logger) {
  self.shows.val += 1
  logger.write_string("<")
  logger.write_string(self.tag)
  logger.write_string(">")
}

///|
fn make_counted(
  tag : String,
  evals : Ref[Int32],
  shows : Ref[Int32],
) -> Counted {
  evals.val += 1
  { tag: tag, shows: shows }
}

///|
struct Wrapped[T] {
  inner : T
  shows : Ref[Int32]
}

///|
impl[T : Show] Show for Wrapped[T] with fn output(self, logger) {
  self.shows.val += 1
  logger.write_string("W(")
  logger.write_object(self.inner)
  logger.write_string(")")
}

///|
fn[T : Show] render_generic(x : T) -> String {
  "G[\{x}]"
}

///|
fn[T : Show] double_generic(x : T) -> String {
  "\{render_generic(x)}/\{render_generic(x)}"
}

///|
fn emit_u_case(name : String, s : String) -> Unit {
  emit("str.u." + name + ".enc", encode_utf16(s))
  emit("str.u." + name + ".meta", meta_of(s))
  emit("str.u." + name + ".cps", scalars_of(s))
}

///|
fn observe_strings() -> Unit {
  emit_u_case("empty", "")
  let controls = "A\u{0}B\nC\r\nD\tE\\F\"G"
  emit_u_case("controls", controls)
  let boundaries = "\u{7F}|\u{80}|\u{7FF}|\u{800}|\u{D7FF}|\u{E000}|\u{FFFD}|\u{FFFE}|\u{FFFF}|\u{10000}|\u{1F642}|\u{10FFFF}"
  emit_u_case("boundaries", boundaries)
  emit_u_case("combining", "e\u{0301}")
  emit_u_case("precomposed", "\u{00E9}")
  emit_u_case("nonbmp", "\u{10000}\u{1F642}\u{10FFFF}")
  emit_u_case("zwj", "👩\u{200D}👩\u{200D}👧\u{200D}👦")
  let from_arr = String::from_array([
    '\u{10000}', '\u{1F642}', '\u{10FFFF}',
  ])
  emit_u_case("from_array", from_arr)
  emit_u_case("concat", "\u{1F642}" + "\u{10000}")
  let with_emoji = "a\u{1F642}b"
  let slice_emoji = with_emoji[1:3].to_owned()
  let slice_prefix = with_emoji[0:3].to_owned()
  emit_u_case("slice_emoji", slice_emoji)
  emit_u_case("slice_prefix", slice_prefix)
  emit_u_case("make_emoji", String::make(3, '\u{1F642}'))

  let multi = "0\{ "1\{ "2\{ "3" }" }" }"
  emit("str.interp.multi", encode_utf16(multi))
  let nested_unicode = "x\{ "y\u{1F642}\nz" }w"
  emit("str.interp.nested_unicode", encode_utf16(nested_unicode))
  let nested_empty = "[\{ "" }]"
  emit("str.interp.empty", encode_utf16(nested_empty))

  let evals = Ref(0)
  let shows = Ref(0)
  let nested = "A\{make_counted("a", evals, shows)}-N[\{ "B\{make_counted("b", evals, shows)}:\{make_counted("c", evals, shows)}" }]"
  emit("str.interp.nested.content", encode_utf16(nested))
  emit("str.interp.nested.evals", evals.val.to_string())
  emit("str.interp.nested.shows", shows.val.to_string())

  // Generic custom Show and nested Show composition.
  let evals_c = Ref(0)
  let shows_c = Ref(0)
  let counted = make_counted("one", evals_c, shows_c)
  let s1 = render_generic(counted)
  emit("str.show.generic.counted.content", encode_utf16(s1))
  emit("str.show.generic.counted.evals", evals_c.val.to_string())
  emit("str.show.generic.counted.shows", shows_c.val.to_string())

  let inner_shows = Ref(0)
  let outer_shows = Ref(0)
  let inner = Counted::{ tag: "in", shows: inner_shows }
  let wrapped = Wrapped::{ inner: inner, shows: outer_shows }
  let s2 = double_generic(wrapped)
  emit("str.show.generic.wrapped.content", encode_utf16(s2))
  emit("str.show.generic.wrapped.outer_shows", outer_shows.val.to_string())
  emit("str.show.generic.wrapped.inner_shows", inner_shows.val.to_string())

  let evals_n = Ref(0)
  let shows_n = Ref(0)
  let counted_n = make_counted("q", evals_n, shows_n)
  let s3 = "N(\{render_generic(counted_n)})"
  emit("str.show.generic.nested.content", encode_utf16(s3))
  emit("str.show.generic.nested.evals", evals_n.val.to_string())
  emit("str.show.generic.nested.shows", shows_n.val.to_string())

  let primitives = render_generic("s") +
    "|" +
    render_generic(42) +
    "|" +
    render_generic(1.5) +
    "|" +
    render_generic((1.0 : Float)) +
    "|" +
    render_generic(true)
  emit("str.show.generic.primitives", encode_utf16(primitives))

  let evals_t = Ref(0)
  let shows_t = Ref(0)
  let counted_t = make_counted("t", evals_t, shows_t)
  let s4 = Show::to_string(counted_t)
  emit("str.show.custom.tostring.content", encode_utf16(s4))
  emit("str.show.custom.tostring.shows", shows_t.val.to_string())
}

///|
fn emit_long(name : String, s : String) -> Unit {
  emit("str.long." + name + ".len", s.length().to_string())
  emit("str.long." + name + ".chars", s.char_length().to_string())
  emit("str.long." + name + ".hash", fnv1a32(s))
}

///|
fn observe_long() -> Unit {
  let ascii = String::make(100000, 'x')
  emit_long("ascii", ascii)
  emit(
    "str.long.ascii.units",
    ascii.at(0).to_string() +
    ":" +
    ascii.at(50000).to_string() +
    ":" +
    ascii.at(99999).to_string(),
  )

  let emoji = String::repeat("ab\u{1F642}", 20000)
  emit_long("emoji", emoji)
  emit(
    "str.long.emoji.units",
    emoji.at(0).to_string() +
    ":" +
    emoji.at(1).to_string() +
    ":" +
    emoji.at(2).to_string() +
    ":" +
    emoji.at(3).to_string(),
  )

  let make_emoji = String::make(5, '\u{1F642}')
  emit_long("make_emoji", make_emoji)

  let mixed = String::make(70000, 'a') +
    "\u{1F642}" +
    String::make(70000, 'b')
  emit_long("mixed", mixed)
  emit(
    "str.long.mixed.units",
    mixed.at(0).to_string() +
    ":" +
    mixed.at(70000).to_string() +
    ":" +
    mixed.at(70001).to_string() +
    ":" +
    mixed.at(140001).to_string(),
  )

  let mut acc = ""
  for i in 0..<2048 {
    acc = acc + "\{i % 10}\u{1F642}"
  }
  emit_long("concat_loop", acc)
  let end = acc.length()
  emit(
    "str.long.concat_loop.units",
    acc.at(0).to_string() +
    ":" +
    acc.at(1).to_string() +
    ":" +
    acc.at(2).to_string() +
    ":" +
    acc.at(3).to_string() +
    ":" +
    acc.at(end - 3).to_string() +
    ":" +
    acc.at(end - 2).to_string() +
    ":" +
    acc.at(end - 1).to_string(),
  )
}

///|
fn main {
  let args = @env.args()
  let seed_text = if args.length() > 0 {
    args[args.length() - 1]
  } else {
    "1"
  }
  observe_curated_double()
  observe_curated_float()
  observe_random(seed_text)
  observe_parse()
  observe_literals()
  observe_strings()
  observe_long()
}
