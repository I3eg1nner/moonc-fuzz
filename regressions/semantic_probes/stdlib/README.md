# MoonBit 标准库语义探针

独立模块只依赖 MoonBit core（`moonbitlang/core/json`、`moonbitlang/core/string`、`moonbitlang/core/encoding/utf8` 及内建类型）和 Node.js 内置模块，不引入 npm 依赖，不访问网络或凭据。探针在操作系统临时目录中生成并构建，退出前删除；成功运行不会写入仓库构建目录或语料目录。

覆盖 TODO 第 5 批十项标准库语义：

| 类别 | 可执行断言与独立参考 |
|---|---|
| `int_boundary` | `Int32`/`UInt32`/`Int64`/`UInt64` 边界字面量、回绕加减乘、`min`/`max`/`clamp`/`lnot`/`popcnt`/`clz`/`ctz`/`compare`；用 BigInt 二进制补码独立计算 |
| `shift` | 四种整数、左右移、掩码移位量 `0/1/15/16/31/32/63/64/65`；有符号右移为算术移位，无符号为逻辑移位 |
| `numeric_conversion` | `reinterpret_as_*`、宽窄转换、`Int64`/`UInt64`→`Double` 位型、`Double`→各整型饱和截断（含 NaN/±Infinity/边界值）、`Byte`/`UInt16`/`Char` 转换；用 BigInt 和 IEEE-754 位型独立核对 |
| `slices` | 数组、字节串、`String`/`StringView` 的 `clamped_view`/`get_view`/`exact_view`/嵌套视图及 `split_at`；按 UTF-16 码元与代理对边界独立裁切 |
| `unicode` | UTF-16 码元长度、码点长度、`code_units`、`to_array`、`get_char`（代理对内的下标返回 `None`）、`Char::utf16_len`、`rev`，以及真实 UTF-8 编码字节、已知字节解码和编码/解码往返；用 JS UTF-16、码点和显式 UTF-8 字节编码独立对照 |
| `map_set` | `Map` 覆盖/删除/`update_or_default`/`get_or_init`/拷贝独立性/相等，`Set` 增删/并交差对称差/`retain`/相等；键按短序（shortlex）排序后输出，用 JS `Map`/`Set` 独立模拟 |
| `sorting` | `sort`/`sort_by`/`sort_by_key`/`stable_sort_by` 稳定性、`is_sorted`、`mut_view` 局部排序、空/单元素边界、ASCII 字符串短序排序 |
| `regex` | 编译、`execute`（前后文/捕获组/命名组）、`find`、`replace_by`（含 `limit`）、`split` 与非法模式报错；每轮默认 4 例×3 模板覆盖全部 11 个模板，用 JS `RegExp` 独立计算 |
| `json` | 确定性嵌套对象/数组/标量、转义与 Unicode 代理对解析、`stringify` 再解析往返、`valid` 与非法输入；用 JS 值、UTF-16 编码和浮点位型独立规范化 |
| `error_cleanup` | 自定义 `suberror` 抛出/捕获/重抛、`Result::unwrap_or_error`、`try/catch/noraise`、`defer` 正常与异常路径执行及 LIFO 顺序；逐项核对返回值、错误载荷和清理日志 |

## 用法

在仓库根目录执行：

```bash
# 仅运行快速正负例（不依赖 MoonBit）
node --test regressions/semantic_probes/stdlib/stdlib.test.mjs

# 运行内置自测（也可从 CLI 触发 --self-test）
node regressions/semantic_probes/stdlib/self_test.mjs
node regressions/semantic_probes/stdlib/index.mjs --self-test

# 默认四后端（wasm/wasm-gc/js/native）× 两模式（debug/release）
node regressions/semantic_probes/stdlib/index.mjs

# 指定种子、每类用例数与 JSON 深度
node regressions/semantic_probes/stdlib/index.mjs --seed 1214 --count 10 --depth 4

# 只跑指定后端/模式，并指定失败证据目录
node regressions/semantic_probes/stdlib/index.mjs --targets js,native --modes release --corpus /tmp/mbt-stdlib-corpus
```

CLI 把 JSON 报告写到标准输出；`ok=false` 时退出码非零。构建产物在临时目录内，自动清理。可用 `MOON_HOME=/path/to/toolchain` 指定工具链。

## API

`index.mjs` 导出 `async function run(options = {})`：

```js
import { run } from './regressions/semantic_probes/stdlib/index.mjs';

const report = await run({
  targets: ['js', 'native'],
  modes: ['debug', 'release'],
  seed: 1214,
  count: 6,
  depth: 4,
  corpus: '/tmp/mbt-stdlib-corpus',
});
```

