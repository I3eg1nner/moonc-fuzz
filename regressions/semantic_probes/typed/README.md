# 类型化随机 AST 与等价变换探针

本目录是批 3 的独立实现，只依赖 Node 内置模块与本地 MoonBit 工具链，不引用
`../expr`，也不引入 npm 依赖。所有随机生成均由整数种子确定，固定种子会重现
AST、等价变换、独立预期值和最终程序。

## 覆盖范围

`FEATURES` 默认包含 22 类，默认 `count` 等于特性数，因此一次默认运行会覆盖：

- 整数与浮点：`Int32`、`UInt32`、`Int64`、`UInt64`、`Float`、`Double`
- 基础值：`Byte`、`Char`、`Bytes`
- 复合类型：元组、结构体 `Point`、枚举 `Shape`、`Option`、`Result`、带 guard 的匹配
- 泛型与 trait：受约束泛型函数、`&Score` trait 对象动态分派及重排后的接收者数据
- 控制与副作用：`raise`/`catch`/`defer` 错误清理、可变闭包状态、`async fn` 暂停链
- 视图：`ArrayView[Int32]`（含底层数组写入观察）与 `StringView`（含 UTF-16 编码单元统计）

每个用例生成一个类型化 AST，并由独立 JS 参考模型直接求值得到预期值；随后执行
受约束的等价 AST 变换（绑定别名、影子绑定、元组解构、泛型恒等函数、`Option`/
`Result` 匹配、`if true`、整数交换律/加零/双重取负），再次独立求值。MoonBit
程序同时输出原 AST 与变换 AST 的结果，逐行对照各自独立预期，不以后端互证代替
预期。

## 用法

在仓库根目录执行：

```bash
# 自动化正负例自测（不调用 MoonBit）
node regressions/semantic_probes/typed/index.mjs --self-test

# Node 测试（含固定种子、变换预期、注入差异负例与真实工具链 js/debug 冒烟）
node --test regressions/semantic_probes/typed/typed.test.mjs

# 默认四后端（wasm、wasm-gc、js、native）x 两模式（debug、release）
node regressions/semantic_probes/typed/index.mjs --seed 20261222

# 只跑单个配置或修改规模
node regressions/semantic_probes/typed/index.mjs \
  --targets js,native --modes debug --seed 7 --count 22 --depth 3
```

命令行把 JSON 报告写到标准输出，任一真实失败时退出码非零。`--corpus DIR`
指定失败语料目录；仅失败时写入 `case.json` 与 `program.mbt`，相同失败签名会
去重。

库调用：

```js
import { run } from './regressions/semantic_probes/typed/index.mjs';

const report = await run({
  targets: ['wasm', 'wasm-gc', 'js', 'native'],
  modes: ['debug', 'release'],
  seed: 20261222,
  count: 22,
  depth: 3,
  corpus: '/tmp/typed-corpus',
});
console.log(report.ok, report.checks, report.failures, report.metrics);
```

`run()` 返回 `{ ok, checks, failures, metrics, configs, limitations, ... }`。
`metrics` 保留已有字段（如 `generatedCases`、`expectedRowsPerConfig`、
`totalExpectedRows`、`runtimeRows`、`verifiedRows`、`configPassRate`、
`asyncConfigsVerified`、`asyncConfigsSkipped`、特性/变换分布等），并增加统一字段：

- `generated`：计划行数（`expectedRowsPerConfig * 配置数`）
- `compiled` / `executed`：配置数，正常执行配置计入；编译失败不计入
- `verified`：已对照行数；只计入“唯一观测且 ID 已知”的期望行，值不同也属于已对照
- `mismatched`：已对照行中载荷与独立预期不同的行数（`value_mismatch`）
- `compile_failed`：编译失败配置数，此时 `checks`、`verified` 均为 0
- `inconclusive`：无法判定的行/配置数，包含缺行、重复、未知、坏行及非编译类执行失败

每个配置详情也带有同样的 `metrics` 子对象。

## 判定口径

程序每行只输出 `T <caseId> <orig|xform> <payload>`。判定器分别检查数值、
宽整数、浮点位型、字节/字符/字节串、视图、错误清理日志和异步结果，并区分：

- 唯一观测且 ID 已知的期望行：计入 `checks`/`verified`；若载荷与预期不符，另计
  `mismatched`，并报告 `value_mismatch`
- `missing` / `duplicate` / `malformed` / `unknown`：缺行、同一已知 ID 观测多次、
  坏行或未登记行，均不计入 `checks`/`verified`，计入 `inconclusive`
- 编译失败：`checks=0`、`verified=0`、`mismatched=0`，仅增加 `compile_failed`；
  非编译类执行失败增加 `inconclusive`

`self_test.mjs` 与 `typed.test.mjs` 的正负例验证了固定种子重现、所有特性覆盖、
变换后独立预期一致、二次组合变换仍等价，以及注入差异、缺行、重复、坏行、未知
记录、编译失败必被判失败，并核对 `verified`/`mismatched`/`inconclusive` 与统一
`metrics` 计数。

## 已知工具链差异

当前本地工具链为 `moonc v1.0.0-rc2+ca74ebe6d (2026-12-04)`。`moonbitlang/core/async`
在 `wasm-gc` 上不受支持：实际尝试导入异步包并调用 `@async.pause()` 时，`wasm-gc`
在模块校验阶段报 `not enough arguments on the stack for call`。本模块不会忽略该
差异或修改预期：对 `wasm-gc` 生成同一算术探针的同步孪生并明确在
`limitations` 中列出 `{ feature: 'async', target: 'wasm-gc', kind: 'unsupported_backend' }`，
同时 `metrics.asyncConfigsSkipped` 计数为 2（debug/release），`asyncConfigsVerified`
仅统计真实执行异步的 6 个配置（wasm/js/native x debug/release）。

## 实际验证记录

以下命令已在本地真实工具链执行并通过：

```text
$ node regressions/semantic_probes/typed/index.mjs --self-test
ok=true checks=9 failures=0

$ node --test regressions/semantic_probes/typed/typed.test.mjs
tests 5 / pass 5 / fail 0

$ node regressions/semantic_probes/typed/index.mjs --seed 20261222
ok=true checks=352 expectedRows=352 configs=8/8 covered=22/22 failures=0
metrics: generated=352 compiled=8 executed=8 verified=352 mismatched=0
         compile_failed=0 inconclusive=0
asyncConfigsVerified=6 asyncConfigsSkipped=2 limitations=[wasm-gc async]
```
