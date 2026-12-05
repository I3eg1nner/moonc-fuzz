# 向成熟编译器 fuzzer 演进的 TODO

状态：2026-12-05。目标不是“再跑久一点”，而是把 `cmd/fuzz` 从
“带覆盖反馈的多阶段 smoke fuzzer”推进到“能稳定筛出新根因、低假阳性、
可自动分诊”的 compiler fuzzer。

优先级按“先保证 oracle 正确，再提高产出”排序。每项都写验收标准，避免
只增加代码不增加可信度。

## P0：先让 oracle 和去重可信

### P0.1 Target-aware differential oracle（已完成）

- [x] `DiffClass` 增加 `TargetMismatch`，不再把 target-specific 输入当成
      `ACCEPT_DIFF`。
- [x] `diff_native` 在 native 侧遇到
      `[4156] import is unsupported in native backend` 时判为 target mismatch。
- [x] `cmd/fuzz` 增加 `t3_target_mismatch` 计数，不写入 findings。
- [x] 单测覆盖 `is_native_target_mismatch` 和 `diff_class_name`。
- 代码：`moonbit/oracle/oracle.mbt`、`moonbit/cmd/fuzz/main.mbt`、
  `moonbit/oracle/oracle_test.mbt`。
- 验收：用 JS-only `"Math" "exp"` seed 跑 `--native-diff`，`finding_candidates=0`，
  `t3_target_mismatch>0`。已用 45 秒 smoke 验证（60 次 skip，0 findings）。

### P0.2 SIG crash 去重：faulting-frame hash（第一版已完成）

- [x] `crash_signature_with_stack`：SIG 且无文本时追加 `|stack=<hash>`。
- [x] `cmd/fuzz` 对 T1/T2 的 SIG 崩溃用 gdb 重放，取 top 8 帧，路径/数字
      归一化后哈希。
- [x] 单测覆盖“同 signal、不同 stack 不合并”。
- 代码：`moonbit/cluster/cluster.mbt`、`moonbit/cmd/fuzz/main.mbt`、
      `moonbit/cmd/fuzz/fuzz_wbtest.mbt`。
- 验收：F1 seed 的 20 秒 pkg smoke 从 1 个 bucket 变成 3 个，并隔离出
      `parse_argument` crash site（F1c）。
- 已知边界：gdb 只在 SIG 上运行；没有 gdb 时退回旧签名；栈 hash 区分
      “调用路径”，不等于严格根因聚类。

### P0.3 Crash 去重 v2：从“栈不同”到“根因不同”

- [ ] 用 faulting PC + top frame + `Machine_error(who=...)`/异常构造器做
      分层签名；同 top frame 不同 caller 不应自动算新根因。
- [ ] 对 ICE 也支持可选的 backtrace hash（当前只对 SIG）。
- [ ] 为每个 crash 保存 `stack.txt` 和归一化栈，不只保存签名目录名。
- 验收：F1/F1b/F1c 的分组结果可解释；构造两个同栈不同输入时仍合并；
      构造两个不同栈时分开。

### P0.4 自动 verify → minimize → 归类

- [ ] fuzz 命中后自动跑 `cmd/verify`（3/3 fresh replay）。
- [ ] 自动调用 `cmd/minimize`，最小化失败则保留原输入。
- [ ] 用 `oracle_cases/` 的 known 表归类：`known` / `new` / `flaky` /
      `inconclusive`。
- [ ] 只把 `new` 写进 `findings/`，`known` 只计数。
- 验收：一次 campaign 结束生成 `triage.json`，不需要人工逐条运行命令。

### P0.5 Oracle 假阳性/假阴性度量

- [ ] 每个 campaign 输出 `oracle_fp` / `oracle_fn` 的可复核样本。
- [ ] `target_mismatch`、`INFRA`、`trace_log_capped` 不计入缺陷分母。
- [ ] 增加一个“注入式”负控：已知正常程序必须判 `SAME`。
- 验收：summary 能直接回答“这轮有多少 candidate 是 oracle 自己造成的”。

## P1：提高真正进入 typer/codegen 的比例

