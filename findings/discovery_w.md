# Discovery W：旧版本 × 新编译器的零噪声扫描

Date: 2026-11-24. Pin 不变。commit 不 push。

## W1 旧版本语料

`scripts/discovery_old.sh`：从 registry API 取每个 module 的上一版；`moon add`
到 `/tmp` scratch，不 vendor；清单 `findings/corpus_registry_old.txt`。

- 尝试 150；
- **fetched=121**；
- failed=29（旧格式/网络/版本约束），如实计数。

## W2 零噪声判据

每个旧版本包：

1. `moon build --target wasm-gc`，rc0 才继续；
2. 所有 `.wasm` 用 `new WebAssembly.Module` 校验；
3. js build 对照，必须 js rc0；
4. 有 test 的跑 `moon test --target wasm-gc`，只记 compile/validate 失败。

```json
{"attempted":150,"fetched":121,"failed":29,
 "wasm_ok":90,"js_ok":90,"buildable_both":89,
 "invalid_artifact":1,"invalid_total":1,
 "test_compile_fail":27}
```

## W3 分桶

invalid 1：

```json
{"pkg":"Arcelyth/aitne@0.4.19",
 "signature":"local.set|ref<-ref|identity",
 "first":"local.set[0] expected type (ref 284), found call of type (ref 431)"}
```

- 与 D/J 已知 `local.set|ref<-ref|identity` **同桶**；
- 无新签名；
- 同桶只计数，不算新发现；aitne 是 415 根因族。

## W4 对比

- 旧版本：89 buildable / 1 invalid ≈ 1.1%；
- 最新批次：281 buildable / 1 真 invalid ≈ 0.36%；
- 旧版本没有带来新签名；invalid 仍全部是已知 identity 族。
- 结论：旧版本 × 新编译器没有新根因；下一步不建议继续扩大旧版本。
