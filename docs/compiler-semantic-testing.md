# 编译器语义测试调研

[返回首页](../README.md) · [语义回归指南](semantic-checks.md)

## 浮点转换与格式化

同一个数可以有多种十进制写法。建议分别检查数值能否往返、不同实现是否一致，以及输出是否符合指定格式。

- **往返与差分。** Go 的 [strconv 测试](https://go.dev/src/internal/strconv/ftoa_test.go#L258)把最短表示解析回原精度，再与输入比较。另一个[随机测试](https://go.dev/src/internal/strconv/ftoa_test.go#L276)从随机的 64 位位型构造浮点数，开关库内部的优化路径，比较最短表示和指定精度的科学计数法输出。往返成功仍可能有多余的末位数字，因此最短性需要另行验证。
- **特殊值的显示。** Go 的 [fmt 用例表](https://go.dev/src/fmt/fmt_test.go#L506)把正负无穷和 NaN 与符号、宽度、对齐方式组合，逐项给出期望字符串。这类断言适合检查空格和符号。移植时应按目标语言的格式约定填写期望值。
- **舍入边界。** LLVM libc 的 [sprintf 测试](https://github.com/llvm/llvm-project/blob/main/libc/test/src/stdio/sprintf_test.cpp#L967-L1069)用精确的十六进制输入，在不同舍入模式下检查正负数。其[十进制用例](https://github.com/llvm/llvm-project/blob/main/libc/test/src/stdio/sprintf_test.cpp#L1327-L1335)针对实现每组处理 9 位数字的特点，选择 9 的倍数作为精度，并覆盖首个舍弃位为 5、需要继续检查尾数的情形。

本仓库可沿用[固定模板的双行输出](semantic-checks.md#templates)。先比较位型，再检查显示文本。位型一致而文本不同，优先检查格式化规则。位型也发生变化时，保留原始输入、后端和构建模式，追查首次出现数值差异的步骤。

## 浮点运算与编译器优化

[Go 编译器测试 floatcmp.go](https://github.com/golang/go/blob/master/test/floatcmp.go)把 NaN 放到比较符两侧，还逐项测试比较取反。以 IEEE 有序比较为例，若 x 为 NaN，`!(x < 1)` 为真，`x >= 1` 为假。只测小于号会漏掉编译器错误反转条件的情况。可以把每个表达式分别放进布尔返回值、if 分支和循环退出条件，按独立真值表检查。循环要有次数上限。

[Berkeley TestFloat 第 4、5 节](https://www.jhauser.us/arithmetic/TestFloat-3/doc/TestFloat-general.html)把边界输入、随机输入与 SoftFloat 参考计算结合。它也支持拆开生成和验证，适合只有命令行入口的编译器。它不负责十进制文本转换。接入时只比较语言承诺的行为，例如没有可观测浮点异常标志时只核对数值。普通算术的 NaN 可先按类别比较，位重解释则单独检查原始位型。

仓库的 [numgen 网格](../moonbit/numgen/grids.mbt)已经覆盖 48×48 个 Double 输入组合。建议先为其中的有限数加减乘接入独立参考，按操作、输入位型和结果位型逐行核对。再为 Float 专门生成舍入中点及两侧的值。以 1.0 为起点，分别加上 2⁻²⁴ 的前一个 Float、它本身和后一个 Float。在最近偶数舍入下，三个结果位型依次为 0x3f800000、0x3f800000、0x3f800001。再把起点改为 0x3f800001，检查中点是否向偶数尾数一侧进位。

同一组操作分别生成常量表达式和从运行时输入读取位型的表达式，记录第一次偏离参考的步骤。普通恒等函数可能被内联，不能保证走运行时路径。若只有常量路径失败，优先排查字面量解析和常量折叠。若仅 release 失败，优先缩减优化相关表达式。两者都只是定位线索。

## 字符串插值

[CPython 的 test_side_effect_order](https://github.com/python/cpython/blob/main/Lib/test/test_fstring.py#L879-L888)让对象每次格式化时递增计数器，检查连续两次插值的顺序。其附近的负例还验证空表达式对应的语法错误。移植到 MoonBit 时可分别记录表达式求值和自定义 Show 调用，区分重复求值与重复格式化。增加空串、换行、组合字符和非 BMP 字符时，用长度和编码后的内容做断言，避免按行读取或 trim 掩盖差异。

## 本机验证过的最小例子

将以下内容保存为 `probe.mbtx`，执行 `moon run probe.mbtx --target wasm-gc --release`。这个例子检查表达式求值，尚未覆盖自定义 Show。

```moonbit
fn main {
  let x = 0x7ff8000000000000UL.reinterpret_as_double()
  println(!(x < 1.0))
  println(x >= 1.0)
  let a : Float = 16777216.0
  println((a + 1.0 - a).reinterpret_as_uint())
  let mut calls = 0
  fn next() -> Int {
    calls = calls + 1
    calls
  }
  let s = "中\{next()}|\{next()}🙂"
  println(s)
  println(calls)
}
```

本机 moon 0.1.20261207 下，wasm、wasm-gc、js、native 的 debug 和 release 共八次输出一致。

```text
true
false
0
中1|2🙂
2
```

第三行来自逐步按 binary32 最近偶数舍入的模型。2²⁴ 和下一个可表示数相差 2，加 1 正落在中点，舍入回 2²⁴，再减自身得到正零。若一直用 Double 计算到最后才转 Float，结果会是 1，位型为 0x3f800000。插值顺序是本机观测基线，若要判为语言缺陷还需确认求值顺序约定。

建议先用固定输入验证判定器本身。人为把所有后端的第三行都改成 1065353216，检查能否报告共同的数值错误。只改第四行的分隔符，检查是否能单独报告文本错误。缺行或重复行应单独归为记录不完整。
