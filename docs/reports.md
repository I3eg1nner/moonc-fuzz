# 报告索引

[返回首页](../README.md) · [历史技术手册](reference.md) · [语义回归](semantic-checks.md)

各报告中的数字、版本和结论以记录日期为准。查看新旧工具链的差异可从 [1.0 复测](../findings/rebaseline_1_0.md) 和 [Float 舍入记录](../findings/float_literal_20261215.md) 开始。

## 缺陷与复核

| 文件 | 内容 |
|---|---|
| [defect_inventory.md](../findings/defect_inventory.md) | 全部缺陷的根因归类、2026-11-22 逐项复核与记录修正 |
| [fmt_nested_minus.md](../findings/fmt_nested_minus.md)（历史） / [candidate_f13.md](../findings/candidate_f13.md) | F13 已确认：十进制 INT_MIN 嵌套一元负号→`--`，fmt 后 E4095 |
| [f8f9_trigger_surface.md](../findings/f8f9_trigger_surface.md) | F8/F9 的触发条件表（23 个用例）：哪些因素是必要的 |
| [poc/README.md](../poc/README.md) | 缺陷 PoC 索引、命令、预期结果 |
| [issues/README.md](../issues/README.md) | 上游 issue 草稿、已提交链接（#1364–#1370）、去重和顺序 |
| [validation.md](../findings/validation.md) | F1–F6/P1 多次复现表 |
| [codex_defect_review.md](../findings/codex_defect_review.md) | Codex 对每个缺陷的独立复验与修正 |
| [upstream_issues.md](../findings/upstream_issues.md) | 已提交的 7 个 upstream issue 与 PoC 映射 |
| [lsp_probe.md](../findings/lsp_probe.md) | LSP 首轮 63 case：F10 已知、F11 新发现 |
| [lsp_framing.md](../findings/lsp_framing.md) | 框架/传输 32 case 与方法 41 case：F12 与 DESYNC 分类 |
| [lsp_regression.md](../findings/lsp_regression.md) | LSP 反向 oracle 门禁：断言缺陷仍复现 |

## 历史 Issue 回归

| 文件 | 内容 |
|---|---|
| [issue_oracle_a_b.md](../findings/issue_oracle_a_b.md) | 历史 issue 采集/归一/复现：561→292→172→26，11 reproduced / 10 fixed |
| [issue_oracle_c.md](../findings/issue_oracle_c.md) | L1 100%、L2 4/11（1364 saturated）、fixed 门禁、172 triage、.py 例外 |
| [issue_oracle_d.md](../findings/issue_oracle_d.md) | D1 formatter 闭环、D2 package 变异、D3 LSP 136 case；无新候选 |
| [issue_oracle_e.md](../findings/issue_oracle_e.md) | E1 40 条召回（15%，CI 7.1–29.1%）、E2 36+20 回收、E4 其他仓库快照 |
| [issue_oracle_f.md](../findings/issue_oracle_f.md) | F1 4 条 + F2 36/20 重做 + F3 跨仓库 + F4 60 条；严格召回 8/100 |
| [issue_oracle_g.md](../findings/issue_oracle_g.md) | must-reject 124/37、accepted=0、must_reject_sensitivity |
| [issue_oracle_h.md](../findings/issue_oracle_h.md) | 300/10 变换、wrong=0、100 attribute、29 gates |
| [issue_oracle_final.md](../findings/issue_oracle_final.md) | 38 curated 最终表、L1 14/14、L2 5/15、召回 8/100、残余风险 |
| [triage_172.md](../issues/triage_172.md) | 172 条粗筛 keep/drop 理由 |
| [issue_oracle_pilot.md](../findings/issue_oracle_pilot.md) | issue→oracle pilot：F5 往返/幂等、F7 构造等价；60/60 + 25/25 负结果 |

## 运行环境与可靠性

| 文件 | 内容 |
|---|---|
| [j1_state_recovery.md](../findings/j1_state_recovery.md) | J1 checkpoint kill/resume/quarantine 与 state_recovery gate |
| [j2_original_config.md](../findings/j2_original_config.md) | J2 original snapshot/manifest、3/3 replay、live/tamper 控制、e2e |
| [toolchain_archive.md](../findings/toolchain_archive.md) | 冻结 pin 工具链（CDN 只发 latest）、恢复与验证步骤 |
| [triage_selftest.sh](../scripts/triage_selftest.sh) | triage 正负控 |
| [scheduled.yml](../.github/workflows/scheduled.yml) | 每日 soak：pin 工具链 + seed 归档 + QEMU trace |
| [rss_diagnosis.md](../findings/rss_diagnosis.md) | RSS 组件二分、spawnprobe、进程 epoch 缓解 |
| [bench_multi_seed.sh](../scripts/bench_multi_seed.sh) | 4 臂 × 3 seed 并行 A/B（含 deep 队列臂） |
| [soak_epochs.sh](../scripts/soak_epochs.sh) | 进程 epoch + 语料接力的有界长跑 |
| [soak_2h.md](../findings/soak_2h.md) | 2 小时有界 soak：磁盘 17.7 MB 封顶、RSS 9.9 GB、内存顶未触发 |
| [soak_capped.sh](../scripts/soak_capped.sh) | 带 prlimit + 自我内存上限的长跑 soak |
| [trace2funcs.sh](../examples/trace2funcs.sh) | 最小可运行示例 |

