# Fuzz 框架改进与验收

2026-12-22 本地验收。保留已有工作区，不提交、不推送、不触发远程运行。每批须通过正例、负例和适用的真实工具链检查。已知编译器差异要保留证据并报告，不能通过忽略失败或修改预期来通过测试。

| 批次 | 交付范围 | 验收标准 |
|---|---|---|
| 1 | 统计、复核与缩减 | 区分生成、编译、执行、验证、值差异、编译失败、无法判定；编译失败不能增加验证数。候选独立复跑三次，分类稳定、偶发及环境失败。语义错误和已有 ICE 样例都能缩减、保留原件并跨配置复核，失败可回退。 |
| 2 | 归类与历史 | 归一化诊断、阶段和目标，按签名聚类，保留首次、最近、出现次数及上游编号。相同输入不重复建档，已知、未知、偶发和不可判定分开。#1416 固定最小样例与对照进入回归。 |
| 3 | 类型化生成与等价变换 | 固定种子重现。覆盖宽整数、Float、Byte、Char、Bytes、元组、结构体、枚举、Option、Result、匹配、trait、泛型约束、错误、异步、可变状态及视图。受约束变换对照独立预期，注入差异必失败。 |
| 4 | 覆盖与语料 | 分开记录编译器覆盖、语言特性、已验证行为；无跟踪数据标未知。可复用旧框架覆盖、真实样本和跨轮语料，反馈影响选择；重复输入去重，裁剪保留覆盖，输出饱和曲线与吞吐及误报控制数据。 |
| 5 | 标准库 | 整数边界、移位、数值转换、切片、Unicode、Map/Set、排序、正则、JSON、错误传播与清理分别有可执行参考断言。区分工具链、core 和运行时线索。四后端两模式验证。 |
| 6 | 运行管理 | 多 worker 不重复任务；CPU、进程树、内存、磁盘和时间有预算。验证超时回收、临时目录清理、健康记录和中断后继续；不覆盖历史结果。 |
| 7 | 版本矩阵与本地 CI | #1364、#1368、#1413、#1416 覆盖历史及 stable/latest/nightly 可用工具链，区分修复、未修、回归、变化和不可判定，缺版本不可报通过。轮换种子且可重放，汇总历史趋势，验证工作流配置和本地等价命令。 |

## 验收记录

本轮七批由 OpenCode 的 ISRC DeepSeek 1214 实施，按上表分批验收。原始记录保存在本机 `out/local-acceptance-20261222-zXnQh6/`，下列文件名均相对此目录。

- [x] 1. [统计与缩减](regressions/semantic_probes/expr/README.md)　`final-1416/report.json` 记录预期的编译失败，验证行数为 0。独立复现 3/3，100 个用例缩至 1 个，源码长度从 248234 降到 4067，仍匹配 JS release 链接阶段的 `Not_found`。缩减件在其余 7 个配置均通过复核。
- [x] 2. [历史归类](regressions/semantic_probes/triage/README.md)　`merged.json` 中两份新旧报告归入同一已知问题 #1416，新增 0 个。保留最小回归样例及对照。
- [x] 3. [类型与变换](regressions/semantic_probes/typed/README.md)　覆盖 22 类特性，100 组原式及变换共检查 1600 行。6 个配置实际执行异步代码。wasm-gc 两种模式使用同步替代，明确记录异步覆盖缺口。
- [x] 4. [覆盖与语料](regressions/semantic_probes/coverage/README.md)　`feedback1.json`、`feedback2.json` 显示反馈使相同初始种子的第二轮选用 1215。30 项判定器对照含 24 项阳性和 6 项阴性，未见误报或漏报。编译器覆盖复用历史数据，本轮未重新采集 QEMU 数据。无历史数据时 all 标记 unknown，显式 coverage 仍严格检查。
- [x] 5. [标准库](regressions/semantic_probes/stdlib/README.md)　10 组各 10 个用例，四后端各运行 debug 和 release，共核对 800 行。
- [x] 6. [并发运行](scripts/semantic_workers/README.md)　双 worker 运行期间并发恢复被拒绝，退出码 2。结束后恢复成功，`workers/locked/state.json` 和 `resume2.json` 记录 3 个任务各执行一次，待运行 0 个。预算、超时清理与中断恢复另有自动测试。
- [x] 7. [版本矩阵](scripts/semantic_matrix/README.md)　`matrix-final.json` 覆盖 4 个角色、3 个不同版本，stable 和 latest 同为 RC2。16 项中 11 项未修复，4 项 #1413 规范未明确，1 项部分修复。nightly 的 #1416 主样例有 7/8 符合预期，JS release 仍失败，对照 8/8 通过。无缺项，无新增回归。工作流校验和本地 CI 通过，未运行 GitHub Actions。

### 最终联跑

`tests.txt` 记录 125 项自动测试全部通过，无跳过。`accepted/report.json` 和 `accepted/metrics.json` 记录七套测试共 47230 项检查，其中程序输出 47200 行，另有 30 项判定器对照。输出包含 4 个规范未明确的字符串用例，共 32 次观察，未计为已确认缺陷。部分套件未单列编译和执行计数，汇总字段保留 null。

