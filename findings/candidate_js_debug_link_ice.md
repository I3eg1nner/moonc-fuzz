# Candidate：js/debug 也在 link-core 报 `Not_found` ICE

Date: 2026-12-25. Toolchain: `moon 0.1.20261218 (6ec65ea)`、
`moonc v1.0.0-rc3+59b6157b9`、`moonrun 0.1.20261218`。**未提交上游**；
与 #1416 是否同一根因未定。

## 结论

一个单文件独立包（29 行，含空行）在 **js/debug** 让 `moonc link-core` 报 `Error: Not_found`
（编译器 ICE 横幅），其余 6 个配置正常输出 `5`。js/release 也 ICE，但那是另一个缺陷
（见"回溯"）。js/debug 这一支：

- 与 #1416 的抛出点不同（`Js_printer.with_sloc` 对 `Driver_util.link_core`），是另一个缺陷。
- 在 `moonc v0.10.20+65efd5b93` 与 `v1.0.0-rc2+ca74ebe6d` 上未复现，在
  `v1.0.0-rc3+59b6157b9` 上复现，是 RC2 与 RC3 之间的回归；2026-12-25 的
  nightly（`v1.0.0-rc3+c15c49a0e-nightly`）上仍复现，栈顶两帧相同。
- 签名层面的已知表分不开两者（都是 `link-core:Not_found`）；带 `OCAMLRUNPARAM=b`
  的栈顶两帧可以分开。

签名：`v1|build|js|debug|toolchain_ice|link-core:Not_found`。
已知 #1416：`v1|build|js|release|toolchain_ice|link-core:Not_found`。

## 最小 repro

`main.mbt`（29 行，含空行；`moon.mod` 只有 `name`，`moon.pkg` 只有 `pkgtype(kind: "executable")`）：

```moonbit
fn[T] fold_int_array(a : Array[Int32], init : T, f : (T, Int32) -> T) -> T {
  let mut acc : T = init
  let mut i = 0
  while i < a.length() {
    acc = f(acc, a[i])
    i += 1
  }
  acc
}

fn case_0(p_b : Bool) -> Int32 {
  if (if p_b { true } else { (fn(f : Bool) -> Bool { f })(true) || false }) {
    ({
      let mut acc : Int32 = 5
      let mut i = 0
      let n = fold_int_array([0], ({
        let mut a : Int32 = 0
        while false { a = a }
        a
      }), fn(_x : Int32, _y : Int32) -> Int32 { -1 })
      while i < n { acc = acc; i += 1 }
      acc
    })
  } else { 0 }
}

fn main {
  println(case_0(true))
}
```

## 对照

只把条件里的 `|| false` 换成 `&& false`，其余逐字相同：

```moonbit
  if (if p_b { true } else { (fn(f : Bool) -> Bool { f })(true) && false }) {
```

## 8 配置矩阵

`rm -rf _build && moon run . --target T [--release]`，每个配置全新构建。

| target/mode | repro | 对照 |
|---|---|---|
| wasm/debug | `5` | `5` |
| wasm/release | `5` | `5` |
| wasm-gc/debug | `5` | `5` |
| wasm-gc/release | `5` | `5` |
| js/debug | **ICE** `moonc link-core` `Error: Not_found` | `5` |
| js/release | **ICE** `moonc link-core` `Error: Not_found` | `5` |
| native/debug | `5` | `5` |
| native/release | `5` | `5` |

稳定性：js/debug 3/3、js/release 3/3，每次都是全新 `_build`。

## 必需元素

在最小 repro 上逐项替换，`moon run . --target js`（debug）的结果。"输出 5"是构建成功
并打印 `5`；"构建成功，无输出"是 rc 0 但什么都不打印。

