# 语义回归指南

[返回首页](../README.md) · [语言回归](#language) · [固定模板](#templates) · [数值回归](#rounding) · [判定接口](#verdicts)

以下命令从仓库根目录执行。先用 `moon version --all` 记录工具链版本。独立语言回归和数值回归无需构建主模块。首次构建主模块时，如果本地缺少依赖索引，可先运行 `moon update`。

<a id="language"></a>

## 语言回归

```bash
moon -C regressions/semantics test --target wasm-gc
./scripts/test_semantics.sh
```

第一条命令只运行 wasm-gc。第二条命令使用 Bash 在 wasm、wasm-gc、JS 和 native 上分别运行 debug 和 release，要求每组至少 15 个测试且全部通过。需要 Node.js 和本机 C 编译环境。可用 `MOON_HOME=/path/to/toolchain ./scripts/test_semantics.sh` 指定版本。

[`regressions/semantics`](../regressions/semantics/) 是仅依赖 core 的独立模块。
它用固定断言检查闭包共享状态、数组视图、短路求值、泛型与 trait 分派、
嵌套匹配、带类型的错误传递和 `defer` 执行次序。单独复查一个文件可运行
`moon -C regressions/semantics test control_test.mbt --target js --release`。
失败需核对测试预期、工具链、core 和运行环境，不能仅凭断言失败认定编译器有缺陷。

<a id="templates"></a>

## 固定模板

构建检查工具需要本机 C 编译环境和主模块依赖。执行模板还需要 Node.js 和 MoonBit 的 wasm、JS core bundle。无需安装 QEMU。

```bash
moon -C moonbit build cmd/diffprobe --target native
./moonbit/_build/native/debug/build/cmd/diffprobe/diffprobe.exe --templates "$PWD"
```

`oracle_templates` 与 latest CI 使用同一组 25 个固定样例。两端必须进入运行阶段、
正常退出且输出完整。两个后端分别与预期结果比较。例如 `09_loop.mbt` 应输出
`45|15`，即使 wasm 和 JS 同时输出 `36|15`，也会报告 `wrong_value` 并退出 1。

浮点模板 03、15、22 保留首行显示文本，第二行输出共 16 个 binary64 数值的十六进制位型。
NaN 统一记录为 `nan`，正负零分别为 `0` 和 `8000000000000000`。位型预期用独立的
Node.js 数值计算和 Buffer 双精度编码复核。位型不符报告 `wrong_value`，位型正确但
显示文本偏离 RC1/RC2 基线报告 `format_mismatch`。两者都会使检查失败，
格式变化需要单独确认是否属于预期的运行库行为。

成功报告为 `{"ok":true,"verified":25,"agreement_only":0,"failures":[]}`。
新增、删除或修改样例时同步审核
[`template_values`](../moonbit/cmd/diffprobe/templates.mbt)，缺失或未登记的样例会让检查失败。
该检查只覆盖固定样例。常规运行的 `same_nonempty` 仍只统计输出情况。

这组模板已在 RC1 和 RC2 上验证。项目自带的可执行包在两版上都使用
`-pkg-type executable`，避免使用 RC2 已移除的 `-pkg-config-path` 参数。

<a id="rounding"></a>

## UInt64 与 Float 舍入

在仓库根目录运行以下命令，需要 Node.js 18+ 和上述四个后端。

```bash
node --test regressions/float_literal_rounding/reference.test.mjs
node scripts/test_rounding.mjs > rounding.json
```

### 查看报告

脚本在临时目录内构建程序，运行进度写入标准错误，JSON 写入标准输出。即使检查返回非零，也可先确认文件中是否有完整的报告。

```bash
node -e 'const r = require("./rounding.json"); console.table(r.cases.filter(c => c.verdict !== "verified"))'
```

先看 `cases[].fields`，再按 `input` 找到 `runs[].rows` 中的原始位型。输入整数按十进制字符串保存，避免转换成 JavaScript Number 时损失精度。

| 字段 | 观测路径 | 对照值 |
|---|---|---|
| `literal` | Float 上下文中的整数字面量 | `single` 或 `staged` |
| `converted` | UInt64 直接转 Float | `single` |
| `intermediate` | UInt64 转 Double | `wide` |
| `narrowed` | Double 再转 Float | `staged` |

### 判定顺序与参考算法

脚本使用独立的临时构建目录。可设置 `MOON_HOME` 选择工具链。51 个固定输入分别对照
字面量、显式 UInt64 转换、Double 中间值及其转回 Float 的位型。
用例包括零、UInt64 最大值、整数精度边界和多个指数下的中点及相邻整数。
[商余数算法](../regressions/float_literal_rounding/reference.mjs)和[相邻位型距离算法](../regressions/float_literal_rounding/interval.mjs)
分别用 BigInt 计算单次舍入、Double 中间值和二次舍入。两套算法对同一路径的预测必须一致。
若有分歧，`referenceDisagreements` 列出字段，`independent` 保留第二套预测，该行失败并暂停对编译器归因。
若两套算法一致，但单次与二次舍入结果不同，字面量匹配其中之一时标为 `spec_unclear`。
显式路径偏离参考、字面量落在两种模型之外、配置间字面量不一致或记录缺失都会失败。
`literalDifferences` 记录偏离单次舍入的字面量，单独出现不导致失败。
报告的 `cases` 按输入汇总四个后端的调试版和发布版，`runs` 保留各次观测。
配置缺失、重复或输入顺序错误时，整组标为 `inconclusive`。
若任一观测字段在配置间不一致，报告 `backend_mismatch`。
若所有配置一致但违反参考值，报告 `value_mismatch`。参考算法分歧优先于这两项。
[实测结果和规范边界](../findings/float_literal_20261215.md)。

### 维护用例

新增输入时，同步修改 [MoonBit 观测程序](../regressions/float_literal_rounding/observations/main.mbt) 和 [输入列表](../regressions/float_literal_rounding/reference.mjs)，保持顺序一致。用 [Node.js 测试](../regressions/float_literal_rounding/reference.test.mjs) 核对源码中的两种写法、样例总数和预期的舍入差异。再运行四后端脚本，核对[汇总规则](../regressions/float_literal_rounding/report.mjs)和实际位型。

<a id="verdicts"></a>

## MoonBit 判定接口

[`semantic.evaluate`](../moonbit/semantic/semantic.mbt) 只接收期望和观测。调用方为每个计划执行的配置提供一条观测，
缺失、超时或截断用 `Incomplete` 占位。空集合或不完整观测优先判为证据不足。
`References` 表示多个实现对同一问题给出的答案，分歧优先于后端差异。
`Alternatives` 表示尚待规范澄清的不同解释。完整观测互不相同时报告后端差异。
仅多方一致的非空输出可得到 `AgreementOnly`，验证通过需要明确期望。

固定模板逐后端使用 `Exact`，保留原有格式和位型诊断。独立数值回归仍在 Node.js 内判定。
运行 `moon -C moonbit test semantic cmd/diffprobe` 检查判定规则和模板适配。
