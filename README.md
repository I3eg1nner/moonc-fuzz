# moonc-fuzz

[![CI](https://github.com/I3eg1nner/moonc-fuzz/actions/workflows/ci.yml/badge.svg)](https://github.com/I3eg1nner/moonc-fuzz/actions/workflows/ci.yml)
[Mooncakes](https://mooncakes.io/docs/I3eg1nner/mbtfuzz) · [语义回归](docs/semantic-checks.md) · [缺陷记录](findings/defect_inventory.md) · [报告索引](docs/reports.md)

**moonc-fuzz 是用 MoonBit 编写的编译器测试工具。** 它对发行版 `moonc` 做模糊测试、跨后端对照和固定用例回归，检查编译器能否完成编译，以及生成的程序是否算对。

例如，[`09_loop.mbt`](templates/09_loop.mbt) 应输出 `45|15`。假如 wasm 和 JS 都输出 `36|15`，只比较后端会漏掉这个错误。固定模板会把两份输出分别与预期值比较，两边都会报 `wrong_value`。

## 第一次运行

按[官方安装说明](https://www.moonbitlang.com/download)安装 MoonBit 工具链并确认 `moon` 在 PATH 中，要求 `moonc` 不低于 1.0.0-rc3（`moon version --all` 可确认；本仓库在 `moon 0.1.20261218` / `moonc v1.0.0-rc3+59b6157b9` 上验证）。下面这组测试只依赖 MoonBit 和自带的 core，无需下载语料、安装 QEMU 或切换到历史版本。

```bash
git clone https://github.com/I3eg1nner/moonc-fuzz.git
cd moonc-fuzz
moon version --all
moon -C regressions/semantics test --target wasm-gc
```

看到 `Total tests: 15, passed: 15, failed: 0.` 即表示这组语言回归通过。它覆盖闭包、数组视图、短路求值、泛型分派和错误处理等行为。后续命令均从仓库根目录执行。

## 安装 Mooncakes 模块

在已有 MoonBit 项目中运行 `moon add I3eg1nner/mbtfuzz@0.2.1`。可按[模块示例](moonbit/README.mbt.md)导入 `semantic` 包，验证两个后端输出相同但都不符合预期的情况。

需要完整命令行工具和回归样例时，在克隆的仓库根目录执行以下命令。

```bash
moon update
moon -C moonbit check
moon -C moonbit build
moon -C moonbit test
```

## 选择检查范围

| 想验证什么 | 运行方式 | 额外依赖 |
|---|---|---|
| 同一组语言测试在四个后端是否都通过 | `./scripts/test_semantics.sh` | Bash、Node.js、本机 C 编译环境 |
| wasm 和 JS 的输出是否符合 25 个模板的预期值 | [运行固定模板](docs/semantic-checks.md#templates) | Node.js、本机 C 编译环境 |
| UInt64 转 Float 的位型是否正确 | `node scripts/test_rounding.mjs > rounding.json` | Node.js 18+、本机 C 编译环境 |
| 测试工具自身的判定逻辑是否正确 | `moon -C moonbit test semantic cmd/diffprobe` | 主模块依赖 |
| 某个历史缺陷能否在指定版本重现 | [按编号查找复现说明](poc/README.md) | 取决于用例和版本 |

四后端检查分别运行 wasm、wasm-gc、JS 和 native 的 debug 与 release 构建。若本机安装了多个版本，可用 `MOON_HOME` 为两个回归脚本指定工具链目录。

## 怎样读结果

先看执行是否完整，再看参考值和各后端的输出。以 [Float 舍入回归](docs/semantic-checks.md#rounding) 为例，`rounding.json` 的 `cases` 按输入给出结论，`runs` 保留每种配置的实际位型。

| 结论 | 含义 |
|---|---|
| `verified` | 观测值符合明确的预期 |
| `spec_unclear` | 存在不同的舍入解释，当前结果符合其中一种 |
| `value_mismatch` | 各配置结果一致，但与参考值不符 |
| `backend_mismatch` | 至少一个字段在不同后端或构建模式下有差异 |
| `reference_disagreement` | 两套参考算法对同一路径给出了不同答案 |
| `inconclusive` | 运行记录缺失、重复或无法对齐 |

只有前两项允许数值回归通过。**一次失败不能直接认定为编译器缺陷。** 复核时请保留工具链版本、输入和原始输出，并检查测试预期、core 版本及运行环境。

## 已有结果

- [历史缺陷清单](findings/defect_inventory.md) 按根因整理了 0.10.20 上的复现记录。查看版本变化请读 [1.0 RC1 复测](findings/rebaseline_1_0.md)。
- [浮点字面量核查](findings/float_literal_20261215.md) 记录了 RC1 和 RC2 上的 51 个固定输入。其中 4 个输入的字面量与直接转换相差 1 ULP，均与经 Double 转换的结果一致。关于舍入规则的提问见 [上游讨论 #1413](https://github.com/moonbitlang/moonbit-docs/issues/1413)。
- [覆盖率审计](findings/cov_audit.md) 解释了如何从执行记录统计函数符号。该指标不能换算为源码行覆盖率。

## 开发与维护

| 入口 | 内容 |
|---|---|
| [模糊测试入口](run.sh) · [运行记录说明](docs/reference.md#running) | 环境预检、运行配置和报告核验 |
| [主模块](moonbit/) · [命令行入口](moonbit/cmd/) | 测试工具实现、执行器和结果判定 |
| [独立回归](regressions/) · [固定模板](templates/) | 可单独运行的测试程序和预期输出 |
| [语义回归指南](docs/semantic-checks.md) | 运行命令、失败排查、参考算法和用例维护 |
| [历史技术手册](docs/reference.md) | 测试流程、运行参数、历史验收和复现环境 |
| [报告索引](docs/reports.md) · [CI 配置](.github/workflows/ci.yml) | 分主题的实验记录和自动检查 |

主分支使用 MoonBit。早期 Python 实现保留在 [python-reference](https://github.com/I3eg1nner/moonc-fuzz/tree/python-reference) 分支。

项目代码采用 [Apache-2.0](LICENSE) 许可证。第三方材料的来源和分发范围见[第三方声明](THIRD_PARTY_NOTICES.md)。仓库不分发 MoonBit 工具链。