在无历史 out 目录的隔离副本中，初跑与生成的 `rerun.sh` 各通过 41806 项检查，编译器覆盖均为 unknown。见 `fresh-metrics.json` 与 `replay-metrics.json`。

## P0：让语义判定在主循环里真正生效（2026-12-25）

问题有两个，都出在主循环的输入和编译配置上：

1. T2 给缺 `main` 的输入补的是 `fn main { () }`（`cmd/fuzz/main.mbt` `with_main`），
   而默认种子是核心库模块。于是 `out/latest-long` 的 2 小时 campaign 里
   47,966 次迭代、89 次差分尝试的 `diff_nonempty` 是 0：语义 oracle 从未比较过任何值。
2. T2/T3 与跨后端 oracle 全程 `-O0`，优化器路径从未在生成输入上执行过。

改动：

- `moonbit/oracle/optdiff.mbt`：同一 target 上 `-O0` 与默认优化各构建、链接、运行一次，
  判定复用 `classify_diff`。产物名带 `o0` / `opt` 标签，不覆盖跨后端产物。
- `moonbit/cmd/fuzz`：`--opt-diff` 开关、`opt_diff_*` 计数（不并入
  `finding_candidates`，两臂共享 target，候选属于优化器而不是后端）、
  `findings/opt_diff/OPT_DIFF/` 证据。
- `run.sh`：新增 `runnable` campaign，默认 `templates/` 种子、`DEEP_P=50`、`OPT_DIFF=1`。
- `scripts/audit_run.sh`：增加 opt-diff 计数一致性检查，字段不存在时跳过。
- 顺带修掉一个已有收尾缺陷：`save_coverage_state` 用 `sh -c sync` / `sh -c mv`，
  墙钟守卫只杀直接子进程，超时后 `sync` 留在进程组里，supervisor 判整轮 incomplete
  （rc 90）。改为直接 exec，`sync` 预算 5 s → 30 s。

验收（`OUT=/tmp/opencode/mb_runs TRACE_T1=0 TRACE_T2=0 TRACE_T3=0 ./run.sh runnable 4 120`，
4 worker，工具链 `moonc v1.0.0-rc3+59b6157b9`）：

| 指标 | 值 |
|---|---:|
| 迭代 / T2 / T2 成功 | 1290 / 716 / 693 |
| 跨后端差分尝试 / 有输出 / 双方有输出且一致 | 693 / 693 / 693 |
| 优化级别差分尝试 / 有输出 / 双方有输出且一致 | 693 / 693 / 693 |
| 两臂产物字节不同 | 693 |
| 类型有效 IR 参考比对 / 不同程序 | 689 / 487 |
| 候选 / 崩溃事件 | 0 / 0 |

对照：同一 campaign 关掉 `OPT_DIFF`（90 s）时 781 次差分同样全部有输出；
`out/latest-long` 是 0/89。supervisor rc=0、无孤儿；`audit_run.sh` 通过，
把 `opt_diff_same_nonempty` 或 `opt_diff_candidates` 改错的负控返回非零。
单测：`moon test oracle` 17/17，`moon test cmd/fuzz` 47/47。

边界：693 次一致只说明这批输入上两臂与后端一致，不说明优化器正确。
`runnable` 的种子只有 25 个模板加 IR 程序，多样性远小于默认语料。
`opt_diff` 候选的 stage 是 `opt_diff`，`cmd/triage` 目前没有重放规则，会判为
schema_invalid/inconclusive。

## P1：等价模输入（EMI）接入 expr 通道与 campaign（2026-12-25）

问题：跨后端差分和独立参考都只比较"算出来的值"。编译器把一段本不该执行的代码编译错，而各后端与参考对活代码的取值一致时，两者都看不见（`findings/methodology.md` §7 点名的盲区）。typed 通道现有的 10 个变换对所有输入等价，不产生这类压力。

改动：

- `expr/interpreter.mjs`：可选观察者（`visited` / `skipped`）与 `trap` 节点；观察者不改变任何取值。
- `expr/ast.mjs`：`isWellDefinedAst` 接受 `trap`。
- `expr/emi.mjs`：死代码收集、毒化、变体自证、负控变体、`classifyEmiFailure`。
- `expr/emit.mjs`：`trap` 发射、`E` 行与 `case_N_e_j` 函数；`expr/runner.mjs`：行协议接受 `E`，新增 `runSingleEmiCase`。
- `expr/index.mjs`：`--emi` / `--poison` / `--inject-fault`。E 行与普通行同程序发射。E 行值不符走既有流程：最小化变体（每个候选都要重新通过解释器的"模输入等价"自证）→ 三次独立复验 → 语料 → 回放。链接后中止且存在 trap 毒化记 `emi_trap`，存证据并重跑三次。
- `expr/corpus.mjs`：回放 EMI 证据时用同一套 trap 毒化判定，否则重放会被记成 changed。
- `triage/index.mjs`：`emi_trap` 归 run 阶段，code 为 `emi_trap:site=<tag>`。
- `scripts/semantic_campaign.mjs`：expr 套件默认开启（`--no-emi` 关闭，`--emi-poison auto|trap|value`），并写入 `config.json`。
- `expr/emi.test.mjs`：16 项单测，不调用 MoonBit，其中 4 项用模拟编译器走完整流水线。
- 毒化升级（长跑后追加）：`expr/generator.mjs` 新增 `generatePoisonExpr`；`emi.mjs` 在 auto 模式下
  对唯一上下文优先用随机生成的同类型表达式毒化（可读运行参数，可含循环、折叠、闭包、数组），
  要求它在该输入下的取值与活分支不同，四次尝试都失败才退回字面量；新增 `exprPoison` 计数。

