///|
/// Same-target optimization-level differential.
///
/// The campaign's T2/T3 path compiles every input with `-O0` at both
/// `build-package` and `link-core` (`cmd/fuzz` `t2_args`, `oracle.build_package`,
/// `oracle.link_args`), so a wrong result that only the optimizer can introduce
/// is invisible to it: the cross-backend oracle compares two `-O0` artifacts.
/// This module builds and links the same source twice on the same target --
/// once with `-O0`, once with the compiler default -- runs both artifacts with
/// the same runner and classifies the pair with the same decision function the
/// cross-backend oracle uses.
///
/// What the pair means: both arms share the target, the core bundle and the
/// runner, so a difference is an optimizer candidate, not a backend difference
/// and not a target-model skip.  `artifacts_differ` records whether the two
/// linked outputs are different bytes at all; when they are identical the
/// comparison is vacuous for optimizer bugs even if the runs agree.
///
/// Artifact names carry the arm tag (`o0` / `opt`) so a differential run in the
/// same working directory cannot overwrite what `diff_program` /
/// `diff_native` produce (`out_<target>.core`, `out_<target>.wasm`).

///|
/// Result of one same-target, two-optimization-level comparison.  The two arms
/// are kept as `BackendResult` so the verdict, the evidence and the
/// inconclusive rules stay identical to the cross-backend oracle.
pub(all) struct OptDiffResult {
  same : Bool
  verdict : DiffClass
  target : String
  o0 : BackendResult
  opt : BackendResult
  /// The two linked artifacts are different bytes.  False when a link failed
  /// on either arm, so it is only meaningful together with `verdict`.
  artifacts_differ : Bool
  o0_artifact_bytes : Int64
  opt_artifact_bytes : Int64
}

///|
/// Artifact suffix for one link target.  `js` links a module, every other
/// target the campaign links produces a wasm module.
pub fn artifact_suffix(target : String) -> String {
  if target == "js" {
    ".js"
  } else {
    ".wasm"
  }
}

///|
/// `build-package` with an explicit output name and optimization switch.
/// `o0=true` reproduces the argv `build_package` has always used, in the same
/// order, so the two entry points cannot drift apart.
pub async fn build_package_opt(
  moonc : String,
  wd : String,
  target : String,
  bundle : String,
  pkg : String,
  all_pkgs : String,
  timeout_ms : Int32,
  out_name : String,
  o0 : Bool,
) -> @exec.RunResult {
  let args : Array[String] = [
    "build-package",
    "in.mbt",
    "-o",
    out_name,
    "-pkg",
    pkg,
    "-pkg-type",
    "executable",
    "-pkg-sources",
    pkg + ":.",
    "-target",
    target,
    "-g",
  ]
  if o0 {
    args.push("-O0")
  }
  args.push("-workspace-path")
  args.push(".")
  args.push("-all-pkgs")
  args.push(all_pkgs)
  @exec.run(moonc, args + std_flags(bundle), wd, timeout_ms)
}

///|
/// `link-core` argv with an explicit optimization switch.  `o0=true` is the
/// argv `link_args` has always used, in the same order.
pub fn link_args_opt(
  target : String,
  bundle : String,
  core_dir : String,
  pkg : String,
  pkg_config : String,
  core_path : String,
  out_path : String,
  o0 : Bool,
) -> Array[String] {
  let args : Array[String] = ["link-core"]
  for c in core_files(bundle) {
    args.push(c)
  }
  args.push(core_path)
  args.push("-main")
  args.push(pkg)
  args.push("-o")
  args.push(out_path)
  // The fixture package only declares an executable. RC2 removed
  // -pkg-config-path, while both RC1 and RC2 accept an explicit package type.
  if pkg_config.has_suffix("/harness/moon.pkg") ||
    pkg_config == "harness/moon.pkg" {
    args.push("-pkg-type")
    args.push("executable")
  } else {
    args.push("-pkg-config-path")
    args.push(pkg_config)
  }
  args.push("-pkg-sources")
  args.push(pkg + ":.")
  args.push("-pkg-sources")
  args.push("moonbitlang/core:" + core_dir)
  args.push("-target")
  args.push(target)
  args.push("-g")
  if o0 {
    args.push("-O0")
  }
  if target == "wasm" {
    args.push("-wasi")
  }
  args
}

///|
pub async fn link_opt(
  moonc : String,
  wd : String,
  target : String,
  bundle : String,
  core_dir : String,
  pkg : String,
  pkg_config : String,
  core_path : String,
  out_path : String,
  timeout_ms : Int32,
  o0 : Bool,
) -> @exec.RunResult {
  @exec.run(
    moonc,
    link_args_opt(
      target, bundle, core_dir, pkg, pkg_config, core_path, out_path, o0,
    ),
    wd,
    timeout_ms,
  )
}

///|
fn artifact_bytes(path : String) -> Int64 {
  let b = @fs.read_file_to_bytes(path) catch { _ => Bytes::make(0, b'\x00') }
  b.length().to_int64()
}

