///|
fn be(
  kind : String,
  rc : Int32,
  out : String,
  stage : @oracle.Stage,
) -> @oracle.BackendResult {
  {
    kind,
    rc,
    out,
    stage,
    detail: "",
    truncated: false,
    out_digest: "",
    out_len: 0L,
  }
}

///|
fn bt(
  kind : String,
  rc : Int32,
  out : String,
  stage : @oracle.Stage,
  digest : String,
  len : Int64,
) -> @oracle.BackendResult {
  {
    kind,
    rc,
    out,
    stage,
    detail: "",
    truncated: true,
    out_digest: digest,
    out_len: len,
  }
}

///|
test "oracle sensitivity: injected stdout mismatch" {
  assert_true(!@oracle.outcomes_agree("OK", 0, "a", "OK", 0, "b"))
  assert_true(@oracle.outcomes_agree("OK", 0, "a", "OK", 0, "a"))
}

///|
test "oracle sensitivity: injected rc mismatch and success/failure split" {
  assert_true(!@oracle.outcomes_agree("OK", 0, "", "OK", 1, ""))
  assert_true(!@oracle.outcomes_agree("OK", 0, "", "ERR", 1, ""))
  assert_true(!@oracle.outcomes_agree("ICE", 199, "", "OK", 0, ""))
}

///|
test "run-stage traps compare rc and output" {
  assert_true(@oracle.outcomes_agree("SIG", -11, "", "SIG", -11, ""))
  assert_true(!@oracle.outcomes_agree("SIG", -11, "", "ICE", 199, ""))
}

///|
test "outcomes_agree trims both sides before comparing stdout" {
  assert_true(@oracle.outcomes_agree("OK", 0, "a\n", "OK", 0, " a "))
  assert_true(!@oracle.outcomes_agree("OK", 0, "a b", "OK", 0, "ab"))
}

///|
test "outcomes_agree does not equate unrelated failures" {
  assert_true(!@oracle.outcomes_agree("SIG", -11, "", "SIG", -6, ""))
  assert_true(!@oracle.outcomes_agree("ICE", 199, "", "ICE", 2, ""))
  assert_true(!@oracle.outcomes_agree("ICE", 199, "", "OOM", 199, ""))
}

///|
test "link failure vs build failure is inconclusive, not same" {
  assert_true(
    @oracle.classify_diff(
      be("ERR", 2, "", @oracle.Link),
      be("ERR", 2, "", @oracle.Build),
    ) ==
    @oracle.Inconclusive,
  )
}

///|
test "one backend runs while the other is rejected is an acceptance diff" {
  assert_true(
    @oracle.classify_diff(
      be("OK", 0, "x", @oracle.Run),
      be("ERR", 2, "", @oracle.Build),
    ) ==
    @oracle.AcceptDiff,
  )
}

///|
test "compiler abort is never folded into same" {
  assert_true(
    @oracle.classify_diff(
      be("ICE", 199, "", @oracle.Link),
      be("ERR", 2, "", @oracle.Build),
    ) ==
    @oracle.CompilerAbort,
  )
  assert_true(
    @oracle.classify_diff(
      be("ICE", 199, "", @oracle.Build),
      be("ICE", 199, "", @oracle.Build),
    ) ==
    @oracle.CompilerAbort,
  )
}

///|
test "both sides execute and agree only when rc and stdout match" {
  assert_true(
    @oracle.classify_diff(
      be("OK", 0, "x\n", @oracle.Run),
      be("OK", 0, " x ", @oracle.Run),
    ) ==
    @oracle.Same,
  )
  assert_true(
    @oracle.classify_diff(
      be("OK", 0, "x", @oracle.Run),
      be("OK", 0, "y", @oracle.Run),
    ) ==
    @oracle.SemanticDiff,
  )
  assert_true(
    @oracle.classify_diff(
      be("OK", 0, "x", @oracle.Run),
      be("OK", 1, "x", @oracle.Run),
    ) ==
    @oracle.SemanticDiff,
  )
}

///|
test "both sides fail before execution is inconclusive" {
  assert_true(
    @oracle.classify_diff(
      be("ERR", 2, "", @oracle.Link),
      be("ERR", 2, "", @oracle.Build),
    ) ==
    @oracle.Inconclusive,
  )
}

