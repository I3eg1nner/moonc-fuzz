# P1 / #1370 在 1.0 上的复测（2026-12-04）

上游 [moonbit-docs#1370](https://github.com/moonbitlang/moonbit-docs/issues/1370)
在 2026-12-04 被 Yoorkin 以 “fixed” 关闭，并邀请在 latest 工具链上仍能复现时
重开。本文件记录同日的复测结果：**nightly 已修复；当前 `latest` 稳定版仍然
复现。**

## 工具链

| 通道 | 版本 | `moonfmt` sha256 | 归档 sha256 |
|---|---|---|---|
| `latest`（稳定，2026-12-04 下载） | `moon 0.1.20261126 (ccd306a)` / `moonc v1.0.0-rc1+3c0520448` | `30acc9333d028dd1cac32dfa8836e146d77733bbf12c0eb7b7b709ceea96d9de` | `113527a9037fe12e463e6ac1e7698116bf703730243096328e4ac7e2774307c0` |
| `nightly`（2026-12-04） | `moon 0.1.20261204 (68a64f4)` / `moonc v1.0.0-rc1+83afb35d9-nightly` | `919db4b376eeb4db567273e9e860a9614c55091f4d0b5a66bb0c3f0b4f586aed` | `abc58ba707baccbacec54b4b0baaff55ea0a2b6aecde8d5de28711912e11f7ca` |

`latest` 的 `moonc` / `moonfmt` 与仓库记录的 1.0 RC1 归档（2026-11-26）逐字节
一致。复测直接使用 issue 中的原始 `gen`（`poc/p1_fmt_interp/generate.sh`），
命令为 `moonfmt p.mbt -o out.mbt`，每个规模 3 次；纯字符串对照取相同字节数。

## 结果

| k | latest 插值 | latest 纯串 | nightly 插值 | nightly 纯串 |
|---:|---:|---:|---:|---:|
| 512 | 127 / 130 / 131 ms | 5 / 7 / 8 ms | 5 / 5 / 6 ms | 5 / 7 / 8 ms |
| 1024 | 1587 / 1607 / 1632 ms | 4 / 5 / 6 ms | 4 / 4 / 5 ms | 4 / 5 / 5 ms |
| 2048 | 15180 / 15309 / 15405 ms | 6 / 7 / 8 ms | 5 / 5 / 5 ms | 5 / 5 / 5 ms |

- `latest`：1024→2048 约 **9.5x**，512→1024 约 **12.4x**；纯字符串对照始终
  是个位数毫秒。与原始报告一致。
- `nightly`：三个规模都在 **4–6 ms**，插值与纯字符串无差别；修复生效。

同日用当前 tracked 树跑 `accept --profile ci`（1.0 RC1）：`ok=true, checks=11`，
`toolchain_pinned` 与 `regressions_13` 均通过。`regressions_13` 的 P1 行仍能
抓到该问题（注意这一行的纯串对照是 `k` 个 `a`，不是同字节数）：

```json
{"k":512,"interp_ms":129,"plain_ms":6,"ratio":21.5,"ok":true}
{"k":1024,"interp_ms":1623,"plain_ms":4,"ratio":405.75,"ok":true}
{"k":2048,"interp_ms":15637,"plain_ms":5,"ratio":3127.4,"ok":true}
```

## 结论

- **不能按“latest 已修”直接结案**：2026-12-04 从官方安装器默认通道取得的
  `latest` 仍是 `v1.0.0-rc1+3c0520448 (2026-11-26)`，15.3 s / 9.5x 的插值
  退化仍在。用户按 README 的安装命令拿到的就是这一版。
- 修复确实存在于同日 **nightly**（`+83afb35d9-nightly`），插值格式化已回到
  与纯字符串相同的个位数毫秒。
- 因此对外应写成“nightly 已修，稳定版待下一版发布”；在修复进入 `latest`
  之前，#1370 不应被当作已经对用户修复。
- 复测数据只在本机 `/tmp/opencode/p1/`，不随仓库分发；工具链归档同样不
  随仓库分发，见 `THIRD_PARTY_NOTICES.md`。
