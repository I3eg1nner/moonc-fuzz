# semantic_workers：语义测试多 worker 运行管理

本目录只包含 Linux 下的本地运行管理脚本，无 npm 依赖，仅使用 Node 内置模块。
默认实际调用仓库现有的 `scripts/semantic_campaign.mjs`，不会修改其源码、回归语料或既有结果。

`./run.sh semantic-workers` 转发到本入口后，参数与 `node scripts/semantic_workers/index.mjs` 相同。

## 入口与常用命令

```bash
# 帮助
node scripts/semantic_workers/index.mjs --help

# 健康检查（不启动任务）
node scripts/semantic_workers/index.mjs --health-check \
  --suite typed,stdlib,coverage \
  --out out/semantic_workers

# 本地正例：两个 worker、两轮、可选套件，参数实传给 semantic_campaign.mjs
node scripts/semantic_workers/index.mjs \
  --suite expr,numeric,strings,legacy \
  --rounds 2 --workers 2 --seed 7 \
  --count 10 --depth 3 --targets js,wasm --modes debug \
  --out out/semantic_workers \
  --corpus "$PWD/out/semantic_probes_corpus" \
  --task-timeout 600 --max-procs 64 --max-rss-mb 1024 \
  --cpu-seconds 600 --disk-mb 512 --poll-ms 100

# 中断后恢复（使用上次输出中的 runDir；已完成任务不会重跑）
node scripts/semantic_workers/index.mjs --resume out/semantic_workers/"$RUN_ID"

# 自测（正例 + 负例）
node --test scripts/semantic_workers/semantic_workers.test.mjs
```

注意：

- `--suite` 支持 `expr|numeric|strings|legacy|typed|stdlib|coverage|all`，可重复或用逗号分隔。
  每个选中的 suite 会拆成独立任务并原样传 `--suite <suite>`；`all` 作为一个整体任务原样透传。
- `--count/--depth/--duration/--targets/--modes/--triage-store` 逐项实传给 `semantic_campaign.mjs`。
- `--corpus` 是基础语料目录；每个任务会复制到自己的隔离语料目录后再以 `--corpus <隔离目录>` 实际传给 campaign。
- `--rounds` 是管理器轮数：第 0 轮使用基础 `--seed`，后续轮次使用与
  `semantic_campaign.mjs` 一致的 `FNV-1a-32("${seed}:${suite}:${round}")` 种子，
  并将该轮种子作为 `--seed` 实传。
- `--run-id` 指定本次管理运行目录名；目录已存在时退出 2，拒绝覆盖。
- 若目标套件尚不存在，`semantic_campaign.mjs` 会返回配置/模块错误；本脚本保留其退出码分类和诊断。

### Triage 持久库共享与隔离

`semantic_campaign.mjs` 支持 `MBTFUZZ_TRIAGE_STORE`、`SEMANTIC_TRIAGE_STORE`、
`TRIAGE_STORE` 和 `--triage-store`。worker 调度规则：

1. 若当前显式提供非空 `MBTFUZZ_TRIAGE_STORE` / `SEMANTIC_TRIAGE_STORE` /
   `TRIAGE_STORE`（按此优先级），或显式传入 `--triage-store`，优先使用显式值，
   worker 不伪造更高优先级环境变量覆盖它。
2. 否则默认把 `MBTFUZZ_TRIAGE_STORE` 设为 `<runDir>/triage`，本次管理运行的
   所有 worker、所有轮次、所有重试 attempt 共用同一个持久目录；恢复同一
   `<runDir>` 且未显式覆盖时继续使用已保存的目录。
3. 因此默认不会写入仓库的 `out/semantic_probes_triage`，避免污染仓库默认 out。

`config.json` 记录实际 `triageStore` / `triageStoreSource`，每个 `task.json`
也记录 `triageStore`；`health.json` 检查 `triage_store` 可写。

### 跨进程运行目录互斥

`lock.mjs` 对同一 `<runDir>` 使用 `.worker.lock` 跨进程互斥，初始运行、
`--resume`（包括 `--health-check`）都会在写 state/health/config 前先持锁：

- 锁文件通过同目录临时文件 + 原子 `link()` 创建，内容含 owner `pid`、
  Linux `/proc/<pid>/stat` starttime tick、`boot_id`、hostname、token、创建时间和用途。
- 第二次启动若发现活跃 owner，退出 2 并拒绝运行，不修改 `state.json`、
  `health.json` 或 `config.json`。
- 正常退出、健康检查失败和收到 SIGINT/SIGTERM 的路径都会校验 token 后释放锁。
- `SIGKILL`、崩溃等异常退出留下的陈旧锁，通过 starttime + `boot_id` 判断原
  pid 已死亡或已被复用后自动回收；并发回收由 `.worker.lock.reclaim` 互斥保护，
  最终仍只有一个进程能抢到主锁。