///|
test "truncated outputs never produce a false SAME" {
  let a = bt(
    "OK",
    0,
    "prefix\n[output truncated]",
    @oracle.Run,
    "sha-a",
    2000000L,
  )
  let b = bt(
    "OK",
    0,
    "prefix\n[output truncated]",
    @oracle.Run,
    "sha-b",
    2000000L,
  )
  assert_true(@oracle.classify_diff(a, b) == @oracle.SemanticDiff)
  let same = bt(
    "OK",
    0,
    "prefix\n[output truncated]",
    @oracle.Run,
    "sha-a",
    2000000L,
  )
  assert_true(@oracle.classify_diff(a, same) == @oracle.Same)
}

///|
test "one truncated side is inconclusive, not SAME" {
  let a = bt(
    "OK",
    0,
    "prefix\n[output truncated]",
    @oracle.Run,
    "sha",
    2000000L,
  )
  let b = be("OK", 0, "prefix", @oracle.Run)
  assert_true(@oracle.classify_diff(a, b) == @oracle.Inconclusive)
}

///|
test "native abort is a completed run, not a build failure" {
  let wasm = be("ERR", 1, "", @oracle.Run)
  let native = be("ERR", 134, "", @oracle.NativeRun)
  assert_true(@oracle.classify_diff(wasm, native) == @oracle.RuntimeDiff)
}

///|
test "native target mismatch is a skip, not an acceptance diff" {
  let detail = "Error: [4156]\nimport is unsupported in native backend, use extern \"C\" instead.\n"
  assert_true(@oracle.is_native_target_mismatch(255, detail))
  assert_true(!@oracle.is_native_target_mismatch(0, detail))
  assert_true(
    !@oracle.is_native_target_mismatch(
      255, "Error: [4156]\nWarning: Standalone `.mbt` files are deprecated.\n",
    ),
  )
  assert_eq(@oracle.diff_class_name(@oracle.TargetMismatch), "TARGET_MISMATCH")
}

///|
fn count_arg(argv : Array[String], flag : String) -> Int32 {
  let mut n = 0
  for a in argv {
    if a == flag {
      n += 1
    }
  }
  n
}

///|
/// An existing, empty directory: `core_files` then contributes nothing and the
/// argv under test is exactly the fixed part plus the two paths.
fn empty_bundle(tag : String) -> String {
  // One directory per test, so a parallel test run cannot remove another
  // test's bundle between `core_files` and the assertions.
  let dir = "/tmp/mbtfuzz-oracle-optdiff-empty-" + tag
  if !@fs.path_exists(dir) {
    @fs.create_dir(dir) catch {
      _ => ()
    }
  }
  dir
}

///|
test "opt-diff link argv: only the baseline arm carries -O0" {
  let bundle = empty_bundle("wasm")
  let o0 = @oracle.link_args_opt(
    "wasm", bundle, "/core", "p", "/x/harness/moon.pkg", "a.core", "a.wasm", true,
  )
  let opt = @oracle.link_args_opt(
    "wasm", bundle, "/core", "p", "/x/harness/moon.pkg", "b.core", "b.wasm", false,
  )
  assert_eq(count_arg(o0, "-O0"), 1)
  assert_eq(count_arg(opt, "-O0"), 0)
  assert_eq(o0.length(), opt.length() + 1)
  // With `-O0` removed from the baseline arm, only the two paths differ.
  let stripped : Array[String] = []
  for a in o0 {
    if a != "-O0" {
      stripped.push(a)
    }
  }
  assert_eq(stripped.length(), opt.length())
  let mut differing = 0
  for i in 0..<opt.length() {
    if stripped[i] != opt[i] {
      differing += 1
    }
  }
  assert_eq(differing, 2)
  assert_eq(count_arg(o0, "-wasi"), 1)
  assert_eq(count_arg(opt, "-wasi"), 1)
  @fs.remove_dir(bundle) catch {
    _ => ()
  }
}

///|
test "link_args is the -O0 arm of link_args_opt" {
  let bundle = empty_bundle("js")
  let base = @oracle.link_args(
    "js", bundle, "/core", "p", "/x/harness/moon.pkg", "a.core", "a.js",
  )
  let o0 = @oracle.link_args_opt(
    "js", bundle, "/core", "p", "/x/harness/moon.pkg", "a.core", "a.js", true,
  )
  assert_eq(base, o0)
  assert_eq(count_arg(base, "-O0"), 1)
  // js links a module, so no -wasi.
  assert_eq(count_arg(base, "-wasi"), 0)
  @fs.remove_dir(bundle) catch {
    _ => ()
  }
}

///|
test "artifact suffix follows the link target" {
  assert_eq(@oracle.artifact_suffix("wasm"), ".wasm")
  assert_eq(@oracle.artifact_suffix("wasm-gc"), ".wasm")
  assert_eq(@oracle.artifact_suffix("js"), ".js")
}
