// Summarize the three feedback arms produced by scripts/bench_campaigns.sh.
//
// The repository keeps no Python on the main branch, so this is a MoonBit
// command rather than a script.  It reads only the artifacts the campaign
// writes (summary.json, stats.jsonl, <arm>.time) and keeps the parsing
// deliberately small: the formats are ours.
//
// Usage: benchstat DIR

///|
fn usage() -> Unit {
  println("usage: benchstat DIR")
}

///|
fn join(a : String, b : String) -> String {
  if a.has_suffix("/") {
    a + b
  } else {
    a + "/" + b
  }
}

///|
/// Digits after `"key":` — enough for ints and simple floats, which is all the
/// campaign summaries contain.
fn num_field(text : String, key : String) -> Int64 {
  let pat = "\"" + key + "\":"
  let i = match text.find(pat) {
    None => return 0L
    Some(i) => i + pat.length()
  }
  let mut j = i
  let mut neg = false
  if j < text.length() && text.get_char(j) == Some('-') {
    neg = true
    j += 1
  }
  let mut n = 0L
  let mut seen = false
  while j < text.length() {
    match text.get_char(j) {
      Some(c) =>
        if c >= '0' && c <= '9' {
          n = n * 10L + (c.to_int() - '0'.to_int()).to_int64()
          seen = true
          j += 1
        } else {
          break
        }
      None => break
    }
  }
  if !seen {
    return 0L
  }
  if neg {
    -n
  } else {
    n
  }
}

///|
/// Parse a decimal seconds value scaled by 100 ("814.39" -> 81439).
fn parse_x100(s : String) -> Int64 {
  let mut i = 0
  let mut n = 0L
  let mut frac = 0L
  let mut frac_digits = 0
  while i < s.length() && s.get_char(i) != Some('.') {
    match s.get_char(i) {
      Some(c) =>
        if c >= '0' && c <= '9' {
          n = n * 10L + (c.to_int() - '0'.to_int()).to_int64()
        } else {
          return 0L
        }
      None => break
    }
    i += 1
  }
  if i < s.length() && s.get_char(i) == Some('.') {
    i += 1
    while i < s.length() && frac_digits < 2 {
      match s.get_char(i) {
        Some(c) =>
          if c >= '0' && c <= '9' {
            frac = frac * 10L + (c.to_int() - '0'.to_int()).to_int64()
            frac_digits += 1
          } else {
            break
          }
        None => break
      }
      i += 1
    }
  }
  while frac_digits < 2 {
    frac = frac * 10L
    frac_digits += 1
  }
  n * 100L + frac
}

///|
fn read(path : String) -> String {
  @stager.read_text(path)
}

///|
fn list_dir(path : String) -> Array[String] {
  @stager.try_read_dir(path)
}

///|
fn latest_run(arm_dir : String) -> String {
  if !@stager.path_exists(arm_dir) {
    return ""
  }
  let names = list_dir(arm_dir)
  let mut best = ""
  for n in names {
    let full = join(arm_dir, n)
    let isd = @fs.is_dir(full) catch { _ => false }
    if isd && n > best {
      best = n
    }
  }
  best
}

///|
/// Backpressure adequacy: completed / (completed + failed + deferred) >= 0.8.
fn completion_ok(completed : Int64, failed : Int64, deferred : Int64) -> Bool {
  let total = completed + failed + deferred
  if total <= 0L {
    return true
  }
  completed * 10L >= total * 8L
}

///|
fn field_text(line : String, key : String) -> String {
  let pat = "\"" + key + "\":\""
  match line.find(pat) {
    Some(i) => {
      let rest = line[i + pat.length():].to_owned()
      match rest.find("\"") {
        Some(j) => rest[0:j].to_owned()
        None => ""
      }
    }
    None => ""
  }
}

///|
fn median(xs : Array[Int64]) -> Int64 {
  if xs.length() == 0 {
    return 0L
  }
  let ys = xs.copy()
  ys.sort()
  ys[ys.length() / 2]
}

///|
priv struct WindowStats {
  windows : Array[Int64]
  error : String
  last_ms : Int64
  adds_changed_ms : Int64
  edges_changed_ms : Int64
}

///|
fn counter(value : Json?) -> Int64? {
  match value {
    Some(Number(n, ..)) if n >= 0.0 &&
      n <= 9007199254740991.0 &&
      n.to_int64().to_double() == n => Some(n.to_int64())
    _ => None
  }
}

