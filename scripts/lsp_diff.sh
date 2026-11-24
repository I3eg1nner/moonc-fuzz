#!/bin/bash
set -uo pipefail
ROOT="${1:-/data/audit/mbtfuzz}"; OUT=/tmp/lspdiff_$$; mkdir -p "$OUT"; LIST="$OUT/list"
for d in "$ROOT/templates" "$ROOT/poc" "$ROOT/oracle_cases" "$HOME/.mooncakes"; do [ -d "$d" ] && find "$d" -name '*.mbt' -size -100k | head -n 220 >> "$LIST"; done
head -n 200 "$LIST" > "$OUT/200"; : > "$OUT/m.jsonl"
one() { f="$1"; b=$(basename "$f" .mbt).$$; "$ROOT/scripts/lsp_probe.sh" full "$f" "$OUT/$b.lsp" >/dev/null 2>&1 || { echo "{\"file\":\"$f\",\"status\":\"lsp_fail\"}" >> "$OUT/m.jsonl"; return; }; moonfmt "$f" -o "$OUT/$b.moonfmt" >/dev/null 2>&1; fr=$?; lstat=$(jq -r .status "$OUT/$b.lsp.json" 2>/dev/null); cmp -s "$OUT/$b.lsp" "$OUT/$b.moonfmt" && same=0 || same=1; jq -nc --arg f "$f" --arg lstat "$lstat" --argjson moonfmt_rc "$fr" --argjson byte_diff "$same" '{file:$f,lsp_status:$lstat,moonfmt_rc:$moonfmt_rc,byte_diff:$byte_diff}' >> "$OUT/m.jsonl"; }
export -f one; export ROOT OUT; cat "$OUT/200" | xargs -P 8 -n1 -I{} bash -c 'one "$1"' _ {}
jq -s --argjson files "$(wc -l < "$OUT/200")" '{files:$files,lsp_ok:([.[]|select(.lsp_status=="ok")]|length),moonfmt_ok:([.[]|select(.moonfmt_rc==0)]|length),byte_diff:([.[]|select(.byte_diff==1)]|length),lsp_fail:([.[]|select(.lsp_status!="ok")]|length),diff_samples:[.[]|select(.byte_diff==1)|.file]|.[0:10]}' "$OUT/m.jsonl" > "$ROOT/findings/discovery_u_lspdiff.json"
cat "$ROOT/findings/discovery_u_lspdiff.json"; cp "$OUT/m.jsonl" "$ROOT/findings/discovery_u_lspdiff.jsonl"; rm -rf "$OUT"
