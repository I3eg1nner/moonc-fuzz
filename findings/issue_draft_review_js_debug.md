# 独立复核：issue 草稿 `11-js-debug-link-not-found.md`

Date: 2026-12-25. 复核者：OpenCode 子代理，全新上下文，逐条重跑命令。
对象：`issues/11-js-debug-link-not-found.md`（js/debug 的 `moonc link-core`
`Error: Not_found` ICE）。结论：**No-Go**，4 个阻塞项，均已修正；其余逐条复现无误。
草稿仍未提交上游。

## 阻塞项与修正

1. **"no JS artifact is produced" 不成立。** 失败的 `moonc link-core` 会在
   `_build/js/<mode>/build/` 留下被截断的 `.js`，`node --check`
   报 `SyntaxError: Unexpected end of input`；`moon run` 非零退出，不执行它。
   修正为"退出码非零并留下截断、不可解析的 `.js`，而不是可运行的产物"。
   本机复核：`moon run . --target js` rc 1，`_build/js/debug/build/*.js` 存在且
   `node --check` 失败（字节数见第二轮：模块名不同则不同）。
2. **"That is the raise site #1416 reports for its own sample" 归因失实。**
   复核用 `gh api` 核对过上游 #1416：其正文没有栈回溯，也没有指明抛出点
   （本仓库不转述其正文）。可验证的是：在 rc3 上，本仓库为 #1416 保留的最小样例
   （`regressions/semantic_probes/triage/1416/main.mbt`）在 js/release 的栈顶两帧与
   本 repro 的 js/release 相同，各 3/3。草稿改为只陈述这一观察。
3. **两条"必需元素"过度限定，两条写错。** 逐项重跑（`moon run . --target js`，带
   `OCAMLRUNPARAM=b` 确认抛出点）：

   | 原草稿的说法 | 实测 |
   |---|---|
   | `\|\|` 的右操作数必须是常量 `false` | `\|\| true` 同样 ICE；`\|\| p_b`、`&& false` 输出 5 |
   | 上界来自"带闭包的泛型 fold" | 具名函数、非泛型的 `Int32` fold 都仍 ICE；字面量上界输出 5 |
   | fold 初值是"循环体里自赋值的循环块" | 普通块输出 5；`let a` + `while false { }` 仍 ICE；`a = 1` 仍 ICE |
   | 外层循环体必须自赋值 | `acc = 1`、`let acc` 不赋值都仍 ICE；去掉外层循环输出 5 |

   草稿改为"常量右操作数（`false` 与 `true` 都复现）"、"上界来自对数组做 fold 的调用"、
   "fold 初值是含 `while` 的块"、"外层 `while` 存在"。
4. **"去掉任一项都会输出 5" 不成立。** `case_0` 不被 `main` 调用时包能构建但什么都不
   打印；去掉自赋值的字面变体在保留 `mut` 时根本不能编译（`unused_mut` 按错误处理）。
   草稿改为"去掉任一项就不再 ICE（前四项输出 5；不调用时构建成功、无输出）"。

第 3、4 项暴露的是我自己的缩减脚本问题：它把编译失败也算成"没有 ICE"。findings 里的
"必需元素"表已按逐项重跑的结果重写，并写明这处更正。

## 非阻塞建议

采纳：回溯里去掉 `print_expr`（最小 repro 的回溯只有 `Print_js.print`、
`print_stmt`、`print_stmt.(fun)`）；给出回溯命令并注明 `moon build --target js`
退出码 255；Environment 增加逐字的 `moon version --all` 与 `CPU Architecture: x86_64`；
注明 nightly/dev 未测；Error output 里 `failed to link` 与 ICE 横幅之间补 `...`；
Code 一节补 `moon build --target js`；标题改为点明抛出点
（`In_channel.input_all`，由 `Js_printer.with_sloc` 调用）；`moon.mod` 用 `toml` 围栏；
Notes 补 #1416 样例的当前状态（8 个配置里 7 个输出 `2`，js/release 仍 ICE）。

未采纳：无。

## 复核覆盖的事实

逐条重跑后确认无误的：源码 29 行（含空行）且能按草稿逐字编译；repro 在 wasm、wasm-gc、
native 的 debug 与 release 输出 `5`；repro 在 js 的 debug 与 release ICE；对照 8/8 输出
`5`；js/debug 3/3、`moon build --target js`、改文件名同样复现；栈顶两帧与草稿引用逐字
一致；Error output 的引用行逐字一致；版本字符串与日期；0.10.20 与 RC2 上 repro 和对照
在 4 个配置都输出 `5`；OS 与架构；无根因断言；front matter。