| 改动 | js/debug |
|---|---|
| 原样 | ICE |
| `\|\| false` → `&& false` | 输出 5 |
| `\|\| false` → `\|\| p_b` | 输出 5 |
| `\|\| false` → `\|\| true` | ICE |
| 去掉 `\|\|`，只留闭包调用 | 输出 5 |
| 条件不嵌套 `if p_b { true } else { … }`（只留 else 或只留 `p_b`） | 输出 5 |
| 循环上界换成字面量 `-1` | 输出 5 |
| `fold` 的函数参数换成具名函数 | ICE |
| `fold` 特化成 `Int32`（非泛型） | ICE |
| 内层循环块换成字面量 `-1` | 输出 5 |
| 内层循环块换成普通块 `{ let a = 0; a }` | 输出 5 |
| 内层循环体不赋值（`let a` + `while false { }`） | ICE |
| 内层循环体改成 `a = 1` | ICE |
| 外层循环体改成 `acc = 1` | ICE |
| 外层循环体不赋值（`let acc`） | ICE |
| 去掉外层循环块 | 输出 5 |
| 函数不被 `main` 调用 | 构建成功，无输出 |
| 实参 `true` → `false` | ICE |

更正：本表第一版把"内层循环体去掉 `a = a`"和"外层循环体去掉 `acc = acc`"记成"正常"。
那两行是无效变体：留着 `mut` 时 `unused_mut` 警告按错误处理，程序根本不能编译，而当时的
脚本把编译失败也算成了"没有 ICE"。上表是逐项重跑的结果，编译失败不再计入。第二轮独立复核
指出同一类问题还影响"去掉外层循环"和"去掉内层循环"的最小删法：保留 `mut` 时都不能编译，
把 `mut` 一并去掉后输出 `5`。草稿的 Notes 已按此写明。

必需的元素因此是：条件 else 分支里 `\|\|` 的右操作数是常量；循环上界来自对数组做 `fold`
的调用；`fold` 的初值是含 `while` 循环的块；外层 `while` 循环存在；函数被 `main` 调用。
闭包、泛型、循环体里的自赋值都不是必需的。

## 回溯

`OCAMLRUNPARAM=b moon run . --target js [--release]`，栈顶两帧，各 3/3 稳定；
`moon build --target js` 与把源文件改名为 `case.mbt` 结果相同。

| 配置 | 抛出点 | 上一帧 |
|---|---|---|
| repro js/debug | `Stdlib__In_channel.input_all`（in_channel.ml:151） | `Moonc.Js_printer.with_sloc`（moonc.ml:555204），再上是 `Moonc.Print_js.print_stmt`（最小 repro 的回溯里没有 `print_expr`） |
| repro js/release | `Stdlib__Sys.getenv_opt`（sys.ml.in:58） | `Moonc.Driver_util.link_core`（moonc.ml:549870） |
| #1416 固定样例 js/release | `Stdlib__Sys.getenv_opt`（sys.ml.in:58） | `Moonc.Driver_util.link_core`（moonc.ml:549870） |
| 缩减后的证据程序 js/debug | `Stdlib__In_channel.input_all` | `Moonc.Js_printer.with_sloc` |
| 缩减后的证据程序 js/release | `Stdlib__Sys.getenv_opt` | `Moonc.Driver_util.link_core` |

读法：同一个程序在 release 与 #1416 样例在本工具链上的抛出点相同，在 debug 是 JS 打印器
`with_sloc` 里读文件失败。两者只共用异常名和阶段。本报告只记录观察到的抛出点；是否同一
根因由上游判断。长跑里 5 次 js/release 的抛出点与 #1416 样例一致，1 次 js/debug 是本候选。

产物：js 失败时 `moonc link-core` 会在 `_build/js/<mode>/build/` 留下一个被截断的
`.js`（模块名 `local/js_debug_link_not_found` 时 debug 1719 字节、release 1166 字节，
大小随模块名变化），`node --check` 报 `SyntaxError: Unexpected end of input`；
`moon run` 以非零退出，不会执行它。`moon build --target js` 的退出码是 255。

## 版本

| 工具链 | repro js/debug | repro js/release | repro wasm-gc/debug | repro native/debug | 对照（4 个配置） |
|---|---|---|---|---|---|
| `moonc v0.10.20+65efd5b93`（moon 0.1.20261104） | `5` | `5` | `5` | `5` | `5` |
| `moonc v1.0.0-rc2+ca74ebe6d`（moon 0.1.20261207） | `5` | `5` | `5` | `5` | `5` |
| `moonc v1.0.0-rc3+59b6157b9`（moon 0.1.20261218） | **ICE** | **ICE** | `5` | `5` | `5` |
| `moonc v1.0.0-rc3+c15c49a0e-nightly`（moon 0.1.20261224，2026-12-25） | **ICE** | **ICE** | `5` | `5` | `5` |

