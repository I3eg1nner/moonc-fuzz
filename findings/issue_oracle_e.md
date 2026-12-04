# issue→oracle E：语料召回 + 被丢弃 issue 回收

Date: 2026-11-22. Pin 未改。A–D 的 26/28 条 curated、五状态与 L1/L2 见
[`issue_oracle_a_b.md`](issue_oracle_a_b.md)、[`issue_oracle_c.md`](issue_oracle_c.md)、
[`issue_oracle_d.md`](issue_oracle_d.md)。

## E1 召回审计（389 条未进 172 的抽样 40 条）

固定随机种子 `20261122`，从 561 条中排除 172 条粗筛后，对 **389 条**抽 40 条。
逐条按 crash/wrong-code/typecheck/formatter/LSP 挂死判断，结论 40 行。

- 真缺陷：**6/40**（15%）：
  - 612 polymorphic recursion 未被报告（类型检查误接受；旧语法）；
  - 1175 `moonc prove` wildcard 生成 broken WhyML（proof）；
  - 1294 `skip_current_package` 漏进 blackbox tests；
  - 945 `moon info` mbti 出现 `fn[]`；
  - 447 `use-js-builtin-string` wasm-gc 编译错误；
  - 551 缺 import list 的 traitalias 未被检查。
- Wilson 95% 区间：**7.1%–29.1%**（点估计 15%）。
- 推算 389 条中漏掉 **27–113 条**缺陷类 issue（点估计 58）。
- 现有 26 条 curated 对“26 + 漏掉”的召回约 **30.8%**（区间 **18.7%–48.6%**）。

按验收要求，样本中 ≥2 条真缺陷，已把 **612**（needs_old_toolchain）和
**1175**（unclear，blocked_by_deps）补进 `oracle_cases/typecheck/` 与
`issues/curated.json`（curated 26→28）。两条都未进入 C 的 L1/L2 分母。

## E2 回收 36 条 crash-drop

从 172 条粗筛的 36 条“crash 形态但无最小/自包含 repro”逐条处理，单条 10 分钟上限：
0 rebuilt、30 blocked_by_deps、6 unclear。逐条表如下。

### E1 40 rows

