# Strings / Float / Double 语义探针

本目录是 `regressions/semantic_probes/strings/` 的独立子模块，只依赖 MoonBit core。
它在 `wasm`、`wasm-gc`、`js`、`native` 四个后端以及 `debug`、`release` 两种构建模式下，
用独立参考逐项核对 Float/Double 与字符串的双向转换，以及字符串、Unicode、插值和长字符串行为。

## 快速使用

在仓库根目录执行：

```bash
# 默认四后端 x debug/release
node regressions/semantic_probes/strings/index.mjs

# 只跑指定后端/模式
node regressions/semantic_probes/strings/index.mjs \
  --targets wasm-gc,js --modes release --seed 42

# 只跑参考实现与判定器的自动化负例
node regressions/semantic_probes/strings/index.mjs --self-test
node --test regressions/semantic_probes/strings/reference.test.mjs >/dev/null
```

也可以作为模块调用：

```js
import { run } from './regressions/semantic_probes/strings/index.mjs';
const result = await run({
  targets: ['wasm-gc', 'js'], // 默认 ['wasm', 'wasm-gc', 'js', 'native']
  modes: ['debug', 'release'], // 默认 ['debug', 'release']
  seed: 42, // 默认 1，整数；同 seed 两侧 xorshift64 产生同一组随机样例
});
if (!result.ok) process.exitCode = 1;
```

`run(options)` 返回可 JSON 序列化的对象，主要字段：

- `ok: boolean`：所有请求的配置是否通过。
- `checks: number`：计划检查数 = 每配置探针记录数 × 配置数。
- `checksPassed: number`：实际通过数；配置失败时其探针记为未通过。
- `failures: array`：按类别分组或逐条列出的失败，含 `kind`、`id`、`configs`、期望/观测等证据。
- `specUnclear: array`：匹配了允许但未被语言规范唯一承诺的替代行为的观测，不算失败。
- `configs`、`counts`、`runs`、`toolchain`、`seed`、`normalizedSeed`、`selfTests`。

CLI 进度写标准错误，JSON 报告写标准输出；`ok` 为假时退出码非零。每次运行在
系统临时目录（优先使用 `TMPDIR`）下创建独立 `mbt-strings-probe-*` 构建目录，
在 `finally` 中删除；不会复用仓库内 `_build`，也不访问网络或凭据。

## 文件

- `index.mjs`：`run(options)`、CLI、四后端 × 两模式执行与临时目录清理。
- `reference.mjs`：固定样例、seed 随机样例、独立预期和输出记录 ID。
- `float_ref.mjs`：只用 `BigInt` 有理数运算的 binary32/binary64 十进制/二进制舍入、
  最短十进制表示和 ECMAScript 风格格式化参考；不依赖 MoonBit 实现。
- `judge.mjs`：解析 `R <id> <payload>` 记录，按类别报告差异与记录完整性问题。
- `self_test.mjs`、`reference.test.mjs`：参考与判定器的自动化负例。
- `moon.mod`、`probe/moon.pkg`、`probe/main.mbt`：独立 MoonBit 可执行探针。

## 覆盖内容与判定口径

### Float/Double 与字符串双向转换

- **Float/Double → 字符串**：固定覆盖正负零、最小/最大次正规数、最小正规数、最大有限数、
  2^24/2^31/2^53/2^60、10 的幂附近的科学计数法阈值（`1e-6`/`1e-7`、`1e20`/`1e21`）、
  经典舍入值和短十进制；随机样例由 `seed` 生成 64/32 位位型。
  使用精确区间 + `BigInt` 独立计算最短十进制表示，并核对 ECMAScript `Number::toString`
  风格布局（`e+`/`e-`、`-6..20` 指数范围固定/科学计数法、最短且最接近原值）。
- **特殊值**：`NaN`、`NaN` 的多种符号/载荷位型都显示为 `NaN`；正负无穷显示为
  `Infinity`/`-Infinity`；正负零显示为 `0`，同时单独核对位型。只检查契约规定的类别，
  不要求 NaN 符号或载荷位型被保留。
- **字符串 → Double**：`@string.parse_double` 对固定和随机十进制字符串逐条判断：
  正确 IEC 60559 最近偶数舍入、正负零符号、下溢到带符号零、上溢 `Failure`、语法错误
  `Failure`、`inf`/`infinity`/`nan`（大小写与可选符号）、数字间下划线、极长数字和
  极大指数。独立参考严格按当前 core 文档的语法与舍入计算，不用宿主 `Number()` 判定解析结果。
  判定只检查“是否抛错”和数值/类别，不把错误消息文本当作语言承诺。
- **字符串 → Float**：MoonBit 当前公开路径是 `Float::from_double(@string.parse_double(s))`。
  探针按组合后的精确 binary64 舍入再转 binary32 判定，并覆盖 `Float::to_string` 文本经
  `parse_double` + `Float::from_double` 回到原位型的双向闭环（正负零按字符串 `0` 回到 +0）。
