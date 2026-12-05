# `latest`（1.0 RC1）fuzz 记录（2026-12-04）

目标：在官方 `latest` 工具链上跑短程 campaign 和一轮 2 小时长跑，看 1.0 RC1
是否出现新的崩溃/ICE/差分签名。

工具链：

```
moon 0.1.20261126 (ccd306a 2026-11-26)
moonc v1.0.0-rc1+3c0520448 (2026-11-26)
moonrun 0.1.20261126 (ccd306a 2026-11-26)
```

`moonc` sha256 `7906a2bde979fad1ff9894f350ffb1be81466318d2e4304a2ed5e59402e34126`，
`moonfmt` sha256 `30acc9333d028dd1cac32dfa8836e146d77733bbf12c0eb7b7b709ceea96d9de`。
T2 使用带 prebuilt core bundle 的本地 1.0 RC1 树（`MOON_HOME=/tmp/moon10`）；
它与 `binaries/latest` 里的 `moonc`/`moonfmt` 逐字节一致，但 raw tarball 不带
`lib/core/_build`，直接用它跑 T2 会得到假的 `Sys_error(builtin.mi)`。

## 轮次

| 模式 / 开关 | 时长 | workers | it | t1 | t2 | t2_ok | 结果 |
|---|---:|---:|---:|---:|---:|---:|---|
| `mbt --body-only` | 900 s | 4 | 17,438 | 17,438 | 31 | 6 | 0 findings |
| `pkg` | 600 s | 2 | 27,576 | 27,576 | 0 | 0 | 1 个 unique（F1 变体） |
| `mbtmd` | 600 s | 2 | 16,923 | 16,923 | 0 | 0 | 0 findings |
| `mbt --native-diff --p-run 30` | 600 s | 2 | 8,481 | 8,481 | 13 | 5 | 1 次 diff，0 findings |
| `mbt --fmt-check` | 600 s | 2 | 8,889 | 8,889 | 17 | 2 | 0 findings |

有效轮次合计约 **79,307** 次 T1 变异、61 次 T2、13 次 T2 成功、1 次
native-diff；没有发现新的根因类缺陷。

第一轮 `mbt` 还跑过一次 900 s / 13,987 T1；它用 raw `binaries/latest` 解压
树，缺少 core bundle，唯一 finding 是：

```
Sys_error(".../lib/core/_build/wasm/release/bundle/builtin/builtin.mi: No such file or directory")
```

这是安装不完整导致的假阳性，不计入编译器缺陷。以后做 `latest-fuzz` 应使用
官方安装器（会下载 `cores/core-latest.tar.gz` 并执行 `moon bundle`），或显式
带上 `lib/core/_build`。

## 唯一的 unique：F1 的新 witness

`pkg` 模式命中 57 次 SIGSEGV，56 次按签名去重，留下 1 个输入：

```text
s(1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1(1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1<<=1,1
```

- 大小 103 B，sha1 `aa5e36bc84f112fe0c1a8314322bba50092dfb34`
- `moonc syncheck moon.pkg` 3/3 `rc=139`（SIGSEGV）
- gdb 栈与既有 F1 PoC 完全一致：

```text
#0  camlMoonc__next_segment_head_65113
#1  camlMoonc__report_failed_to_parse_65301
#2  camlMoonc__loop_65528
...
#11 camlMoonc__moon_pkg_of_tokens_66796
```

所以它是 **F1 的新输入/witness**，不是新的根因。`cmd/triage` 对这个 fuzz
findings 目录报 `schema_invalid`（它不是 `cmd/verify` 的 case 布局），分类依据
是直接重放 + gdb 栈，不是 triage 的 `known` 表。

## 边界

- 这是短程 campaign（每轮 10–15 分钟），不能证明“没有缺陷”。
- `mbt` 轮的 edge cap 在 50k/100k 处饱和（`edge_status=degraded_cap`），覆盖
  反馈被削弱；另有一些 T2 trace 因 64 MB `trace_log_capped` 失败，不是编译器
  缺陷。
- 短程轮次没有跑 T3/deep、LSP、async、seeds/ 全量；2 小时长跑补了
  native-diff/T3，但仍未覆盖 LSP/async，也没有在 nightly 上跑。
- 1.0 RC1 仍复现已知的 F1（`moon.pkg` 解析 SIGSEGV）和 P1（formatter 插值
  15.3 s，见 `p1_retest_1_0.md`）。