### P1.1 结构感知变异

- [ ] AST/grammar 级变异，至少覆盖：类型声明、trait、泛型、attribute、
      `moon.pkg`、`moon.mod`。
- [ ] `--body-only` 之外增加 `--structural`，并记录两种模式的 T2 成功率。
- 验收：同样 2 小时，T2 尝试数比当前 `--body-only` 提高一个数量级。

### P1.2 T2/T3 吞吐

- [ ] 默认 campaign 提高 `--p-deep`/`--p-run`，把 T1/T2/T3 比例作为一等工作。
- [ ] 为 T2/T3 单独统计“每 CPU-hour 的有效执行数”。
- [ ] 解决 `trace_log_capped`：按 stage 设 trace 预算，或对 T2 关闭不必要
      的 QEMU 全量 trace。
- 验收：2 小时 campaign 的 T2 尝试从 438 提升到数千级，且无内存爆点。

### P1.3 语料工程

- [ ] 把 `seeds_real` / `seeds_real2` / 真实包 corpus 纳入默认 seed。
- [ ] corpus minimization：保留覆盖贡献最大的输入，定期裁剪。
- [ ] seed scheduling：按 coverage/energy 分层，不是均匀随机。
- 验收：相同时间内 `edge_new_t1`/`observed_funcs` 持续增长而不是早饱和。

### P1.4 目标/特性模型

- [ ] 给输入标注 `target`（js/native/wasm-gc）和 feature（`#cfg`、
      foreign import、async、`extern "C"`）。
- [ ] 跨后端比较只在共同支持的 target 上执行。
- [ ] 为 `[4156]` 之外的目标错误建立 skip 规则。
- 验收：`target_mismatch` 有明确原因分布，而不是一个兜底计数。

### P1.5 回归 corpus

- [ ] 把 F1c 加入 `poc/README.md`（已完成）并评估加入 `cmd/regress`。
- [ ] 为 stable/nightly 增加“已知已修/未修”矩阵，避免回归门在 nightly 上误报。
- 验收：每个新 crash site 都有一个可重放的 PoC 或明确标注“不单列”。

## P2：持续运行与产品化

### P2.1 latest/nightly 持续 fuzz

- [ ] 新增 `latest-fuzz` 定时 workflow：安装 latest，短 campaign，上传 summary。
- [ ] 新增 `nightly-fuzz`（可选），用于提前发现 stable 尚未发布的修复/回归。
- [ ] 复用 `scheduled.yml` 的 seed 校验、summary 断言和 artifact 上传。
- 验收：连续 7 天有结果；latest 失败不会阻塞 pinned evidence。

### P2.2 度量与面板

- [ ] bug yield per CPU-hour、oracle FP rate、T2/T3 比例、coverage 饱和曲线。
- [ ] 每次 campaign 输出机器可读的 `metrics.json`。
- 验收：能比较两次 campaign 的“发现效率”，而不是只看 `it`。

### P2.3 专用靶子

- [ ] LSP：`cmd/lspfuzz` 纳入定时任务。
- [ ] async：`cmd/asyncfuzz` 纳入定时任务。
- [ ] formatter：`cmd/scriptfuzz` / `--fmt-check` 独立 campaign。
- 验收：各靶子有自己的 oracle 和已知缺陷表，不混进 compiler T1/T2 分母。

## 最近三轮的具体安排

1. **第一轮（已完成）**：P0.1 + P0.2，单测 389 通过；F1c 已隔离并写成 PoC。
2. **第二轮**：P0.3 + P0.4，把“栈 hash”升级为“根因分层 + 自动 verify/minimize”。
3. **第三轮**：P1.1 + P1.2，先做结构变异和 T2 吞吐，再跑 2 小时 campaign。

## 相关记录

- `findings/latest_fuzz_1_0.md`：短程 + 2 小时长跑 + F1c 发现。
- `findings/p1_retest_1_0.md`：P1 在 stable/nightly 的边界。
- `poc/f1c_pkg_parse_argument_segv/`：F1c 的 100 B 复现和 gdb 栈。
