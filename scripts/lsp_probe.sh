#!/bin/bash
# Inline JSON-RPC driver; no new .py file. modes: full|range|nth
set -uo pipefail
MODE="${1:?full|range|nth}"; FILE="${2:?}"; OUT="${3:?}"; RANGE="${4:-}"
python3 - "$MODE" "$FILE" "$OUT" "$RANGE" <<'PY'
import json, os, select, subprocess, sys, time
mode, path, out, rng = sys.argv[1:5]
text = open(path, 'rb').read().decode('utf-8', 'replace')
lsp = os.path.expanduser('~/.moon/bin/moon-lsp')
p = subprocess.Popen([lsp, '--stdio'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
def send(m):
    b=json.dumps(m, ensure_ascii=False).encode(); p.stdin.write(b'Content-Length: %d\r\n\r\n'%len(b)+b); p.stdin.flush()
def recv(want, timeout=10):
    end=time.time()+timeout
    while time.time()<end:
        r,_,_=select.select([p.stdout],[],[],0.2)
        if not r: continue
        line=p.stdout.readline()
        if line.startswith(b'Content-Length'):
            n=int(line.split(b':')[1]); 
            while p.stdout.readline().strip(): pass
            try: m=json.loads(p.stdout.read(n))
            except Exception: return None
            if m.get('id')==want: return m
    return None
def fail(kind, msg=''):
    json.dump({'mode':mode,'file':path,'status':kind,'message':msg}, open(out,'w'))
    p.kill(); sys.exit(0)
send({'jsonrpc':'2.0','id':1,'method':'initialize','params':{'processId':None,'rootUri':'file:///tmp','capabilities':{}}})
init=recv(1)
if init is None: fail('init_hang')
send({'jsonrpc':'2.0','method':'initialized','params':{}})
uri='file://'+path
send({'jsonrpc':'2.0','method':'textDocument/didOpen','params':{'textDocument':{'uri':uri,'languageId':'moonbit','version':1,'text':text}}})
if mode=='nth':
    send({'jsonrpc':'2.0','id':2,'method':'moonbit-lsp/format-nth','params':{'content':text,'n':0,'isMarkdown':False}})
else:
    params={'textDocument':{'uri':uri},'options':{'tabSize':2,'insertSpaces':True}}
    if mode=='range':
        import re
        m=re.match(r'(\d+),(\d+)-(\d+),(\d+)', rng)
        params['range']={'start':{'line':int(m.group(1)),'character':int(m.group(2))},'end':{'line':int(m.group(3)),'character':int(m.group(4))}}
    send({'jsonrpc':'2.0','id':2,'method':'textDocument/'+('rangeFormatting' if mode=='range' else 'formatting'),'params':params})
resp=recv(2)
if resp is None: fail('hang')
if 'error' in resp: fail('error', json.dumps(resp['error'])[:300])
res=resp.get('result')
if mode=='nth':
    json.dump({'mode':mode,'file':path,'status':'ok','result':res}, open(out,'w')); p.kill(); sys.exit(0)
edits=res or []
lines=text.splitlines(keepends=True)
def pos(off):
    # LSP edits are line/char; apply by line index
    return off
def apply_edit(t, e):
    r=e['range']; sl,sc=r['start']['line'],r['start']['character']; el,ec=r['end']['line'],r['end']['character']
    ls=t.splitlines(keepends=True)
    if sl>=len(ls): return t
    pre=''.join(ls[:sl])+ls[sl][:sc]
    post=''.join(ls[el:])[ec:] if el<len(ls) else ''
    return pre+e['newText']+post
# All LSP edits use original-document coordinates: apply in descending order.
def off(line, ch):
    ls = text.splitlines(keepends=True)
    return sum(len(x) for x in ls[:line]) + ch
spans=[]
for e in edits:
    r=e['range']; spans.append((off(r['start']['line'],r['start']['character']), off(r['end']['line'],r['end']['character']), e['newText']))
body=text
for a,b,n in sorted(spans, key=lambda x:x[0], reverse=True):
    body=body[:a]+n+body[b:]
open(out,'w').write(body)
json.dump({'mode':mode,'file':path,'status':'ok','edits':edits,'range':rng,'out':out}, open(out+'.json','w'))
p.kill()
PY
