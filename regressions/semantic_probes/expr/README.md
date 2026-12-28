# MoonBit 类型化表达式语义回归

本目录实现基于种子的有界随机表达式 AST 生成、独立解释器、四后端代入执行、同一表达式的多上下文观测、失败语义缩减与历史语料回放。只依赖 MoonBit core 的 `env`、`string` 包和 Node.js 18+，不访问网络或凭据。每次构建都在独立临时目录内进行，结束后自动删除。

## 快速运行

从仓库根目录执行：

```bash
node regressions/semantic_probes/expr/index.mjs
node regressions/semantic_probes/expr/index.mjs --seed 1214 --count 64 --depth 4
node regressions/semantic_probes/expr/index.mjs --targets wasm,js --modes release
node regressions/semantic_probes/expr/index.mjs --self-test
node regressions/semantic_probes/expr/self_test.mjs
node --test regressions/semantic_probes/expr/expr.test.mjs
node --test regressions/semantic_probes/expr/batch1.test.mjs
# 独立入口：有界缩减已保存的 #1416 编译/链接失败证据（默认输出到 expr/reductions/<id>，不修改原证据）
node regressions/semantic_probes/expr/reduce_ice.mjs --evidence x_f2179d5aef587eec7ec1 --out /tmp/mbt-ice-1416
# CLI 回放已保存证据（必现失败时退出非零）
node regressions/semantic_probes/expr/index.mjs --replay-evidence x_f2179d5aef587eec7ec1
```

默认配置为 `wasm,wasm-gc,js,native` × `debug,release` 八组，`seed=1`、`count=16`、`depth=3`。程序把 JSON 报告写到标准输出；`ok=false` 时命令行退出非零。临时目录使用操作系统临时目录，退出前清理，不写入仓库构建目录。

## API

`index.mjs` 导出 `async function run(options = {})`，可直接导入：

```js
import { run } from './regressions/semantic_probes/expr/index.mjs';

const report = await run({
  seed: 7,
  count: 20,
  depth: 3,
  targets: ['js', 'native'],
  modes: ['debug', 'release'],
  corpus: '/tmp/mbt-expr-corpus',
});
```

支持的选项：

| 选项 | 说明 | 默认值 |
|---|---|---|
| `seed` | 数字种子；同一配置完全复现 AST、输入和输出 | `1` |
| `count` | 表达式用例数 | `16` |
| `depth` | AST 最大生成深度 | `3` |
| `targets` | 字符串数组，`wasm`、`wasm-gc`、`js`、`native` 的子集 | 四后端 |
| `modes` | 字符串数组，`debug`、`release` 的子集 | 两种模式 |
| `corpus` | 失败语料目录路径 | `expr/corpus` |
| `replay` | 是否自动回放已有历史语料；`false` 关闭 | `true` |
| `replayOnly` | 只回放历史语料，不生成新用例 | `false` |
| `timeout` | 单次 `moon run` 超时毫秒数 | `120000` |
| `verifyRuns` | 候选独立复跑次数（正例/负例均支持） | `3` |

资源上限（`GENERATION_LIMITS`）：`count <= 256`、`depth <= 6`、单用例 AST 生成预算 `nodesPerCase = 1024`。默认和验收形状 `seed=1214,count=64,depth=4` 都在上限内；超过上限时 `run()` 直接返回 `ok=false`、`checks=0`、`failures[0].kind="limit"`，不启动任何构建；直接调用 `generateCases` 会立即抛出含上限的消息。节点预算会阻止深度上限内仍可能出现的指数级 AST 膨胀。

返回值为可 JSON 序列化对象，主要字段：

```json
{
  "ok": true,
  "checks": 512,
  "failures": [],
  "seed": 1,
  "count": 16,
  "depth": 3,
  "targets": ["wasm", "wasm-gc", "js", "native"],
  "modes": ["debug", "release"],
  "cases": 16,
  "expectedRowsPerConfig": 64,
  "expectedRows": 512,
  "runtimeRows": 32,
  "contextCases": 4,
  "contextRowsPerConfig": 16,
  "contextKinds": ["A", "F", "G", "L"],
  "limits": { "count": 256, "depth": 6, "nodesPerCase": 1024 },
  "coveredTypes": ["int", "bool", "double", "string"],
  "featureCounts": {},
  "missingFeatures": [],
  "configs": { "total": 8, "passed": 8, "failed": 0, "details": [] },
  "metrics": {
    "generated": 512, "compiled": 8, "executed": 8, "verified": 512,
    "mismatched": 0, "compile_failed": 0, "inconclusive": 0
  },
  "minimized": [],
  "history": null,
  "corpus": { "path": "...", "existingBefore": 0, "saved": [], "duplicates": [] },
  "toolchain": {},
  "durationMs": 0
}
```

