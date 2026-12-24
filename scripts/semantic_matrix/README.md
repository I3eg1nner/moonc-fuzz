# 语义版本矩阵（批 7）

`scripts/semantic_matrix/` 是独立 Node 内置工具 CLI，不依赖 npm 包，也不访问网络。
它在临时目录复制样例，在历史、stable、latest、nightly 角色上运行固定探针，
保留原始报告和追加式历史趋势，并区分修复、未修、回归、变化与不可判定。

## 固定探针

| 探针 | 样例/入口 | 命令 | 已知缺陷基线 | 修复/变化判定 |
|---|---|---|---|---|
| #1364 | `oracle_cases/crash_ice/1364` | `moonc syncheck doc.mbt.md` | **必须匹配异常签名** `Basic_utf8_decode.MalFormed` → `unfixed` | rc 0 → `fixed`；`[3001]`/invalid UTF-8 普通诊断 → `fixed`；rc 199 无签名、不同 ICE 或其他普通报错 → `changed` |
| #1368 | `oracle_cases/crash_ice/1368` | `moon build --target native` | 输出含 `reject_export_type_containing_unsupported_callback` → `unfixed` | 构建成功或干净的 unsupported 诊断 → `fixed`；无关诊断（如旧工具链 `[4032] Int32`）→ `changed` |
| #1413 | `regressions/float_literal_rounding` | `moon run . --target wasm-gc` | 已知舍入差异 `1509949440 / 1509949441 / false` → **`spec_unclear`**，不报已证实 bug | 字面量与显式转换一致且相等 → `fixed`；非零编译/运行错误或其他输出 → `changed` |
| #1416 | `regressions/semantic_probes/triage/1416/main.mbt`（项目入口为该目录） | 复用 `triage/1416/check.mjs` 跑 main+control 的 8 个 target/mode 配置 | 期望每个配置输出 `2`；已知差异含 js/debug `false`、js/release link-core `Not_found` ICE、其余 `0` → 逐配置判定 | 8 个 main 配置全部输出 `2` 且 8 个 control 全通过 → `fixed`；部分 main 修复 → `partial`；全部命中已知差异 → `unfixed`；control 失败或配置超时 → `inconclusive`；目录缺失 → `inconclusive` |

所有探针都先把样例复制到系统临时目录（过滤 `_build` 等产物），在独立环境中设置
`MOON_HOME` 和 `PATH` 后执行，不修改本机安装或仓库样例。超时、缺工具链、
缺 `lib/core/moon.mod`、缺样例、输出形状异常都记为 `inconclusive`，绝不报通过。

状态口径：

- `fixed`：已满足修复条件（#1416 要求 8 个 main 配置输出 `2` 且 8 个 control 全通过）。
- `unfixed`：仍命中已知缺陷签名或复现预期。
- `partial`：#1416 仅部分配置修复（例如 7/8 输出 `2`，js/release 仍 ICE），不能算全修。
- `spec_unclear`：#1413 存在舍入差异但规范未明确，不能报为已证实 bug。
- `regression`：历史记录中同一探针/角色/配置从 `fixed` 变为 `unfixed`；#1416 的 8 个 main 配置分别跟踪。
- `changed`：可以执行，但输出或诊断不同于已知缺陷基线与修复条件。
- `inconclusive`：环境、版本、样例、control 失败、超时或输出不足，无法判定；总体 `ok=false`，退出码 3。

退出码：`0` 全部可判定且无回归；`1` 检出回归；`2` 参数/配置错误；
`3` 存在不可判定项或缺失角色（缺版本不会报通过）。

## 工具链选择与缺失判定

`historical`、`stable`、`latest`、`nightly` 四个角色按以下顺序解析，不写死任何临时目录或用户特定备份路径：

1. CLI 覆盖：`--toolchain <角色=路径>`（可重复，优先级最高）。
2. 环境变量：`SEMANTIC_MATRIX_HISTORICAL_HOME`、`SEMANTIC_MATRIX_STABLE_HOME`、
   `SEMANTIC_MATRIX_LATEST_HOME`、`SEMANTIC_MATRIX_NIGHTLY_HOME`。
3. 用户私有标准目录：`~/.moon-historical`、`~/.moon`、`~/.moon-latest`、`~/.moon-nightly`。

每个角色都从自身目录解析 `bin/moon`、`bin/moonc` 和 `lib/core/moon.mod`，执行
`moon version --all` 后把实际 moon/moonc/moonrun 版本、来源（`cli`/`env`/`default`）
写入报告。路径不存在、可执行文件缺失、core manifest 缺失或版本命令失败都记为
不可判定（`inconclusive`）；历史版本必须通过 CLI/环境变量指向具体版本目录，
否则明确标为缺失/不可判定，不能报通过。完整矩阵中任何缺失角色或不可判定项
都会使总体 `ok=false` 并退出 3。

验收返修通过 `--toolchain` 使用隔离完整工具链实跑（临时路径不写入源码）：
historical 实际为 `moon 0.1.20261104 / moonc v0.10.20+65efd5b93`，
stable/latest 实际为 `moon 0.1.20261207 / moonc v1.0.0-rc2+ca74ebe6d`，
nightly 实际为 `moon 0.1.20261221 / moonc v1.0.0-rc3+af7ca5108-nightly`，均含 core manifest。