- 活跃占用或陈旧回收失败时退出 2。

## 目录与隔离

每次运行创建独立的 `<out>/<run-id>/`：

```text
<runDir>/
  config.json                 本次运行配置（恢复时保持不变，含 triageStore）
  state.json                  任务检查点（原子更新）
  health.json                 健康检查、任务记录、活跃采样和汇总
  triage/                     默认共享持久 triage 库（未显式覆盖时）
  .worker.lock                运行期间的跨进程锁（正常退出后删除）
  attempts/
    r000-expr/
      attempt-1/
        stdout.log            子进程 stdout
        stderr.log            子进程 stderr
        supervisor.json       预算限制、退出原因、实测耗时/RSS/进程数/CPU/磁盘
        task.json             分类、报告摘要、隔离路径、诊断索引
        campaign-out/<id>/    semantic_campaign.mjs 自身输出（含 report.json）
        corpus/               该任务独立语料副本
        tmp/                  任务 TMPDIR/TMP/TEMP，任务结束或中断后清理（目录消失）
    r001-expr/
      attempt-2/              恢复时新 attempt，旧 attempt 目录不覆盖
```

- 每个任务使用唯一的 `--run-id`、`--out`、`--corpus` 和 `TMPDIR/TMP/TEMP`。
- 默认基础语料为仓库 `out/semantic_probes_corpus`（存在时）；
  `expr`/`all` 还会复制版本控制中的 `regressions/semantic_probes/expr/corpus` 中带 `case.json` 的案例。
- 子进程日志只写文件，不在终端输出大日志。
- 不覆盖历史结果：已有运行目录拒绝复用；恢复时每个新 attempt 使用新目录和新 campaign run-id。

## 并发与断点恢复

- 管理器按 `suite × round` 生成唯一任务键（例如 `r001-numeric`），
  由 `--workers` 个 async worker 从共享队列顺序领取；领取同步执行，不会重复调度同一任务。
- 每个任务同一时刻只允许一个 attempt；任务完成即原子写入 `state.json`。
- 收到 `SIGINT`/`SIGTERM` 时终止所有活跃进程树、清理临时目录、保留已写诊断，
  将中断任务记为 `interrupted`，未开始任务保持 `pending`，退出码分别为 130/143。
- `--resume <runDir>`：跳过 `passed`/`failed` 任务；`pending`/`interrupted`/残留 `running`
  任务从下一个 attempt 编号继续，旧 attempt 和 `config.json` 保留。
  失败任务视为已完成（保留证据），不会被恢复自动重跑。
- 恢复时允许覆盖运行时预算/并发参数（`--workers` 及预算选项），记录到
  `state.json` 的 `runtime`；不允许修改 suite/seed/rounds/透传参数。

## 预算、执行回收与可实测数据

所有预算传给它自己的 Linux 进程组监督器 `supervisor.mjs`：

| 选项 | 默认 | 执行方式与实测 |
|---|---|---|
| `--workers` | 2 | 同时运行的任务数 |
| `--task-timeout` | 600s | 单任务墙钟计时；超时 TERM，宽限 300ms 后 KILL 整个进程组 |
| `--total-timeout` | 0 | 本次管理调用总墙钟预算；到期不再领新任务，运行中任务按剩余时间截止 |
| `--max-procs` | 64 | 轮询 `/proc` 统计同进程组进程数，超限回收 |
| `--max-rss-mb` | 1024 | 轮询 `/proc/<pid>/stat` 汇总同组 RSS，超限回收 |
| `--cpu-seconds` | 600 | 采样同组 utime/stime + leader cutime/cstime（100Hz 近似），超限回收 |
| `--disk-mb` | 512 | 预检输出文件系统可用空间；任务运行中周期扫描 attempt 目录，结束后再核算，超限记为磁盘失败 |
| `--poll-ms` | 100 | 进程树采样间隔（10–60000ms） |

- 子进程以 `detached: true` 启动（Linux `setsid` 语义），拥有独立进程组；
  回收信号发送给 `-pgid`，可清理普通子进程树。
- 任务 leader 退出后若同进程组仍有存活进程，按 `orphan` 分类并 TERM/KILL 回收。
- 实测值写入 `supervisor.json`、`task.json`、`state.json` 的 attempt 记录和 `health.json`：
  `elapsedMs`、`peakRssKb`、`peakProcs`、`cpuMs`、`diskBytes`、`tmpCleaned`。