`checks` 只统计实际发生的期望记录比较：成功运行某个配置时按比较的期望记录数累计，编译/链接/执行失败或超时时该配置贡献 `0`，不会被期望行数虚增。`failures` 保存每个配置的差异或运行错误。`configs.details` 给出逐配置状态、实际 `checks` 与对应 `metrics`。`minimized` 记录本次失败自动缩减、三次独立复验、保存/去重结果。`history` 记录既有语料回放状态。

`run()` 顶层和每个 `configs.details[i]` 都有 `metrics`，字段固定为：

| 字段 | 含义 |
|---|---|
| `generated` | 本配置生成的期望记录数（`expectedRows`）；顶层为所有配置合计 |
| `compiled` | 配置是否成功编译（每个配置 0/1） |
| `executed` | 配置是否成功执行到可比较输出（每个配置 0/1） |
| `verified` | 一对一有效行数：期望记录恰有一条唯一观测行时才计 1（与本次实际 `checks` 一致）；missing/duplicate/unknown/malformed 不计入，编译失败或超时为 0 |
| `mismatched` | 仅统计 `value_mismatch`（一对一有效行中值不相等）数量；顶层为合计 |
| `compile_failed` | 本配置是否发生编译/链接/ICE 失败（0/1） |
| `inconclusive` | 超时/非编译执行错误，以及成功运行中的 missing/duplicate/unknown/malformed 协议异常记录数 |

执行失败会保留 `classification`、`stage`、`errorType` 和 `config`：`classification` 仍区分 `toolchain_ice`、`timeout`、`execution_error`；`stage` 区分 `compile`、`link`、`timeout`、`runtime`、`execution`；编译/链接/ICE 失败计入 `compile_failed`，超时或无法判定执行错误计入 `inconclusive`，两者都不增加 `verified`/`checks`。`compareProgramOutput` 同步返回 `verified`、`valueMismatchCount` 与 `inconclusiveCount`。

命令行参数：`--seed N`、`--count N`、`--depth N`、`--targets a,b`、`--modes a,b`、`--corpus DIR`、`--replay`、`--reproduce PATH_OR_ID`、`--replay-evidence PATH_OR_ID`、`--no-history`、`--self-test`。

## 生成与独立解释器

`generator.mjs` 使用自实现确定性 PRNG，不使用 `Math.random`、时间或进程熵。每个用例固定绑定四个运行参数 `p_i: Int32`、`p_b: Bool`、`p_d: Double`、`p_s: String`，并生成两个运行输入向量。类型在 `int`、`bool`、`double`、`string` 间轮换，根特性在 `array`、`closure`、`loop`、`fold`、`mixed` 间轮换，确保默认规模覆盖：

- **整数**：加减乘、安全正数常量除数、位与/或/异或、移位、比较、条件。
- **布尔**：短路与/或、取反、整数/Double/字符串/布尔比较、条件。
- **浮点**：有限 binary64 常量与运行参数、加减乘与安全除法、取负、条件；输出用 `reinterpret_as_uint64` 位型十六进制，NaN 只按类别比较，不比较 payload。
- **字符串**：转义字面量（含空串、换行、组合字符、非 BMP 字符）、运行参数、拼接、长度、相等、条件；输出统一为 UTF-16 码元长度加逐码元十六进制。
- **数组**：整型数组字面量、环绕下标访问、长度、`arr_fold` 遍历。
- **闭包/泛型**：`apply_generic` 接收类型参数化的 `(T) -> T` 闭包并立即调用；`arr_fold` 也是泛型闭包加数组循环。
- **循环**：有界 `while` 循环，次数为 `abs(x % 5)`，在 0..4 之间，累加器类型与结果类型一致。

`interpreter.mjs` 是独立参考实现，不调用 MoonBit 编译器，也不依赖后端互相一致。遵循语言/core 契约并有界避开不可移植域：

- `Int32` 每步回绕；除法向零截断；余数符号随被除数；移位量取低 5 位；不做除零和 `MinInt / -1`、`MinInt % -1`（规范明确没有可移植结果）。
- `Double` 按 IEEE-754 binary64 运算，输出原始位型；NaN 仅比较分类，避免规范未规定的 NaN 符号/payload 差异误报。
- `String::length()` 与 `code_units()` 按 UTF-16 码元计数。
- 数组下标经 `wrap_index` 归一化到 `[0, len)`，避免越界 panic 截断输出。
- 循环严格有界，所有求值确保终止。
- `isWellDefinedAst` 强制整数 `/`、`%` 使用正字面量除数，Double `/` 使用非零有限字面量除数，数组非空；`ensureHasParam` 不会把运行时参数注入除数位置（若所有字面量都是受保护除数，则通过类型保持的条件分支引入参数）；`shrinkCandidates` 只接受通过该检查的候选。运行时输入、四类上下文变换和缩减候选都会在单测中批量验证。

