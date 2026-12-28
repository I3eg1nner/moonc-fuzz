# 语义探针统一运行指南

[返回首页](../README.md) · [语义回归指南](semantic-checks.md) · [报告索引](reports.md)

`scripts/semantic_campaign.mjs` 统一运行旧 `scripts/test_semantic_probes.mjs`
和新模块 `numeric`、`strings`、`expr`、`typed`、`stdlib`、`coverage`，保存隔离配置、
报告、统一 `metrics.json`、复跑说明及持久失败语料，并在报告后调用独立 triage 模块。
`./run.sh semantic-probes [选项]` 仅转发参数到该脚本，不进入原有 fuzz campaign 流程。
`./run.sh semantic-workers [选项]` 和 `./run.sh semantic-matrix [选项]` 分别转发到
`scripts/semantic_workers/index.mjs` 和 `scripts/semantic_matrix/index.mjs`。

## 前置与快速开始

需要 Node.js 18+ 和可用的 MoonBit 工具链（可用 `MOON_HOME` 指定）。
Ubuntu 上安装 MPFR/GMP 开发库：

```bash
sudo apt-get update
sudo apt-get install -y build-essential unzip curl libmpfr-dev libgmp-dev
```

```bash
# 旧探针：固定 4 后端 × debug/release 共 8 配置
./run.sh semantic-probes --suite legacy --seed 42

# 新模块子集与筛选（numeric/strings 不接收 count/depth）
node scripts/semantic_campaign.mjs \
  --suite numeric,strings --seed 42 \
  --targets wasm,wasm-gc --modes debug,release

# typed/stdlib/coverage 接收 count depth seed corpus targets modes，各单轮
./run.sh semantic-probes --suite typed,stdlib,coverage --seed 42 --count 16 --depth 3

# expr 连续多轮，时间预算 120 秒；或固定 5 轮便于确定性复跑
./run.sh semantic-probes --suite expr --seed 42 --count 64 --depth 4 --duration 120
./run.sh semantic-probes --suite expr --seed 42 --rounds 5

# 其他本地入口：worker / 版本矩阵；主 fuzz 可选 --triage 构建依赖
./run.sh semantic-workers --help
./run.sh semantic-matrix --help
./run.sh hybrid 48 600 mbt --triage

# 协调器 stub 自测
node --test scripts/semantic_campaign.test.mjs
```

不指定 `--suite` 等价于 `all`，顺序为 `legacy`、`numeric`、`strings`、`expr`、
`typed`、`stdlib`、`coverage`。

## 套件与选项

| 套件 | 说明 / README | targets/modes | count/depth |
|---|---|---|---|
| `legacy`（别名 `probes`） | `scripts/test_semantic_probes.mjs`，固定 8 配置 | **不能筛选** | 不传 |
| `numeric` | [numeric/README.md](../regressions/semantic_probes/numeric/README.md) | 支持 | 不传 |
| `strings` | [strings/README.md](../regressions/semantic_probes/strings/README.md) | 支持 | 不传 |
| `expr` | [expr/README.md](../regressions/semantic_probes/expr/README.md)，支持多轮/限时 | 支持 | 传，受 expr 上限约束 |
| `typed` | `regressions/semantic_probes/typed/index.mjs`，单轮 | 支持 | 传 |
| `stdlib` | `regressions/semantic_probes/stdlib/index.mjs`，单轮 | 支持 | 传 |
| `coverage` | `regressions/semantic_probes/coverage/index.mjs`，单轮 | 支持 | 传 |

选择 `legacy` 且传入非默认 `--targets`/`--modes` 会直接退出 2，报告固定记录
`fixedConfigurations: 8`、`filterable: false`，不假装可筛选。