验收（`moonc v1.0.0-rc3+59b6157b9`，四后端 × debug/release）：

| 配置 | 输入向量 | 有死代码 | 死点 | 值毒化 | trap | 结果 |
|---|---:|---:|---:|---:|---:|---|
| seed 1214, count 64, depth 4, auto | 128 | 107 | 318 | 251 | 67 | 8 配置各 315 行，0 失败 |
| seed 7, count 128, depth 5, trap | 256 | 223 | 1178 | 0 | 1178 | 8 配置各 623 行，0 失败 |

- 集成路径正例：`index.mjs --emi --seed 1214 --count 64 --depth 4` 8 配置、2520 项检查
  （每配置 315 行，含 107 个 E 行）、0 失败；变体自证 `rejected=0`。
- 负控：`index.mjs --emi --inject-fault auto`（seed 1, count 8, 6 配置）全部 `emi_trap`，
  tag `fault`，三次复跑 3/3 稳定，证据 6 份，退出码 1。
- campaign：`semantic_campaign.mjs --suite expr --count 16 --depth 3 --seed 7`
  672 行（含 20 个 E 行）、8/8 配置、triage ok。
- 长跑：`semantic_campaign.mjs --suite expr --seed 20261225 --count 96 --depth 5
  --duration 1800`（30.1 分钟，37 轮，296 个配置）共 139,592 项检查、0 失败、0 语料条目、
  triage 0 事件。EMI 侧：3,552 个用例、7,104 个输入向量、6,201 个变体（E 行 × 8 配置 =
  49,608 次观测）、33,753 个死点（24,789 值毒化、8,964 trap）、902 个输入无死代码、
  910 个含共享节点、1 个因毒化后与原式相同被丢弃（`unchanged`）。按不同变体计，0 次观察的
  95% 上限约为 3/6201 ≈ 0.05%；同一变体在 8 个配置下的观测不独立，不能按 49,608 计。
- 长跑（表达式毒化）：`semantic_campaign.mjs --suite expr --seed 20261226 --count 96 --depth 5
  --duration 1800`（30.0 分钟，36 轮，288 个配置）共 133,384 项检查，**6 次失败**，全部是
  `moonc link-core` 的 `Error: Not_found` ICE（js 目标）。EMI 侧：3,456 个用例、6,912 个输入向量、
  6,084 个变体、32,977 个死点（表达式毒化 23,418、字面量 553、trap 9,006）、7 个变体被丢弃
  （均为 `unchanged`）。6 份证据在全新运行中全部复现。
  - 5 次是 js/release，triage 归入已知 #1416（`v1|build|js|release|toolchain_ice|link-core:Not_found`）。
  - 1 次是 **js/debug**（第 30 轮），签名 `v1|build|js|debug|toolchain_ice|link-core:Not_found`，
    不在已知表内（已知表只覆盖 js/release；#1416 固定样例在当前工具链上 js/debug 已输出 2）。
    该程序在 js/debug 与 js/release 都 ICE，其余 6 个配置 465 行全部正确。triage 记为
    inconclusive（`verification-not-reproduced`，当时自动缩减失败）。
  - 自动缩减失败的原因是 `reduce_ice.mjs` 不能从 seed/count/depth 重建带 EMI 的程序；已让
    `recoverGeneratedCases` 与表达式缩减支持 EMI（`emi.mjs` 导出 `buildEmiForCases`），
    并让跨后端核对区分"原程序在该配置同样失败"（`same_failure_as_original`）与缩减引入的新失败。
  - 缩减结果：js/debug 证据 96 个用例缩到 1 个，源码 616,539 → 6,221 字节；js/debug 3/3 稳定；
    跨后端 6 个配置 4 行全部正确，js/release 记为 `same_failure_as_original`。再手工缩到 29 行（含空行）。
  - 候选见 [findings/candidate_js_debug_link_ice.md](findings/candidate_js_debug_link_ice.md)：
    单文件独立包（29 行，含空行）在 js/debug 与 js/release 都 `moonc link-core` `Error: Not_found` ICE，其余 6 个配置
    输出 `5`；只把 `|| false` 换成 `&& false` 的对照 8/8 正常。#1416 固定样例在同一工具链上
    js/debug 已输出 2。带 `OCAMLRUNPARAM=b` 的栈顶两帧：js/debug 是
    `In_channel.input_all` ← `Js_printer.with_sloc`，js/release 与 #1416 样例在本工具链上
    同为 `Sys.getenv_opt` ← `Driver_util.link_core`；各 3/3 稳定。0.10.20 与 RC2 上 4 个配置
    均正常，RC3 上复现。草稿 `issues/11-js-debug-link-not-found.md` 经两轮独立复核：第一轮
    No-Go，4 个阻塞项；第二轮 No-Go，1 个阻塞项（措辞）；均已修正
    （[findings/issue_draft_review_js_debug.md](findings/issue_draft_review_js_debug.md)）。
    待审阅，未提交上游。