## 等价模输入（EMI）变体

黑盒差分与独立参考都只能比较"算出来的值"。当编译器把一段本不该执行的代码也编译错了、而各后端与参考对活代码的取值又一致时，这两类 oracle 都看不见。EMI 变体补的是这一块：变体只在所选输入下与原式等价，编译器无法证明那段代码是死的。

```bash
node regressions/semantic_probes/expr/index.mjs --emi
node regressions/semantic_probes/expr/index.mjs --emi --seed 1214 --count 64 --depth 4
node regressions/semantic_probes/expr/index.mjs --emi --targets js,native --modes release --poison trap
node regressions/semantic_probes/expr/index.mjs --emi --inject-fault auto   # 负控，必须失败
node --test regressions/semantic_probes/expr/emi.test.mjs                  # 不调用 MoonBit
```

`scripts/semantic_campaign.mjs` 的 expr 套件默认开启（`--no-emi` 关闭，`--emi-poison auto|trap|value`）。

做法（`emi.mjs`）：

- 解释器带观察者求值（`evaluateExpr(node, env, input, observer)`，观察者不改变任何取值），记录该输入下从未执行的子树：`if` 未取的分支、`&&`/`||` 短路的右操作数、循环体一次都没跑。
- 把死子树换成毒化。环境为空（不在循环、折叠、闭包体内）时用随机生成的同类型表达式（可读运行参数，可含循环、折叠、闭包、数组），并要求它在该输入下的取值与活分支不同；四次尝试都不满足时退回"与活分支取值不同的字面量"。处于重复作用域时用 `abort("emi:<站点>")`，因为那里的活取值不唯一，值毒化可能与某次迭代的活取值相同而漏报。`--poison value` 只用字面量，`--poison trap` 全部用中止。
- 自证：变体必须由独立解释器在同一输入下求值得到原式的值，且不触达任何 trap，否则丢弃并计入 `rejected`。同一对象既在活位置又在死位置时（共享节点）不毒化，计入 `sharedSites`。
- 死子树的类型可以是数组（变异器会造出分支是数组的 `if`）。数组没有规范值，不能用字面量或表达式毒化，一律用 trap。
- 发射：每个变体一个函数 `case_N_e_j`，用与 `R j` 相同的命令行参数调用，输出 `X <case> E <j> <payload>`；E 行排在所有普通行之后，毒化被误执行时只会丢 EMI 行。

判定与既有流程：

- E 行与对应 R 行期望相同。值不符记 `value_mismatch`，走最小化 → 三次独立复验 → 语料 → 回放；最小化的对象是变体，且每个候选都必须重新通过解释器的"模输入等价"自证，否则丢弃（否则 E 行只是在比较两个不同的表达式）。
- 程序在链接之后中止、本轮又存在 trap 毒化时记 `emi_trap`（证据 `abort_tag` 或 `runtime_abort`），不记 inconclusive；证据入语料，并重跑三次看是否稳定。
- triage 把 `emi_trap` 归为 run 阶段，code 为 `emi_trap:site=<tag>`；E 行的 code 是 `value_mismatch:...:row=E:input=..`。

负控：`--inject-fault auto` 毒化一个活叶子并保留原期望，整轮必须失败。

实测（`moonc v1.0.0-rc3+59b6157b9`）：

| 配置 | 输入向量 | 有死代码 | 死点 | 值毒化 | trap | 结果 |
|---|---:|---:|---:|---:|---:|---|
| seed 1214, count 64, depth 4, auto | 128 | 107 | 318 | 251 | 67 | 8 配置各 315 行，0 失败 |
| seed 7, count 128, depth 5, trap | 256 | 223 | 1178 | 0 | 1178 | 8 配置各 623 行，0 失败 |

边界：

- 0 失败只说明这批变体上没有观察到不一致，不说明优化器正确。
- 值毒化只保证与所选输入下活分支的取值不同，不保证在别的输入下也与原式不同。
- `--poison value` 在重复作用域内没有这个保证，仅供实验；`auto` 是默认。
- 共享节点会降低产量，本轮 128 个输入向量里有 3 个。
- `emi_trap` 的最小化没有做：证据是整份程序，重跑三次只回答"是否稳定"。

## 评测与语料设施

三块，都是为后面的调度器和变异器准备的，不依赖编译器反馈。

- `coverage.mjs`：静态特性覆盖。每个用例算出一组特性字符串：节点种类与运算符、分支结构
  所在的作用域（`ctx:if@loop` 之类）、发射了哪些行种类、解释器为每个行算出的值的类别、
  EMI 毒化种类与死点数量。`FeatureUniverse` 统计并只返回新增项。
