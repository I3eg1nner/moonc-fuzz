# Rebaseline 1.0：阶段 A delta 矩阵

Date: 2026-11-30. Observed only; gate expectations unchanged; no pin/asset changes.

工具链：

```
moon 0.1.20261126 (ccd306a 2026-11-26)
moonc v1.0.0-rc1+3c0520448 (2026-11-26)
```

## A1 harness

- 旧 pin（0.10.20）`moon -C moonbit build --target native` rc0；
- `/tmp/pin10` 构建 `/tmp/rb10` rc0；
- 1.0 pkg TEST_FAIL campaign（node 在 PATH）：
  - `triage_confirmed=1`，witness `test|fail_case|FAILED: 4 != 5`；
  - 无 BUILD_FAIL witness；
  - `infra_errors=0`；
- 只改 moon 驱动 `mem_mb=6144→12288`；直接 moonc 2048/1024 未动。

## A2 矩阵

| 项 | 旧 pin 期望 | 1.0 实测 | 分类 |
|---|---|---|---|
| accept core | 33/33 ok | `ok=false, checks=33`, 13 fail | 多门失败，见下 |
| toolchain_pinned | 0.10.20 | `v1.0.0-rc1+3c0520448` | expected pin mismatch |
| regressions_13 | 13/13 | rc1, rows13, first_bad F2_lex_escape_ice `[4064]` | 上游诊断变化 |
| issue_regress | 13/13 L1 | `reproduced_evaluated=14, l1=9`, sensitivity 0.643 | 6 条 expectation 变化 |
| must_reject | 360 pass | positives=360, accepted=0, negative_bad=1, rc1 | 1 负控异常 |
| original_config_e2e | confirmed 3/3 | 带 node 时通过（ok1, witness 8KB） | 环境/已过 |
| invalid_wasm | 415 confirmed | positive missing；campaign 415 先 parse error，产 BUILD_FAIL；direct 415 test 仍 invalid | oracle 入口变化 |
| lsp_regress_6 | 6/6 | rc1 cases6 rows7 | LSP fake 行为变化 |
| reduce_witness | ok | `baseline passes; nothing to reduce` | 样本/阶段变化 |
| f7_boundary | ok | b01/b02 部分 mismatch | 边界预期变化 |
| semantic_diff | ok | detail empty, fail | 无输出/失败 |
| deep_funnel | ok | attempts2 build_ms120019, t2_ok0 | 1.0 构建超时 |
| triage_controls/campaign | confirmed | pos-known inconclusive; 3 triaged 0 confirmed | triage 行为变化 |
| oracle_templates | 25 | `09_loop` SEMANTIC_DIFF, wasm OOM rc-5 | 1.0 codegen/OOM |

## issuecheck 15 reproduced

| issue | detected | reason |
|---|---|---|
| 1364,1367,1368,1369,1376,1347,415,1294,836 | true | matched |
| 1365,1340,1344,1322 | false | expectation_ambiguous |
| 1366 | false | heavy skip |
| 1372 | false | `stdout_contains` mismatch |

1347 proof: true on 1.0 (`moonc-prove` present).
1372: replay returns OK (no hang); issuecheck expectation still old -> false.
1376: replay still hangs (no response, CPU 0, alive).

## F13 / R-idem / seedfuzz

| 项 | 1.0 实测 | 分类 |
|---|---|---|
| F13 `-(-2147483648)` | `moonfmt` 仍输出 `--2147483648`, check 4095 | 仍复现（与给定“已修”不符，observed） |
| R-idem leading `//` | fmt2 仍多一个空行 | 仍复现（observed） |
| seedfuzz F5/F13 | mutants20, runs22, defects0, ignored20 | 无 seed defect |

## regressions 13

11/13 true；`F2_lex_escape_ice` 与 `F2b_zwsp_escape_t2_ice` 变为 ERR/[4064]，
其余 F1/F3/F4/F5/P1/F6 true。

## LSP

- 1372 replay：`init ok`，返回 edits，不再 hang → 上游已修；
- 1376 replay：`HUNG (no response in 5.0s), cpu=0, alive=True` → 仍 wedge。