- Linux 进程时钟 tick 和内存页大小优先从 `/proc/self/auxv` 的
  `AT_CLKTCK` / `AT_PAGESZ` 读取；失败时回退 `getconf CLK_TCK` / `getconf PAGESIZE`，
  最后才使用保守默认值（100 tick/s、4096 B）。`rssPages` 与 CPU ticks 换算使用这些系统值。
- 局限：显式再次 `setsid` 脱离进程组的后代不在此监督范围（与现有 `scripts/supervisor.sh` 相同）。
  CPU 为采样近似值，适合预算控制与趋势观测，不是内核记账级精确值。

## 健康检查与失败分类

运行前总是执行健康检查并把结果写入 `health.json`；`--health-check` 只检查不执行任务。
检查项包括 Linux 平台、Node 版本、campaign 脚本存在、`/proc` 可读、输出目录可写、
显式语料可读，以及按并发任务计算的磁盘可用空间。任一失败退出 2。

最小监控记录：

- `health.json`：`checks`、`records`（start/resume/attempt/signal/total_timeout/internal_error）、
  `active` 心跳采样、`summary`（passed/failed/interrupted/pending/连续失败/最近失败）。
- 心跳由监督器按 `max(250ms, 5*pollMs)` 采样写入，只保留小型快照。

尝试分类写在 `attempts/.../task.json` 的 `classification`、`state.json` 和 `health.json`：

| 分类 | 含义 |
|---|---|
| `pass` | campaign 退出 0 且 `report.json` 为 `ok=true` |
| `test_failure` | campaign 报告检查失败 |
| `module_error` | 报告失败项均为 `module_load_error`/`spawn_error` |
| `config_error` | campaign 退出 2（参数或配置冲突；管理进程总退出码为 2） |
| `timeout` | 单任务或总时间预算到期 |
| `memory_limit` / `process_limit` / `cpu_limit` / `disk_limit` | 对应预算超限 |
| `orphan` | leader 退出后仍有进程组孤儿被回收 |
| `interrupted` | 收到 SIGINT/SIGTERM 被中断 |
| `spawn_error` / `setup_error` | 子进程启动失败 / 任务准备失败 |
| `signal` | 非 SIGXCPU 的信号退出 |
| `invalid_output` | 缺少/无法解析 `report.json`，或退出码与报告矛盾 |
| `campaign_error` | campaign 非 0/1/2 或无报告的异常退出 |
| `resource_limit` / `failure_unknown` / `internal_error` | 兜底分类 |

总退出码：

- `0`：所有任务通过。
- `1`：存在失败、超预算、未完成或总时间预算耗尽。
- `2`：参数错误、健康检查失败、拒绝覆盖已有目录、运行目录被活跃管理器占用、
  或存在任务 `config_error`。
- `130` / `143`：被 `SIGINT` / `SIGTERM` 中断，可 `--resume` 继续。

## 测试说明

`semantic_workers.test.mjs` 使用临时目录中的假 campaign 验证：

- 正例：多 worker 并发上限与无重复任务、suite×round 种子、透传参数、语料/TMPDIR 隔离、
  实测预算字段、完整诊断、健康记录、`--suite all` 透传。
- 恢复：SIGINT 中断后已完成任务不重跑，中断任务新 attempt 重跑，旧诊断和配置保留。
- 并发互斥：初始运行活跃时并发 `--resume` 退出 2 且不改 state；正常中断释放锁；
  `SIGKILL` 留下陈旧锁后可恢复，两个并发 `--resume` 只有一个成功领取任务且日志无重复执行。
- Triage：worker 默认共享同一 `<runDir>/triage`；显式 `MBTFUZZ_TRIAGE_STORE`
  优先；显式 `SEMANTIC_TRIAGE_STORE` 不被注入的 `MBTFUZZ_TRIAGE_STORE` 遮蔽。
- 真实小任务：默认入口调用仓库真实 `scripts/semantic_campaign.mjs` 运行
  `expr --count 1 --depth 1 --targets js --modes debug`，验证通过、`<runDir>/triage/store.json`
  生成，且仓库默认 `out/semantic_probes_triage` 未被修改。
- Linux 常量：校验页大小/进程 tick 与 `getconf PAGESIZE` / `getconf CLK_TCK` 一致（可用时）。
- 负例：非法 suite/选项、拒绝覆盖运行目录、健康检查缺失脚本、真实
  `scripts/semantic_campaign.mjs` 的 legacy 参数冲突分类、超时回收进程树、内存/进程/CPU/磁盘超限、
  总时间预算、测试失败与缺失报告分类。

测试仅使用本地临时文件，不访问网络、不提交、不推送。测试可通过
`SEMANTIC_CAMPAIGN_SCRIPT` 环境变量指向临时假 campaign；正常运行默认始终调用
仓库现有的 `scripts/semantic_campaign.mjs`。