- `queue.mjs` 与 `index.mjs --interesting`：把"引入了新特性、且所有行都已验证"的用例写入
  `<corpus>/interesting/`（`index.json` 记录插入顺序，`universe.json` 记录特性计数，上限
  默认 1000，超限淘汰最旧）。任何配置出现执行错误、或存在无法归到某个用例的失败时，
  本轮不入队。`--replay-interesting` 把队列作为一个程序重跑。
- `bench.mjs`：多种子、固定 CPU 预算的对比。每个 (arm, seed) 单元用派生种子连续跑
  `index.mjs`，直到该单元的 CPU 预算用完；CPU 取 GNU time 的 user+sys（含子进程）。
  单元按确定性乱序执行，避免机器漂移偏向某个 arm。主指标是每 CPU 小时验证行数，另报
  用例、变体、死点的每 CPU 小时数；与第一个 arm 做按种子配对的差，给中位数和 bootstrap
  区间。

```bash
node regressions/semantic_probes/expr/index.mjs --emi --interesting --corpus /tmp/mbt-expr-q
node regressions/semantic_probes/expr/index.mjs --replay-interesting --corpus /tmp/mbt-expr-q
node regressions/semantic_probes/expr/bench.mjs --seeds 1,7,2026,1214,42 --budget-cpu 120 \
  --count 32 --depth 4 --arms base,emi-auto,emi-trap,emi-value > /tmp/bench.json
node --test regressions/semantic_probes/expr/step0.test.mjs
```

边界：

- 静态特性不是编译器覆盖，只说明生成了哪些结构、算出了哪些类别的值。
- bench 的预算是按单元计的，最后一轮会超出预算，所以不同 arm 的轮数本来就不同。
- bench 把 `fatal`、`cli`、`limit` 一类我们自己的崩溃单独计入 `fatal` 列，并让整次 bench
  以非零退出；它们不是编译器发现。
- 种子少于 5 个时 bootstrap 区间没有统计意义，脚本会打印提醒。
- interesting 队列是给调度器用的父本池，现在还没有调度器。

## 编译器反馈与父本循环

在静态特性之上加两个编译器侧信号，并让它们影响下一轮跑什么。

- `feedback.mjs`：把一个用例编成小的库包（只带它用到的 helper，函数是 `pub fn`，优化器
  不会当成未使用删掉），用 `moonc build-package` 以 `-O0` 和默认各编一次，比较两个 `.core`
  的大小与摘要。约 30–40 ms 一个用例，不链接、不执行。
  - `fired`：两个产物是否不同；`delta`：字节差；`diagnostics`：`[E####]` 诊断码；
    `features`：`fb:*` 字符串；`energy`：`1 + log2(1 + delta/256)`，只在 fired 且变小时非零。
  - 它不判断正确性。判定仍由独立解释器和 8 配置运行负责。
- `index.mjs --feedback`：逐用例测反馈，写进报告和队列；队列条目的特性加上 `fb:*`，并记录
  `feedback`（含能量）。
- `index.mjs --parents N`：从 interesting 队列按能量取 N 个父本，用
  `generator.mjs` 的 `mutateInput`/`mutateInputs` 换输入后并入本轮，占掉最后 N 个新用例的
  位置；EMI 变体按新输入重建。

```bash
node regressions/semantic_probes/expr/index.mjs --emi --feedback --interesting --parents 8 \
  --corpus /tmp/mbt-expr-q
node --test regressions/semantic_probes/expr/step1.test.mjs
```

边界：

- 能量只是调度权重，不是缺陷信号。
- 小用例上 `fired` 几乎恒为真，区分度来自 `delta`；诊断码目前是常数噪声。
- 反馈是每用例两次编译，不含链接与执行，所以看不到链接期和运行期行为。
- `--parents` 只换输入，不改表达式；表达式变异是下一步。

## 表达式变异器

`mutate.mjs` 在类型化 AST 上做类型保持的变异，12 个算子：

- 结构替换：`replace_same_type`（同一表达式里的同类型子树）、`splice_donor`（来自本轮其他
  用例，只取只引用运行参数的子树，循环或 fold 的局部变量不会漏出去）；
- 包装：`wrap_if_same`（两个分支相同）、`wrap_if_alt`（另一分支换成同类型表达式）、
  `wrap_apply_dup`（经单参绑定把值用两次）、`wrap_loop`、`wrap_array_index`、`wrap_fold`；
- 代数与字面量：`negate`、`commute`、`identity_bin`（`+0`、`+0.0`、`+""`、`|| false`）、
  `literal_edge`（字面量换成边界值）。

每个变异体要过三道独立检查，缺一不可：

1. `typeOf`：结果类型与用例一致，操作数类型和作用域都对；
2. `isWellDefinedAst`：除数是正字面量、数组非空；
3. 独立解释器对每个输入向量求值不抛异常。

不通过的算子直接丢弃，换下一个，所以一个写错的算子不会污染一轮。

