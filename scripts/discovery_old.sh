#!/bin/bash
set -uo pipefail
SCRATCH=/tmp/gcorpus/scratch; OUT=/tmp/oldscan_$$; mkdir -p "$OUT"; : > "$OUT/m.jsonl"; : > findings/corpus_registry_old.txt
N=0; fetched=0; failed=0
while read -r mv; do
  [ "$N" -ge 150 ] && break
  mod=${mv%@*}; cur=${mv#*@}
  api=$(curl -sS -m 10 "https://mooncakes.io/api/v0/modules/$mod" 2>/dev/null)
  old=$(jq -r --arg cur "$cur" '.versions[]? | select(.version != $cur and (.yanked|not)) | .version' <<<"$api" 2>/dev/null | head -1)
  [ -z "$old" ] && continue
  N=$((N+1))
  cd "$SCRATCH" || exit 1
  if timeout 60 moon add "$mod@$old" >/tmp/oldadd 2>/tmp/oldadderr; then
    fetched=$((fetched+1)); echo "$mod@$old" >> /data/audit/mbtfuzz/findings/corpus_registry_old.txt
    d="$SCRATCH/.mooncakes/$mod"; rm -rf "$d/_build"
    ( cd "$d" && timeout 30 moon build --target wasm-gc ) >"$OUT/w" 2>"$OUT/we"; wrc=$?
    ( cd "$d" && timeout 30 moon build --target js ) >"$OUT/j" 2>"$OUT/je"; jrc=$?
    inv=0; sig=""; first=""
    while read -r f; do [ -n "$f" ] || continue; err=$(node -e 'const fs=require("fs");try{new WebAssembly.Module(fs.readFileSync(process.argv[1]));process.exit(0)}catch(e){console.log(e.message);process.exit(1)}' "$f" 2>&1) || { inv=$((inv+1)); [ -z "$sig" ] && { case "$err" in *"local.set"*"expected type (ref"*) sig="local.set|ref<-ref|identity";; *"elements on the stack"*) sig="fallthru|stack2";; *) sig=$(echo "$err"|sed -E 's/#[0-9]+//g;s/@\+[0-9]+//g'|head -c 100);; esac; first=$err; }; }; done < <(find "$d/_build/wasm-gc" -name '*.wasm' -type f 2>/dev/null)
    tcf=0; if find "$d" -name '*_test.mbt' -print -quit | grep -q .; then (cd "$d" && timeout 30 moon test --target wasm-gc) >"$OUT/to" 2>"$OUT/te"; trc=$?; [ "$trc" != 0 ] && grep -qE 'CompileError|WebAssembly.Module|Error: \[[0-9]+\]' "$OUT/te" "$OUT/to" && tcf=1; fi
    jq -nc --arg pkg "$mod@$old" --argjson wrc "$wrc" --argjson jrc "$jrc" --argjson inv "$inv" --arg sig "$sig" --arg first "$first" --argjson test_compile_fail "$tcf" '{pkg:$pkg,wasm_rc:$wrc,js_rc:$jrc,invalids:$inv,signature:$sig,first:$first,test_compile_fail:$test_compile_fail}' >> "$OUT/m.jsonl"
  else
    failed=$((failed+1)); echo "$mod@$old FAILED" >> "$OUT/failed.txt"
  fi
done < /tmp/gmods.txt
cd /data/audit/mbtfuzz
jq -s --argjson attempted "$N" --argjson fetched "$fetched" --argjson failed "$failed" '{attempted:$attempted,fetched:$fetched,failed:$failed,wasm_ok:([.[]|select(.wasm_rc==0)]|length),js_ok:([.[]|select(.js_rc==0)]|length),buildable_both:([.[]|select(.wasm_rc==0 and .js_rc==0)]|length),invalid_artifact:([.[]|select(.invalids>0)]|length),invalid_total:([.[]|.invalids]|add//0),buckets:([.[]|select(.invalids>0)]|group_by(.signature)|map({key:.[0].signature,value:(map(.invalids)|add)})|from_entries),invalid_pkgs:[.[]|select(.invalids>0)|{pkg,signature,first}],test_compile_fail:([.[]|select(.test_compile_fail==1)]|length)}' "$OUT/m.jsonl" > findings/discovery_w.json
cat findings/discovery_w.json; cp "$OUT/m.jsonl" findings/discovery_w.jsonl; rm -rf "$OUT"