- #1364：四个角色均 `unfixed`（均匹配 `Basic_utf8_decode.MalFormed` 签名）。
- #1368：四个角色均 `unfixed`（均匹配 `reject_export_type_containing_unsupported_callback`）。
- #1413：四个角色均 `spec_unclear`（观察到舍入差异但不报已证实 bug）。
- #1416：historical/stable/latest 的 8 个 main 配置全部命中已知差异 → `unfixed`；
  隔离 nightly 有 7/8 main 配置输出 `2`，仅 `js/release` 仍 link-core `Not_found` ICE →
  `partial`，8/8 control 全通过。局部修复不会被算作全修。

完整运行共 16 个探针×角色结果：`unfixed=11`、`spec_unclear=4`、`partial=1`，退出码 `0`（无回归/不可判定）。
若使用默认缺失 core 的 nightly 或未配置的 historical，对应探针/角色记 `inconclusive`，
总体退出码 `3`，不报通过。

## 实际命令

```bash
# 完整矩阵（写 out/semantic_matrix/runs/<id>/report.json 和历史趋势）
node scripts/semantic_matrix/index.mjs run --out out/semantic_matrix

# 指定角色/探针/样例目录
node scripts/semantic_matrix/index.mjs run --roles stable,historical \
  --probes 1364,1368,1413 --out out/semantic_matrix
node scripts/semantic_matrix/index.mjs run --probes 1416 \
  --fixture 1416=/path/to/project --out out/semantic_matrix

# 通过环境变量覆盖隔离工具链（也可重复使用 --toolchain 角色=路径）
SEMANTIC_MATRIX_LATEST_HOME="$LATEST_TOOLCHAIN" \
SEMANTIC_MATRIX_NIGHTLY_HOME="$NIGHTLY_TOOLCHAIN" \
node scripts/semantic_matrix/index.mjs run --roles stable,latest,nightly \
  --toolchain historical="$HISTORICAL_TOOLCHAIN" \
  --out out/semantic_matrix
  # historical 未配置具体目录/版本时会在报告中显式标记 inconclusive，不会报通过

# 只看历史趋势
node scripts/semantic_matrix/index.mjs trend \
  --history out/semantic_matrix/history.jsonl --out out/semantic_matrix/trend

# 记录 semantic campaign 报告并汇总趋势
node scripts/semantic_matrix/index.mjs record-campaign \
  --report out/semantic_campaign/<run>/report.json \
  --history out/semantic_matrix/history.jsonl \
  --out out/semantic_matrix/trend

# 每日轮换种子与显式重放
node scripts/semantic_matrix/index.mjs seed --date 2026-12-22
node scripts/semantic_matrix/index.mjs seed --explicit 12345 --date 2026-12-22 --attempt 0

# 本地自测：semantic_matrix、semantic_workers、工作流 YAML/Bash 语法与 seed 轮换
node --test scripts/semantic_matrix/*.test.mjs
node --test scripts/semantic_workers/*.test.mjs
node scripts/semantic_matrix/index.mjs validate-workflows
node scripts/semantic_matrix/index.mjs local-ci --out out/semantic_matrix-ci/local-ci.json
node scripts/semantic_matrix/index.mjs seed --date 2026-12-22 --out out/semantic_matrix-ci/seed.json
node scripts/semantic_matrix/index.mjs seed --explicit 2981269275 --date 2026-12-22
```

## 工作流

- `.github/workflows/semantic-matrix.yml`：定时（默认角色 `stable,nightly`）或手动
  的版本矩阵。`latest`/`nightly` 等所选角色使用官方 installer 在隔离
  `MOON_HOME="$RUNNER_TEMP/moon-homes/<role>"` 中安装，并以该角色自己的
  `PATH="$dest/bin:$PATH"` 执行 `moon version --all` 记录版本，再通过
  `SEMANTIC_MATRIX_<ROLE>_HOME` 传给矩阵。`historical` 只在提供具体
  `historical_version` 输入时安装；留空则明确写入不可判定，不静默使用其他目录。
  运行 `semantic_matrix` 与 `semantic_workers` 本地自测、YAML/Bash 语法及 seed
  轮换校验、`typed,stdlib,coverage` 测试发现、`triage`/`#1416` 8 配置与 control
  测试、矩阵运行，恢复/保存逐配置历史缓存并上传报告与趋势。只读权限，无远程发布命令。
- `.github/workflows/semantic-campaign.yml`：显式种子输入与每日轮换种子步骤，
  记录 seed 文件便于重放；运行 `semantic_matrix` 与 `semantic_workers` 本地自测、
  YAML/Bash 语法及 seed 轮换校验；测试循环适配 `typed,stdlib,coverage`（`all`
  包含这些）；恢复历史缓存、调用 `record-campaign` 汇总历史趋势并上传产物。

`local-ci` 与 `validate-workflows` 只读取本仓库文件，不触发任何远程操作；
`local-ci` 会检查两个 workflow 的基础 YAML 结构、抽取所有 `run` 块执行
`bash -n`，并核对 seed 轮换的确定性、按日期/尝试次数变化及显式重放。