```bash
node regressions/semantic_probes/expr/index.mjs --emi --feedback --interesting \
  --parents 4 --mutate 4 --corpus /tmp/mbt-expr-q
node --test regressions/semantic_probes/expr/step2.test.mjs
```

`--parents N --mutate M` 给每个父本做 M 个变异体（保留父本的输入），每轮至少留一个新用例；
`--mutation-steps K` 让一个变异体最多叠加 K 个算子。

边界：变异只保证类型正确、作用域正确、解释器可求值，不保证语义不变
（`wrap_if_alt`、`negate`、`literal_edge`、`wrap_apply_dup` 等会改变取值）。
变异体可以出现数组类型的分支或循环，EMI 侧对这类死子树只能用 trap。

## 常量折叠与运行时输入对照

不使用 `.mbtx` 内嵌常量自比，而是为每个用例生成独立 MoonBit 可执行包，由 `@env.args()` 读取命令行标记 `@@MBT_EXPR_ARGS@@` 之后的参数：

- `C <case> 0`：把第一个输入向量绑定为字面量后的**常量路径**，编译器可折叠。
- `R <case> <i>`：原 AST 在**运行时参数**下的结果，参数由进程命令行解析，编译期不可常量折叠。
- 每个用例都强制至少出现一个参数节点；默认 `count=16` 产生 32 条运行时记录，`runtimeRows` 在报告中列出。生成的程序对同一用例执行常量路径和多个运行时输入向量，并用独立解释器分别核对，任一路径与预期不符都会失败。

## 多上下文独立观测

对每批前 `min(4, count)` 个有代表性的 AST（默认覆盖前四个类型轮换用例），除 `C` 常量和 `R` 直接运行参数外，还复用**同一个 `case_i` 表达式函数**增加四类独立上下文记录，每行 ID 为 `<case>.<kind>.0`：

| kind | 上下文 | MoonBit 路径与 JS 镜像变换 |
|---|---|---|
| `A` | 数组取值 | `ctx_array` 构造 `[xi, xi+1]`、`[xb, !xb]`、`[xd, -xd]`、`[xs, xs+"!"]` 四个数组，以运行时 `p_i & 1` 为下标取回参数 |
| `F` | 闭包捕获 | `ctx_capture` 用四个闭包分别捕获四个运行时参数，再调用闭包取回原值 |
| `G` | 泛型 | 发出 `fn[A, B] ctx_generic_first(a, _b) -> A`，用四种不同两两类型实例化并取回参数 |
| `L` | 有界循环 | `ctx_loop` 以 `loop_bound(p_i)`（0..4 次）循环：整数逐次 `+1`、布尔翻转、Double `+1.0`、字符串追加 `"!"` |

`contexts.mjs` 中 `transformInput` 是这些上下文变换的独立 JS 实现；`emit.mjs` 按同一变换计算期望值，因此每条上下文记录仍由参考解释器独立核对，而不是只看后端互相一致。上下文辅助函数只在生成的程序中各定义一次，每个代表用例仅增加 4 条 3 行的调用记录，默认每配置只多 16 行（`contextRowsPerConfig=16`），避免代码膨胀；`buildProgram(..., {contextCases: 0})` 或更小的 `contextCases` 可进一步关闭/收缩。

输出协议记录相应扩展为 `X <case> <kind> <inputIndex> <payload>`，`kind` 为 `C|R|A|F|G|L`。上下文行的 `rowKind` 进入错误签名，因此 `A/F/G/L` 上的失败有独立 ID、判定、缩减目标与语料重放路径。

## 失败缩减、去重、保存与历史回归

出现真实 `value_mismatch` 时自动执行：

1. **语义缩减**：`minimize.mjs` 枚举更小的同类型候选（同类型字面量、作用域内自由变量合法的后代子树），按 AST 大小升序试跑；候选必须在失败配置下继续匹配同一错误签名。签名包含错误种类、结果类型、行类型（`C`/`R`/`A`/`F`/`G`/`L`）、运行输入下标；整数差值额外记录 `observed - expected` 的 Int32 回绕值，Double 区分 NaN/位型，布尔记录不匹配。候选必须严格减小 AST 大小，结束时返回缩小的 AST 和试跑次数。单用例复现程序默认也带四条上下文行，因此上下文的失败同样可缩减和重放。
2. **三次独立验证与状态分类**：`verify.mjs` 让候选在全新的临时构建中独立复跑 `verifyRuns`（默认 3）次，逐次记录签名、执行错误分类和阶段，并分类为：
   - `stable`：3 次都命中同一失败签名；
   - `flaky`：仅部分命中；
   - `environment_failure`：3 次均为执行/超时等环境类错误且未命中；
   - `not_reproduced`：3 次均正常返回但未命中目标签名。
   缩减候选必须为 `stable` 才采用；否则回退原 AST 并同样复跑 3 次确认，写入 `minimization.reproduced`、`minimization.verification`、`minimization.attemptedVerification`、`fellBack` 及摘要的 `verificationStatus`/`candidateVerificationStatus`。结果中的 `reproduced` 表示最终选定 AST 稳定复现。