选项与默认值：

| 选项 | 说明 | 默认值 |
|---|---|---|
| `targets` | `wasm`、`wasm-gc`、`js`、`native` 的子集（数组或逗号分隔字符串） | 四后端全部 |
| `modes` | `debug`、`release` 的子集 | 两种模式全部 |
| `seed` | 数值种子；同种子生成完全相同源码、输入与期望 | `1` |
| `count` | 每个类别的用例数，上限 32 | `4` |
| `depth` | JSON 嵌套深度（其余类别固定为确定性边界），上限 6 | `3` |
| `corpus` | 失败证据目录；`false`/`null` 关闭保存 | `stdlib/corpus`（仅失败时创建） |
| `timeout` | 单次 `moon run` 超时毫秒 | `120000` |

`count` 是“每类用例数”，因此即使 `count=1` 也覆盖全部十类；默认 `count=4` 时每配置 40 条记录、八组配置合计 320 次比较。

返回值为可 JSON 序列化对象，主要字段：

```json
{
  "ok": true,
  "checks": 320,
  "failures": [],
  "seed": 1,
  "count": 4,
  "depth": 3,
  "targets": ["wasm", "wasm-gc", "js", "native"],
  "modes": ["debug", "release"],
  "cases": 40,
  "expectedRowsPerConfig": 40,
  "expectedRows": 320,
  "categories": ["int_boundary", "shift", "numeric_conversion", "slices", "unicode", "map_set", "sorting", "regex", "json", "error_cleanup"],
  "categoryCounts": { "int_boundary": 4, "...": 4 },
  "configs": { "total": 8, "passed": 8, "failed": 0, "details": [] },
  "metrics": {
    "generated": 320,
    "compiled": 8,
    "executed": 8,
    "verified": 320,
    "mismatched": 0,
    "compile_failed": 0,
    "inconclusive": 0,
    "seed": 1,
    "count": 4,
    "depth": 3,
    "configs": 8,
    "passedConfigs": 8,
    "failedConfigs": 0,
    "cases": 40,
    "recordsPerConfig": 40,
    "expectedChecks": 320,
    "checksCompleted": 320,
    "categoryCounts": { "...": 4 },
    "clueCounts": { "toolchain": 0, "core": 0, "runtime": 0 },
    "failureCounts": {},
    "durationMs": 0
  },
  "clues": {
    "toolchain": { "available": true, "version": "...", "errors": [], "failures": 0 },
    "core": { "modules": ["moonbitlang/core/json", "moonbitlang/core/string", "moonbitlang/core/encoding/utf8"], "categories": ["..."], "failures": 0 },
    "runtime": { "timeoutMs": 120000, "failures": 0, "configs": [] }
  },
  "corpus": { "path": "...", "saved": [], "duplicates": [] },
  "limits": { "count": 32, "depth": 6 },
  "toolchain": { "ok": true, "clue": "toolchain", "text": "..." },
  "durationMs": 0
}
```

超过 `count`/`depth` 上限、非法 `targets`/`modes`/`seed`/`timeout` 时直接返回 `ok=false`、`checks=0`、`kind="limit"`，不启动构建。

## 生成与独立判定

- 使用 `prng.mjs` 的确定性 32 位 PRNG，不使用 `Math.random`、时钟或进程熵。
- `cases.mjs` 为每条记录生成 MoonBit 表达式/语句与独立 JS 期望值。期望不来自 MoonBit 自身，也不以后端互相一致作为通过条件：整数用 BigInt 补码，浮点用 `Float64Array` 位型，字符串用 UTF-16 码元，集合/排序按 MoonBit `Compare for String` 的短序（长度优先、逐 UTF-16 码元）排序，正则用 JS `RegExp`，JSON 用 JS 解析值与规范化编码，错误清理按显式状态机核对。
- `emit.mjs` 把所有用例合并成一个生成程序；程序每行只输出 ASCII 记录 `R <id> <payload>`。`runner.mjs` 的判定器分别报告 `value_mismatch`、`missing`、`duplicate`、`malformed`、`unknown`，不合并计数。

## 验证与指标口径

