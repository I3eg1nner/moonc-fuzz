# Float 字面量核查记录（2026-12-15）

## RC2 编译器内部错误

在临时的独立 MoonBit 包中检查浮点字面量时，`moon run . --target js` 在
`moonc build-package` 阶段失败，未进入用户程序。编译器输出节选如下。

```text
Oops, the compiler has encountered an unexpected situation.
This is a bug in the compiler.
Error: float_of_string
moonc version: v1.0.0-rc2+ca74ebe6d
```

该次错误来自编译器进程。即使语法不受支持，正常结果也应是源码诊断。
此处记录一次观测，不推断受影响版本范围、具体触发条件、复现率或独立根因。
本仓库已跟踪的文件、findings 和 oracle_cases 的提交历史以及 GitHub
moonbitlang 组织公开 issue/PR 中按 `float_of_string` 检索未找到匹配。
关键词查重无法排除其他描述下的重复问题。未向上游提交。

## 单独的数值一致性候选

[独立程序](../regressions/float_literal_rounding/main.mbt) 可正常编译执行。
它比较同一正整数直接作为 Float 字面量和从 UInt64 转换的结果。
此程序只复现数值差异，不复现上面的编译器内部错误。

```sh
moon -C regressions/float_literal_rounding run . --target wasm-gc
```

| 编译器 | 后端 | 模式 | 直接字面量 | UInt64 转换 | 相等 |
|---|---|---|---|---|---|
| v1.0.0-rc1+3c0520448 | wasm、wasm-gc、js、native | debug、release | 1509949440 | 1509949441 | false |
| v1.0.0-rc2+ca74ebe6d | wasm、wasm-gc、js、native | debug、release | 1509949440 | 1509949441 | false |

表中两列为 reinterpret_as_uint 得到的位型。16 个组合使用独立构建目录，各执行一次。
RC2 的 JS 调试构建中，直接路径已生成 `Math.fround(9.007199e+15)`，
显式转换路径保留了精确输入 `9007199791611905n`。

在 2^53 附近，binary32 的相邻值间隔为 2^30。用整数运算计算距离可得：

| 位型 | 表示的整数 | 距原值 9007199791611905 的距离 |
|---|---:|---:|
| 0x5a000000 | 9007199254740992 | 536870913 |
| 0x5a000001 | 9007200328482816 | 536870911 |

后者更近。前者与先舍入为 binary64，再以最近偶数规则舍入为 binary32 的结果相符。
这只是对现象的解释，未确认编译器内部实现。

[语言文档](https://docs.moonbitlang.com/en/stable/language/fundamentals.html#number)
说明数字字面量可以根据目标类型重载，但没有明确这里是否要求单次舍入。
[core PR 4361](https://github.com/moonbitlang/core/pull/4361) 处理的是显式整数转换，
本机 core 的 float/float_test.mbt 也明确检查了该转换。它们不足以证明
字面量有相同保证。暂不将其计为已确认的错误编译，也不将当前差异固化为通过条件。

## 第二轮核验：中点两侧与反方向舍入

[固定对照组](../regressions/float_literal_rounding/observations/main.mbt) 增加到 10 个整数。
取 2^24 至 2^24+3 的四个整数，再取 2^53 上方的前两个 binary32 中点及其前后各一个整数。
[参考实现](../regressions/float_literal_rounding/reference.mjs) 用 BigInt 整除、余数及最低位
分别计算一次舍入、binary64 中间值和二次舍入。参考测试还按相邻数间距复核了单次舍入区间。

执行 `node scripts/test_rounding.mjs`。RC1 和 RC2 各跑 wasm、wasm-gc、js、native 的
debug 和 release，共 16 组配置，160 行观测。每一组中，显式转换、Double 中间位型及
经 Double 的最终位型均与各自的参考值一致。以下两行在每组里都不同于直接最近舍入。

| 原始整数 | 字面量 | UInt64 → Float | UInt64 → Double → Float | 字面量相对单次舍入 |
|---|---|---|---|---|
| 9007199791611905 | 0x5A000000 | 0x5A000001 | 0x5A000000 | −1 ULP |
| 9007200865353727 | 0x5A000002 | 0x5A000001 | 0x5A000002 | +1 ULP |

第二个整数等于 2^53 + 3 × 2^29 − 1，低于第二个中点 1。经 binary64 后落在中点，
这次偶数候选在上方。其余 8 个输入的两种参考模型重合，无法区分舍入路径。
因此有区分力的是两个样例，不能把 32 次重复观测当作 32 个缺陷。
本次也未证明字面量在编译器内部经过 Double，或语言规范要求哪一种转换。

## 扩展到 51 个固定输入后的复核

在同一组 RC1 和 RC2 工具链上分别运行 `node scripts/test_rounding.mjs`，
每版覆盖四个后端和两种构建模式，合计 816 行观测。除上表外，新增两行可以区分舍入路径。

| 原始整数 | 字面量 | UInt64 → Float | UInt64 → Double → Float | 字面量相对单次舍入 |
|---|---|---|---|---|
| 9223372586610589697 | 0x5F000000 | 0x5F000001 | 0x5F000000 | −1 ULP |
| 9223373686122217471 | 0x5F000002 | 0x5F000001 | 0x5F000002 | +1 ULP |

这两个数分别是 2^63 + 2^39 + 1 和 2^63 + 3 × 2^39 − 1。
16 组配置的位型一致。两套参考算法对每条路径的预测一致，显式转换均符合预测。
每版有 47 个输入的两种模型重合，另外 4 个标为 `spec_unclear`。
新增样例复现了相同的舍入差异，没有提供新的语言规范证据。