3. **去重**：条目 id 为 `签名 + 类型 + 缩减 AST + 输入向量` 的 SHA-256 前 20 位。相同失败重复出现时返回 `duplicate: true`，不覆盖也不新增文件。
4. **保存证据**：语料目录下每个条目为独立子目录，保存 `case.json`、根目录唯一的 `repro.mbt`、`original/original.mbt`（子目录不参与根包编译，避免与 `repro.mbt` 同构建目录冲突）、`expected.txt`、`observed.txt`、`original.observed.txt`、`moon.mod`、`moon.pkg`。`case.json` 含缩减 AST、原 AST、输入、参数 token、期望行、错误签名、影响配置、原始/复现标准输出摘录、缩减轨迹统计和工具链版本。
5. **复现命令**：
   ```bash
   node regressions/semantic_probes/expr/index.mjs --reproduce <条目目录或id> --corpus <语料目录>
   ```
   默认语料目录为 `expr/corpus`。复现仍命中签名时退出非零并输出 `historical_failure`。
6. **历史回归**：每次正常运行若已有语料，会自动回放其中条目（`--no-history` 关闭；`--replay` 只回放）。状态分为：
   - `reproduced`：仍出现同一错误签名，计入 `failures`（`historical_failure`），退出非零；
   - `resolved`：输出已与保存预期一致，不报错；
   - `changed`：出现差异但签名不同，计入 `historical_changed`，退出非零；
   - `error`：编译/运行错误，计入 `historical_error`，退出非零。

失败时 CLI 非零并不会阻止保存：先完成缩减、复现和写盘，再输出完整 JSON。

### 运行错误、诊断与工具链证据

编译、链接或运行失败不跳过、不屏蔽，也不尝试分析编译器内部，仍以非零退出码报告：

- `stderr` 摘录同时保留**开头和结尾**（默认上限 16000 字符，中间用 `...[truncated N chars]...` 标记），避免首行很长的链接命令把后续诊断挤掉，也保留尾部诊断；`stdout` 同样保留首尾。
- 含编译器 ICE 横幅（`Oops, the compiler has encountered an unexpected situation` / `This is a bug in the compiler` / `moonc link-core` 调用参数）的失败标记为 `kind="toolchain_ice"`、`classification="toolchain_ice"`、`stage="link"` 或 `"compile"`、`toolchainIssue=true`；其他失败按外部诊断分为 `compile`、`link`、`runtime`、`execution` 阶段，超时单独分类为 `classification="timeout"`、`stage="timeout"`。失败记录和保存的 `case.json` 均保留 `errorType`、`stage` 与 `config`。
- 自动在 `corpus` 路径保存原始证据子目录 `x_<hash>/`：`case.json`、`repro.mbt`（完整生成源码）、`expected.txt`、`moon.mod`、`moon.pkg`、`stdout.log`、`stderr.log`（**未经截断的完整原始 stderr**）。`failures[]` 带 `evidence.id/path/stderrFile/sourceFile`，报告顶层另有 `executionEvidence` 与 `corpus.evidenceSaved/evidenceDuplicates`；重复运行同配置同源码会去重。
- **新 toolchain_ice 自动复核与缩减**：当 `run()` 真实执行（未注入 `runProgramHook`）得到新的 `classification="toolchain_ice"` 失败、证据非历史重复且 seed/count/depth 与完整源码可复现时，会自动调用一次有界 `reduceEvidence`（不递归、不分析编译器内部）；超时/普通执行/环境失败、历史重复证据、注入 mock 均不触发。输出写入 `corpus/.reductions/<evidenceId>/`，该目录被 `loadCorpus` 忽略且缩减 `case.json` 不会被当作原始语料记录；原证据目录和原件字节不变。自动缩减的 3/3 复现状态写入原 failure 的 `reproduction`（含 `runs/matched/status/label/stable`）、`reproductionStatus`、`reproductionLabel`，结果路径写入 `reductionPath`，跨后端校验摘要写入 `crossVerification`，完整汇总写入 `autoReduction`；若三次复验非稳定或跨后端结果不一致，reducer 会回退并在原证据中保留原件，同时 `autoReduction.fallback=true`。缩减器抛错只记录在 `autoReduction.error`，不掩盖原始执行错误。
- `--reproduce` 与历史回放遇到该类条目也会再次报告 `toolchain_ice` / `toolchainIssue` 和首尾 stderr，不会静默通过。`--replay-evidence PATH_OR_ID` 可直接回放已保存的 `execution_evidence`/缩减证据，按 `classification + stage + config` 区分 `reproduced`、`resolved`、`changed`、`inconclusive`；编译/链接失败时 `checks=0`、`metrics.compile_failed=1`。

