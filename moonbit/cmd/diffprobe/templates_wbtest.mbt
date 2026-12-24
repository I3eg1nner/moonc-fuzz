///|
test "wrong, empty and incomplete runs cannot pass by agreement" {
  let want = Exact("45|15")
  assert_eq(template_status(want, true, "45|15\n"), "verified")
  assert_eq(template_status(want, true, "45|16\n"), "wrong_value")
  assert_eq(template_status(want, true, "45|15"), "wrong_value")
  assert_eq(template_status(want, true, "\n"), "empty_output")
  assert_eq(template_status(want, false, "45|15\n"), "incomplete")
}

///|
test "negative zero cannot silently turn into positive zero" {
  let want = Floating("0|0", "0|8000000000000000")
  assert_eq(
    template_status(want, true, "0|0\n0|8000000000000000\n"),
    "verified",
  )
  assert_eq(template_status(want, true, "0|0\n0|0\n"), "wrong_value")
  assert_eq(
    template_status(want, true, "0|-0\n0|8000000000000000\n"),
    "format_mismatch",
  )
  assert_eq(template_status(want, true, "0|0\n"), "malformed_output")
}

///|
test "all 16 float observations reject a damaged word or display field" {
  let mut checked = 0
  for _, want in template_values() {
    guard want is Floating(text, bits) else { continue }
    let values = text.split("|").map(s => s.to_owned()).to_array()
    let words = bits.split("|").map(s => s.to_owned()).to_array()
    assert_eq(values.length(), words.length())
    for i in 0..<words.length() {
      let altered = words.copy()
      altered[i] = if words[i] == "0" { "1" } else { "0" }
      let out = text + "\n" + altered.join("|") + "\n"
      assert_eq(template_status(want, true, out), "wrong_value")
      let display = values.copy()
      display[i] = "?"
      let changed = display.join("|") + "\n" + bits + "\n"
      assert_eq(template_status(want, true, changed), "format_mismatch")
      checked += 1
    }
  }
  assert_eq(checked, 16)
}
