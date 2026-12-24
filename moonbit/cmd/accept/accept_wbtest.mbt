///|
test "count_lines ignores blank and whitespace-only lines" {
  assert_eq(count_lines("a\nb\n"), 2)
  assert_eq(count_lines("a\n\n   \nb\n"), 2)
  assert_eq(count_lines(""), 0)
}

///|
test "template report needs complete accounting and no failures" {
  let good =
    #|{"ok":true,"verified":25,"agreement_only":0,"failures":[]}
  assert_true(template_report_ok(good))
  assert_false(template_report_ok(good.replace_all(old=":0", new=":3")))
  assert_false(template_report_ok(good.replace_all(old="25", new="24")))
  assert_false(template_report_ok(good.replace_all(old="true", new="false")))
  assert_false(template_report_ok(good.replace_all(old="[]", new="[1]")))
  assert_false(template_report_ok("same=true"))
}