### #1416 编译失败的自动缩减入口

`reduce_ice.mjs` 是独立、可有界执行的入口，只对已保存证据的源码和外部失败分类/阶段做匹配，不分析编译器内部：

```bash
node regressions/semantic_probes/expr/reduce_ice.mjs \
  --evidence x_f2179d5aef587eec7ec1 \
  --out /tmp/mbt-ice-1416
```

流程：

1. **失败匹配与按 case 缩减**：用 ddmin 删除生成用例，保留仍触发同一 `classification + stage + config` 编译/链接失败的最小 case 集合。同阶段 ICE 还会从已保存的外部诊断中提取归一化异常名称（如 `Error: Not_found`、`Error: Invalid_argument`）进行比对，`Not_found` 不会接受 `Invalid_argument`；不探查编译器内部。若原证据诊断中提取不到异常名称，则设置 `matchDegraded=true`（输出在 `target`、`reduced`、缩减 `case.json` 与自动缩减的 `autoReduction` 中），降级为分类 + 阶段 + 配置匹配并明确记录。
2. **按函数缩减**：尝试删除上下文行（`contextCases=0`）、常量函数/`C` 行（`includeConst=false`）或运行时函数（`includeRuntime=false`），只保留仍触发同一失败的最小函数组合。
3. **按表达式缩减**：复用 `shrinkCandidates` 对存活 case 的 AST 做有界逐步缩减，每步仍在目标配置复跑并只接受保持同一失败类型/阶段/配置的候选。
4. **三次独立验证与回退**：最终缩减源码在目标配置独立复跑 3 次并分类 `stable`/`flaky`/`environment_failure`；任一非稳定则回退原源码并记录 `fallback=true`、`fallbackReason` 和 `attemptedVerification`。
5. **跨后端结果正确性复核**：默认在除失败配置外的其余 7 个 `wasm/wasm-gc/js/native × debug/release` 配置编译运行缩减程序，要求每条期望记录都与独立解释器结果一致且无缺失/差异；任何跨后端错误或值差异都会触发回退。
6. **保留原件且避免构建冲突**：输出目录（默认 `expr/reductions/<id>`，不修改原证据目录）保存 `original.case.json`、`original/original.mbt`（子目录不参与根包编译，及原 `stderr.log`）、根目录唯一的 `repro.mbt`、`case.json`、`expected.txt`、`reduction.json`。缩减后的 `case.json` 保留 `classification`、`stage`、`errorType`、`toolchainIssue`、`config`、`caseIds`/`options`、`argTokens`/`expectedRows`，可直接由 `--replay-evidence` 回放。

有界选项：`--max-evaluations`（默认 300，搜索会给最终 3 次验证和跨后端校验预留额度）、`--max-steps`（默认 120）、`--max-duration-ms`（默认 600000）、`--timeout`（单次运行默认 120000）、`--verify-runs`（默认 3）、`--cross-targets`/`--cross-modes`/`--max-cross-configs`。命令行输出 JSON 摘要；回退或验证失败时 `ok=false` 且退出非零。

## 自动化负例

`self_test.mjs`（`--self-test` 同入口）不依赖 MoonBit 即可运行，包含 9 组负例与模型检查：

1. 同种子 AST 确定复现、不同种子变化、类型/特性覆盖、参数绑定与常量绑定一致、AST 大小有界；极端 `count/depth`、非法值、`run()` 上限失败报告及深度节点预算。
2. 独立解释器契约：Int32 回绕、截断除法/余数符号、移位掩码、负下标环绕、数组折叠、闭包泛型、循环、`-0.0`/NaN/Double 位型、UTF-16。
3. 发射器协议与上下文：运行时参数标记、四 token/输入、`C/R/A/F/G/L` 记录 ID、前四个代表 AST 的上下文行、上下文变换与期望、`contextCases=0/2` 的代码量控制、字符串转义。
4. **模拟错误负例**：模拟编译器错误——整数运行表达式同时含参数和加法时结果加 1；验证自动缩减到更小 AST（保留参数与故障加法）、同签名回放、关闭故障后判定为修复；并分别对 `A/F/G/L` 四种上下文故障验证对应 ID、缩减和重放。
5. 语料保存/去重/加载：检查证据文件、同 id 不重复写、同签名回放为 `reproduced`、关闭故障为 `resolved`、不同故障增量为 `changed`。
6. **端到端模拟失败管线**：通过注入模拟执行器跑 `run()`，验证失败自动缩减并保存、第二次去重、历史回放仍报错、修复回放全部 `resolved`、错误签名变化报 `changed`；并单独验证数组上下文 `A` 失败经完整管线保留 `A` 行 ID/签名并保存、修复后回放 `resolved`。
7. 输出协议负例：错误值、缺行、重复行、坏行、未知行以及 `A` 上下文错误归类。
8. **种子批次生成/求值定义域**：验证 `3084500607`、`3000612512`、`1214` 等 8 个指定/边界种子 `count=100,depth=4` 的全部 AST、常量绑定、运行时输入和 `A/F/G/L` 上下文均可求值且定义良好；其中回归种子 case 79 的所有缩减候选都通过 `isWellDefinedAst`；并验证参数/零除数会被拒绝。额外跑 24 个确定性种子 `count=32,depth=4`。
9. **运行错误证据**：验证 ICE 分类、超长 stderr 首尾保留与中段截断标记、`stderr.log`/`repro.mbt`/`case.json` 原始证据完整保存。

