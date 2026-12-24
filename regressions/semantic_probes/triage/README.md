# 语义探针归类与历史（批 2）

本目录是独立、只读本地文件的归类工具，新增范围仅限
`regressions/semantic_probes/triage/`。它把 `semantic_campaign` 的
`report.json`（按其中 `suites[].roundRuns[].reportFile` 读取对应 round 文件）
或旧版 `cmd/fuzz` 的 `triage.jsonl` 归一化、聚类并持久化到 `--store`。
没有复核证据的候选不会被自动算作新问题；只有已有复核证据明确为
`confirmed/new` 且不命中已知表的问题才进入 `findings` / `findings.json`。

运行时只使用 Node.js 内置模块，不调用编译器子进程、不访问网络、不读取凭据。
`#1416` 的固定样例由只读 `gh api repos/moonbitlang/moonbit-docs/issues/1416`
提取后保存在 `1416/`，测试与检查脚本本身不再访问网络。

## 用法

### CLI

```bash
node regressions/semantic_probes/triage/index.mjs \
  --report out/semantic_campaign/acceptance-continuous/report.json \
  --store /tmp/mbt-triage-store

# 也接收旧版 cmd/fuzz triage JSONL（--report 可重复或使用 --triage 别名）
node regressions/semantic_probes/triage/index.mjs \
  --report out/some-run/triage.jsonl \
  --store /tmp/mbt-triage-store
```

选项：

- `--report <路径>`：`semantic_campaign` 的 `report.json`，或旧版
  `cmd/fuzz` 的 triage JSONL；可重复传入以合并归类。
- `--store <目录>`：持久目录，不存在会创建；已有 `store.json` 会继续合并。
- `-h` / `--help`：显示帮助。
- 参数错误退出 `2`；输入/存储损坏或缺失退出 `1`；成功退出 `0`，结果 JSON
  写到标准输出，进度/错误只写标准错误。

### 模块 API

```js
import { triageReport, KNOWN_TABLE } from './regressions/semantic_probes/triage/index.mjs';

const result = await triageReport({
  reportPath: 'out/semantic_campaign/acceptance-continuous/report.json',
  storeDir: '/tmp/mbt-triage-store',
});
```

`triageReport` 导出为 `async`，支持 `reportPath` 为单个路径或路径数组；
`KNOWN_TABLE` 为可序列化已知表。CLI 入口 `main(argv)` 也导出便于测试。

## 输入与读取规则

- **semantic_campaign `report.json`**：优先读取每个
  `suites[].roundRuns[].reportFile` 指向的 round 文件中的 `failures`，路径按
  `report.runDir` 或 `report.json` 所在目录解析；不会重复使用顶层汇总
  `failures` 造成重复计数。引用的 round 文件缺失、JSON 损坏或缺少
  `reportFile` 会明确失败，不静默漏证据。没有 `suites`/roundRuns 的旧聚合
  报告才回退到顶层 `failures`。
- **旧版 `cmd/fuzz` triage JSONL**：按行解析 JSON 对象，典型字段为
  `{"dir":"...","status":"known|confirmed|flaky|inconclusive|timeout-only|...","known":"F2|null"}`。
  可从 `dir`（`findings/<stage>/<kind>/<signature>`）或同目录 `meta.json`
  补充阶段、类别、签名；找不到元数据时以目录身份保守归簇，不猜测缺陷。

## 归一化、已知表与保守归类

归一化规则：

- **阶段**：`t1`/`syncheck` → `check`，`t2`/`t3`/`build`/`compile`/`link`
  → `build`，`test` → `test`，`runtime`/`execution`/`value_mismatch` 等工作负载
  失败 → `run`；其余保留小写或 `unknown`。签名使用归一阶段，但原始阶段保留在
  聚类的 `rawStage`、`rawStages` 与 `stageMetadata.rawStages`（旧版缺 stage
  推断 `build`，新版 `stage=link` 也保留 `link`，两版仍归同一签名簇）。
- **目标与模式**：来自 `config.target/mode`、`configLabel` 或顶层字段，目标
  统一为 `wasm|wasm-gc|js|native` 等小写值，缺失标 `unknown`。
- **诊断**：去 ANSI、路径替换为 `<path>`、临时目录/十六进制地址/长哈希/
  行号归一化、压缩空白并截断；只有 `link-core` + `Not_found` 与编译器 ICE
  横幅（`Oops, the compiler has encountered an unexpected situation` /
  `This is a bug in the compiler`）同时出现才归一为 `link-core:Not_found`，
  其他 ICE 横幅归为 `toolchain_ice`。单独出现 `Not_found` 不会被认作 `#1416`。
- **签名**：`v1|<stage>|<target>|<mode>|<category>|<code>`，按该签名聚类。
- **上游编号**：已知表命中、旧 triage 的 `known` 编号及输入中的
  `upstreamIssueId`/`issue` 等字段都会合并到 `upstreamIssueIds`，并保留
  `knownId`（如 `#1416`、`F2`）。

内置已知表 `KNOWN_TABLE`：