- `checks` 与 `metrics.verified` 只统计“唯一观测的已知 ID”：该 ID 在期望表中存在且程序恰好输出一条记录。值不同仍属于已对照，但单列 `metrics.mismatched`（是 `verified` 的子集）。
- 缺行、重复、未知 ID、坏行均不计入 `checks`/`verified`；它们分别进入 `failures`，并计入 `metrics.inconclusive`（按异常记录数累加）。
- 编译/链接/工具链失败时该配置 `checks=0`、`verified=0`，并计入 `metrics.compile_failed`；运行期失败不计入编译失败，按 1 条不可判定记录计入 `metrics.inconclusive`。
- 保留原有 `metrics` 字段（`seed`、`count`、`depth`、`configs`、`passedConfigs`、`failedConfigs`、`cases`、`recordsPerConfig`、`expectedChecks`、`checksCompleted`、`categoryCounts`、`clueCounts`、`failureCounts`、`durationMs`），并统一增加：
  - `generated`：计划观测行数（`expectedRowsPerConfig × 配置数`）
  - `compiled` / `executed`：成功编译/实际执行的配置数
  - `verified` / `mismatched`：已对照行数 / 其中值不匹配行数
  - `compile_failed`：编译失败配置数
  - `inconclusive`：缺行、重复、未知、坏行及不可判定执行的计数
- 逐配置 `configs.details[]` 同时给出 `checks`、`verified`、`mismatched`、`inconclusive` 与嵌套 `metrics`，便于对照汇总值。

## 工具链、core 与运行时线索

失败与诊断明确分层，不混为一类：

- `clue="toolchain"`：`moon version` 不可用/缺失（`toolchain_missing`）、编译诊断（`toolchain_compile`）、编译器 ICE（`toolchain_ice`）。选项/范围拒绝也归入工具链配置线索（`classification="invalid_option"`）。
- `clue="core"`：进程正常退出但标准库行为与独立参考不符（`core_value_mismatch`）或输出协议缺失/重复/坏行/未知（`core_missing`/`core_duplicate`/`core_malformed`/`core_unknown`）。
- `clue="runtime"`：进程超时（`runtime_timeout`）、信号终止（`runtime_signal`）或运行时 panic/abort/trap（`runtime_failure`）。

报告顶层有 `clues.toolchain/core/runtime` 与 `metrics.clueCounts`、`metrics.failureCounts`，逐配置 `configs.details[].clue` 也记录该配置命中的线索。

## 失败证据与去重

仅当某配置失败时才写入 `corpus`：

- 目录 `f_<sha256前16位>/`，包含 `case.json`、`source.mbt`、`expected.json`、`stdout.log`、`stderr.log`。
- 相同源码、配置与失败签名重复出现时只记录到 `corpus.duplicates`，不覆盖也不新增文件。
- 成功运行不创建语料目录，也不写仓库文件。

## 正负例自测

- `self_test.mjs` 含 10 组正负例：种子确定与十类覆盖、各类别边界断言检查（含 Unicode UTF-8 字节/解码/往返）、独立参考边界、输出协议正负例与 verified/mismatched/inconclusive 计数、工具链/core/运行时线索分类、默认四后端两模式模拟执行、模拟 core 失败与语料保存去重、模拟工具链/运行时失败、缺行/重复/未知/坏行不计 verified 的负例、超限参数拒绝。
- `stdlib.test.mjs` 是 `node:test` 入口，包含 10 个测试；其中包含模拟错误值、缺失/重复/坏行/未知记录、编译失败 verified=0、错误线索分类、超限参数和重复证据去重等负例。
- `runProgramHook` 可在不调用 MoonBit 时注入模拟执行器，用于验证失败分类与失败路径，而真实四后端两模式验证由 CLI 完成。

## 本机实测

工具链：`moon 0.1.20261207`、`moonc v1.0.0-rc2+ca74ebe6d`、`moonrun 0.1.20261207`。

```text
node --test regressions/semantic_probes/stdlib/stdlib.test.mjs
=> 10 tests passed

node regressions/semantic_probes/stdlib/self_test.mjs
=> ok=true, checks=265, 10 cases

node regressions/semantic_probes/stdlib/index.mjs
=> ok=true, seed=1, count=4, depth=3, checks=320, 8/8 configs passed
   metrics.generated=320 verified=320 compiled=8 executed=8
   mismatched=0 compile_failed=0 inconclusive=0
   (记录每配置 40 条，四后端两模式)

node regressions/semantic_probes/stdlib/index.mjs --seed 1214 --count 10 --depth 4
=> ok=true, checks=800, 8/8 configs passed
   metrics.generated=800 verified=800 compiled=8 executed=8
   mismatched=0 compile_failed=0 inconclusive=0

node regressions/semantic_probes/stdlib/index.mjs --self-test
=> ok=true, checks=265, 10 cases
```

所有实测配置 `toolchain=0/core=0/runtime=0` 线索失败，未产生语料目录。