- **字面量解析**：Double 小数/科学计数法/极值字面量独立核对位型。Float 上下文中的
  十进制与整数字面量同时计算直接单次舍入和经 Double 的二次舍入；两者一致的按精确值判定，
  不一致时若观测匹配任一模型则通过并记录到 `specUnclear`，若两者都不匹配才判失败。
  这与仓库已有记录 `findings/float_literal_20261215.md` 的口径一致：语言文档没有明确
  Float 字面量必须单次舍入，因此不把二次舍入当作已确认错误。

### 字符串 / Unicode / 插值

- **Unicode 边界与代理对**：空串、`U+0000`、换行/回车/制表/引号/反斜杠、`U+007F/0080/07FF/0800`、
  `U+D7FF/E000`、`U+FFFD/FFFE/FFFF`、`U+10000`、`U+1F642`、`U+10FFFF`、组合字符与预组合字符、
  ZWJ 序列；分别核对 UTF-16 码元长度与精确码元十六进制、`length`/`char_length`/`to_array`
  的三个计数、码点序列。另检查 `String::from_array`、字符串拼接、按 UTF-16 码元偏移切片
  和 `String::make` 对非 BMP 字符的处理。不把孤立代理项等文档标为垃圾输入的情形纳入硬断言。
- **嵌套插值**：多层嵌套字符串插值、插值中含空串/Unicode/换行；用固定标签配合计数器检查
  每个表达式求值一次、每次插值调用 `Show` 一次以及最终文本。标签固定使结果不依赖
  求值顺序，避免把未规定的求值顺序当作错误。
- **泛型自定义 Show**：自定义 `Counted` 与泛型容器 `Wrapped[T]` 实现 `Show::output`，
  通过泛型 `render_generic[T : Show]`、双层泛型 `double_generic` 和嵌套插值检查输出内容、
  `output` 调用次数以及 `Show::to_string` 与插值一致；同时核对 String/Int/Double/Float/Bool
  的泛型分派。
- **超长字符串与连续拼接**：100000 个 ASCII 码元、80000 码元（含非 BMP，重复 20000 次）、
  140002 码元的拼接、2048 次循环连续拼接（含插值与代理对）；核对长度、字符数、
  首尾/边界 UTF-16 码元和 FNV-1a 32 位码元散列（与参考独立计算的字符串比较）。

## 自动化负例

`self_test.mjs` 在每次 `run()` 开始时自动运行，也由 `reference.test.mjs` 通过 `node --test` 执行。
覆盖：

- 参考实现的 Float/Double 最短表示、科学计数法、极值、舍入边界、下划线语法、解析溢出/下溢；
- Double 格式与 Node ECMAScript `Number::toString` 的确定性随机交叉核对，Float 随机位型往返；
- Float 字面量直接舍入与二次舍入的已知差异；
- 判定器基线、共同数值/格式/解析/文本错误、缺行、重复、坏行、未知记录、运行错误、
  空运行，以及“匹配允许的 Float 字面量替代值只记录 `specUnclear`、落到两种模型之外才失败”。

运行自测：

```bash
node regressions/semantic_probes/strings/index.mjs --self-test
node --test regressions/semantic_probes/strings/reference.test.mjs
```

## 本机实测结果与差异证据

2026-12-18 使用本机工具链：

```text
moon 0.1.20261207 (454d7df 2026-12-07)
moonc v1.0.0-rc2+ca74ebe6d (2026-12-04)
moonrun 0.1.20261207 (454d7df 2026-12-07)
```

`node regressions/semantic_probes/strings/index.mjs` 默认 seed=1 的结果：

- 每配置 447 条检查记录，四后端 × debug/release 共 8 个配置，3576 项检查全部通过；
- `ok=true`，无缺行/重复/坏行/未知记录，无确认的数值、格式、解析、字面量或文本错误；
- 4 项 `specUnclear`（均属 Float 字面量二次舍入现象，八配置观测一致，不判为失败）：

| ID | 字面量 | 直接单次舍入位型 | 八配置观测位型 |
|---|---|---|---|
| `lit.f.9` | `9007199791611905.0` | `bits:5a000001` | `bits:5a000000` |
| `lit.f.10` | `9007200865353727.0` | `bits:5a000001` | `bits:5a000002` |
| `lit.f.12` | `9007199791611905` | `bits:5a000001` | `bits:5a000000` |
| `lit.f.13` | `9007200865353727` | `bits:5a000001` | `bits:5a000002` |

该现象与 `findings/float_literal_20261215.md` 记录一致，属于语言文档尚未明确承诺的舍入路径；
探针保留在 `result.specUnclear.observations` 中作为证据，而不是伪造通过或误报缺陷。