- `#1416`：`stage=build`、`target=js`、`mode=release`、
  `category=toolchain_ice`、`code=link-core:Not_found`，并且必须存在编译器
  ICE 横幅，保留上游编号 `1416`；无关的 `Not_found` 或仅含 `link-core`
  文本的用例保守保持未知/未复核；
- 与 `cmd/triage` 对齐的旧类别：`F2`（`Char.chr`）、`F3`（`out of memory`）、
  `F4`（`Basic_utf8_decode`）、`F7`（`lower_array_make`）、`F8`
  （`Assertion failed`）、`F9`（`finish_stub_wrapper_shell`）、`F10`
  （`Request not supported yet`）、`F11`（`-32602`/`-32601`）、`415`
  （`INVALID_WASM`）。

归类优先级与口径：

| 归类 | 条件 | 是否进入 `findings` |
|---|---|---|
| `known` | 命中已知表，或已有复核证据明确 `known` 并带编号 | 否，只计数 |
| `new` | 已有复核证据明确 `confirmed`/`new`，且不命中已知表 | **是** |
| `flaky` | 已有复核证据明确 `flaky` | 否 |
| `inconclusive` | 明确 `inconclusive`/`timeout-only`/`pin_*`/`schema_invalid`，或**没有任何复核证据（`reason=unreviewed`）** | 否 |

旧版 JSONL 中若同时出现 `status=confirmed` 与 `known` 编号，保守按 `known`
处理。`semantic_campaign` 的失败本身（如 `classification=toolchain_ice`、
`historical=true`）只是诊断证据，不等于人工/复核晋级；未命中已知表且没有
显式复核字段时保持 `inconclusive/reason=unreviewed`，绝不自动进入
`findings`。显式复核证据可来自旧 triage JSONL 的 `status`/`known`，或失败
对象上的 `review`/`triage`/`reviewStatus`/`triageStatus` 字段。

复验证据会被规范化并保留到聚类的 `verification` / `reproduction` 字段：
`status`、`runs`、`matched`、`stable`、`reproduced`、`label`，来源包括
旧 `cmd/triage` JSONL/对象和 expr 新代码的 `verification`、`reproduction`、
`autoReduction.reproduction`、`minimization.verification`、
`reduced.verification`、`verificationStatus`、`reproduced:"3/3"`，也会从
round 的 `result.minimized[]` 及语料 `case.json` 补全。`autoReduction`
还会提取 `attempted`/`ok`/`fallback`/错误摘录、其中复验摘要和
`crossVerification` 汇总（`ok`、`skipped`、配置数、verified 数）。
`status=stable` 且 `runs=3, matched=3` 只是稳定复现证据：没有明确复核时
仍为 `inconclusive/unreviewed`，不会转新；`flaky` 或 `matched<runs` 归
`flaky`；`environment_failure`/`not_reproduced` 归 `inconclusive`。已有
`confirmed` 复核但复验不满足 3/3 稳定时也保守不晋级。

## 去重、持久化与计数

- **相同输入不重复建档**：输入身份优先取内容哈希类字段
  `corpusEntryId`/`evidence.id`（两者是同一内容哈希，会合并）、
  `inputHash/sourceHash`、目录内源码内容哈希、`caseId+seed+行类型+输入下标`
  等，归为 `inputKey`；同一签名簇内 `inputs` 按 `inputKey` 去重。
- **事件幂等**：每个事件有确定性的 `eventId`（来源文件、round/行号、签名、
  输入身份、复核状态）；同一报告或同一 JSONL 重复运行不会重复累加
  `occurrences`，`input.duplicateEvents` 记录跳过的重复事件数。
- **聚类记录字段**：`signature`、归一化诊断/阶段/目标/模式/类别、
  `rawStage`/`rawStages`/`stageMetadata`、`status`、`reason`、`knownId`、
  `upstreamIssueIds`、`verification`/`reproduction`/`autoReduction`、
  `firstSeen`、`lastSeen`、`occurrences`、`inputs[]`（各自计数与首末时间）、
  `sources[]`。同一输入跨 round 只累加出现次数并更新最近时间；`firstSeen`
  保留最早证据。
- **持久文件**：
  - `<store>/store.json`：全量聚类、已见事件、更新时间；再次运行合并而不是
    覆盖历史结果。
  - `<store>/findings.json`：**仅 `status=new` 的已确认新问题清单**；每次
    从完整聚类重新生成，多报告导入不会累计重复。
- **多 worker 并发**：读改写全程持有 `<store>/.triage.lock` 跨进程排他锁
  （`openSync(..., 'wx')` 原子创建，等待超时/陈旧锁清理），写入使用唯一临时
  文件加 `rename` 原子替换，避免并发导入丢事件或写坏 JSON。
- **输出**：顶层包含 `knownTable`、`counts`、`clusters`（`records` 同义
  别名）、`findings`、`input`、`warnings`。`counts` 同时给出合并计数：
  `events`、`clusters`、`inputs`、`known`、`new`/`unknown`/`confirmedNew`、
  `flaky`、`inconclusive`、`unreviewed`、`findings`。其中 `unknown` 与
  `new` 同义（已确认的新问题），未复核计入 `inconclusive` 且单独有
  `unreviewed` 子计数。

