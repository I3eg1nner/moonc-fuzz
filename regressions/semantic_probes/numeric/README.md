# MoonBit Float / Double 数值回归（numeric）

本目录是独立的数值语义探针，只依赖 MoonBit core。每次执行会生成一份覆盖
Float（binary32）和 Double（binary64）的测试程序，在四个后端
`wasm`、`wasm-gc`、`js`、`native` 的 `debug`/`release` 上运行，并把每条输出记录
与独立参考比较；**不以四个后端互相一致作为正确性依据**。

## 快速使用

在仓库根目录执行：

```bash
# 1. 只跑自动化负例与参考模型自测
node regressions/semantic_probes/numeric/self_test.mjs

# 1b. CI 入口：node --test（跑现有 self_test 及转换位宽/i64 范围/输出格式回归）
node --test regressions/semantic_probes/numeric/numeric.test.mjs

# 2. 默认跑四后端 × debug/release
node regressions/semantic_probes/numeric/index.mjs

# 3. 指定子集和随机种子
node regressions/semantic_probes/numeric/index.mjs \
  --targets js,wasm-gc --modes debug,release --seed 7

# 4. 离线运行：没有软浮点缓存时自动退回内置精确参考
node regressions/semantic_probes/numeric/index.mjs --offline
```

也可以从其他脚本导入：

```js
import { run } from './regressions/semantic_probes/numeric/index.mjs';

const report = await run({
  targets: ['js', 'native'], // 可省略，默认四后端
  modes: ['release'],        // 可省略，默认 debug/release
  seed: 7,                   // 可省略，默认 20261218
});
```

- `options.targets`：可选字符串数组，取值 `wasm`、`wasm-gc`、`js`、`native`。
- `options.modes`：可选字符串数组，取值 `debug`、`release`。
- `options.seed`：数字，用于确定性地生成附加随机输入。
- 其他可选字段：`options.offline`（布尔）、`options.quiet`（布尔）、
  `options.softfloatCache`（显式自定义缓存目录覆盖；未指定时使用用户私有缓存）。
- 环境变量：`MOON_HOME` 指定 MoonBit 工具链；`MBTFUZZ_SOFTFLOAT_CACHE`
  显式指定 SoftFloat 自定义缓存目录；`MBTFUZZ_SOFTFLOAT_OFFLINE=1` 等同
  `--offline`。

CLI 把完整 JSON 报告写到标准输出，进度写到标准错误；当 `report.ok` 为
`false` 时退出码为 1。返回值始终是可 `JSON.stringify` 的对象：

```json
{
  "ok": true,
  "checks": 29032,
  "checksPerConfig": 3629,
  "uniqueChecks": 3629,
  "passedChecks": 29032,
  "failures": [],
  "ambiguities": [],
  "observations": { "maxMathUlp": 1, "nanPayloadVariations": 1410 },
  "coverage": { "...": "..." },
  "references": { "...": "..." },
  "runs": [ "..." ]
}
```

`checks` 是按“期望检查项 × 已配置运行次数”统计的检查总数，`uniqueChecks`
是每配置的检查条数；`failures` 只放硬错误/参考分歧/运行错误，契约不明单独放在
`ambiguities`（见下）。

## 临时构建与隔离

每次 `run()` 都在 `os.tmpdir()` 下创建独立的 `mkdtemp` 临时目录，把
`moon.mod`、`probe/moon.pkg`、`probe/main.mbt` 和按 `seed` 生成的
`probe/cases.mbt` 复制进去，所有 `moon run --target-dir <temp>/build` 构建产物
都在该临时目录内，并在 `finally` 中整体删除；不会在仓库中留下 `_build` 或
生成源码。SoftFloat 的第三方源码/构建产物只留在用户私有缓存目录，不写入
本仓库：默认位于 `$XDG_CACHE_HOME/mbtfuzz-semantic-numeric/softfloat-3e`
（未设置或不是绝对路径的 `XDG_CACHE_HOME` 时回退到
`~/.cache/mbtfuzz-semantic-numeric/softfloat-3e`），默认缓存目录以 `0700`
创建；`options.softfloatCache` 或 `MBTFUZZ_SOFTFLOAT_CACHE` 仍可显式指定自定义
缓存路径。缓存命中时会核对源码版本标记（Release 3e 归档哈希）以及构建标记中
记录的适配器/二进制 SHA-256；源码标记或二进制哈希不符、标记缺失或损坏时会
重新解压源码并重建适配器。

## 覆盖范围

每配置约 3,600+ 条检查，按输入位型逐项比较：

- **加、减、乘、除与 `%`/`.mod`**：Float 和 Double 的特殊位型交叉组合
  （±0、最小/最大次正规数、最小正规数、最大有限数、±Inf、qNaN/sNaN）、
  舍入中点及邻值、溢出/下溢、正负零符号、随机种子生成的位型对。