- 回归：`expr`、`batch1`、`emi`、`triage`、`semantic_campaign` 共 69 项单测通过；
  expr `self_test` ok（9944 项检查）。

边界：0 失败只说明这批变体上没有观察到不一致，不说明优化器正确。`emi_trap` 不做最小化，
证据是整份程序，三次复跑只回答"是否稳定"。E 行最小化只动变体，原式不变。值毒化只保证与
所选输入下活分支的取值不同，重复作用域默认用 trap。死代码产量取决于生成器是否把参数放进
条件，本轮 128 个输入向量里有 21 个没有死代码、3 个含共享节点。campaign 默认开启后 expr 的
行数口径与历史报告不同（多了 E 行），跨报告比较 `expectedRows` 时要注意。

## 第 0 步：expr 通道的评测与语料设施（2026-12-25）

目标：让 expr 通道的每个后续能力都能被量化，不再出现"作废的 A/B"。三块都在
`regressions/semantic_probes/expr/`，不依赖编译器反馈，不调用 LLM。

- `coverage.mjs`：静态特性覆盖（结构、作用域、行种类、值类别、毒化种类、死点数量），
  `FeatureUniverse` 只返回新增项。
- `queue.mjs` + `index.mjs --interesting` / `--replay-interesting`：把"引入新特性且全部行
  已验证"的用例写入 `<corpus>/interesting/`，带插入顺序、特性计数和上限；执行错误或
  无法归到用例的失败时整轮不入队。
- `bench.mjs`：多种子、固定 CPU 预算（GNU time 的 user+sys）、乱序执行、按种子配对的差
  与 bootstrap 区间；主指标为每 CPU 小时验证行数。

验收：

- 单测：`step0.test.mjs` 9 项通过；expr、batch1、emi、step0 共 41 项通过。
- 真实工具链冒烟（`--seed 1 --count 8 --depth 3 --emi --interesting`，js 与 wasm-gc 的
  debug/release）：188 项检查、0 失败；8 个用例全部入队，新增 80 个特性；
  `--replay-interesting` 8 条、31 行、1/1 配置通过。
- bench 冒烟（2 个 arm × 2 个 seed × 20 CPU-s，`count 16 / depth 3`，4 个配置，57 秒）：
  CPU 来自 GNU time，0 失败、0 轮次错误；`emi-auto` 比 `base` 的每 CPU 小时验证行数
  中位数高约 3.4 万（bootstrap 95% 约 [3.2 万, 3.7 万]），2/2 个 seed 上升。**这不是结论**：
  只有 2 个 seed、20 CPU-s，脚本已打印"少于 5 个种子"的提醒。

边界：静态特性不是编译器覆盖；队列还没有调度器。

### 正式基线（2026-12-25）

`bench.mjs --seeds 1,7,2026,1214,42 --budget-cpu 120 --count 32 --depth 4
--arms base,emi-auto,emi-trap,emi-value`（8 个配置，160 轮，2,529 CPU-s，20.5 分钟墙钟，
0 失败、0 轮次错误）。每 CPU 小时，5 个 seed 的中位数 [最小..最大]：

| arm | 轮数 | 验证行 | 非 EMI 验证行 | 用例 | 变体 | 死点 |
|---|---:|---:|---:|---:|---:|---:|
| base | 50 | 254,606 [249,892..258,524] | 254,606 | 9,093 [8,925..9,233] | 0 | 0 |
| emi-auto | 36 | 261,082 [258,410..275,912] | 176,304 [175,019..190,021] | 6,297 | 10,597 | 34,183 |
| emi-trap | 37 | 272,790 [269,057..289,199] | 184,682 | 6,596 | 11,132 | 35,547 |
| emi-value | 37 | 276,969 [273,562..291,629] | 187,348 | 6,691 | 11,222 | 36,314 |

按种子配对、相对 base 的差：

| arm | 验证行 | 非 EMI 验证行 | 用例 | 变体 |
|---|---|---|---|---|
| emi-auto | +8,842（95% [6,476, 17,388]，5/5 上升） | −74,770（0/5 上升） | −2,670（[−2,797, −2,447]） | +10,597 |
| emi-trap | +20,584（[18,185, 30,676]，5/5） | −66,103（0/5） | −2,361 | +11,132 |
| emi-value | +26,351（[22,363, 33,105]，5/5） | −62,543（0/5） | −2,234 | +11,222 |