## 方法、实现与评审

| 文件 | 内容 |
|---|---|
| [j3_aggregate_cancel.md](../findings/j3_aggregate_cancel.md) | supervisor 聚合 RSS/进程数/deadline、SIGTERM/SIGKILL、cgroup 只读证据 |
| [python_inventory.md](../findings/python_inventory.md) | 20 个已跟踪 .py 的分类与更正后的不变量 |
| [triage_pipeline.md](../findings/triage_pipeline.md) | candidate → confirmed 的规则与正负控 |
| [clustering.md](../findings/clustering.md) | 根因签名：F1b/F2b/F4b 合并、F7/F8/F9 不合并 |
| [methodology.md](../findings/methodology.md) | oracle 命中/误报率、决策边界、负结果置信上界、成本模型 |
| [thirdparty.md](../findings/thirdparty.md) | 12 包 × 5 target 测试与 triage |
| [evidence_package.md](../findings/evidence_package.md) | 论文级证据包与声明边界 |
| [migration_moonbit.md](../findings/migration_moonbit.md) | Python → MoonBit 迁移证据与验收 |
| [python-reference 分支](https://github.com/I3eg1nner/moonc-fuzz/tree/python-reference) | Python 参考实现与归档 pilot |
| [codex_review_5.md](../findings/codex_review_5.md) | 外部 review 及逐条修正 |
| [verify_tool.md](../findings/verify_tool.md) | 新鲜副本候选验证器与 F9 烟测 |
| [stage_summary_2026-11-17.md](../findings/stage_summary_2026-11-17.md) | 阶段性总结：证据、解释边界、下一步排序 |
| [README.mbt.md](../moonbit/README.mbt.md) | MoonBit 模块、命令和边界 |

## 语言语义与多后端对照

| 文件 | 内容 |
|---|---|
| [float32_nan_pilot.md](../findings/float32_nan_pilot.md) | Float32/qNaN 位型 pilot：API 更正、437 checks/后端、0 candidate、JS sNaN allowed |
| [oracle_expansion_2026-11-22.md](../findings/oracle_expansion_2026-11-22.md) | F7 布局 174/174、Float32 0 candidate、async 38/38、F13 候选的合并结论 |
| [featfuzz_mvp.md](../findings/featfuzz_mvp.md) | native 布局特性生成器与分阶段 oracle |
| [asyncfuzz_mvp.md](../findings/asyncfuzz_mvp.md) | async 状态机矩阵与 F8 校准 |
| [feature_probe_negative.md](../findings/feature_probe_negative.md) | 269 case 特性探针的负结果与并发伪诊断 |
| [feature_probe_summary.json](../findings/feature_probe_summary.json) | 该探针的逐族计数与签名集合 |
| [sem3_final.md](../findings/sem3_final.md) | 三后端语义差分：能力、控制、最终计数与边界 |
| [int_min_divergence.md](../findings/int_min_divergence.md) | min/-1 的 allowed_impl_divergence 与规范依据 |
| [xdiff_mvp.md](../findings/xdiff_mvp.md) | 跨后端执行差分：布局矩阵、判定优先级 |
| [xdiff_async.md](../findings/xdiff_async.md) | async 逐测试状态差分与 160 case 全矩阵结果 |
| [async_cancel_probe.md](../findings/async_cancel_probe.md) | async 超时/取消/组合子探针的负结果 |

## 覆盖率与实验对照

| 文件 | 内容 |
|---|---|
| [deep_funnel.md](../findings/deep_funnel.md) | 类型有效 IR 的 T2/T3 专用队列；30 分钟 11,451 例全部与解释器一致 |
| [baseline_fix.md](../findings/baseline_fix.md) | baseline 完整性修复：U0 complete、coverage_adds=2,439 |
| [deep_entrypoint.md](../findings/deep_entrypoint.md) | deep 队列接线：99.2% T2 成功率（修复后） |
| [p1_feedback.md](../findings/p1_feedback.md) | 三臂反馈 A/B（10 分钟）、trace 丢失率、T1 饱和退让 |
| [bench_campaigns.sh](../scripts/bench_campaigns.sh) | behavior / function / function+edge 三臂同预算 A/B |
| [cov_audit.md](../findings/cov_audit.md) | 符号化、重放、并集口径审计 |
| [feedback_loop.md](../findings/feedback_loop.md) | 诊断签名、动态 corpus、coverage 反馈与故障注入记录 |
| [exact_block_coverage.md](../findings/exact_block_coverage.md) | 精确 QEMU-TB 块/边覆盖的定义与边界 |
| [exact_coverage_wiring.md](../findings/exact_coverage_wiring.md) | 精确 TB 计数接入 collect 与 fuzz 证据；调度仍未使用 |
| [edge_feedback.md](../findings/edge_feedback.md) | 边新颖度进入调度：权重、上限、口径与限制 |
| [campaign_caps.md](../findings/campaign_caps.md) | 父本池/持久证据上限、counter、文件审计与 before/after |