- **余数语义区分**：MoonBit `Mod`/`%` 文档规定为截断商 remainder
  （与 C `fmod` 一致：结果符号随被除数、绝对值小于除数绝对值），不是 IEEE
  754 round-to-nearest remainder。检查项按 `fmod` 语义判定，并专门统计
  `fmod` 与 IEEE remainder 不同的见证输入（例如 `5 % 3 = 2`，IEEE remainder
  为 `-1`）；若实现返回 IEEE remainder，会作为硬错误
  `remainder_semantics` 报告。SoftFloat 的 `f_rem` 仅用于交叉核对 IEEE
  remainder 备选值。
- **sqrt**：正负零、次正规数、最小/最大有限数、负数和 NaN 分类，按正确舍入
  位型核对。
- **取整/符号类辅助**：`trunc`、`floor`、`ceil`、`round`（契约：ties toward
  +∞，`[-0.5, 0)` 得 `-0.0`）、`abs`、`neg` 的零符号与大数边界。
- **类型互转**：`Float <-> Double`、`Int32/UInt32/Int64/UInt64 -> Float/Double`
  以及浮点到整数的截断/饱和转换（NaN、±Inf、越界、64 位边界、2^53 邻值、
  发现记录中的二次舍入敏感整数）、`Float -> Double -> Float` 往返。
- **多步舍入与融合运算差异**：多步表达式每一步按目标格式舍入；另设
  `a * b + c` 的“分步舍入 vs 单次融合 FMA”见证（如 Double
  `(1+2^-27)(1-2^-27)-1`：分步为 `+0`，融合为 `-2^-54`）。当前工具链四个
  后端均匹配分步舍入，没有观察到自动融合。若只匹配融合结果，按契约不明记录
  为 `ambiguities`/`fused_rounding`，不当作硬错误；既不匹配分步也不匹配融合
  仍是硬错误。
- **复杂数学函数**：`@math` 的 `sin`、`cos`、`tan`、`exp`、`ln`、`log2`、
  `log10`、`pow`、`hypot`、`cbrt`、`sinh`、`cosh`、`tanh`、`asin`、`acos`、
  `atan`、`atan2`、`expm1`、`ln_1p`（Float 使用对应 `*f` API，无 `log2f/log10f`
  的函数不纳入 Float 组）。输入取中等幅度及特殊值邻域，参考由高精度 MPFR
  （256 位）舍入到目标格式，再按 ULP 距离与容差比较。

### 硬错误与契约不明的判定口径

- **硬错误 `failures`**：有限数/Inf/±0 位型不符、整数转换结果不符、NaN 分类
  错误、余数语义错误、复杂数学结果超出容差、记录缺失/重复/格式坏行/未知记录、
  参考实现之间分歧（fail-closed）、构建/运行错误。
- **契约不明 `ambiguities`**：
  - NaN 的符号位和 payload：IEEE 754/JS 不要求保持；只核对结果类别为 NaN，
    位型差异计入 `observations.nanPayloadVariations`，不误报为编译器缺陷。
    JS 在构造/数组存储 sNaN 时的 quietening 也在此允许范围内，因此对
    sNaN 的位型往返只做分类检查。
  - 乘加融合：语言文档未明确是否允许 contraction；仅当观测值严格等于融合
    FMA 结果且分步参考不同，记录为契约不明。
  - 非正确舍入的 libm 末位：MoonBit core 的数学库不承诺正确舍入；使用
    MPFR 参考 + 容差：binary64 4 ULP、binary32 8 ULP（当前工具链实测最大
    1 ULP），避免把不同后端的合法末位差异误报。
- 只有硬错误、记录完整性问题、参考分歧或运行错误才使 `ok=false` 和 CLI 退出码
  非零；仅存在 `ambiguities` 时 `ok` 仍为 `true`，但证据完整保留。

## 独立参考与第三方边界

1. **Berkeley SoftFloat 3e（主精确参考）**
   `softfloat.mjs` 按固定版本 3e 从上游获取并验证 SHA-256，不会提交第三方源码
   或二进制：
   - 来源为官方仓库 <https://github.com/ucb-bar/berkeley-softfloat-3> 的
     Release 3e 提交
     `f74b1e48110ac3a27dd49b787d164e55e42d81d1`；首选该提交的固定归档，SHA-256
     `24a169613b2d005cc2b4f6d28d8e0d9af67913b7182c772eb22c6afea6a2518a`；
   - 备用官方归档 <https://www.jhauser.us/arithmetic/SoftFloat-3e.zip>，SHA-256
     `21130ce885d35c1fe73fc1e1bf2244178167e05c6747cad5f450cc991714c746`；
     官方说明见 <https://www.jhauser.us/arithmetic/SoftFloat.html>；
   - 许可证为 BSD 3-Clause 样式许可（U.C. Berkeley），文本见
     <https://github.com/ucb-bar/berkeley-softfloat-3/blob/f74b1e48110ac3a27dd49b787d164e55e42d81d1/COPYING.txt>。
   缓存中的归档和每次下载的归档都会先校验哈希再解压；默认缓存位于用户私有
   目录并以 `0700` 创建，显式自定义缓存路径照常保留。缓存命中时同时校验源码
   版本标记和二进制 SHA-256（标记损坏/缺失或不匹配即重新解压、重建并重新做
   冒烟测试）。`make` 在缓存中编译 SoftFloat 后编译本目录自带的薄适配器
   `softfloat_helper.c`。主流程对约 2,800 条运算/转换批量调用 SoftFloat，并把
   每条结果与内置 BigInt 精确模型交叉核对；参考分歧会阻止对编译器的归因并
   失败关闭。