读法：

- "验证行"在有无 EMI 之间不可直接比较：EMI arm 每个用例多出 E 行。
- 同类比较是非 EMI 验证行和用例数：EMI 让每 CPU 小时的非 EMI 行少约 26–30%，用例少约
  24–29%（程序更大，每轮约 17–18 CPU-s，base 约 12.5 CPU-s）。
- 换来的产出是每 CPU 小时约 1.06–1.12 万个模输入变体、3.4–3.6 万个死点。
- 三种毒化的吞吐差别在几个百分点内；这一轮没有出现任何缺陷（4,850 个用例、约 5,700 个变体）。
- 这是基线，不是结论：没有覆盖反馈、没有变异器，种子间范围很窄但只有 5 个 seed。

后续对比（反馈、变异器）用同一组 seed 和预算，以非 EMI 验证行和用例数看吞吐，以变体和死点
看 EMI 产出。bench 已新增 `verifiedNonEmiPerCpuHour`（本次运行用的是旧口径，表中的非 EMI
数字由单元数据按同一公式算出）。

## 第 1 步：编译器反馈接入 expr 通道（2026-12-25）

- `expr/feedback.mjs`：逐用例把 case 编成小的库包，`moonc build-package` 以 `-O0` 与默认各编
  一次，比较 `.core` 的大小与摘要（约 30–40 ms 一个用例，不链接、不执行）。给出 `fired`、
  `delta`、诊断码、`fb:*` 特性和能量 `1 + log2(1 + delta/256)`。不判断正确性。
- `expr/index.mjs --feedback`：逐用例测反馈，写进报告与队列（队列条目的特性加 `fb:*`，并
  记录 `feedback`）。
- `expr/index.mjs --parents N`：从队列按能量取 N 个父本，换输入后并入本轮；变体按新输入重建。
  `expr/generator.mjs` 新增 `mutateInput` / `mutateInputs`。
- `expr/emit.mjs` 新增 `buildCaseLibrary` 与 `LIBRARY_HELPERS`（`HELPERS` 文本不动，保证
  已保存证据仍能从 seed 重建）。
- `expr/bench.mjs` 新增 `emi-fb`（`--emi --feedback --interesting --parents 8`）与
  `emi-fb-noparents` 两个 arm，以及 `firedPerCpuHour`、`queueSavedPerCpuHour` 两个速率。

验收：

- 单测：`step1.test.mjs` 7 项通过；expr、batch1、emi、step0、step1 共 48 项通过。
- 真实工具链三轮（`--emi --feedback --interesting --parents 4`，8 用例，js/debug）：
  每轮 8 个用例全部测到反馈、全部 `fired`，三轮分别用时 242 / 253 / 228 ms；第 2、3 轮
  各取到 4 个父本，队列 8 → 12 → 16；0 失败。
- 与基线的同预算对比（`bench.mjs --seeds 1,7,2026,1214,42 --budget-cpu 120 --count 32
  --depth 4 --arms base,emi-auto,emi-fb,emi-fb-noparents`，151 轮、2,574 CPU-s、22 分钟，
  0 失败）。每 CPU 小时，5 个 seed 的中位数：

| arm | 轮数 | 非 EMI 验证行 | 用例 | 变体 | 死点 | 死点/用例 | 新入队 |
|---|---:|---:|---:|---:|---:|---:|---:|
| base | 50 | 247,875 | 8,853 | 0 | 0 | – | 0 |
| emi-auto | 34 | 174,048 | 6,216 | 10,184 | 32,844 | 5.18 | 0 |
| emi-fb | 33 | 167,402 | 5,979 | 9,902 | 33,123 | 5.54 | 701 |
| emi-fb-noparents | 34 | 164,464 | 5,874 | 9,886 | 31,439 | 5.40 | 651 |

按种子配对的差（中位数，5 个 seed 里上升/下降的个数）：

| 比较 | 非 EMI 验证行 | 用例 | 变体 | 死点 |
|---|---|---|---|---|
| emi-fb − emi-auto | −6,064（1/4） | −217（1/4） | −152（1/4） | +279（3/2） |
| emi-fb-noparents − emi-auto | −9,709（1/4） | −347（1/4） | −553（1/4） | −1,482（1/4） |
| emi-fb − emi-fb-noparents | +3,645（3/2） | +130（3/2） | +278（3/2） | +1,683（3/2） |

读法：

- 测反馈的代价是吞吐下降约 3–6%（每轮 32 个用例约 1.1 s），与预期一致。
- `fired` 饱和：所有被测用例的 `-O0` 与默认产物都不同（`fired/h` 等于 `cases/h`），
  有区分度的只有 `delta`（能量）。
