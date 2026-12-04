# 上游 Issue 索引（不收录正文）

本目录只保留上游 Issue 的**链接索引**，不保存 Issue 正文、标题、评论或用户
信息。历史快照已在合规清理中移除；复核时请直接打开下面的上游页面。

采集口径（仅用于说明当时的检索范围，不代表现在的内容）：

- 采集日期：2026-11-22
- 范围：`state=all`，去掉 Pull Request
- 计数：`moonbit-docs` 561 条（57 open / 504 closed）；`core` 755 条
  （149 open）；`moon` 513 条（134 open）；`async` 88 条（25 open）

## 链接

| 仓库 | Issue 列表 |
|---|---|
| `moonbitlang/moonbit-docs` | <https://github.com/moonbitlang/moonbit-docs/issues?q=is%3Aissue> |
| `moonbitlang/core` | <https://github.com/moonbitlang/core/issues?q=is%3Aissue> |
| `moonbitlang/moon` | <https://github.com/moonbitlang/moon/issues?q=is%3Aissue> |
| `moonbitlang/async` | <https://github.com/moonbitlang/async/issues?q=is%3Aissue> |

## 本地派生材料

- `issues/curated.json`：只保留编号、URL、状态、类别、复现命令、观察结果和
  本地断言，不含上游标题或正文。
- `oracle_cases/<category>/<issue>/`：本地最小复现与实测结果，不含上游正文。
- `issues/triage_172.md`：只保留编号、状态、取舍决定、链接和本地理由。

如需引用某条上游 Issue，请使用 `curated.json` 或 `triage_172.md` 中的 URL，
不要从本仓库复制上游文本。
