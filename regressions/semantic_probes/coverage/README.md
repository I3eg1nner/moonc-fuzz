# 覆盖反馈语料（批 4）

本目录只依赖 Node.js 18+ 内置模块和已有 `regressions/semantic_probes/expr` 模块，不修改 `expr`，不修改主入口脚本，不访问网络或凭据。输出把三类覆盖分开记录，**未测的类别保持 `unknown`，不能假称通过**：

1. **编译器覆盖**：消费历史 `cmd/fuzz` 报告中的 `summary.json`（`trace_*`、`baseline_funcs`、`observed_funcs`、`edge_new_*`、`coverage_adds` 等）、`coverage_state.jsonl`、旧 `afl-showmap`/函数覆盖 JSON（`per_input_new`/`cumulative`/`slots`/`func_count`）。这些历史证据统一标 `source="historical"`、`measuredInCurrentRun=false`，不冒充当前轮执行结果。
2. **语言特性**：动态抽样 `seeds_real*`、`regressions/package_seeds` 的真实 `.mbt` 源码并静态标注特性；同时统计当前生成表达式与历史 `semantic_campaign` 输出覆盖的类型/结构特性（`int/bool/double/string`、`array/closure/generic/loop/param`）。历史样本/campaign 标 `source="historical"`，当前表达式覆盖标 `source="current"`。
3. **已验证行为**：只统计当前轮实际执行并核对的验证行（`source="current"`、`measuredInCurrentRun=true`），历史 `semantic_campaign` 的 checks 只作为历史证据单独记录。

## 快速运行

在仓库根目录执行（实际已验证命令）：

```bash
node --test regressions/semantic_probes/coverage/coverage.test.mjs
node regressions/semantic_probes/coverage/index.mjs --self-test
node regressions/semantic_probes/coverage/index.mjs --help
node regressions/semantic_probes/coverage/index.mjs \
  --seed 1 --count 4 --depth 2 --targets js --modes release \
  --candidate-seeds 1 --corpus /tmp/cover-cli-run
```

新检出环境没有 `out/` 历史证据时，独立 CLI 默认严格模式仍会失败；集成可显式放宽编译器覆盖要求（特性/语义仍严格判定，且 `compiler.status` 保持 `unknown`）：

```bash
tmp=$(mktemp -d)
node regressions/semantic_probes/coverage/index.mjs \
  --seed 1 --count 4 --depth 2 --targets js --modes release \
  --candidate-seeds 1 --corpus "$tmp/corpus" --evidence-root "$tmp" \
  --no-require-compiler-coverage
```

本机实测结果（`moon 0.1.20261207`、`moonc v1.0.0-rc2`）：

```text
node --test regressions/semantic_probes/coverage/coverage.test.mjs
=> 12 tests passed（含正负例、反馈/裁剪/吞吐/放宽模式/动态发现、字段一致性、真实 MoonBit 烟测）

node regressions/semantic_probes/coverage/self_test.mjs
=> ok=true, checks=145, 11 cases, failures=[]
   node index.mjs --self-test 等价

node index.mjs --seed 1 --count 4 --depth 2 --targets js --modes release \
  --candidate-seeds 1 --corpus /tmp/cover-cli-run
=> ok=true, checks=58
   metrics.generated=compiled=executed=verified=28, controls.total=30（独立计数）
   throughput.cpuSource=proc_self_stat, cpuSeconds≈0.52（self≈0.29 + child≈0.23）

node index.mjs --seed 1214 --count 100 --corpus /tmp/cover-full100
（默认四后端 wasm,wasm-gc,js,native × debug,release，depth=3）
=> ok=true, checks=2558, failures=[]
   metrics generated/compiled/executed/verified=2528, mismatched=0,
   compile_failed=0, inconclusive=0
   controls falsePositive=0, falseNegative=0
   throughput wallSeconds≈9.3, cpuSeconds≈17.0（self≈2.5 + child≈14.5）
   corpus added=100, pruned 203->121, coveragePreserved=true

node index.mjs ... --evidence-root "$tmp" --no-require-compiler-coverage
=> ok=true, warnings=[untested_compiler_coverage, untested_historical_campaign,
   untested_historical_samples]
   compiler.status=unknown, compiler.ok=false, compiler.measured=false
   compiler.source=historical, measuredInCurrentRun=false
   verifiedBehavior.status=measured, source=current
```

`--self-test` 和 `node --test` 不依赖 MoonBit，也不依赖仓库本机 `out/` 历史报告：需要历史证据的用例使用 `fixture.mjs` 在临时目录中生成固定的合成数据（不读取或复制真实历史文件）。真实运行命令需要本机 `moon`，若工具链缺失则执行失败/未知，不会报通过。

## API

`index.mjs` 导出 `async function run(options = {})`：

```js
import { run } from './regressions/semantic_probes/coverage/index.mjs';

const report = await run({
  targets: ['js', 'native'],
  modes: ['debug', 'release'],
  seed: 1,
  count: 16,
  depth: 3,
  corpus: '/tmp/cover-corpus',
});
```