- 只换输入的父本循环在这个预算下**没有可测量的收益**：相对不取父本的 arm，吞吐、变体、
  死点都是 3 升 2 降；死点/用例从 5.40 升到 5.54，幅度在噪声内。
- 队列每 CPU 小时新增约 650–700 条（约 11% 的用例带来新的特性组合）。
- 4 个 arm 共 2,574 CPU-s 没有出现任何缺陷。

结论：反馈的**测量**部分成立且便宜；父本循环要等表达式变异（下一步）才有意义。
这是负结果，按原样记录。

边界：`fired` 在小用例上几乎恒为真，区分度来自 `delta`；诊断码目前是常数噪声；反馈不含
链接期与运行期；父本只换输入，不改表达式。

## 第 2 步：表达式变异器（2026-12-27）

- `expr/mutate.mjs`：类型化 AST 上的 12 个类型保持算子（结构替换、供体拼接、6 种包装、取反、
  交换、恒等式、边界字面量），以及独立的类型检查 `typeOf`（含作用域）和
  `validateMutant`（类型 + `isWellDefinedAst` + 解释器对每个输入可求值）。
- `expr/index.mjs --parents N --mutate M [--mutation-steps K]`：每个父本做 M 个变异体，
  保留父本输入；每轮至少留一个新用例；报告里给出变异体数量与算子分布。
- `expr/bench.mjs` 新增 `emi-mut` arm（`--parents 4 --mutate 4`）与 `mutantsPerCpuHour`、
  `energyPerCpuHour`、单元末的 `universeSize`。

验收：

- 单测：`step2.test.mjs` 7 项通过（每个算子在生成语料上可达、变异体必过三道检查、确定性、
  作用域逃逸与非法除数被拒、流水线里变异体的期望值由解释器给出并被模型编译器核对）；
  expr、batch1、emi、step0、step1、step2 共 55 项通过。
- 真实工具链三轮（`--emi --feedback --interesting --parents 4 --mutate 4`，16 用例，
  8 个配置）：第 2、3 轮各为 4 个父本 + 11 个变异体 + 1 个新用例，768 项检查全部通过，
  0 失败；算子分布每次不同；队列 12 → 13。
- 对比 bench 抓到并已修复一个我们自己的崩溃（不是编译器缺陷）：变异器会造出分支是数组的
  `if`，EMI 侧对数组类型的死子树用字面量毒化时 `canonicalValue` 抛
  `cannot canonicalize type intarray`，整轮以 `fatal` 结束。现在数组类型的死子树一律用
  trap；`isWellDefinedAst` 接受 `intarray` 类型的 trap；bench 把这类崩溃单独计入 `fatal`
  列并以非零退出。修复后重跑原失败单元（seed 1214）：8 轮、0 失败、0 fatal。
  回归测试在 `step2.test.mjs`（单测共 56 项通过）。

### 与基线的同预算对比

`bench.mjs --seeds 1,7,2026,1214,42 --budget-cpu 120 --count 32 --depth 4
--arms base,emi-auto,emi-fb,emi-mut`（151 轮、约 2,550 CPU-s、21 分钟）。`emi-mut` 因上面
的崩溃在修复后单独重跑（35 轮、640 CPU-s、0 失败、0 fatal）。每 CPU 小时，5 个 seed 的中位数
[最小..最大]：

| arm | 非 EMI 验证行 | 用例 | 变体 | 死点 | 变异体 | 能量 | 特性宇宙 |
|---|---:|---:|---:|---:|---:|---:|---:|
| base | 251,548 | 8,984 | 0 | 0 | 0 | 0 | – |
| emi-auto | 175,782 | 6,278 | 10,489 | 33,389 | 0 | 0 | – |
| emi-fb | 168,779 | 6,028 | 10,145 | 33,888 | 0 | 23,773 | 119 |
| emi-mut（修复后重跑） | 183,065 [132,894..197,164] | 6,538 | 10,537 | 39,645 | 2,773 | 26,702 | 118 |

按种子配对的差（中位数，5 个 seed 里上升/下降的个数）：

| 比较 | 非 EMI 验证行 | 用例 | 变体 | 死点 | 能量 |
|---|---|---|---|---|---|
| emi-mut − emi-fb | +8,078（4/1） | +288（4/1） | +392（4/1） | +5,418（4/1） | +2,546（4/1） |
| emi-mut − emi-auto | +6,503（4/1） | +232（4/1） | +48（3/2） | +4,798（4/1） | +26,702（5/0） |
| emi-fb − emi-auto | −5,726（0/5） | −205（0/5） | −344（0/5） | −620（2/3） | +23,773（5/0） |

读法：

- 表达式变异相对只换输入的父本：吞吐高约 5%，死点多约 16%，能量高约 11%，4/5 个 seed 一致。
- 特性宇宙没有增长（118 对 119）：这 120 CPU-s 内变异没有带来新的特性组合，静态特性面已经饱和。
- seed 1 是离群点（每轮约 24 CPU-s，其他 seed 约 15）。该单元队列里的程序更大（中位 43 节点、
  最大 119；seed 7 是 30 和 94）：按能量选父本会偏向大程序，拖慢轮次。