原 `legacy` 套件每配置固定 **892** 条探针记录，8 个配置共 7136 项检查；它仍是固定基线，
不是被新测试替换。各生成套件各自增加独立检查，统一报告顶层 `checks` 为各套件之和；
原 `judge.test.mjs` 与各生成模块的 `*.test.mjs` 均在 CI 运行。

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--suite <列表>` | `all` | `all`、`legacy`/`probes`、`numeric`、`strings`、`expr`、`typed`、`stdlib`、`coverage`；可重复或逗号分隔 |
| `--seed <uint32>` | `1` | 基础种子 `0..4294967295` |
| `--count <正整数>` | `100` | 统一目标总用例数：`expr` 上限 256；`typed` 上限 128；`stdlib` 传 `Math.ceil(count/10)` 作为 10 类每类数量（1..32，目标总数最多 320）；`coverage` 直接传 count |
| `--depth <正整数>` | `4` | `expr`/`typed`/`stdlib`/`coverage` 生成深度；仅 `expr` 上限 `GENERATION_LIMITS.depth=6`（不接受 0） |
| `--duration <秒>` | `0` | 仅 `expr`：轮间墙钟预算；`0` 表示单轮 |
| `--rounds <正整数>` | 未指定 | 仅 `expr`：最多轮数，与 `--duration` 先到者停 |
| `--targets <列表>` | `wasm,wasm-gc,js,native` | 只作用于生成套件 |
| `--modes <列表>` | `debug,release` | 只作用于生成套件 |
| `--corpus <目录>` | `out/semantic_probes_corpus` | 可写基础语料目录；`expr` 直接用该路径，`typed`/`stdlib`/`coverage` 分别传 `<目录>/<suite>` |
| `--out <目录>` | `out/semantic_campaign` | 隔离报告根目录 |
| `--triage-store <目录>` | 环境变量或 `out/semantic_probes_triage` | triage 持久目录；优先级：CLI > `MBTFUZZ_TRIAGE_STORE`/`SEMANTIC_TRIAGE_STORE`/`TRIAGE_STORE` > 默认 |
| `--run-id <id>` | 自动生成 | 已存在时拒绝覆盖，退出 2 |
| `--no-emi` | 开启 | 仅 `expr`：关闭等价模输入（EMI）变体；开启时每个输入向量旁多一条 E 行，期望与同输入的 R 行相同，详见 [expr/README.md](../regressions/semantic_probes/expr/README.md) |
| `--emi-poison <模式>` | `auto` | 仅 `expr`：EMI 毒化 `auto`、`trap`、`value` |

选择包含 `expr` 的套件时，入口在开始运行前按 `expr/generator.mjs` 的
`GENERATION_LIMITS` 校验 `count`/`depth`，超限配置直接退出 2 且不创建运行目录；
选择包含 `typed` 时运行前校验 `count <= 128`，选择包含 `stdlib` 时校验
`Math.ceil(count/10) <= 32`（即统一 `--count <= 320`）；未选择对应套件时不受该上限限制。
`expr` 默认生成 EMI 变体，因此它的行数口径比历史报告多出 E 行；跨报告比较
`expectedRows` 时要确认是否带 `--no-emi`。
`numeric`/`strings` 不接收 `count`/`depth`；`typed`/`stdlib`/`coverage` 与 `expr`
一样接收 `count`、`depth`、`seed`、`corpus`、`targets`、`modes`，但三个新套件始终只跑
单轮（`roundsPolicy: single`）。`stdlib` 的 `count` 是每类数量（共 10 类、1..32），
统一 CLI 仍以目标总数计，campaign 传入 `Math.ceil(count/10)`，并在
`config.json` 的 `generationPolicy.stdlib`、`report.json` 的 `options` 与套件
`countPolicy` 中记录映射。

三个新套件的失败 `case.json` 协议互不相同，因此语料严格分目录传入：
`expr` 继续使用 `<corpus>`；`typed` 使用 `<corpus>/typed`，`stdlib` 使用
`<corpus>/stdlib`，`coverage` 使用 `<corpus>/coverage`，避免历史回放或裁剪互相误读。
`all`（含默认不指定 `--suite`）运行 `coverage` 时传 `requireCompilerCoverage:false`：
缺失外部编译器覆盖跟踪时模块结果显式保持 `compiler.status="unknown"`、
`measured:false`、`tracked:false`，campaign 的 `metrics.json` 也同步记录
`external_coverage`，绝不把未知状态计成已跟踪或已验证；单独 `--suite coverage`
保持严格默认（缺历史跟踪会失败）。

## 语料与历史回放

`expr` 会把缩减后的失败案例写入 `options.corpus`，因此默认值绝不用仓库根目录，
而是仓库 `out/` 下独立的持久目录 `out/semantic_probes_corpus`（首次运行自动创建）。
显式 `--corpus` 仍要求目录已存在，并原样使用该目录。

默认语料目录会自动合并版本控制中的历史语料
`regressions/semantic_probes/expr/corpus/*/case.json`：只复制目标目录中不存在的案例，
不覆盖已有失败案例，并在 `config.json`/`report.json` 的 `corpus.historySource`、
`historyImported`、`historySkipped` 中记录。CI 也会在运行前把该版本控制目录复制到
`out/semantic_probes_corpus`，并把整个持久语料目录随报告一起上传为 artifact。

## 模块接口与判定

所有生成模块均为 `regressions/semantic_probes/<suite>/index.mjs`，导出
`async run(options)`，接收 `targets`、`modes`（数组副本）、`seed`（数字）和
`corpus`（绝对目录路径）；`expr`、`typed`、`stdlib`、`coverage` 额外接收
`count`、`depth`（数字）。返回：

```js
{ ok: true, checks: 123, failures: [] /* 可附加诊断字段和 metrics */ }
```

统一脚本校验返回形状并汇总：

- `ok` 必须为布尔值，`checks` 必须为非负有限数字，`failures` 必须为数组；
- 抛出异常、缺模块、结果形状错误、`ok: false`、非空 `failures`、`ok: true` 但
  `failures` 非空，以及**正常运行返回 `ok: true` 但 `checks === 0`** 均判失败（退出 1）；
- legacy 的 `ok: true` 但 `checks === 0` 同样拒绝；其失败按原脚本各类别、非零退出、
  配置数不是 8 或摘要无效分别记录；`checks = expectedRecordsPerRun × 8`；
- 顶层 `checks` 为各套件之和，`failures` 带 `suite`、`round`、`seed` 归属；
- 生成模块可返回 `metrics` 对象；未知/未提供的统计项在统一指标中保持 `null`，
  不会用 `checks` 反推验证数。`legacy`、`numeric`、`strings` 与无 `metrics` 的
  `expr` 结果会从真实 `runs`/`configs`/日志形状保守解析；未执行、出错或缺少
  `counts` 的配置绝不增加 `verified`。

退出码：`0` 全部通过；`1` 检查失败/异常；`2` 参数或配置错误。

## 统一指标 `metrics.json`

每次运行在运行目录写 `metrics.json`，并同时写入 `report.json` 的 `metrics` 与
`metricsFile`。按套件区分：

```js
{
  schemaVersion: 1,
  runId,
  ok,
  policy,
  units: { planned: 'observation_rows', compiled: 'configurations', ... },
  suites: [{
    suite,
    planned, generated,          // 观测行（跨配置累计）
    compiled, executed,          // 配置数量，不可与观测行相加
    verified,                    // 已确认执行的观测行，失败/未执行不增加
    mismatched, compile_failed, errors, inconclusive,
    spec_unclear, specUnclear,   // specUnclear 单列，另给 spec_unclear_observations
    configurations: { planned, passed, failed },
    units: { ... }
  }],
  bySuite: { <suite>: { ... } },
  totals: { planned, generated, verified, compiled, executed, errors,
            inconclusive, spec_unclear, specUnclear, ... },
  totalsByUnit: { observation_rows: {...}, configurations: {...}, ... },
  unknownByField: { field: [suite, ...] },
  triage: { status, module, storeDir, reportFile }
}
```

- **单位约定**：`planned`/`generated`/`verified`/`mismatched`/`spec_unclear_observations`
  为观测行；`errors` 为失败条目；`inconclusive`/`spec_unclear`/`specUnclear` 为案例数。
  `expr.metrics` 的 `compiled`/`executed` 是配置数量；`coverage.metrics` 的
  `compiled`/`executed` 是观测行、`compile_failed` 是配置数量；`typed`/`stdlib`
  套件单位随套件记录在 `units` 中。`totalsByUnit` 按单位分组求和；同一字段跨套件
  单位不一致（如 expr 与 coverage 的 `compiled`）时 `totals` 对应项为 `null`，并列入
  `mixedUnitsByField`，绝不直接相加。
- `expr` 按轮汇总其返回的 `metrics`：
  `{generated, compiled, executed, verified, mismatched, compile_failed, inconclusive}`；
  `planned` 取自 `planned` 或 `generated`，`errors` 取自显式 `errors` 或
  `mismatched + compile_failed`。若 `compiled`/`executed` 明确为 0，`verified` 归零；
  显式 `metrics` 存在但缺少 `verified` 时不会从 `configs.details` 反推。
  当前真实 `expr` 结果没有 `metrics` 时，从 `expectedRows` 与 `configs.details`
  中已通过的配置保守统计观测行，`compiled`/`executed` 保持 `null`。
- `numeric` 从 `runs[].result.counts` 汇总 `expected`/`passed`，忽略带 `error`、缺结果
  或 `ok:false` 未执行配置对 `verified` 的贡献；`ambiguities` 单独进入 `inconclusive`。
- `strings` 从 `runs[].counts` 汇总 `expected`/`passed`；`specUnclear` 单列为
  `spec_unclear`/`specUnclear`（唯一案例数）及 `spec_unclear_observations`（已执行配置
  的观测次数），不会混入错误。`errors` 在无显式指标时退回已确认的 `failures` 条数。
- `legacy` 从旧脚本完整 stdout 日志的 `runs[].result.counts` 与 `configs` 解析，
  `planned = expectedRecordsPerRun × 配置数`；只有存在真实 `counts.passed` 才给
  `verified`，只有摘要计数而无 runs 证据时保持 `null`。摘要无效或解析失败不虚增。
- `typed` 使用真实 `metrics.verifiedRows` 作为已验证观测行，`totalExpectedRows` /
  `expectedRows` 作为计划观测行；`stdlib` 使用 `metrics.checksCompleted` 作为实际完成
  检查行、`expectedChecks` / `expectedRows` 作为计划行；超过计划数的异常值按保守口径
  不记为 `verified`。
- `coverage` 适配 `metrics` 新 7 字段
  `{generated, compiled, executed, verified, mismatched, compile_failed, inconclusive}`，
  并保留 `controls` 正负控统计与 `external_coverage` 状态。控样本数只留在
  `controls.total`/`truePositive`/`trueNegative`/`falsePositive`/`falseNegative`，
  **验证行只取真实 `verified`，不计入控样本，也不以总 `checks` 反推**；缺失外部覆盖时
  `external_coverage.status="unknown"`、`measured/tracked=false`。
- 其他套件只有模块明确返回可确认的 `metrics` 或真实 `runs`/`configs` 形状才统计；
  没有提供的字段记为 `null`，`unknownByField` 列出缺少该字段的套件。
- `totals` 只对已知值求和，若某字段所有套件均未知则为 `null`。

## 报告后 triage 与持久化

`report.json` 首次写出后，入口尝试加载
`regressions/semantic_probes/triage/index.mjs`，调用
`async triageReport({ reportPath, storeDir })`：

- `storeDir` 默认固定为仓库 `out/semantic_probes_triage`（跨运行持久化，不随隔离运行
  目录删除），并在 `config.json`/`report.json` 中记录；多 worker 或多实例可用
  `--triage-store <目录>` 或环境变量 `MBTFUZZ_TRIAGE_STORE` /
  `SEMANTIC_TRIAGE_STORE` / `TRIAGE_STORE` 指向共享持久目录（CLI 优先于 env），
  默认值保持不变且不会在显式指定时写入仓库 `out`；
- 返回结果或错误写入运行目录 `triage.json`，并附加到 `report.triage`；随后重写
  `report.json` 和 `metrics.json`；
- 模块不存在时记录 `status: "skipped"`, `reason: "module_missing"`，不影响结果，
  因而旧 stub 测试无需创建该模块即可通过；模块抛错或返回 `ok: false` 时记为
  triage 失败并使 campaign 退出 1，避免静默丢分诊结果。

## 参考回退与 `specUnclear` 区分

- **numeric 参考回退**：SoftFloat 3e 通过下载/校验/解压到临时缓存后编译；离线
  （`MBTFUZZ_SOFTFLOAT_OFFLINE=1`）且缓存不可用时，`references.softfloat.available`
  为 `false` 并记录原因，不会伪装成已使用 SoftFloat。系统 `libmpfr` 编译失败时回退到
  `node-math-libm-fallback`，在 `references.mpfr.providerUsed`/`fallbackReason` 中显式记录；
  `referenceDisagreements` 记录 SoftFloat 与内置 BigInt 参考的分歧，属于失败/参考问题。
- **strings `specUnclear`**：Float 字面量同时存在直接单次舍入与经 Double 的二次舍入两个
  允许模型，观测匹配任一模型时记录到 `specUnclear`（不算失败），两者都不匹配才失败。
  它在 `metrics.json` 中单列为 `spec_unclear` / `specUnclear`（唯一案例数）和
  `spec_unclear_observations`（观测行次数），不计入 `errors`；`verified` 仍按模块
  `passed` 观测行统计。它与 numeric 的离线回退、参考分歧和 `ambiguities` 合同歧义
  （计入 `inconclusive`）不是同一类别。
- CI 在选择了 `numeric` 时读取最新 `suites/numeric/round-000.json` 的
  `result.references`，强制要求 `softfloat.available === true`、
  `mpfr.providerUsed === 'libmpfr'` 且 `referenceDisagreements` 为空；未选择 `numeric` 则跳过该检查。

## 种子与限时

- 第 0 轮直接使用 CLI `--seed` 原值（不派生），相同种子可复现首轮；
- `expr` 第 `n >= 1` 轮种子为 `FNV-1a-32("${baseSeed}:expr:${n}")`，实际值记入
  `report.json` 的 `suites[].roundRuns[].seed`；
- `numeric`、`strings`、`typed`、`stdlib`、`coverage` 单轮使用基础种子；
  `expr` 未给 `--duration`/`--rounds` 时单轮；
- `expr` 仅在第 0 轮维持默认自动回放既有历史语料；`round > 0` 传 `replay: false`，
  避免同一失败在连续多轮中被重复回放统计或拖慢/误标其他种子。新发现仍在当轮失败并保存，
  下次 campaign 第 0 轮自动回放；
- `--duration` 只在轮次间检查截止时间，不强行中断当前轮，可能略超预算；需要严格复现时
  用 `--rounds N --duration 0`。

## 隔离报告与复跑

每次运行在 `--out` 下创建独立目录，包含：

```text
<run-dir>/
  config.json           # 运行前配置、绝对路径、种子规则、语料历史与 triage 持久化目录
  report.json           # ok/checks/failures/suites/roundRuns/metrics/triage 等
  metrics.json          # 统一按套件统计的计划/验证/错误/不可判定与 expr 细分指标
  triage.json           # 报告后 triage 模块的调用结果或跳过/错误记录
  RERUN.md              # 中文复跑说明与原命令
  rerun.sh              # 可执行复跑脚本，新建隔离目录
  suites/<suite>/       # result.json、逐轮 round-NNN.json；legacy 另存 stdout/stderr
