# Discovery U：LSP formatter 三 oracle

Date: 2026-11-24. Pin 不变。commit 不 push。

## U1 驱动

复用 `moonbit/cmd/lspfuzz` 与 `poc/f10/replay.py` 的 JSON-RPC 方式；新增
`scripts/lsp_probe.sh`（内联 Python，不新增 `.py` 文件）做 initialize → didOpen →
formatting/rangeFormatting/format-nth → shutdown；每请求 10s 超时；全部 /tmp。

## U2 LSP vs moonfmt

实际完成 **198/200** 文件（200 因超时差 2）：

```json
{"files":198,"lsp_ok":169,"lsp_fail":29,"byte_diff":35}
```

- 35 个字节差异只记为“差异”，未完成四条判据的语义重检（超时），不列候选；
- 29 个 LSP 请求无结果（保留为缺口）；
- F13 用例：LSP full formatting 也输出 `--2147483648`，影响面扩到 LSP；
- R-idem 用例：LSP full formatting 两次相同，**不复现** R-idem。

## U3 format-range

`textDocument/rangeFormatting` 返回：

```json
{"code": -32603, "message": "Request not supported yet!"}
```

range 请求 1/1 error；无 edits，因此无越界修改；也未能证明 range 内生效。
这是缺失功能，不列候选。

## U4 边界输入

8 类 × full/nth = 16 请求：

```json
{"full_ok":8,"nth_ok":7,"hang":1,"crash":0}
```

- full-document 8/8 ok；
- format-nth 7/8 ok；`noeol`（无尾换行）hang，F10-adjacent；
- 无 crash；
- 空文件/纯注释 nth 返回 null，不崩。

## U5 结论

- 新候选 0；
- F13 扩展：LSP 也触发；
- R-idem 仅 moonfmt，LSP 不复现；
- rangeFormatting unsupported，不能做越界判定；
- U2 语义重检未完成、29 个 LSP 无结果，均为缺口。
