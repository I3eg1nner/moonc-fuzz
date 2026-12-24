///|
priv enum Expected {
  Exact(String)
  // Display text and IEEE 754 binary64 words. NaN payloads are unspecified.
  Floating(String, String)
}

///|
fn Expected::stdout(self : Expected) -> String {
  match self {
    Exact(value) => value + "\n"
    Floating(text, bits) => text + "\n" + bits + "\n"
  }
}

///|
/// Fixed results derived from the examples, independent of the observed runs.
fn template_values() -> Map[String, Expected] {
  {
    "01_int_ops.mbt": Exact(
      "2147483647|-2147483648|-2147483648|2147483647|-727379968|306783378|-2|-1|268435455|-4|1073741824",
    ),
    "02_int_conv.mbt": Exact("255|255|255000000000|4294967295|0|255"),
    "03_double.mbt": Floating(
      "0|0|Infinity|NaN|0.30000000000000004|0.3333333333333333", "0|8000000000000000|7ff0000000000000|nan|3fd3333333333334|3fd5555555555555",
    ),
    "04_string.mbt": Exact("11|héllo 中文 😀!|éll|h"),
    "05_struct.mbt": Exact("1|-2|false"),
    "06_enum_match.mbt": Exact("pos:3|nonpos:-3|b:x|c"),
    "07_array.mbt": Exact("3|3|8|6"),
    "08_option_result.mbt": Exact("3|none|5|bad"),
    "09_loop.mbt": Exact("45|15"),
    "10_closure.mbt": Exact("42|12"),
    "11_trait.mbt": Exact("19"),
    "12_generic.mbt": Exact("7|s|1|z"),
    "13_char_bytes.mbt": Exact("20013|中|3|97"),
    "14_recursion.mbt": Exact("55|6765"),
    "15_float_math.mbt": Floating(
      "1.4142135623730951|0|2|-2", "3ff6a09e667f3bcd|0|4000000000000000|c000000000000000",
    ),
    "16_tuple_pat.mbt": Exact("1|a|true|one-true"),
    "17_string_escape.mbt": Exact("8|6|😀|12"),
    "18_int_edge.mbt": Exact("-2147483648|2147483647|-2147483648|-2|-1|0"),
    "19_while_break.mbt": Exact("11|25"),
    "20_sort.mbt": Exact("1,3,5,7,9,"),
    "21_trap_div.mbt": Exact("-715827882|-2"),
    "22_float_fmt.mbt": Floating(
      "0.1|1e+21|1e-7|0|NaN|Infinity", "3fb999999999999a|444b1ae4d6e2ef50|3e7ad7f29abcaf48|8000000000000000|nan|7ff0000000000000",
    ),
    "23_int64.mbt": Exact(
      "9223372036854775807|-9223372036854775808|-9223372036854775808|-3074457345618258602|18446744073709551615|0",
    ),
    "24_str_bound.mbt": Exact("cde|a|6"),
    "25_mod_sign.mbt": Exact("-2|-1|2|1"),
  }
}

///|
fn template_status(
  expected : Expected,
  complete : Bool,
  out : String,
) -> String {
  let observation = if complete {
    @semantic.Value(out)
  } else {
    @semantic.Incomplete
  }
  let verdict = @semantic.evaluate(@semantic.Exact(expected.stdout()), [
    observation,
  ])
  if verdict == @semantic.Inconclusive {
    return "incomplete"
  }
  if out.trim().is_empty() {
    return "empty_output"
  }
  if verdict == @semantic.Verified {
    return "verified"
  }
  match expected {
    Exact(_) => "wrong_value"
    Floating(_, bits) => {
      let lines = out.split("\n").to_array()
      if lines.length() != 3 || !lines[2].is_empty() {
        "malformed_output"
      } else if lines[1] != bits[:] {
        "wrong_value"
      } else {
        "format_mismatch"
      }
    }
  }
}

///|
#derive(ToJson)
priv struct TemplateReport {
  ok : Bool
  verified : Int32
  agreement_only : Int32
  failures : Array[String]
}

///|
async fn check_templates(root : String) -> TemplateReport {
  let dir = join(root, "templates")
  let files = @stager.mbt_files(dir)
  files.sort_by(fn(a, b) { a.lexical_compare(b) })
  let expected = template_values()
  let failures : Array[String] = []
  let mut verified = 0
  for name in expected.keys() {
    if !files.contains(name) {
      failures.push(name + ": missing template")
    }
  }
  let core = join(@stager.moon_home(), "lib/core")
  let all_pkgs = @stager.portable_all_pkgs(root)
  for name in files {
    guard expected.get(name) is Some(value) else {
      failures.push(name + ": unregistered template")
      continue
    }
    let src = @stager.read_text(join(dir, name))
    if src.is_empty() {
      failures.push(name + ": empty or unreadable")
      continue
    }
    let wd = "/tmp/mbtfuzz_template_" + @env.now().to_string()
    @fs.create_dir(wd) catch {
      _ => {
        failures.push(name + ": cannot create temporary directory")
        continue
      }
    }
    let r = @oracle.diff_program(
      @stager.tool_path("moonc"),
      @stager.tool_path("moonrun"),
      "node",
      wd,
      src,
      "I3eg1nner/tpl/cmd/main",
      join(core, "_build/wasm/release/bundle"),
      join(core, "_build/js/release/bundle"),
      core,
      join(join(root, "harness"), "moon.pkg"),
      all_pkgs,
      25000,
    )
    @stager.rm_rf(wd)
    let wasm = template_status(
      value,
      r.wasm_stage == "run" &&
      r.wasm_kind == "OK" &&
      r.wasm_rc == 0 &&
      !r.wasm_truncated,
      r.wasm_out,
    )
    let js = template_status(
      value,
      r.js_stage == "run" &&
      r.js_kind == "OK" &&
      r.js_rc == 0 &&
      !r.js_truncated,
      r.js_out,
    )
    if wasm == "verified" && js == "verified" {
      verified += 1
    } else {
      failures.push(
        name +
        ": expected=" +
        value.stdout() +
        " wasm=" +
        wasm +
        "/" +
        r.wasm_stage +
        "/" +
        r.wasm_kind +
        " " +
        r.wasm_out +
        " js=" +
        js +
        "/" +
        r.js_stage +
        "/" +
        r.js_kind +
        " " +
        r.js_out,
      )
    }
  }
  {
    ok: failures.is_empty() && verified == expected.length() && verified > 0,
    verified,
    agreement_only: 0,
    failures,
  }
}