## #1416 固定最小样例与对照

由 `gh api repos/moonbitlang/moonbit-docs/issues/1416` 只读提取：

```text
1416/
  moon.mod, moon.pkg, main.mbt      issue 最小程序（嵌套 if + 短路运算符）
  control/moon.mod, moon.pkg, main.mbt   仅把条件换成 `if b` 的对照
  check.mjs                            独立检查器（四后端 × debug/release）
```

本目录不提交固定 `result.json`；测试会在临时目录动态生成检查结果并清理，
不留下原始环境路径。手动运行：

```bash
TMP_RESULT=$(mktemp)
node regressions/semantic_probes/triage/1416/check.mjs --json "$TMP_RESULT"
rm -f "$TMP_RESULT"
```

检查器在隔离临时目录复制包并调用本地 `moon run`，不修改仓库、不联网。每个
结果显式标为 `fixed`（输出期望值 `2`）、`known-difference`（命中 issue 已记录
差异）或 `unexpected`；对照程序只允许 `pass`（八个配置全部输出 `2`）。分类
使用完整 stderr（不依赖截断摘录中的标记），任何未记录差异都会以非零退出，
不会用忽略失败或修改预期来通过测试。

使用指定 `MOON_HOME` 与 `PATH` 的 nightly 工具链实际验证：

```bash
MOON_HOME=<nightly-root> PATH=<nightly-root>/bin:$PATH \
  node regressions/semantic_probes/triage/1416/check.mjs
# exit=0, ok=true, total=16, pass=15, fixed=7, knownDifference=1, unexpected=0
```

nightly 上 main 的 8 个配置中 7 个已修复并输出 `2`，仅 `js/release` 仍为
`link-core` ICE `Error: Not_found`（`known-difference`）；对照 8 个配置全部
输出 `2`。默认工具链上则 8 个 main 配置均命中 issue 记录的已知差异
（`wasm/wasm-gc/native` 输出 `0`，`js/debug` 输出 `false`，`js/release` ICE）。

## 自测（正例与负例）

```bash
node --test regressions/semantic_probes/triage/triage.test.mjs
```

本机实测 `13` 个测试全部通过，覆盖：

- 正例：从 round 文件读取证据而非顶层汇总；`#1416` 识别为 `known` 且保留
  上游编号 `1416`；实时失败与历史回放同一内容输入去重为 1 个输入、累加
  次数；首次/最近时间保留；旧 JSONL 的 `confirmed` 未知问题进入
  `findings`，`known`/`flaky`/`inconclusive`/`candidate` 分开；已知表
  命中（`F2`、`#1416`）；重复运行幂等及跨轮只累加次数；新版 expr
  `stage=link` + `reproduction` + `autoReduction` 与旧版缺 stage 报告合并为
  单一已知 `#1416` 簇，保留 `rawStages=['build','link']`、`verification`
  与 `autoReduction` 摘要；多报告导入时 findings 不累计重复；6 个独立进程
  并发导入同一 store 不丢更新；旧 `cmd/triage` 与 expr 新代码的
  `verification`（`stable/runs=3/matched=3`、`flaky`、round
  `result.minimized`、`case.json`）被读取且无复核不转新；动态运行
  `1416/check.mjs` 校验 16 项结果；CLI 成功路径。
- 负例：无复核失败不进入 `findings`；旧的 `confirmed`+`known` 编号保守
  归 `known`；`verification=stable` 但无复核/`runs<3`/`matched<runs` 不转新；
  无关 `Not_found`、缺少 ICE 横幅的 `link-core` 错误不命中 `#1416`；新版
  `stage=link` 的普通同名 `Not_found` 即使复验稳定也保持 `inconclusive`；
  缺失参数退出 `2`；缺失报告/损坏 JSONL/无法识别报告/缺失 round 文件/
  损坏 `store.json` 均失败而非静默通过；没有目录元数据的旧 JSONL 不同目录
  不合并；`#1416` 分类器使用完整长 stderr 才识别已知 ICE，对未记录输出判
  `unexpected`、对照错误判失败。

实际验收命令示例：

```bash
node --test regressions/semantic_probes/triage/triage.test.mjs

rm -rf /tmp/mbt-triage-demo
node regressions/semantic_probes/triage/index.mjs \
  --report out/semantic_campaign/acceptance-continuous/report.json \
  --store /tmp/mbt-triage-demo \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log(r.counts, r.clusters.map(c=>({signature:c.signature,knownId:c.knownId,upstreamIssueIds:c.upstreamIssueIds,occurrences:c.occurrences,inputs:c.inputs.length,firstSeen:c.firstSeen,lastSeen:c.lastSeen})), 'findings='+r.findings.length)})"
```

本机对该真实报告得到：`rawEvents=6`、`clusters=1`、`inputs=1`、
`known=1`、`new=0`、`findings=0`，唯一聚类为
`v1|build|js|release|toolchain_ice|link-core:Not_found`，`knownId=#1416`、
`upstreamIssueIds=[1416]`、`occurrences=6`、输入去重为 1。