///|
fn artifacts_differ(a_path : String, b_path : String) -> Bool {
  let a = @fs.read_file_to_bytes(a_path) catch { _ => Bytes::make(0, b'\x00') }
  let b = @fs.read_file_to_bytes(b_path) catch { _ => Bytes::make(0, b'\x00') }
  a.length() > 0 && b.length() > 0 && a != b
}

///|
/// Build, link and run one arm.  The stage ladder is the same as
/// `diff_program`: a build failure is terminal, a link failure is terminal, and
/// only a completed run reaches `Stage::Run`.
async fn opt_arm(
  moonc : String,
  runner : String,
  wd : String,
  target : String,
  bundle : String,
  core_dir : String,
  pkg : String,
  pkg_config : String,
  all_pkgs : String,
  timeout_ms : Int32,
  tag : String,
  o0 : Bool,
) -> BackendResult {
  let core = "out_" + target + "_" + tag + ".core"
  let artifact = "out_" + target + "_" + tag + artifact_suffix(target)
  let b = build_package_opt(
    moonc, wd, target, bundle, pkg, all_pkgs, timeout_ms, core, o0,
  )
  let mut rc = b.rc
  let mut out = ""
  let mut kind = @exec.classify(b)
  let mut stage : Stage = Build
  let mut detail = @exec.ice_detail(b) + b.stderr
  let mut truncated = false
  let mut digest = ""
  let mut len = 0L
  if b.rc == 0 {
    let l = link_opt(
      moonc, wd, target, bundle, core_dir, pkg, pkg_config, core, artifact, timeout_ms,
      o0,
    )
    kind = @exec.classify(l)
    stage = Link
    rc = l.rc
    detail = @exec.ice_detail(l) + l.stderr
    if l.rc == 0 {
      let r = @exec.run_isolated(
        runner,
        [artifact],
        wd,
        timeout_ms,
        max_output_bytes=1048576,
        mem_mb=if target == "js" {
          @stager.NODE_AS_MB
        } else {
          @stager.MOONRUN_AS_MB
        },
      )
      rc = r.rc
      out = r.stdout
      kind = @exec.classify(r)
      stage = Run
      detail = r.stderr
      truncated = r.stdout_truncated
      digest = r.stdout_digest
      len = r.stdout_full_len
    }
  }
  { kind, rc, out, stage, detail, truncated, out_digest: digest, out_len: len, }
}

///|
/// A refused target must never look like agreement.  Both arms report `INFRA`
/// and the verdict is `Inconclusive`.
fn opt_refused(target : String, reason : String) -> OptDiffResult {
  let arm : BackendResult = {
    kind: "INFRA",
    rc: 0,
    out: "",
    stage: Build,
    detail: reason,
    truncated: false,
    out_digest: "",
    out_len: 0L,
  }
  {
    same: false,
    verdict: Inconclusive,
    target,
    o0: arm,
    opt: arm,
    artifacts_differ: false,
    o0_artifact_bytes: 0L,
    opt_artifact_bytes: 0L,
  }
}

///|
/// Build, link and execute one program twice on `target` -- with `-O0` and
/// with the compiler default -- and compare the two runs.  `src` must not
/// already contain a main; this function appends one exactly like
/// `diff_program`.
///
/// Only `wasm` (run with `moonrun`) and `js` (run with `node`) are supported:
/// those are the two targets the campaign already links and executes, so the
/// runner contract is the established one.  Any other target is refused as
/// `Inconclusive` instead of being compared.
pub async fn diff_opt_levels(
  moonc : String,
  runner : String,
  wd : String,
  src : String,
  pkg : String,
  bundle : String,
  core_dir : String,
  pkg_config : String,
  all_pkgs : String,
  timeout_ms : Int32,
  target : String,
) -> OptDiffResult {
  if target != "wasm" && target != "js" {
    return opt_refused(target, "unsupported opt-diff target: " + target)
  }
  let with_main = if src.find("fn main") is Some(_) {
    src
  } else {
    src + "\n\nfn main { () }\n"
  }
  write(join(wd, "in.mbt"), with_main)
  let o0 = opt_arm(
    moonc, runner, wd, target, bundle, core_dir, pkg, pkg_config, all_pkgs, timeout_ms,
    "o0", true,
  )
  let opt = opt_arm(
    moonc, runner, wd, target, bundle, core_dir, pkg, pkg_config, all_pkgs, timeout_ms,
    "opt", false,
  )
  let verdict = classify_diff(o0, opt)
  let o0_artifact = "out_" + target + "_o0" + artifact_suffix(target)
  let opt_artifact = "out_" + target + "_opt" + artifact_suffix(target)
  {
    same: verdict == Same,
    verdict,
    target,
    o0,
    opt,
    artifacts_differ: artifacts_differ(
      join(wd, o0_artifact),
      join(wd, opt_artifact),
    ),
    o0_artifact_bytes: artifact_bytes(join(wd, o0_artifact)),
    opt_artifact_bytes: artifact_bytes(join(wd, opt_artifact)),
  }
}
