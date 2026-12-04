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

## A2 旧矩阵（已作废）

> 下列 A2 表整体作废：失败多因 AS 限制（moon 6G、moonrun 64G、node 1G、
> moon test 子 moonrun 继承 12G），不是 1.0 行为；PATH 缺 node 也使
> original_config_e2e baseline 失败。保留仅作历史。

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


## B1 AS 常量

`moonbit/stager/stager.mbt`：

```moonbit
MOON_AS_MB=262144, MOONRUN_AS_MB=262144,
NODE_AS_MB=4096, MOONC_AS_MB=2048, EXE_AS_MB=4096
```

moon 驱动/moonrun/node/moonc/原生 exe 已逐点替换；fuzz 3340 moonc t2 恢复 6144；
fake backend 2048 未动。

## B2 环境

`/tmp/pin10/bin/node` 软链到系统 node，模拟 CI；1.0 验证均带该 PATH。

## B3 可信矩阵

旧 pin full accept：`ok=true, checks=36`。

1.0 `accept --profile core`：`ok=false, checks=33`，10 门失败：

| gate | 1.0 实测 | 分类 |
|---|---|---|
| toolchain_pinned | rc1 `v1.0.0-rc1+...` | expected |
| regressions_13 | F2/F2b `ERR [4064]` | 上游诊断变化 |
| issue_regress | l1=9/14, 1372 expectation mismatch | 1372 已修/口径 |
| lsp_regress_6 | rc1 cases6 rows7 | 1372 修复后旧期望 |
| must_reject_sensitivity | accepted=0, negative_bad=1 | 需复核 |
| f7_boundary | mismatches=7 | 需复核 |
| reduce_witness | baseline passes; nothing to reduce | 样本/阶段 |
| triage_controls | neg controls `schema_invalid` | 合成控制缺 schema 字段 |
| triage_campaign | triaged3 confirmed0 | 同上/需复核 |
| oracle_templates | 05_struct E0027 deprecated derive | 1.0 语法/构建，不是 OOM |

已不再失败：`invalid_wasm`、`semantic_diff`、`deep_funnel`、`original_config_e2e`、
`f13` 等；`invalid_wasm` 现 confirmed、pin_state=ok。

1.0 issuecheck 15 reproduced：

| issue | detected | reason |
|---|---|---|
| 1364,1367,1368,1369,1376,1347,415,1294,836 | true | matched |
| 1365,1340,1344,1322 | false | expectation_ambiguous |
| 1366 | false | heavy skip |
| 1372 | false | old stdout expectation; replay fixed |

1.0 pkg TEST_FAIL：`confirmed=1`, `infra_errors=0`, no BUILD_FAIL.
415 campaign：`INVALID_WASM`, `known` (415 known table), `pin_state=ok`, `pin_saved==pin_current`.

F13/R-idem：1.0 仍复现；1372 fixed；1376 wedge；F2/F2b ERR[4064]。

> supervisor 早前以无 `-o` 调用得出的“已修”结论作废；本次用 `moonfmt -o` 观测。


## Phase C 最终矩阵（1.0 accept5）

`/tmp/rb10_accept5.json`：`ok=true, checks=33`。

| gate | 旧行为 | 1.0 行为 | 处理 | 正控 |
|---|---|---|---|---|
| toolchain_pinned | 0.10.20 | `v1.0.0-rc1+3c0520448` | pin 字符串更新 | 版本存在 |
| regressions_13 | F2 ICE | F2/F2b ERR `[4064]` | expect ERR；13 行 | F2/F2b 仍报错 |
| issue_regress | 15 reproduced/13 L1 | 11 reproduced/10 L1; 19 fixed/18 | curated 迁移；1322 实测 rc0 记 fixed | sensitivity=1 |
| lsp_regress_6 | F10 hang | F10-fixed RESPONSE，F11/F12 仍 hang | 1372 case 翻转为正常返回 | 6 cases+1 summary |
| must_reject | negative_bad=1 | 0 after `#derive(Eq)` modern fixture | t_05_struct 现代化 | 360 positives |
| f7_boundary | 7 expected defects | 0 defects, mismatches 0 | scriptgen 期望改 false；15 cases | 边界不重现缺陷 |
| reduce_witness | F9 baseline crash | f6_min verified/published/baseline=crash|ICE | 用例换 f6_min | verified=true |
| triage_controls | F2 known | 415 INVALID_WASM known 3/3 | 415 capsule + known table | 两负控不 confirmed |
| triage_campaign | F2 emit | 415 known: triaged3/known1/confirmed0/inconclusive2 | selftest 用 415 | known=1 |
| oracle_templates | 05 derive(Show) | `#derive(Eq)` modern | 模板现代化 | n=25 |
| invalid_wasm | 415 | INVALID_WASM known, pin_state=ok | 415 known table | syntax/clean 0 |

> 旧 pin 36/36 仅作历史，不再作为 CI 门；1.0 accept 33/33 为当前门。