核心返回字段：

```json
{
  "ok": true,
  "checks": 70,
  "failures": [],
  "warnings": [],
  "requireCompilerCoverage": true,
  "coverage": {
    "compiler": {
      "status": "measured", "ok": true,
      "source": "historical", "measuredInCurrentRun": false
    },
    "languageFeatures": {
      "status": "measured", "source": "current", "measuredInCurrentRun": true
    },
    "verifiedBehavior": {
      "status": "measured", "source": "current", "measuredInCurrentRun": true,
      "verifiedRows": 40
    }
  },
  "metrics": {
    "generated": 40, "compiled": 40, "executed": 40,
    "verified": 40, "mismatched": 0, "compile_failed": 0, "inconclusive": 0,
    "throughput": {
      "wallMs": 222, "wallSeconds": 0.222,
      "cpuStatus": "measured", "cpuSource": "proc_self_stat",
      "cpuSeconds": 0.52, "selfCpuSeconds": 0.29, "childCpuSeconds": 0.23,
      "casesPerCpuHour": 27692.3, "verifiedPerCpuHour": 193846.2
    },
    "controls": { "total": 30, "falsePositive": 0, "falseNegative": 0 }
  }
}
```

常用扩展参数：`rounds`、`candidateSeeds`、`candidatePool`、`corpusCap`、`legacyReports`、`campaignReports`、`realSamples`、`evidenceRoot`、`maxRealSamplesPerRoot`、`requireCompilerCoverage`、`skipExecution`、`runProgramHook`、`cpuUsageHook`、`env`、`timeout`、`requireCoverage`、`selfTest`。

- `requireCompilerCoverage` 默认 `true`（严格模式）：没有可用历史编译器覆盖时产生 `unknown_coverage` 失败。
- `requireCompilerCoverage:false`：仅缺少**自动发现的外部跟踪数据**时，不因 `unknown_coverage` 失败，只对语言特性/当前语义判定；仍保留 `coverage.compiler.status="unknown"`、`coverage.compiler.ok=false`，并在 `warnings` 中输出 `untested_compiler_coverage`（以及缺失历史 campaign/样本的警告）。
- 即使放宽编译器要求，**显式 `legacyReports` 路径不存在、JSON 损坏、或文件存在但没有可用字段**仍分别产生 `evidence_missing`、`evidence_parse_error`、`evidence_tracking_unusable` 失败。
- CLI 对应 `--require-compiler-coverage true|false`、`--no-require-compiler-coverage`（别名 `--allow-missing-compiler-coverage`）、`--evidence-root DIR`。

CLI 其他选项：`--seed --count --depth --targets --modes --corpus --rounds --candidate-seeds --candidate-pool --corpus-cap --legacy-report --campaign-report --real-sample-dir --max-real-samples --skip-execution --self-test --help`。`ok=false` 时退出码非零。

## 证据发现与历史标记

不依赖硬编码时间戳，不扫描全库；默认从 `evidenceRoot`（默认仓库根目录）下的固定入口动态发现：

- **旧覆盖报告**：遍历 `out/` 深度 1~3，发现任意子目录中的 `summary.json`、`coverage_state.jsonl`、`metrics.json`，以及 `out/` 根目录匹配 `cov|coverage|fuzz|metrics|summary|report` 的 `.json/.jsonl`（最多最近 24 个，按 mtime 再按路径稳定排序）。跳过 `semantic_campaign`、`corpus`、`_build` 等目录。新出现的 `out/<新目录>/<新运行>/summary.json` 会被自动读取，无需改代码。
- **`semantic_campaign` 输出**：动态枚举 `out/semantic_campaign/*/report.json`（含根 `report.json`），消费其 `roundRuns` 指向的 `round-*.json` 中的类型、特性计数、配置通过数、checks 与耗时。
- **真实项目样本**：动态发现根目录下所有 `seeds_real*` 目录以及 `regressions/package_seeds`，按排序确定性抽样，按内容哈希去重。

所有历史条目的 `entry.source` 都是 `historical`，并用 `origin` 区分 `legacy_cmd_fuzz` / `semantic_campaign` / `real_project_sample`；当前轮生成的表达式条目为 `source="current"`、`origin="expr_generator"`。报告中的 `evidence.legacy`、`evidence.campaigns`、`evidence.realSamples` 均带 `source:"historical"` 与 `measuredInCurrentRun:false`。当前轮 `verifiedBehavior` 与 `controls` 才标 `source:"current"`。

## 反馈循环、落库、裁剪与去重

