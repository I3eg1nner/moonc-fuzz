# Discovery Result：formatter 两个新候选与负结果汇总

Date: 2026-11-24. Pin 不变。未提交上游、未发上游。

## 两个新候选

| id | severity | 症状 | 范围 | 状态 |
|---|---|---|---|---|
| F13 | 中 | 合法输入 → fmt 后不可编译，`Error [4095]` | 十进制 INT_MIN 嵌套一元负号；6 个上下文（参数/字段/返回值/闭包/const/数组下标）；match pattern 不触发 | 3/3，查重 1369 之外，未提交 |
| R-idem | 低 | 普通 `//` 开头导致第二次 fmt 多一个空行，之后稳定 | 仅 `//` leading comment；`///`/空行/属性不触发 | 3/3，纯空白，未提交 |

F13 机理：括号对 `2147483648` 在 Int32 内合法是必需的；formatter 删括号后输出
`--2147483648`，不可编译。不是 token 合并（`--1` 合法，`- -2147483648` 原始
已 4095）。R-idem 只多一个空行、稳定，不无界增长。

## 负结果表

| 面 | 实测量 | 新根因 |
|---|---|---:|
| codegen 三面（真实编译 + 生成） | 约 1000+ 真实编译、1150 生成程序 | 0 |
| 第三方包扫描 | 400 模块 / 281 buildable | 0（仅 415/1051 已知） |
| 旧版本 × 新编译器 | 121 fetched / 89 buildable / 1 invalid | 0（same identity bucket） |
| 类型形状生成 | 600 程序 / 525 invalid | 0（全部 identity 桶） |
| 合法语义生成 | 600 程序 / legal 550 | 0（legal discordant 0） |
| 优先级/括号 | 400 程序 | 0 |
| 构造族 | 300 生成 / 210 合法 | 0 |
| 字面量族 | 300 程序 | 仅 F13 同族 |
| 注释/转义 | 200 程序 | 0（token/idem 为规范化） |

## 已测 / 未测

| 已测 | 未测 |
|---|---|
| codegen 三面（真实编译 + 生成） | LSP format-range（unsupported） |
| 第三方 400 包 | async/defer formatter |
| 生成器 6 族（类型/语义/优先级/构造/字面量/注释） | 增量编译 |
| LSP full-document / boundary / format-nth | |
| 旧版本 × 新编译器 | |

**总判断**：在本 pin 上，除 F13/R-idem 外，所有已测面都收敛到 415 根因族，
无新根因。发现线已收敛，重开需新 oracle 面。

## LSP formatter（U）

- LSP full 198 文件：169 ok / 29 是 `_build` 上下文文件 / 35 字节差异已查为驱动多-edit 顺序 bug；修正后 35/35 与 moonfmt 一致。
- F13 在 LSP 也触发；R-idem 在 LSP 不复现。
- rangeFormatting unsupported（`Request not supported yet!`），无法验越界。
- 边界 16 请求：0 crash，1 hang（noeol format-nth，F10-adjacent）。

## 未测面

- LSP format-range（当前 unsupported）；
- async/defer formatter；
- 增量编译。