## D1 迁移后 gate 强度

- `accept3` 的教训：它跑在只同步一半的 `/tmp/rb10` 上；之后所有结果用当前 tracked 树重建，accept9 为 `ok=true, checks=33`（JSON `git_head=unknown`，因为干净树没有 `.git`；本 commit 见 git log）。
- F2b 的 needle 改为 `E4064`；regress 13 行仍全绿。
- triage 负控写合法 meta 并真跑：`neg-valid=inconclusive`、`neg-timeout=timeout-only`，均 `0/3`、`control_clean=true`、`pin_state=ok`；不再用 schema_invalid 冒充。
- 415 正控采集最多 3 次、每次 90s、OUT 全新；失败打印原因。
- f7：`expect_defect` 全 false，accept 显式断言 `defects:0`；1.0 已修，inverted-oracle 保留 15 cases。分类器级正控**未完成**：`@stager.is_defect` 不把构造的 0.10 stderr 文本判 defect，已删除空转测试，记为缺口。
- must_reject：历史 65 条 `wrong_diagnostic`（诊断码漂移，例：E4064、E3001、E4003），本次现代化后实测 `wrong_diagnostic=0`、`negative_bad=0`。
- issue_regress：`skipped=8`、`heavy_skipped=2`；heavy 为 1366/1155，其余为 68/45 needs_old、875 not_reproducible、1339 unclear 等。
- 旧 pin 36/36 仅历史；当前门是 1.0 33/33。CI 的 pinned job 为可选；仓库不再分发 0.10.20 归档。

## 归档（未上传）

- `/tmp/moonbit-0.1.20261126-linux-x86_64.tar.gz`
- size `227M`；sha256 `22e7ac334229ca4abca39d565e04839a6d7c890182945b17610108615a8213ce`
- MANIFEST 含 `bin/moonc-prove`、`why3=present`；`bin/node` 已排除，bin 下无软链。
- 恢复 `/tmp/restore10b` 后 accept core：`ok=true, checks=33`；`moonc-prove` 可执行；issuecheck 1347 proof true。

## D2 最后三个缺口

### f7 分类器正控

- fixture：`accept_fixtures/f7_0_10_20_b04.stderr`，顶部记录源/命令/0.10.20 pin/捕获日期；含 `Oops, the compiler has encountered an unexpected situation.` 与
  `Error: Machine_error(... lower_array_make ...)`。
- `scriptfuzz --selftest-classifier --classifier-fixture ...`：
  `{"classifier_defect":true,"signature":"crash|ICE|Machine_error(...lower_array_make...)"}`。
- 负控：删掉 fixture 的 `Oops` 行后，同一命令输出
  `{"classifier_defect":false,"signature":"fail/rc=#"}`, exit 1。
- accept f7 断言 `classifier_defect:true` + `defects:0` + `cases:15` + `mismatches:0` + `control_failures:0`。
- `scriptgen_test` 直接 `is_defect("run", rc=1 fixture)` 单测通过。

### deep T3 / moon 调用

- `fuzz:3095` deep T3 从 `MOONC_AS_MB` 改 `MOON_AS_MB`；1.0 `moon run wasm-gc` 派生子 moonrun，需 256G 软顶。
- 全部 `@stager.moon_path()`：
  - fuzz 2791/3095、semdiff 205/250、deepfuzz 395/421、sem3 460：`MOON_AS_MB`；
  - fuzz 4670 / accept 939 / triage 387：版本捕获，不设 AS；
  - seedfuzz / asem / capsule / scriptfuzz 运行：`run_isolated` 未设 mem（0=unlimited）；
  - trace/collect 259：qemu 4096，保持。
  确认没有第二个 <128G 的 moon 驱动。

### soak_capped 软上限

`prlimit --as=<bytes>:unlimited`；注释说明软顶约束 harness，子进程由 run_isolated 各自设置。
`AS_MB=6144` 120s 实测：

```json
{"soak_rc":0,"trace_completed":16,"trace_failed":0,
 "baseline_state":"complete","rss_mb":61}
```

无 `out of memory`。

### 归档与恢复

- v0.2.0 本地 archive（不分发）见 `findings/toolchain_archive.md`；
- 恢复 `/tmp/restore10b` accept core：`ok=true, checks=33`；
- `moonc-prove` 可执行，1347 proof true。

### 最终门

`accept10`：`/tmp/rb10_accept10.json`, `ok=true, checks=33`, `git_head=unknown`（干净树无 `.git`）。
旧 pin 36/36 仅历史。

## A/C

- `accept --profile ci` (typo fixed below) 11 gates, 25 skipped, local wall 213s; old core 13m27s/33.
- ci.yml pinned uses ci; QEMU removed; local clean+archive `ok=true, checks=11`.

- 1347 no longer uses machine-specific `harness/all_pkgs.json`; CI path-independent.
- v0.1.0 = historical evidence archive; v0.2.0 = current gate/CI archive (both releases retained).