```

运行目录保持隔离不覆盖；triage 的 `storeDir` 默认位于仓库 `out/semantic_probes_triage`，
跨运行累积持久化。主 fuzz 入口 `./run.sh ... --triage` 会在启动前额外构建
`cmd/triage` 与 `cmd/minimize` 的 native debug 依赖（`cmd/fuzz` 仍按 release 构建），
再向 fuzz 传入已有 `--triage` 开关。

最终报告 JSON 输出到 stdout，进度摘要输出到 stderr；失败时报告与配置仍保存。
`bash <run-dir>/rerun.sh` 会以相同配置在 `--out` 下新建目录，不覆盖原报告；
`--suite all` 或默认生成的复跑命令会保留 `--suite 'all'`（不会展开成七项列表），
确保新环境复跑仍采用 all 的 coverage 宽松口径；原先显式套件列表继续原样保留严格口径。
显式重复 `--run-id` 会退出 2。

## 定时与手动 CI

[`.github/workflows/semantic-campaign.yml`](../.github/workflows/semantic-campaign.yml)
支持每周定时和 `workflow_dispatch`：

1. Ubuntu 安装 `build-essential unzip curl libmpfr-dev libgmp-dev`，按现有方式用
   `https://cli.moonbitlang.com/install/unix.sh` 安装最新 MoonBit；
