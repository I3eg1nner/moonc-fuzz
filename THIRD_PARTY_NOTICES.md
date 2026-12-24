# 第三方材料与再分发说明

本项目自身代码使用 Apache-2.0，见 `LICENSE`。本文件记录仓库中保留的第三方
材料、来源、许可证和分发边界。

## 1. 仓库中包含的第三方材料

| 路径 | 来源 | 版本/提交 | 许可证 | 是否修改 |
|---|---|---|---|---|
| `regressions/pkg_semantic/ldif_30/pkg/` | [Mooncakes 发布包](https://mooncakes.io/docs/WeiR-h/moonldif) | `0.7.6` | Apache-2.0 | 否 |

该目录的 689 个文件与 `WeiR-h/moonldif@0.7.6` 发布包逐文件一致，包含上游的
`LICENSE` 和 `THIRD_PARTY.md`。发布包 SHA-256 为
`4b956828c87ecb7a6186e464d5d3d646cd25867dc00d960aa16e05ac3105a647`。
`assets/f6_external/moonldif/` 是可选的本地复现路径，不随仓库分发。

`harness/tpl/LICENSE` 是模板自带的 Apache-2.0 许可证文本，不属于本项目新增
代码。

## 2. 不在仓库中分发的第三方材料

### 2.1 MoonBit 编译器/工具链归档

本仓库**不再提供** `moon` / `moonc` / `moonrun` 等二进制的归档下载。原因：
`moonc` 是闭源编译器，上游没有公开声明允许第三方再分发其二进制；本项目也
没有取得书面再分发许可。

- 历史 release 附件已删除；
- `scripts/archive_toolchain.sh` 只用于在本地生成自用归档；
- 不要将生成的归档上传到本仓库、release、CI artifact 或公开镜像。

### 2.2 上游 Issue 正文

本仓库**不保存**上游 Issue 的正文、标题、评论或用户信息。`issues/raw/` 只
保留链接索引；`issues/curated.json`、`oracle_cases/**/case.json` 和
`issues/triage_172.md` 只保留编号、URL、状态、本地复现命令/结果/断言。
复核上游内容请直接打开对应 Issue 链接。

这样做的原因：`moonbitlang/moonbit-docs` 的许可证是 `NOASSERTION`（2024-07-04
之后的 prose 为 CC BY-SA 4.0，之前的 prose 为版权保留），Issue 正文还涉及
用户生成内容；整包快照再分发没有明确依据。

### 2.3 作者自己提交的 issue 草稿

`issues/0*.md` 是项目作者自己撰写并提交到上游的 issue/评论文本，不是从上游
收录的第三方正文。每份文件都带有对应上游链接；如果上游文本有更新，以链接
为准。若验收方仍要求移除这些作者自撰文本，可以删除整个 `issues/0*.md` 集合，
不影响 `poc/`、`oracle_cases/` 和 `findings/` 中的本地复现。

### 2.4 数值回归的外部运行依赖与 C 适配层

`regressions/semantic_probes/numeric/softfloat_helper.c` 与
`regressions/semantic_probes/numeric/mpfr_helper.c` 是本项目自行编写的原创 C
适配层，使用本项目 Apache-2.0 许可证（见 `LICENSE`），不是上游第三方源码。
它们只在本地运行时调用外部参考库；本仓库不包含、也不分发下列依赖的源码、
头文件、归档、共享库或编译产物：

| 依赖 | 来源 | 许可证 | 仓库边界 |
|---|---|---|---|
| Berkeley SoftFloat 3e | 固定 Release 3e：GitHub 仓库 <https://github.com/ucb-bar/berkeley-softfloat-3> 的提交 `f74b1e48110ac3a27dd49b787d164e55e42d81d1`，或官方归档 <https://www.jhauser.us/arithmetic/SoftFloat-3e.zip>（说明见 <https://www.jhauser.us/arithmetic/SoftFloat.html>） | BSD 3-Clause 样式许可（U.C. Berkeley），许可证文本：[COPYING.txt](https://github.com/ucb-bar/berkeley-softfloat-3/blob/f74b1e48110ac3a27dd49b787d164e55e42d81d1/COPYING.txt) | `softfloat.mjs` 按固定 SHA-256 下载并校验到用户私有缓存（或显式 `options.softfloatCache` / `MBTFUZZ_SOFTFLOAT_CACHE` 目录），在缓存中编译适配层与临时执行文件；不写入仓库，不随仓库分发源码、归档或二进制。 |
| GNU MPFR | <https://www.mpfr.org/> | LGPL-3.0-or-later，许可证文本：<https://www.gnu.org/licenses/lgpl-3.0.html> | `mpfr.mjs` 仅在本次运行的临时目录编译适配层并链接本机系统 `libmpfr`，临时目录及产物在运行结束时清理；不随仓库分发 MPFR 源码、库或二进制。 |
| GNU GMP | <https://gmplib.org/> | LGPL-3.0-or-later 或 GPL-2.0-or-later（双许可，由使用者选择），许可证文本：<https://www.gnu.org/licenses/lgpl.html>、<https://www.gnu.org/licenses/gpl-2.0.html> | 作为系统 `libmpfr` 的依赖由本机提供并链接；不下载、不打包、不随仓库分发 GMP 源码、库或二进制。 |

## 3. 本项目自己生成的材料

- `seeds_min.tar.gz`：本项目编写的 25 个模板和词典，不是从上游复制的语料；
- `templates/`、`oracle_cases/**` 中的最小复现：本项目根据公开行为编写的
  测试输入；
- `findings/`、`issues/0*.md`、`poc/`：本项目自己的分析、草稿和 PoC。

## 4. 再提交前的检查

1. `git grep -n '"body"' -- '*.json' ':!regressions/pkg_semantic/ldif_30/'`
   不应命中上游 Issue 快照；
2. `git grep -n 'releases/download/.*moonbit-'` 不应命中本项目的工具链归档；
3. `issues/raw/` 下不应出现 `.json` 快照；
4. 新增第三方代码时，在本文件补充来源、版本、许可证和是否修改；
5. 需要引用上游 Issue 时，只放链接，不复制正文。

## 5. 联系

如果某份材料的权利归属或再分发条件需要进一步说明，请通过仓库 Issue 联系
维护者。