1. **候选种子选择**：默认候选种子 `seed..seed+3`，对每个候选调用 `expr/generator.mjs` 的 `generateCases({seed,count,depth})`，用 `features.mjs` 实测 AST 结构/独立解释器语义特征。评分优先保证必需特性完整，其次比较新特性数、新语义特性数，并用 `novelCases`（尚未见过的表达式用例键数）打破饱和后的并列，因此反馈会真实改变下一轮选择。
2. **落库与去重**：原子写入 `<corpus>/state.json`（临时文件 + rename），每轮保存。`seenKeys` 持久保存历史用例/AST+输入键，即使条目被裁剪，后续相同输入仍计为重复，不会在轮间反复回灌。真实样本按内容哈希去重；外部报告按路径+内容哈希去重。
3. **覆盖保留裁剪**：`corpusCap` 默认 256。外部证据条目（`prunable:false`）始终保留；表达式条目用确定性贪心集合覆盖选择，保留所有已覆盖特性。上限不足时覆盖优先并标记 `capExceeded=true`；覆盖丢失会产生 `prune_coverage_lost` 失败。
4. **不污染 `expr`**：默认语料目录是 `regressions/semantic_probes/coverage/corpus`，不会写入 `expr/corpus`；若显式 `corpus` 指向 `regressions/semantic_probes/expr` 内路径会直接返回 `corpus_invalid`，不落盘。自测验证该路径没有被写入。

## 验证行与负控、流水线指标

`controls` 是独立的 oracle 正负控自检（已知正确输出必须接受、注入值差异/缺行/重复行/坏行必须拒绝），不计入验证行指标。`metrics` 顶层流水线计数只统计当前轮生成的验证行（`expectedRows` 跨配置累计），编译失败和缺行不会增加 `verified`：

- `generated`：当前轮跨配置生成的计划验证行数。
- `compiled`：编译成功配置对应的验证行数；编译失败配置为 0。
- `executed`：进入执行并产出判定的验证行数；编译失败/环境失败为 0。
- `verified`：唯一匹配独立解释器预期的验证行数。
- `mismatched`：观测值与预期不一致的验证行数（`value_mismatch`）。
- `compile_failed`：编译失败配置次数（不是行数）；其全部计划行进入 `inconclusive`。
- `inconclusive`：缺行、重复行、坏行、未知行、编译/运行错误、未执行等无法判定的行数。

始终满足 `generated = verified + mismatched + inconclusive`（正常执行到判定的配置）。`coverage.verifiedBehavior` 同步提供 `verifiedRows/mismatchedRows/inconclusiveRows/compileFailedConfigs`。`controls` 另给出 `truePositive/trueNegative/falsePositive/falseNegative`（误报/漏报）、误报率、漏报率、precision、recall；任何误报/漏报或空对照集都会令 `ok=false`。

## CPU 吞吐与墙钟

Linux 上默认从 `/proc/self/stat` 读取 `utime+stime+cutime+cstime` 并除以 CLK_TCK，`cpuSeconds = selfCpuSeconds + childCpuSeconds`，包含 `moon/moonc/moonrun` 等已回收子进程 CPU（`cpuSource="proc_self_stat"`）。`cpuUsageHook` 可用于注入测试快照（可返回 `{ok:false}` 模拟不可用）。

- 只有 CPU 快照可用且增量 >0 时才计算 `casesPerCpuHour`、`checksPerCpuHour`、`verifiedPerCpuHour`（`verifiedChecksPerCpuHour` 同值）。
- CPU 不可用（非 Linux、`/proc` 不可读、`cpuUsageHook` 返回 `ok:false`）时 `throughput.cpuStatus="unknown"`，所有 CPU 吞吐为 `null`，**不会用墙钟冒充 CPU**。
- `wallMs` / `wallSeconds` 始终单独记录，与 CPU 吞吐分开。

## 饱和曲线与裁剪

`metrics.saturation.curve` 每轮记录 `newFeatures`、`cumulativeFeatures`、`casesAdded`、`duplicates`、`checks` 和该轮 controls 计数；末尾连续零新增轮数为 `plateauRounds`，末轮零新增则 `saturated=true`。旧报告真实 `per_input_new/cumulative` 曲线保留在 `metrics.saturation.legacyCurves`（报告/状态中最多保留 12~8 条并确定性抽样首尾）。裁剪结果在 `metrics.pruning` 与 `metrics.corpus`。

## 文件

- `index.mjs`：`run()` API、反馈调度、执行配置、指标汇总与 CLI。
- `features.mjs`：表达式结构/语义特性实测。
- `evidence.mjs`：历史覆盖报告动态发现、真实样本、`semantic_campaign` 输出解析。
- `cpu.mjs`：Linux `/proc/self/stat` CPU（含子进程）解析与不可用标记。
- `corpus.mjs`：持久化、`seenKeys` 去重、覆盖保留裁剪。
- `controls.mjs`：已标注正负控与误报/漏报统计。
- `fixture.mjs`：仅供测试/自测使用的临时合成历史证据固定数据。
- `self_test.mjs`：无 MoonBit 的自动化正负自测（145 checks / 11 cases）。
- `coverage.test.mjs`：`node --test` 正负例、字段一致性测试与真实工具链烟测（12 tests）。