复核另外检索过上游：`with_sloc`、`Js_printer`、`input_all` 在 `moonbit-docs` 与 org
范围内没有同签名 issue；带 `link-core` + `Not_found` 的只有 #1416 和已关闭的 #1121
（native/c）。这是复核者的检索结果，本仓库没有独立复查。

## 第二轮（确认）

Date: 2026-12-25. 同样由全新上下文的子代理逐条重跑，不带第一轮的结论。

结论：**No-Go**，1 个阻塞项，其余全部复现无误。

阻塞项：Notes 里"去掉任一项就不再 ICE（前四项输出 5；不调用时构建成功、无输出）"
对第四项"外层 `while` 循环"不成立：只删循环、保留 `let mut acc` 时 `unused_mut` 按错误
处理，程序不能编译；把 `mut` 一并去掉后输出 `5`。同一注意也适用于第三项"内层循环"的
最小删法。已改为：前四项的变体输出 `5`；去掉外层循环需要同时去掉 `acc` 上不再使用的
`mut`，之后输出 `5`；不调用时构建成功、无输出。本机复核：
`outer_removed_mut_kept` 编译错误 [0015]，`outer_removed_mut_dropped` 输出 5；
内层同理。

非阻塞建议（已采纳）：Description 里"below `Print_js.print_stmt`"改为"which is called
from"；必需元素补上"条件本身是 `if` 表达式"，并注明清单只记录测过的内容、不宣称完整；
"a reduced sample for issue #1416"改为"the minimal sample from issue #1416"并给出链接；
产物一句补上路径、1719 字节和 `node --check` 的报错。

只涉及记录的更正：`TODO.md` 的"手工缩到 25 行"应为 29 行（含空行）；产物字节数随模块名
变化（草稿模块名 1719，`local/cand` 1647，我早先测的 1638 来自另一个模块名）。

## 结论

两轮阻塞项均已修正，修正后的草稿逐字抽出源码重跑，repro 只在 js 的 debug 与 release
ICE，其余 6 个配置输出 `5`，对照 8/8 输出 `5`。

提交前仍未做：`poc/` 目录（nightly 已于 2026-12-28 验证，见文末补充）。

另有一处与本候选无关的记录问题（第二轮复核顺带指出，未修）：
`regressions/semantic_probes/triage/README.md` 仍描述 RC2 时期的状态；
`triage/1416/check.mjs` 的 `KNOWN_DIFFERENCES` 会把旧的错值输出（`false`、`0`）判成
known-difference，因此只看 `ok=true` 不能发现回归。

## 2026-12-28 补充

nightly 已补测（`moonc v1.0.0-rc3+c15c49a0e-nightly`，2026-12-25，moon 0.1.20261224）：
repro 在 js/debug 3/3 ICE，栈顶两帧与 RC3 相同（`Stdlib__In_channel.input_all` 由
`Moonc.Js_printer.with_sloc` 调用）；js/release 同样 ICE（`Stdlib__Sys.getenv_opt`
由 `Moonc.Driver_util.link_core` 调用）；其余 6 个配置输出 `5`；对照 8/8 输出 `5`；
`moon build --target js` 退出码 255。草稿的 Environment 已按此更新，dev 仍未测。

## 提交前精简（2026-12-28）

提交前按维护者要求把草稿的 Notes 精简为两条：与 #1416 的关系（js/release 抛出点相同、
debug 不同）和缩减时验证过的三类变体。6 条"必需元素"清单、Outcomes 段和"不声称根因"
一句从草稿删除，完整记录保留在
[`findings/candidate_js_debug_link_ice.md`](candidate_js_debug_link_ice.md) 的
"必需元素"一节。labels 保持 `bug, ICE, moonc`（上游确有 `moonc` label，`issues/README.md` 要求编译器类
加上；曾一度按模板预填的 labels 去掉，随后改回），把 dev 一项改为
"安装器不提供 dev（HTTP 403），已改测 nightly"，并把
"On these three versions it appears between rc2 and rc3." 改为
"Across these versions the regression appears between rc2 and rc3."。
精简后的文本没有再经过独立复核。