- 四个 arm 共约 2,550 CPU-s，没有出现编译器缺陷。

结论：变异器让"优化器友好"的程序和死代码都变多了，但多样性没有提升。下一步要么换更有区分度
的反馈（覆盖），要么让能量按程序大小归一化并给父本设大小上限，要么扩大生成器的特性面。

边界：变异不保证语义不变；供体子树只引用运行参数；能量只决定父本顺序。

## 本地复验

按[运行指南](docs/semantic-campaign.md)准备工具链。在仓库根目录用 Bash 执行以下命令。隔离语料可单独衡量新生成的样本。默认语料目录已有 #1416 时，重放可能按预期返回失败，应检查已知问题计数和复现证据。

```bash
node --test scripts/semantic_campaign.test.mjs scripts/semantic_workers/*.test.mjs \
  scripts/semantic_matrix/*.test.mjs regressions/semantic_probes/{judge.test.mjs,*/*.test.mjs}
work=$(mktemp -d)
mkdir -p "$work/corpus"
./run.sh semantic-probes --suite all --seed 1214 --count 100 --depth 4 \
  --out "$work/runs" --corpus "$work/corpus" --triage-store "$work/triage"
./run.sh semantic-matrix validate-workflows
./run.sh semantic-matrix local-ci --out "$work/local-ci.json"
# 先将三个环境变量设为相应的工具链根目录
./run.sh semantic-matrix run --roles historical,stable,latest,nightly \
  --toolchain historical="$HISTORICAL_TOOLCHAIN" --toolchain stable="$HOME/.moon" \
  --toolchain latest="$LATEST_TOOLCHAIN" --toolchain nightly="$NIGHTLY_TOOLCHAIN" \
  --out "$work/matrix"
```

---

以下是早期路线图，旧勾选状态仅供对照，独立于本轮七批验收。

# 向成熟编译器 fuzzer 演进的 TODO

状态：2026-12-05。目标不是“再跑久一点”，而是把 `cmd/fuzz` 从
“带覆盖反馈的多阶段 smoke fuzzer”推进到“能稳定筛出新根因、低假阳性、
可自动分诊”的 compiler fuzzer。

优先级按“先保证 oracle 正确，再提高产出”排序。每项都写验收标准，避免
只增加代码不增加可信度。

## P0：先让 oracle 和去重可信

### P0.1 Target-aware differential oracle（已完成）

- [x] `DiffClass` 增加 `TargetMismatch`，不再把 target-specific 输入当成
      `ACCEPT_DIFF`。
- [x] `diff_native` 在 native 侧遇到
      `[4156] import is unsupported in native backend` 时判为 target mismatch。
- [x] `cmd/fuzz` 增加 `t3_target_mismatch` 计数，不写入 findings。
- [x] 单测覆盖 `is_native_target_mismatch` 和 `diff_class_name`。
- 代码：`moonbit/oracle/oracle.mbt`、`moonbit/cmd/fuzz/main.mbt`、
  `moonbit/oracle/oracle_test.mbt`。
- 验收：用 JS-only `"Math" "exp"` seed 跑 `--native-diff`，`finding_candidates=0`，
  `t3_target_mismatch>0`。已用 45 秒 smoke 验证（60 次 skip，0 findings）。

### P0.2 SIG crash 去重：faulting-frame hash（第一版已完成）

- [x] `crash_signature_with_stack`：SIG 且无文本时追加 `|stack=<hash>`。
- [x] `cmd/fuzz` 对 T1/T2 的 SIG 崩溃用 gdb 重放，取 top 8 帧，路径/数字
      归一化后哈希。
- [x] 单测覆盖“同 signal、不同 stack 不合并”。
- 代码：`moonbit/cluster/cluster.mbt`、`moonbit/cmd/fuzz/main.mbt`、
      `moonbit/cmd/fuzz/fuzz_wbtest.mbt`。
- 验收：F1 seed 的 20 秒 pkg smoke 从 1 个 bucket 变成 3 个，并隔离出
      `parse_argument` crash site（F1c）。
- 已知边界：gdb 只在 SIG 上运行；没有 gdb 时退回旧签名；栈 hash 区分
      “调用路径”，不等于严格根因聚类。

### P0.3 Crash 去重 v2：从“栈不同”到“根因不同”

- [ ] 用 faulting PC + top frame + `Machine_error(who=...)`/异常构造器做
      分层签名；同 top frame 不同 caller 不应自动算新根因。
- [ ] 对 ICE 也支持可选的 backtrace hash（当前只对 SIG）。
- [ ] 为每个 crash 保存 `stack.txt` 和归一化栈，不只保存签名目录名。
- 验收：F1/F1b/F1c 的分组结果可解释；构造两个同栈不同输入时仍合并；
      构造两个不同栈时分开。

### P0.4 自动 verify → minimize → 归类

