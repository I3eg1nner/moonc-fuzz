///|
test "GNU time decimals parse without a /10 loss" {
  assert_eq(parse_x100("814.39"), 81439L)
  assert_eq(parse_x100("0.5"), 50L)
  assert_eq(parse_x100("2"), 200L)
  assert_eq(parse_x100("0.00"), 0L)
  assert_eq(parse_x100("garbage"), 0L)
  assert_eq(parse_x100("1.234"), 123L)
}

///|
test "window deltas read the coverage fields monitor emits" {
  let path = "/tmp/benchstat_window_test.jsonl"
  let lines = [
    "{\"elapsed_ms\":0,\"coverage_adds\":0,\"new_edges\":0}", "{\"elapsed_ms\":60000,\"coverage_adds\":3,\"new_edges\":1}",
    "{\"elapsed_ms\":120000,\"coverage_adds\":5,\"new_edges\":4}",
  ]
  ignore(@stager.write_text(path, lines.join("\n") + "\n"))
  let stats = window_stats(read(path))
  assert_eq(stats.error, "")
  let w = stats.windows
  assert_eq(w.length(), 2)
  assert_eq(w[0], 4L)
  assert_eq(w[1], 5L)
  ignore(@stager.rm_rf(path))
}

///|
test "missing elapsed_ms makes window metrics invalid, not zero" {
  let path = "/tmp/benchstat_no_time.jsonl"
  ignore(
    @stager.write_text(
      path, "{\"coverage_adds\":1,\"new_edges\":2}\n{\"coverage_adds\":3,\"new_edges\":4}\n",
    ),
  )
  let stats = window_stats(read(path))
  assert_true(stats.error.contains("elapsed_ms"))
  assert_eq(stats.windows.length(), 0)
  ignore(@stager.rm_rf(path))
}

///|
test "saturated metrics are detected from elapsed time" {
  let path = "/tmp/benchstat_sat.jsonl"
  let lines : Array[String] = []
  let mut i = 0
  while i < 10 {
    let adds = if i < 3 { i * 10 } else { 20 }
    let ms = i * 60000
    lines.push(
      "{\"elapsed_ms\":" +
      ms.to_string() +
      ",\"coverage_adds\":" +
      adds.to_string() +
      ",\"new_edges\":0}",
    )
    i += 1
  }
  ignore(@stager.write_text(path, lines.join("\n") + "\n"))
  let stats = window_stats(read(path))
  assert_eq(stats.error, "")
  let adds_sat = stats.adds_changed_ms
  // Plateau reached at sample 2 (120 s), long before the 540 s end.
  assert_eq(adds_sat, 120000L)
  ignore(@stager.rm_rf(path))
}

///|
test "completion ratio gates benefit statistics" {
  assert_true(completion_ok(90L, 5L, 5L))
  assert_false(completion_ok(40L, 0L, 60L))
  assert_false(completion_ok(79L, 1L, 20L))
  assert_true(completion_ok(0L, 0L, 0L))
}

///|
test "every sample must be complete, ordered and cumulative" {
  let start = "{\"elapsed_ms\":0,\"coverage_adds\":3,\"new_edges\":2}"
  let end = "{\"elapsed_ms\":120000,\"coverage_adds\":8,\"new_edges\":7}"
  for
    bad in [
      "{\"elapsed_ms\":60000,\"new_edges\":5}", "{\"elapsed_ms\":60000,\"coverage_adds\":4}",
      "{\"coverage_adds\":4,\"new_edges\":5}", "{\"elapsed_ms\":60000,\"coverage_adds\":null,\"new_edges\":5}",
      "{\"elapsed_ms\":60000,\"coverage_adds\":2,\"new_edges\":5}", "{\"elapsed_ms\":180000,\"coverage_adds\":4,\"new_edges\":5}",
      "truncated",
    ] {
    let stats = window_stats([start, bad, end].join("\n"))
    assert_true(stats.error != "")
    assert_eq(stats.windows.length(), 0)
  }
}

///|
test "adjacent bucket deltas conserve counter growth including flat windows" {
  for offset in [0, 1, 59999] {
    for stride in [0, 1, 7, 123] {
      let rows : Array[String] = []
      for i in 0..<10 {
        let t = offset + i * 60000
        let a = 4 + i / 2 * stride
        let e = 3 + i / 3 * stride
        rows.push(
          "{\"elapsed_ms\": \{t}, \"new_edges\": \{e}, \"coverage_adds\": \{a}}",
        )
      }
      let stats = window_stats(rows.join("\n"))
      assert_eq(stats.error, "")
      assert_eq(stats.windows.length(), 9)
      let mut sum = 0L
      for w in stats.windows {
        sum += w
      }
      assert_eq(sum, 7L * stride.to_int64())
      let skipped = window_stats([rows[0], rows[2]].join("\n"))
      assert_true(skipped.error.contains("missing 60s bucket"))
    }
  }
}
