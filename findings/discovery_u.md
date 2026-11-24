# Discovery U：LSP formatter 三 oracle（定稿）

Date: 2026-11-24. Pin 不变。commit 不 push。

## U1 驱动

复用 `lspfuzz` / `poc/f10` 的 JSON-RPC；`scripts/lsp_probe.sh`（内联 Python，
不新增 `.py` 文件）做 initialize → didOpen → formatting/rangeFormatting/
format-nth；10s 超时；/tmp。

## U2 LSP vs moonfmt

198/200 文件（200 超时差 2）：

```json
{"files":198,"lsp_ok":169,"context_only":29,
 "byte_diff_initial":35,"byte_diff_after_driver_fix":0}
```

- 29 个 `lsp_fail` 全是 **`templates/_build` 生成文件**（没有 moon.mod 上下文），
  不是 LSP 超时/error；样本 `_build/01_int_ops.mbt`、`_build/02_int_conv.mbt`。
- 35 个 byte_diff 是驱动 **多 edit 按顺序应用**的 harness bug：edits 用原文坐标，
  顺序应用会错位；修正为按原文坐标倒序应用后，35/35 与 `moonfmt` 字节一致。
- 35 个重跑：31/35 `moon check` rc0；4 个 `poc/...` 因缺包上下文/import 无法
  独立 check，不是 LSP 代码问题。
- F13：LSP full formatting 同样输出 `--2147483648`；
- R-idem：LSP full formatting 两次相同，**CLI-only**。

## U3 format-range

```json
{"code": -32603, "message": "Request not supported yet!"}
```

1/1 error；无 edits，无越界；range 内生效不可验。缺失功能，不列候选。

## U4 边界

16 请求：

```json
{"full_ok":8,"nth_ok":7,"hang":1,"crash":0}
```

- noeol format-nth hang，F10-adjacent；
- 无 crash；空文件/纯注释 nth 返回 null。