///|
/// Reject a broken series as a whole. A single missing sample field must
/// never silently become zero. Flat counters are valid observations.
fn window_stats(text : String) -> WindowStats {
  let invalid = fn(reason : String) {
    WindowStats::{
      windows: [],
      error: reason,
      last_ms: 0L,
      adds_changed_ms: 0L,
      edges_changed_ms: 0L,
    }
  }
  let windows : Array[Int64] = []
  let mut last_ms = -1L
  let mut adds = 0L
  let mut edges = 0L
  let mut adds_changed_ms = 0L
  let mut edges_changed_ms = 0L
  let mut last_total = 0L
  let mut row = 0
  for line in text.split("\n") {
    row += 1
    if line.trim().is_empty() {
      continue
    }
    let prefix = "stats line \{row}: "
    let value = @json.parse(line, reject_duplicate_keys=true) catch {
      _ => return invalid(prefix + "invalid JSON")
    }
    guard value is Object(obj) else {
      return invalid(prefix + "expected object")
    }
    guard counter(obj.get("elapsed_ms")) is Some(t) else {
      return invalid(prefix + "invalid elapsed_ms")
    }
    guard counter(obj.get("coverage_adds")) is Some(a) else {
      return invalid(prefix + "invalid coverage_adds")
    }
    guard counter(obj.get("new_edges")) is Some(e) else {
      return invalid(prefix + "invalid new_edges")
    }
    if t < last_ms || a < adds || e < edges {
      return invalid(prefix + "time or counter decreased")
    }
    if last_ms >= 0L && t / 60000L > last_ms / 60000L + 1L {
      return invalid(prefix + "missing 60s bucket")
    }
    if last_ms < 0L || t / 60000L != last_ms / 60000L {
      if last_ms >= 0L {
        windows.push(a + e - last_total)
      }
      last_total = a + e
    }
    if a > adds {
      adds_changed_ms = t
    }
    if e > edges {
      edges_changed_ms = t
    }
    last_ms = t
    adds = a
    edges = e
  }
  if windows.is_empty() {
    return invalid("no 60s bucket transition")
  }
  { windows, error: "", last_ms, adds_changed_ms, edges_changed_ms, }
}

///|
fn main {
  let args = @env.args()
  if args.length() < 2 || args[1] == "--help" {
    usage()
    return
  }
  let out = args[1]
  let arms = ["behavior", "function", "func-edge"]
  let b = StringBuilder()
  b.write_string("[\n")
  let mut first = true
  for arm in arms {
    let run = latest_run(join(out, arm))
    if run == "" {
      continue
    }
    let dir = join(join(out, arm), run)
    let summary = read(join(dir, "summary.json"))
    let time_text = read(join(out, arm + ".time"))
    let parts : Array[String] = []
    for p in time_text.split(" ") {
      if p.trim().length() > 0 {
        parts.push(p.trim().to_owned())
      }
    }
    let mut cpu_x100 = 0L
    for i in 0..<2 {
      if i < parts.length() {
        cpu_x100 += parse_x100(parts[i])
      }
    }
    let rss_kb = if parts.length() >= 3 {
      num_field("{\"v\":" + parts[2] + "}", "v")
    } else {
      0L
    }
    let stats = window_stats(read(join(dir, "stats.jsonl")))
    let windows = stats.windows
    let baseline = field_text(summary, "baseline_state")
    let edge_status = field_text(summary, "edge_status")
    let reasons : Array[String] = []
    if baseline != "complete" {
      reasons.push("baseline=" + baseline)
    }
    if edge_status == "degraded_cap" {
      reasons.push("edge=degraded_cap")
    }
    if stats.error != "" {
      reasons.push(stats.error)
    }
    let completed = num_field(summary, "trace_completed")
    let failed = num_field(summary, "trace_failed")
    let deferred = num_field(summary, "trace_deferred") +
      num_field(summary, "trace_deferred_close")
    if !completion_ok(completed, failed, deferred) {
      reasons.push(
        "trace completion " +
        completed.to_string() +
        "/" +
        (completed + failed + deferred).to_string(),
      )
    }
    let valid = reasons.length() == 0
    if !first {
      b.write_string(",\n")
    }
    first = false
    b.write_string("{\"arm\":\"" + arm + "\"")
    b.write_string(",\"it\":" + num_field(summary, "it").to_string())
    b.write_string(",\"t2_ok\":" + num_field(summary, "t2_ok").to_string())
    b.write_string(
      ",\"adds\":" + num_field(summary, "coverage_adds").to_string(),
    )
    b.write_string(",\"edges\":" + num_field(summary, "new_edges").to_string())
    b.write_string(
      ",\"completed\":" + num_field(summary, "trace_completed").to_string(),
    )
    b.write_string(
      ",\"dropped\":" + num_field(summary, "trace_dropped").to_string(),
    )
    b.write_string(
      ",\"failed\":" + num_field(summary, "trace_failed").to_string(),
    )
    b.write_string(",\"cpu_s\":" + (cpu_x100.to_double() / 100.0).to_string())
    b.write_string(",\"rss_mb\":" + (rss_kb / 1024L).to_string())
    b.write_string(
      ",\"median_window\":" +
      (if valid && windows.length() > 0 {
        median(windows).to_string()
      } else {
        "null"
      }),
    )
    if stats.error == "" {
      b.write_string(",\"last_sample_ms\":" + stats.last_ms.to_string())
      b.write_string(
        ",\"adds_changed_ms\":" + stats.adds_changed_ms.to_string(),
      )
      b.write_string(
        ",\"edges_changed_ms\":" + stats.edges_changed_ms.to_string(),
      )
    }
    b.write_string(",\"windows\":" + windows.length().to_string())
    b.write_string(",\"valid\":" + (if valid { "true" } else { "false" }))
    b.write_string(",\"invalid_reasons\":[")
    for i, r in reasons {
      if i > 0 {
        b.write_string(",")
      }
      b.write_string("\"" + @stager.escape(r) + "\"")
    }
    b.write_string("]}")
  }
  b.write_string("\n]")
  println(b.to_string())
}