`expr.test.mjs` 是 `node:test` 入口，CI 的 `node --test` 会运行已有负例套件，并额外直接检查代表 AST 的上下文 ID/期望/辅助函数、两个回归种子的生成/求值定义域与极端上限拒绝逻辑。

`batch1.test.mjs` 是批 1 的正负例入口：验证编译/超时失败时 `checks=0` 且 `metrics` 分类正确、配置级 `metrics` 与顶层汇总一致、missing/duplicate/unknown/malformed 不计 verified 而计 inconclusive、执行失败保留类型/阶段/配置、候选 3 次独立复跑与 `stable`/`flaky`/`environment_failure`/`not_reproduced` 分类、既有错值缩减三次复验、证据回放四种状态、注入 mock/环境失败不触发自动缩减，以及 #1416 形状的按 case/函数/表达式缩减、同阶段不同异常名拒绝、无异常名降级匹配记录、跨后端结果不一致回退、偶发/环境失败回退、原件保留（`original/original.mbt` 不与 `repro.mbt` 同构建目录）和有界执行拒绝非可复现源码；其中真实 #1416 联动测试在 MoonBit 可用时跑完整 `seed=3000612512,count=100,depth=4` 自动缩减（约 40 秒）并验证历史重复不再触发，若未来工具链修复使 `first.ok=true`，则完整断言全部期望行与 `metrics` 后记录 fixed 并通过（其他非预期结果仍失败）。

本机实测（`moon 0.1.20261207`、`moonc v1.0.0-rc2`）：

```text
node regressions/semantic_probes/expr/self_test.mjs
=> ok=true, checks=9944, 9 cases

node --test regressions/semantic_probes/expr/expr.test.mjs
=> 4 tests passed

node --test regressions/semantic_probes/expr/batch1.test.mjs
=> 12 tests passed（含真实 #1416 自动缩减联动测试）

node regressions/semantic_probes/expr/index.mjs --seed 1214 --count 4 --depth 2 --targets js --modes debug --corpus /tmp/mbt-expr-readme --no-history
=> ok=true, checks=28, metrics.generated=28, compiled=1, executed=1,
   verified=28, mismatched=0, compile_failed=0, inconclusive=0

node regressions/semantic_probes/expr/index.mjs --seed 3000612512 --count 100 --depth 4 --targets js --modes release --corpus /tmp/mbt-expr-1416
=> rc=1, checks=0, classification=toolchain_ice, stage=link, errorType=toolchain_ice,
   metrics.compile_failed=1, metrics.verified=0；原始证据保存到指定 corpus 目录

node regressions/semantic_probes/expr/reduce_ice.mjs --evidence x_f2179d5aef587eec7ec1 --out /tmp/mbt-ice-1416
=> rc=0, ok=true, target={classification:toolchain_ice, stage:link, config:js/release}
   reduced caseIds=[3], options={contextCases:0, includeConst:false},
   sourceLength=4067（原 248234）, verification=stable(3/3),
   crossVerification=7/7 配置 verified（2 条记录全部与独立解释器一致）,
   budget={evaluations:219, maxEvaluations:300, exhausted:false}

node regressions/semantic_probes/expr/index.mjs --replay-evidence x_f2179d5aef587eec7ec1
=> rc=1, status=reproduced, checks=0, metrics.compile_failed=1, stage=link, config=js/release
```

另外验证了 100 个确定性种子 `count=64,depth=4` 的生成/求值（6400 用例、38400 次输入与上下文求值、21126 个缩减候选均定义良好），以及 5 个种子 × 2 配置的实际 MoonBit 运行（10 次运行、每次 88 条记录）全部通过。`seed=3000612512` 的 `js/release` 链接器 ICE（#1416）属于工具链本身问题：生成源码可被其他配置编译运行且结果正确，本工具不跳过该失败、不屏蔽原始 stderr，保留完整证据并明确标记 `toolchain_ice`；独立缩减入口会自动缩到单 case/仅运行时函数的 4067 字节复现，并在其余 7 个配置跨后端校验输出正确性，原件和错误类型/阶段/配置均保留在输出目录。