2026-12-28 复测：四个版本都跑了全部 8 个 target/mode 配置和对照的 8 个配置，
结论与上表一致——js 的 debug 与 release 在 RC3 与 nightly 上 ICE，其余配置输出
`5`；0.10.20 与 RC2 上 8 个配置全部输出 `5`，`moon build --target js` 退出码 0；
RC3 与 nightly 上 `moon build --target js` 退出码 255；把源文件改名为 `p.mbt`
仍在 RC3 的 js/debug 复现。

## 与 #1416 的关系

`regressions/semantic_probes/triage/1416/check.mjs` 在同一工具链上：
main 8 个配置里 7 个输出 `2`（此前记录的差异当前未复现），js/release 仍是
`link-core: Not_found`；control 8/8 输出 `2`。

- 相同点：都是"嵌套 `if` 条件里带短路运算符，分支里有循环"，都在
  `moonc link-core` 报 `Not_found`。
- 不同点：#1416 的固定样例在 js/debug 已正常；本样例在 js/debug 也 ICE。
  本样例另外需要"对数组做 `fold` 的调用"作为循环上界、含 `while` 的块作为 `fold` 的初值。
- 未定：上游是否把它当作独立缺陷（栈顶两帧与 #1416 样例在 release 的不同）；`with_sloc`
  具体在读什么没有从源码确认。nightly（2026-12-25）上抛出点相同，仍复现。

## 发现与缩减路径

1. `scripts/semantic_campaign.mjs --suite expr --seed 20261226 --count 96 --depth 5
   --duration 1800`（EMI 表达式毒化）：36 轮、288 配置、133,384 项检查，
   6 次 `link-core` `Not_found` ICE。5 次 js/release 归入已知 #1416；
   1 次 js/debug（第 30 轮）是本候选。
2. `node regressions/semantic_probes/expr/reduce_ice.mjs --evidence
   <corpus>/x_605e9467e54cb865732b`：96 个用例缩到 1 个，源码 616,539 → 6,221 字节；
   js/debug 3/3 稳定；跨后端 6 个配置 4 行全部正确，js/release 记为
   `same_failure_as_original`（原程序在该配置同样 ICE）。
3. 手工把 6.2 KB 的单用例缩到上面的 29 行（含空行），逐项替换得到"必需元素"表。

`reduce_ice.mjs` 起初不能重建带 EMI 的程序（`evidence source is not reproducible
from seed/count/depth metadata`），已改为按证据里的毒化模式重建，并在跨后端核对中
区分"原程序在该配置同样失败"与"缩减引入的新失败"。

## 复现命令

```bash
mkdir -p /tmp/cand && cd /tmp/cand
printf 'name = "local/cand"\n' > moon.mod
printf 'pkgtype(kind: "executable")\n' > moon.pkg
# 写入上面的 main.mbt
for m in "" "--release"; do rm -rf _build; moon run . --target js $m; done
```

## 独立复核

草稿 `issues/11-js-debug-link-not-found.md` 提交前做了两轮独立复核（全新上下文的子代理，
逐条重跑）。第一轮判 No-Go，4 个阻塞项：产物描述、"#1416 报告的抛出点"这一归因、
两条必需元素过度限定、"去掉任一项都会输出 5"的说法。第二轮判 No-Go，1 个阻塞项：
"前四项去掉后输出 5"对"外层循环"不成立（保留 `mut` 时不能编译）。两轮均已修正，记录见
[`findings/issue_draft_review_js_debug.md`](issue_draft_review_js_debug.md)。

## 待定

- dev 构建上的表现：安装器的 `dev` 版本当前不提供（HTTP 403），已改测 nightly
  （2026-12-25），仍复现。
- 上报方式：新 issue（栈顶两帧与 #1416 不同），还是先请上游判断。
- 后续：ICE 的 triage 签名可以带上栈顶帧，否则 `link-core:Not_found` 会把不同缺陷并在一起。
