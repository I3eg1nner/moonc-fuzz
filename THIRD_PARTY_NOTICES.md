# 第三方材料与再分发说明

本项目自身代码使用 Apache-2.0，见 `LICENSE`。本文件记录仓库中保留的第三方
材料、来源、许可证和分发边界。

## 1. 仓库中包含的第三方材料

| 路径 | 来源 | 版本/提交 | 许可证 | 是否修改 |
|---|---|---|---|---|
| `assets/f6_external/moonldif/` | <https://github.com/WeiR-h/moonldif> | `0.7.6` | Apache-2.0 | 否 |
| `regressions/pkg_semantic/ldif_30/pkg/` | <https://github.com/WeiR-h/moonldif> | `0.7.6` | Apache-2.0 | 否 |

两份 moonldif 目录都保留了上游 `LICENSE`；`regressions/.../pkg/` 还保留了
上游的 `THIRD_PARTY.md`。如果后续修改这些文件，必须在本文件记录修改说明。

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