| # | state | verdict | link | reason |
| ---: | --- | --- | --- | --- |
| 324 | closed | **not_defect** | [#324](https://github.com/moonbitlang/moonbit-docs/issues/324) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 406 | closed | **not_defect** | [#406](https://github.com/moonbitlang/moonbit-docs/issues/406) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 778 | closed | **not_defect** | [#778](https://github.com/moonbitlang/moonbit-docs/issues/778) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 218 | closed | **not_defect** | [#218](https://github.com/moonbitlang/moonbit-docs/issues/218) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 612 | closed | **defect** | [#612](https://github.com/moonbitlang/moonbit-docs/issues/612) | typecheck: polymorphic recursion accepted (old syntax) |
| 148 | closed | **not_defect** | [#148](https://github.com/moonbitlang/moonbit-docs/issues/148) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 227 | closed | **not_defect** | [#227](https://github.com/moonbitlang/moonbit-docs/issues/227) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 1175 | open | **defect** | [#1175](https://github.com/moonbitlang/moonbit-docs/issues/1175) | typecheck/prove: wildcard WhyML arity |
| 1132 | closed | **not_defect** | [#1132](https://github.com/moonbitlang/moonbit-docs/issues/1132) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 217 | closed | **not_defect** | [#217](https://github.com/moonbitlang/moonbit-docs/issues/217) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 607 | closed | **not_defect** | [#607](https://github.com/moonbitlang/moonbit-docs/issues/607) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 1294 | closed | **defect** | [#1294](https://github.com/moonbitlang/moonbit-docs/issues/1294) | typecheck/diagnostic: skip_current_package leaks into blackbox tests |
| 945 | closed | **defect** | [#945](https://github.com/moonbitlang/moonbit-docs/issues/945) | tooling: mbti emits fn[] |
| 551 | closed | **defect** | [#551](https://github.com/moonbitlang/moonbit-docs/issues/551) | typecheck: missing import list not reported |
| 425 | closed | **not_defect** | [#425](https://github.com/moonbitlang/moonbit-docs/issues/425) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 77 | closed | **not_defect** | [#77](https://github.com/moonbitlang/moonbit-docs/issues/77) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 428 | closed | **not_defect** | [#428](https://github.com/moonbitlang/moonbit-docs/issues/428) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 794 | closed | **not_defect** | [#794](https://github.com/moonbitlang/moonbit-docs/issues/794) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 213 | closed | **not_defect** | [#213](https://github.com/moonbitlang/moonbit-docs/issues/213) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 643 | closed | **not_defect** | [#643](https://github.com/moonbitlang/moonbit-docs/issues/643) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 706 | closed | **not_defect** | [#706](https://github.com/moonbitlang/moonbit-docs/issues/706) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 591 | closed | **not_defect** | [#591](https://github.com/moonbitlang/moonbit-docs/issues/591) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 379 | closed | **not_defect** | [#379](https://github.com/moonbitlang/moonbit-docs/issues/379) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 750 | closed | **not_defect** | [#750](https://github.com/moonbitlang/moonbit-docs/issues/750) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 116 | closed | **not_defect** | [#116](https://github.com/moonbitlang/moonbit-docs/issues/116) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 88 | closed | **not_defect** | [#88](https://github.com/moonbitlang/moonbit-docs/issues/88) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 391 | closed | **not_defect** | [#391](https://github.com/moonbitlang/moonbit-docs/issues/391) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 447 | closed | **defect** | [#447](https://github.com/moonbitlang/moonbit-docs/issues/447) | wasm codegen: use-js-builtin-string compile error |
| 727 | closed | **not_defect** | [#727](https://github.com/moonbitlang/moonbit-docs/issues/727) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 679 | closed | **not_defect** | [#679](https://github.com/moonbitlang/moonbit-docs/issues/679) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 1008 | closed | **not_defect** | [#1008](https://github.com/moonbitlang/moonbit-docs/issues/1008) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 1052 | closed | **not_defect** | [#1052](https://github.com/moonbitlang/moonbit-docs/issues/1052) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 3 | closed | **not_defect** | [#3](https://github.com/moonbitlang/moonbit-docs/issues/3) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 390 | closed | **not_defect** | [#390](https://github.com/moonbitlang/moonbit-docs/issues/390) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 630 | closed | **not_defect** | [#630](https://github.com/moonbitlang/moonbit-docs/issues/630) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 249 | closed | **not_defect** | [#249](https://github.com/moonbitlang/moonbit-docs/issues/249) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 264 | closed | **not_defect** | [#264](https://github.com/moonbitlang/moonbit-docs/issues/264) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 805 | closed | **not_defect** | [#805](https://github.com/moonbitlang/moonbit-docs/issues/805) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 212 | closed | **not_defect** | [#212](https://github.com/moonbitlang/moonbit-docs/issues/212) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |
| 353 | closed | **not_defect** | [#353](https://github.com/moonbitlang/moonbit-docs/issues/353) | docs/feature/question/environment; not crash/wrong-code/typecheck/formatter/LSP-hang |

### E2 36 rows

| # | state | decision | link | reason |
| ---: | --- | --- | --- | --- |
| 1343 | open | **blocked_by_deps** | [#1343](https://github.com/moonbitlang/moonbit-docs/issues/1343) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1327 | closed | **blocked_by_deps** | [#1327](https://github.com/moonbitlang/moonbit-docs/issues/1327) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1308 | closed | **blocked_by_deps** | [#1308](https://github.com/moonbitlang/moonbit-docs/issues/1308) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1304 | closed | **blocked_by_deps** | [#1304](https://github.com/moonbitlang/moonbit-docs/issues/1304) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1291 | closed | **blocked_by_deps** | [#1291](https://github.com/moonbitlang/moonbit-docs/issues/1291) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1289 | open | **blocked_by_deps** | [#1289](https://github.com/moonbitlang/moonbit-docs/issues/1289) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1286 | closed | **blocked_by_deps** | [#1286](https://github.com/moonbitlang/moonbit-docs/issues/1286) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1272 | open | **blocked_by_deps** | [#1272](https://github.com/moonbitlang/moonbit-docs/issues/1272) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1266 | closed | **blocked_by_deps** | [#1266](https://github.com/moonbitlang/moonbit-docs/issues/1266) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1137 | closed | **unclear** | [#1137](https://github.com/moonbitlang/moonbit-docs/issues/1137) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1134 | closed | **unclear** | [#1134](https://github.com/moonbitlang/moonbit-docs/issues/1134) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1133 | closed | **blocked_by_deps** | [#1133](https://github.com/moonbitlang/moonbit-docs/issues/1133) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1121 | closed | **blocked_by_deps** | [#1121](https://github.com/moonbitlang/moonbit-docs/issues/1121) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1081 | closed | **blocked_by_deps** | [#1081](https://github.com/moonbitlang/moonbit-docs/issues/1081) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1072 | closed | **blocked_by_deps** | [#1072](https://github.com/moonbitlang/moonbit-docs/issues/1072) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1071 | closed | **blocked_by_deps** | [#1071](https://github.com/moonbitlang/moonbit-docs/issues/1071) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1041 | closed | **unclear** | [#1041](https://github.com/moonbitlang/moonbit-docs/issues/1041) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1035 | closed | **blocked_by_deps** | [#1035](https://github.com/moonbitlang/moonbit-docs/issues/1035) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1001 | closed | **blocked_by_deps** | [#1001](https://github.com/moonbitlang/moonbit-docs/issues/1001) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 996 | closed | **blocked_by_deps** | [#996](https://github.com/moonbitlang/moonbit-docs/issues/996) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 973 | closed | **blocked_by_deps** | [#973](https://github.com/moonbitlang/moonbit-docs/issues/973) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 972 | closed | **blocked_by_deps** | [#972](https://github.com/moonbitlang/moonbit-docs/issues/972) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 970 | closed | **blocked_by_deps** | [#970](https://github.com/moonbitlang/moonbit-docs/issues/970) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 949 | closed | **blocked_by_deps** | [#949](https://github.com/moonbitlang/moonbit-docs/issues/949) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 925 | closed | **blocked_by_deps** | [#925](https://github.com/moonbitlang/moonbit-docs/issues/925) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 899 | closed | **unclear** | [#899](https://github.com/moonbitlang/moonbit-docs/issues/899) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 887 | closed | **blocked_by_deps** | [#887](https://github.com/moonbitlang/moonbit-docs/issues/887) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 821 | closed | **blocked_by_deps** | [#821](https://github.com/moonbitlang/moonbit-docs/issues/821) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 804 | closed | **blocked_by_deps** | [#804](https://github.com/moonbitlang/moonbit-docs/issues/804) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 800 | closed | **blocked_by_deps** | [#800](https://github.com/moonbitlang/moonbit-docs/issues/800) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 796 | closed | **blocked_by_deps** | [#796](https://github.com/moonbitlang/moonbit-docs/issues/796) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 784 | closed | **blocked_by_deps** | [#784](https://github.com/moonbitlang/moonbit-docs/issues/784) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 780 | closed | **unclear** | [#780](https://github.com/moonbitlang/moonbit-docs/issues/780) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 779 | closed | **blocked_by_deps** | [#779](https://github.com/moonbitlang/moonbit-docs/issues/779) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 181 | closed | **blocked_by_deps** | [#181](https://github.com/moonbitlang/moonbit-docs/issues/181) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 101 | closed | **unclear** | [#101](https://github.com/moonbitlang/moonbit-docs/issues/101) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |

### E2 out-of-scope 20 rows

| # | state | decision | link | reason |
| ---: | --- | --- | --- | --- |
| 594 | closed | **unclear** | [#594](https://github.com/moonbitlang/moonbit-docs/issues/594) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 681 | closed | **blocked_by_deps** | [#681](https://github.com/moonbitlang/moonbit-docs/issues/681) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1031 | open | **blocked_by_deps** | [#1031](https://github.com/moonbitlang/moonbit-docs/issues/1031) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 540 | closed | **blocked_by_deps** | [#540](https://github.com/moonbitlang/moonbit-docs/issues/540) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 862 | closed | **unclear** | [#862](https://github.com/moonbitlang/moonbit-docs/issues/862) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 437 | closed | **unclear** | [#437](https://github.com/moonbitlang/moonbit-docs/issues/437) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 550 | closed | **unclear** | [#550](https://github.com/moonbitlang/moonbit-docs/issues/550) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1338 | closed | **unclear** | [#1338](https://github.com/moonbitlang/moonbit-docs/issues/1338) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1337 | open | **unclear** | [#1337](https://github.com/moonbitlang/moonbit-docs/issues/1337) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 60 | closed | **blocked_by_deps** | [#60](https://github.com/moonbitlang/moonbit-docs/issues/60) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 128 | closed | **unclear** | [#128](https://github.com/moonbitlang/moonbit-docs/issues/128) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1345 | open | **blocked_by_deps** | [#1345](https://github.com/moonbitlang/moonbit-docs/issues/1345) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 1130 | closed | **unclear** | [#1130](https://github.com/moonbitlang/moonbit-docs/issues/1130) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 803 | closed | **unclear** | [#803](https://github.com/moonbitlang/moonbit-docs/issues/803) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 687 | closed | **blocked_by_deps** | [#687](https://github.com/moonbitlang/moonbit-docs/issues/687) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 421 | closed | **unclear** | [#421](https://github.com/moonbitlang/moonbit-docs/issues/421) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 1064 | closed | **unclear** | [#1064](https://github.com/moonbitlang/moonbit-docs/issues/1064) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 340 | closed | **unclear** | [#340](https://github.com/moonbitlang/moonbit-docs/issues/340) | bounded read: no self-contained module/command; 10-min reconstruction did not reach pin repro |
| 878 | closed | **blocked_by_deps** | [#878](https://github.com/moonbitlang/moonbit-docs/issues/878) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |
| 914 | closed | **blocked_by_deps** | [#914](https://github.com/moonbitlang/moonbit-docs/issues/914) | custom toolchain/OS/external package dependency; not reconstructible in 10 min |

### E2 小结

- **rebuilt=0**：36 条里没有能在 10 分钟内重建出 pin 上可运行最小模块的条目；
  30 条依赖 OS/LLVM/TCC/Why3/第三方包，6 条 body 无代码块或缺少模块/命令。
- 没有把“重建失败”写成“不是 bug”；`blocked_by_deps`/`unclear` 是证据分类。
- 20 条 out-of-scope 抽样同样 0 rebuilt、8 blocked_by_deps、12 unclear。

## E3 新复现缺陷

E1/E2 没有产生新的 pin 上可复现缺陷：

- 612：2025 `typealias`/`fn[T]` 语法在当前 parser 直接 `E3002`，需旧工具链；
- 1175：需要 Why3 + proof-enabled package，当前环境没有该依赖，未运行；
- E2 36 条：rebuilt=0，全部 blocked/unclear，不能进入 L1/L2；
- 与 F1–F13 去重：612 是 typecheck 误接受（旧语法，非新签名），1175 是 proof
  工具链问题；没有与 F1–F13 相同签名的新条目。

因此 E3 没有新 oracle case、没有新 PoC/regression；这一条是**有证据的空结果**，
不是“没发现问题”。

## E4 其他仓库是否是缺陷入口

用已认证 `gh` 拉取 `state=all`，另存日期快照（不覆盖 moonbit-docs）：

| repo | snapshot issues | open | defect-keyword hits |
| --- | ---: | ---: | ---: |
| `moonbitlang/core` | 755 | 149 | 303 |
| `moonbitlang/moon` | 513 | 134 | 157 |
| `moonbitlang/async` | 88 | 25 | 58 |

`moonbitlang/moonbit-compiler` 的 `has_issues=false`，所以 `moonbit-docs` 是
公开 ICE/编译器 bug 的入口。`core`/`moon`/`async` 有 issue，但它们是库、构建
系统、async 运行时仓库，不是闭源 `moonc` 的同一入口；本轮只做快照与关键词
统计，没有并入 561 条召回分母（否则会把库 bug 与编译器 bug 混在一起）。
上游 Issue 正文不再收录；链接索引见 `issues/raw/README.md`。

代表性样本：core #4843 是 `min/-1` 跨后端差异（规范允许，见
`int_min_divergence.md`）；moon #2527 是 JS foreign_library 返回值错误（候选，
需单独 triage）；async #732/#725 是运行时 abort/panic。它们没有被静默忽略，
但也不伪装成 `moonc` 缺陷。

## 风险与结论

- E1 的召回区间很宽（18.7%–48.6%），说明 172 条粗筛不是完整缺陷集；剩余风险
  主要来自**无代码块/无最小模块**的 issue（E2 30 blocked + 6 unclear）。
- 36 条 crash-drop 没有任何 rebuilt，是“重建失败原因”而不是“没有问题”。
- 本轮没有新 pin 缺陷；新增资产只有 612/1175 两条**非当前复现**的召回记录，
  以及其他仓库快照。
- 未发上游 issue/comment，未改 pin。

## 交付

- `issues/e1_audit.json`（40 行；原始样本已删除）
- `issues/e2_36.json`、`issues/e2_out20.json`（36+20 行）
- `issues/curated.json`（28 条；612/1175 为新增）
- `issues/raw/README.md`：docs + core/moon/async 链接索引
- 本报告 `findings/issue_oracle_e.md`
