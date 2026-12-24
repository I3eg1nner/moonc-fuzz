# MoonBit 语义探针

独立模块只依赖 MoonBit core，探针覆盖四类固定场景：

- **Float 加法舍入**：按指数、尾数奇偶、符号和中点邻值确定性生成 binary32 加法，用 BigInt 精确模型计算最近偶数舍入结果，再核对结果位型。
- **NaN 比较及取反**：Double 与 Float 的 NaN 放在比较符两侧，遍历六种比较符，并分别放入直接布尔值、`!` 取反、`if` 分支和有次数上限的循环条件。
- **字符串插值与 Unicode**：检查表达式求值次数与自定义 `Show` 调用次数；空串、换行、组合字符、非 BMP 字符均输出 UTF-16 长度和完整码元十六进制，避免按行读取或 `trim` 掩盖差异。
- **整数进制格式化**：`Int32`、`UInt32`、`Int64`、`UInt64` 在 2、3、5、8、10、12、16、36 进制下格式化，输出编码后的文本逐项核对。

## 用法

在仓库根目录执行：

```bash
node --test regressions/semantic_probes/judge.test.mjs
node scripts/test_semantic_probes.mjs > semantic_probes.json
```

第一条命令运行判定器负例自测（共同数值错误、共同文本错误、缺行、重复、格式坏行、未知记录）。第二条命令先运行同一自测，再在 `wasm`、`wasm-gc`、`js`、`native` 四个后端的 debug 和 release 上运行探针；进度写标准错误，JSON 报告写标准输出，任一配置失败时退出码非零。可用 `MOON_HOME=/path/to/toolchain` 指定工具链，构建产物放在临时目录。

## 判定口径

程序每行只输出一条 ASCII 记录 `R <id> <payload>`。判定器将每条记录与 [reference.mjs](reference.mjs) 中的独立预期比较，不以后端互相一致作为通过条件，因此所有后端共同出错仍会失败。

- `numericMismatch`：浮点位型或 NaN 比较结果不符。
- `textMismatch`：字符串插值、Unicode 编码或整数进制文本不符。
- `missing`、`duplicate`、`malformed`、`unknown`：记录缺失、重复、格式坏行或未登记记录，单独报告，不混入数值/文本错误。