- [ ] fuzz 命中后自动跑 `cmd/verify`（3/3 fresh replay）。
- [ ] 自动调用 `cmd/minimize`，最小化失败则保留原输入。
- [ ] 用 `oracle_cases/` 的 known 表归类：`known` / `new` / `flaky` /
      `inconclusive`。
- [ ] 只把 `new` 写进 `findings/`，`known` 只计数。
- 验收：一次 campaign 结束生成 `triage.json`，不需要人工逐条运行命令。

### P0.5 Oracle 假阳性/假阴性度量

- [ ] 每个 campaign 输出 `oracle_fp` / `oracle_fn` 的可复核样本。
- [ ] `target_mismatch`、`INFRA`、`trace_log_capped` 不计入缺陷分母。
- [ ] 增加一个“注入式”负控：已知正常程序必须判 `SAME`。
- 验收：summary 能直接回答“这轮有多少 candidate 是 oracle 自己造成的”。

## P1：提高真正进入 typer/codegen 的比例

### P1.1 结构感知变异

- [ ] AST/grammar 级变异，至少覆盖：类型声明、trait、泛型、attribute、
      `moon.pkg`、`moon.mod`。
- [ ] `--body-only` 之外增加 `--structural`，并记录两种模式的 T2 成功率。
- 验收：同样 2 小时，T2 尝试数比当前 `--body-only` 提高一个数量级。

### P1.2 T2/T3 吞吐

- [ ] 默认 campaign 提高 `--p-deep`/`--p-run`，把 T1/T2/T3 比例作为一等工作。
- [ ] 为 T2/T3 单独统计“每 CPU-hour 的有效执行数”。
- [ ] 解决 `trace_log_capped`：按 stage 设 trace 预算，或对 T2 关闭不必要
      的 QEMU 全量 trace。
- 验收：2 小时 campaign 的 T2 尝试从 438 提升到数千级，且无内存爆点。

### P1.3 语料工程

- [ ] 把 `seeds_real` / `seeds_real2` / 真实包 corpus 纳入默认 seed。
- [ ] corpus minimization：保留覆盖贡献最大的输入，定期裁剪。
- [ ] seed scheduling：按 coverage/energy 分层，不是均匀随机。
- 验收：相同时间内 `edge_new_t1`/`observed_funcs` 持续增长而不是早饱和。

### P1.4 目标/特性模型

- [ ] 给输入标注 `target`（js/native/wasm-gc）和 feature（`#cfg`、
      foreign import、async、`extern "C"`）。
- [ ] 跨后端比较只在共同支持的 target 上执行。
- [ ] 为 `[4156]` 之外的目标错误建立 skip 规则。
- 验收：`target_mismatch` 有明确原因分布，而不是一个兜底计数。

### P1.5 回归 corpus

- [ ] 把 F1c 加入 `poc/README.md`（已完成）并评估加入 `cmd/regress`。
- [ ] 为 stable/nightly 增加“已知已修/未修”矩阵，避免回归门在 nightly 上误报。
- 验收：每个新 crash site 都有一个可重放的 PoC 或明确标注“不单列”。

## P2：持续运行与产品化

### P2.1 latest/nightly 持续 fuzz

- [ ] 新增 `latest-fuzz` 定时 workflow：安装 latest，短 campaign，上传 summary。
- [ ] 新增 `nightly-fuzz`（可选），用于提前发现 stable 尚未发布的修复/回归。
- [ ] 复用 `scheduled.yml` 的 seed 校验、summary 断言和 artifact 上传。
- 验收：连续 7 天有结果；latest 失败不会阻塞 pinned evidence。

### P2.2 度量与面板

- [ ] bug yield per CPU-hour、oracle FP rate、T2/T3 比例、coverage 饱和曲线。
- [ ] 每次 campaign 输出机器可读的 `metrics.json`。
- 验收：能比较两次 campaign 的“发现效率”，而不是只看 `it`。

### P2.3 专用靶子

- [ ] LSP：`cmd/lspfuzz` 纳入定时任务。
- [ ] async：`cmd/asyncfuzz` 纳入定时任务。
- [ ] formatter：`cmd/scriptfuzz` / `--fmt-check` 独立 campaign。
- 验收：各靶子有自己的 oracle 和已知缺陷表，不混进 compiler T1/T2 分母。

## 最近三轮的具体安排

1. **第一轮（已完成）**：P0.1 + P0.2，单测 389 通过；F1c 已隔离并写成 PoC。
2. **第二轮**：P0.3 + P0.4，把“栈 hash”升级为“根因分层 + 自动 verify/minimize”。
3. **第三轮**：P1.1 + P1.2，先做结构变异和 T2 吞吐，再跑 2 小时 campaign。

## 相关记录

- `findings/latest_fuzz_1_0.md`：短程 + 2 小时长跑 + F1c 发现。
- `findings/p1_retest_1_0.md`：P1 在 stable/nightly 的边界。
- `poc/f1c_pkg_parse_argument_segv/`：F1c 的 100 B 复现和 gdb 栈。