2. **内置 BigInt 精确模型（离线基础参考 + 交叉核对）**
   `builtin_ref.mjs` 用 BigInt 精确实现 RNE 舍入、非规格化/上下溢、加减乘除、
   sqrt、fmod、IEEE remainder、FMA、类型转换与取整规则。SoftFloat 不可用
   （例如无网络且无缓存，或 `--offline` 且无缓存）时仍能完整运行基础与数学
   容差测试；报告会标明 `references.softfloat.available=false` 及原因。
3. **GNU MPFR / GMP（复杂数学参考）**
   `mpfr.mjs` 在本次运行的临时目录编译 `mpfr_helper.c` 并链接本机系统
   `libmpfr/libgmp`，用 256 位精度计算后舍入到 binary64/binary32；编译或库
   不可用时退回 Node 平台 libm（报告中明确标记 `node-math-libm-fallback`），
   仍按同一 ULP 容差与 MPFR 参考口径判定。来源为
   <https://www.mpfr.org/> 与 <https://gmplib.org/>；MPFR 许可证为
   LGPL-3.0-or-later（<https://www.gnu.org/licenses/lgpl-3.0.html>），GMP 为
   LGPL-3.0-or-later 或 GPL-2.0-or-later 双许可
   （<https://www.gnu.org/licenses/lgpl.html>、
   <https://www.gnu.org/licenses/gpl-2.0.html>）。

`softfloat_helper.c` 与 `mpfr_helper.c` 是本回归自带的原创 C 适配层代码，
按本项目 Apache-2.0（根目录 `LICENSE`）授权，不是 SoftFloat/MPFR/GMP 的源码。
本目录及仓库不包含也不分发 SoftFloat、MPFR、GMP 的源码、头文件、归档、共享库
或编译产物：SoftFloat 仅进入用户私有缓存目录，MPFR/GMP 仅使用本机系统库，
适配层与临时二进制只在本次运行的临时目录中生成并在运行结束时删除。

## 自动化负例自测

```bash
node regressions/semantic_probes/numeric/self_test.mjs
node regressions/semantic_probes/numeric/index.mjs --self-test
```

`self_test.mjs` 覆盖 12 类负例：BigInt 精确模型固定向量（中点、±0、次正规、
fmod vs IEEE remainder、FMA 见证、饱和转换）、SoftFloat 归档哈希篡改拒绝、
种子确定性/差异性、四后端八配置基线、全后端共同数值错误、缺行/重复/坏行/未知
记录、整数转换错误、NaN payload 允许、数学容差边界、余数语义错误、融合运算
契约不明与硬错误区分、参考分歧失败关闭。`index.mjs` 每次运行前都会先执行这组
自测，结果放在报告的 `selfTest` 字段。CI 可直接运行
`node --test regressions/semantic_probes/numeric/numeric.test.mjs`：它不访问网络、
不调用 MoonBit 工具链，除执行现有 `self_test` 外，还回归保护转换位宽
（`f32_to_f64`/`f64_to_f32`/`f32_roundtrip` 的输入输出位宽与 `outputFmt`）、
Int64 测试值范围（防止超出 `Int64::MAX` 的值进入 i64 用例）、生成源码的十六进制
字面量宽度、i64 到 Float/Double 的固定向量，以及转换输出裸十六进制格式。

## 本地复现

本目录不随仓库附带本机证据目录或基线摘要；请在本地用参数运行完整四后端 ×
两模式检查：

```bash
node regressions/semantic_probes/numeric/index.mjs \
  --targets wasm,wasm-gc,js,native --modes debug,release --seed 20261218
```

完整 JSON 报告写到标准输出，进度写到标准错误；`checks`、`references`、
`failures`/`ambiguities` 记录本次运行的核对结果和参考来源。若后续工具链出现
真实差异，报告中的 `failures`/`ambiguities` 已保留输入位型、期望/观测位型、
配置和参考来源，可在本地保存为复现证据。