2. 运行 `scripts/semantic_campaign.test.mjs`、原 `regressions/semantic_probes/judge.test.mjs`，
   并遍历各生成套件目录（当前含 `numeric`、`strings`、`expr`、`typed`、`stdlib`、`coverage`）
   运行所有存在的 `*.test.mjs`（无测试文件的目录打印跳过）；
3. 将版本控制的 `regressions/semantic_probes/expr/corpus` 重新加载到
   `out/semantic_probes_corpus`，运行真实 campaign；
4. 若选择了 `numeric`，校验 numeric `round-000.json` 中 SoftFloat/libmpfr 实际可用且
   `referenceDisagreements` 为空（未选择时跳过）；
5. 无论步骤成功或失败都上传 `out/semantic_campaign/`、`out/semantic_campaign-ci/` 和
   `out/semantic_probes_corpus/`，保留失败报告。

手动输入包括 suites、seed、count、depth、duration_seconds、targets、modes；
默认 suites=`all`，若只填部分 targets/modes 需同时把 suites 改为不含 `legacy` 的列表。
工作流只读且不使用密钥或凭据。

## 自测

`node --test scripts/semantic_campaign.test.mjs` 用临时 stub 覆盖正例与负例：
参数转发、legacy 固定八配置与筛选报错、套件选择与参数/绝对语料路径、默认 out
持久语料创建及历史导入、首轮种子原值复现、多轮种子/限时、expr 生成上限校验、
三个新生成套件完整参数、单轮行为、语料子目录隔离、stdlib `Math.ceil(count/10)`
映射与 typed/stdlib 上限正负例、`all` 包含全部套件及 coverage
`requireCompilerCoverage:false`/单独严格对照、统一 `metrics.json`
（legacy/numeric/strings/expr 真实形状正例、`specUnclear` 单列、expr 配置数与观测行
单位区分、typed `verifiedRows`/stdlib `checksCompleted`/coverage 新 7 字段与控样本
分离、跨套件不同单位不相加、未执行配置和真实形状负例不虚增 `verified`、未知指标为
`null`）、triage 默认与 `--triage-store`/env 持久目录、缺模块跳过/抛错失败、
`ok:true && checks:0` 负例、失败退出码、报告隔离、拒绝覆盖、复跑文件保存、配置错误、
`run.sh` 的 semantic-workers/semantic-matrix 转发与 `--triage` 依赖构建要求，以及工作流基本要求。