## 产物

- `out/latest-fuzz-bundle/1796371533885/summary.json`（mbt）
- `out/latest-fuzz-pkg/1796372456972/findings/t1/SIG/crash_SIG_rc_-11-6be578c1c0471189/`
- `out/latest-fuzz-mbtmd/1796373079126/summary.json`
- `out/latest-fuzz-diff/1796373707428/summary.json`
- `out/latest-fuzz-fmt/1796374315323/summary.json`
- 假阳性首轮：`out/latest-fuzz/1796370605152/`

## 2 小时长跑（2026-12-04 09:23–11:23 UTC）

配置：`--workers 1 --trace-workers 1 --duration 7200 --mode mbt --body-only
--p-deep 70 --p-run 50 --native-diff --edge-cap 200000 --rss-limit-mb 12288`，
1,047 个 seed，`nice -n 10`，`ulimit -c 0`。

| 指标 | 值 |
|---|---:|
| T1 | 47,966 |
| T2 尝试 / 成功 | 438 / 179 |
| T3 成功 | 87 |
| native-diff 尝试 / 完成 | 89 / 89 |
| finding candidates / duplicates | 2 / 1 |
| unique witness | 1 |
| edge keys | 106,351（未饱和） |
| trace completed / failed | 540 / 170（全部 `trace_log_capped`，128 MB） |
| fuzzer RSS | 492 MB |

唯一的 unique 是
`out/latest-long/1796376192829/findings/diff/DIFF/680634c833a716ab-0639de1c5908a381/`
的 `ACCEPT_DIFF`。输入来自 `moonbitlang/core` 的 `math/exp_double_js.mbt`
（Apache-2.0），含：

```moonbit
pub fn exp(x : Double) -> Double = "Math" "exp"
pub fn expm1(x : Double) -> Double = "Math" "expm1"
```

手动复现：

- `moon build --target native` → rc 255，`[4156] import is unsupported in
  native backend, use extern "C" instead.`
- `moon build --target wasm-gc` → rc 0
- `moon build --target js` → rc 0

因此这不是编译器语义差异，而是 **`--native-diff` 的 false positive**：该输入是
JS-only 的 foreign import，native 本来就不支持；`diff_native` 拿 wasm 和 native
对比，并把 native 侧命名为 `js_*`。正确做法是 wasm-gc vs js，或在 native 构建
遇到 `[4156] import is unsupported in native backend` 时跳过/标为 target
mismatch，而不是 `ACCEPT_DIFF`。

结论：2 小时长跑没有发现新的编译器根因；唯一的新 witness 是 fuzzer oracle 的
target-mismatch 假阳性。长跑的资源控制正常：单 worker、fuzzer RSS 492 MB，
未触发 12 GB cap，也未占满 CPU。

产物：`out/latest-long/1796376192829/`。

## crash-stack dedup 的首个结果：F1c

把 SIG 崩溃的 signature 从 `crash|SIG|rc=-11` 改成带 gdb faulting-frame
hash 后，用 F1 的 seed 做了一个 20 秒 `pkg` smoke（1,378 T1，10 次 crash，
7 次 duplicate）。同一个 seed 不再只留 1 个 bucket，而是分成 3 个：

| stack hash | top frame | 判断 |
|---|---|---|
| `3a64e013c9537961` | `next_segment_head_65113` | 已知 F1 |
| `84c398ef4ab3a33d` | `next_segment_head_65113`（调用链不同） | F1 的另一条路径 |
| `e36e44c364a22f7b` | **`parse_argument_66709`** | **新的 crash site，记为 F1c** |

F1c 的最小输入 100 B（sha1 `8ae80d52...`），`moonc syncheck moon.pkg`
3/3 SIGSEGV：

- latest 1.0 RC1：3/3 rc 139，`parse_argument_66709`
- old pin 0.10.20：3/3 rc 139，`parse_argument_72906`
- nightly 2026-12-04：3/3 rc 2（正常 parse error，已修）

它和 F1 是同一个 `moon.pkg` syncheck 面、但 top frame 不同；nightly 把
F1/F1b/F1c 一起修了，stable 还没有。PoC：
`poc/f1c_pkg_parse_argument_segv/`。

这说明原来的 `crash|SIG|rc=-11` 去重确实会吞掉不同 crash site；带栈哈希后，
第一次 20 秒 smoke 就发现了一个之前会被合并进 F1 的不同 crash site。

