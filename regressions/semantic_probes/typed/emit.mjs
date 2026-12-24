// MoonBit source emitter for typed ASTs. Expected rows come from the
// independent interpreter, never from the emitted program.

import { MOON_TYPE, featuresOf } from './ast.mjs';

export const MOON_MOD = 'name = "local/typed_probe"\n';

export function escapeMoonString(text) {
  let out = '"';
  for (let i = 0; i < text.length;) {
    const code = text.codePointAt(i);
    const width = code > 0xffff ? 2 : 1;
    i += width;
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20 || code > 0x7e) {
      out += `\\u{${code.toString(16).toUpperCase()}}`;
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out + '"';
}

function emitI32(value) {
  const n = Number(value) | 0;
  if (n === -2147483648) return '(-2147483647 - 1)';
  if (n < 0) return `(${n})`;
  return String(n);
}

function emitLit(node) {
  switch (node.type) {
    case 'i32': return emitI32(node.value);
    case 'u32': return `${Number(node.value) >>> 0}U`;
    case 'i64': {
      if (node.value === '-9223372036854775808') {
        return '(-9223372036854775807L - 1L)';
      }
      return node.value.startsWith('-') ? `(${node.value}L)` : `${node.value}L`;
    }
    case 'u64': return `${node.value}UL`;
    case 'f32': return `f32_of(0x${node.bits}U)`;
    case 'f64': return `f64_of(0x${node.bits}UL)`;
    case 'byte': return `byte_of(${Number(node.value) | 0})`;
    case 'char': return `char_of(${Number(node.value) | 0})`;
    case 'bool': return node.value ? 'true' : 'false';
    case 'string': return escapeMoonString(String(node.value));
    case 'bytes': return `bytes_of([${node.value.join(', ')}])`;
    default: throw new Error(`cannot emit literal type ${node.type}`);
  }
}

function utf16Offset(text, charIndex) {
  let units = 0;
  let index = 0;
  for (const ch of text) {
    if (index === charIndex) return units;
    units += ch.codePointAt(0) > 0xffff ? 2 : 1;
    index += 1;
  }
  if (index === charIndex) return units;
  throw new Error('char index out of range');
}

function showFn(type) {
  const map = {
    i32: 'show_i32',
    u32: 'show_u32',
    i64: 'show_i64',
    u64: 'show_u64',
    f32: 'show_f32',
    f64: 'show_f64',
    byte: 'show_byte',
    char: 'show_char',
    bytes: 'show_bytes',
    string: 'show_string',
    bool: 'show_bool',
    tuple: 'show_tuple',
    point: 'show_point',
  };
  if (!map[type]) throw new Error(`no show function for type ${type}`);
  return map[type];
}

function emitReceiver(item, impl, ctx) {
  if (impl === 'meter') {
    return `Meter::{ value: ${emitExpr(item.value, ctx)} }`;
  }
  if (impl === 'gain') {
    return `Gain::{ value: ${emitExpr(item.value, ctx)}, weight: ${emitExpr(item.weight, ctx)} }`;
  }
  throw new Error(`unknown receiver impl ${impl}`);
}

function emitExpr(node, ctx) {
  const fresh = prefix => {
    ctx.counter += 1;
    return `__${prefix}${ctx.counter}`;
  };
  switch (node.kind) {
    case 'lit':
      return emitLit(node);
    case 'bin':
      return `((${emitExpr(node.left, ctx)}) ${node.op} (${emitExpr(node.right, ctx)}))`;
    case 'un':
      return `(-(${emitExpr(node.arg, ctx)}))`;
    case 'cast': {
      const arg = emitExpr(node.arg, ctx);
      switch (node.op) {
        case 'i32_to_i64': return `((${arg}).to_int64())`;
        case 'i64_to_i32': return `((${arg}).to_int())`;
        case 'i32_to_u32': return `((${arg}).reinterpret_as_uint())`;
        case 'u32_to_i32': return `((${arg}).reinterpret_as_int())`;
        case 'i64_to_u64': return `((${arg}).reinterpret_as_uint64())`;
        case 'u64_to_i64': return `((${arg}).reinterpret_as_int64())`;
        case 'i32_to_byte': return `((${arg}).to_byte())`;
        case 'byte_to_i32': return `((${arg}).to_int())`;
        case 'char_to_i32': return `((${arg}).to_int())`;
        case 'i32_to_char': return `char_of(${arg})`;
        default: throw new Error(`unknown cast op ${node.op}`);
      }
    }
    case 'cmp':
      return `((${emitExpr(node.left, ctx)}) ${node.op} (${emitExpr(node.right, ctx)}))`;
    case 'if':
      return `(if (${emitExpr(node.cond, ctx)}) { ${emitExpr(node.then, ctx)} } else { ${emitExpr(node.else, ctx)} })`;
    case 'tuple_probe': {
      const a = fresh('ta');
      const b = fresh('tb');
      const t = fresh('tt');
      return `({\n` +
        `    let (${a}, ${b}) = (${emitExpr(node.left, ctx)}, ${emitExpr(node.right, ctx)})\n` +
        `    let ${t} : (Int32, Int32) = (${a}, ${b})\n` +
        `    ${t}\n` +
        `  })`;
    }
    case 'point_probe': {
      const p = fresh('p');
      const q = fresh('q');
      return `({\n` +
        `    let ${p} = Point::{ x: ${emitExpr(node.x, ctx)}, y: ${emitExpr(node.y, ctx)} }\n` +
        `    let ${q} : Point = Point::{ x: ${p}.x + ${emitExpr(node.dx, ctx)}, y: ${p}.y }\n` +
        `    ${q}\n` +
        `  })`;
    }
    case 'shape_probe': {
      const s = fresh('shape');
      const x = fresh('sx');
      const y = fresh('sy');
      const n = fresh('sn');
      let ctor;
      if (node.tag === 'num') ctor = `Num(${emitExpr(node.a, ctx)})`;
      else if (node.tag === 'pair') ctor = `Pair(${emitExpr(node.a, ctx)}, ${emitExpr(node.b, ctx)})`;
      else ctor = 'Empty';
      return `({\n` +
        `    let ${s} : Shape = ${ctor}\n` +
        `    match ${s} {\n` +
        `      Num(${n}) => ${n} + ${emitExpr(node.bias, ctx)}\n` +
        `      Pair(${x}, ${y}) if ${x} > ${y} => ${x} - ${y} + ${emitExpr(node.bias, ctx)}\n` +
        `      Pair(${x}, ${y}) => ${y} - ${x} + ${emitExpr(node.bias, ctx)}\n` +
        `      Empty => ${emitExpr(node.fallback, ctx)}\n` +
        `    }\n` +
        `  })`;
    }
    case 'option_probe': {
      const o = fresh('opt');
      const x = fresh('ox');
      const present = node.present ? 'true' : 'false';
      return `({\n` +
        `    let ${o} : Option[Int32] = if ${present} { Some(${emitExpr(node.value, ctx)}) } else { None }\n` +
        `    match ${o} {\n` +
        `      Some(${x}) if ${x} >= ${emitI32(node.threshold)} => ${x} + ${emitExpr(node.offset, ctx)}\n` +
        `      Some(${x}) => ${x} - ${emitExpr(node.offset, ctx)}\n` +
        `      None => ${emitExpr(node.fallback, ctx)}\n` +
        `    }\n` +
        `  })`;
    }
    case 'result_probe': {
      const r = fresh('res');
      const x = fresh('rx');
      const e = fresh('re');
      const ok = node.ok ? 'true' : 'false';
      return `({\n` +
        `    let ${r} : Result[Int32, String] = if ${ok} { Ok(${emitExpr(node.value, ctx)}) } else { Err(${escapeMoonString(node.err)}) }\n` +
        `    match ${r} {\n` +
        `      Ok(${x}) => ${x} + ${emitExpr(node.offset, ctx)}\n` +
        `      Err(${e}) => ${emitExpr(node.fallback, ctx)} + ${e}.length()\n` +
        `    }\n` +
        `  })`;
    }
    case 'match_probe': {
      const subject = fresh('subj');
      const hits = fresh('hits');
      const result = fresh('mres');
      const x = fresh('mx');
      const y = fresh('my');
      const present = node.present ? 'true' : 'false';
      return `({\n` +
        `    let ${subject} : (Int32, Option[Int32]) = (${emitExpr(node.a, ctx)}, if ${present} { Some(${emitExpr(node.b, ctx)}) } else { None })\n` +
        `    let mut ${hits} = 0\n` +
        `    let ${result} = match ${subject} {\n` +
        `      (${x}, Some(${y})) if ${x} + ${y} > ${emitExpr(node.limit, ctx)} => { ${hits} += 1; ${x} * 2 + ${y} }\n` +
        `      (${x}, Some(${y})) => { ${hits} += 2; ${x} - ${y} }\n` +
        `      (${x}, None) => { ${hits} += 3; ${x} + ${emitExpr(node.limit, ctx)} }\n` +
        `    }\n` +
        `    (${result} * 10) + ${hits}\n` +
        `  })`;
    }
    case 'generic_probe': {
      if (node.mode === 'single') {
        return `generic_score(${emitReceiver(node.items[0], node.impl, ctx)})`;
      }
      const a = emitReceiver(node.items[0], node.impl, ctx);
      const b = emitReceiver(node.items[1], node.impl, ctx);
      return `generic_pair(${a}, ${b})`;
    }
    case 'trait_dynamic_probe': {
      const items = fresh('items');
      const tmp = fresh('tmp');
      const receivers = node.items
        .map(item => emitReceiver(item, item.impl, ctx))
        .join(', ');
      const swap = node.swap && node.items.length >= 2
        ? `    let ${tmp} = ${items}[0]\n    ${items}[0] = ${items}[1]\n    ${items}[1] = ${tmp}\n`
        : '';
      return `({\n` +
        `    let ${items} : Array[&Score] = [${receivers}]\n` +
        swap +
        `    dynamic_sum(${items})\n` +
        `  })`;
    }
    case 'bytes_probe': {
      const src = fresh('bytes');
      const dst = fresh('bx');
      const i = fresh('bi');
      return `({\n` +
        `    let ${src} = bytes_of([${node.bytes.join(', ')}])\n` +
        `    let ${dst} : Bytes = Bytes::makei(${src}.length(), fn(${i} : Int32) -> Byte { ((${src}[${i}].to_int() ^ ${node.mask & 0xff}).to_byte()) })\n` +
        `    ${dst}\n` +
        `  })`;
    }
    case 'array_view_probe': {
      const arr = fresh('arr');
      const view = fresh('view');
      return `({\n` +
        `    let ${arr} : Array[Int32] = [${node.elements.map(emitI32).join(', ')}]\n` +
        `    let ${view} : ArrayView[Int32] = ${arr}[${node.start}:${node.end}]\n` +
        `    ${arr}[${node.writeIndex}] = ${emitI32(node.writeValue)}\n` +
        `    array_view_probe(${view})\n` +
        `  })`;
    }
    case 'string_view_probe': {
      const s = fresh('svs');
      const view = fresh('svv');
      const startUnit = utf16Offset(node.text, node.startChar);
      const endUnit = utf16Offset(node.text, node.endChar);
      return `({\n` +
        `    let ${s} : String = ${escapeMoonString(node.text)}\n` +
        `    let ${view} : StringView = ${s}[${startUnit}:${endUnit}]\n` +
        `    string_view_probe(${view})\n` +
        `  })`;
    }
    case 'error_probe': {
      const log = fresh('log');
      const val = fresh('eval');
      const payload = fresh('payload');
      return `({\n` +
        `    let ${log} : Array[String] = []\n` +
        `    let ${val} = probe_error(${emitI32(node.code)}, ${emitExpr(node.amount, ctx)}, ${log}) catch {\n` +
        `      ProbeFail(${payload}) => {\n` +
        `        ${log}.push("caught")\n` +
        `        ${payload}\n` +
        `      }\n` +
        `    }\n` +
        `    ${val}.to_string() + ":" + ${log}.join("+")\n` +
        `  })`;
    }
    case 'async_probe': {
      const value = emitExpr(node.value, ctx);
      const add = `async_step_add(${value}, ${emitI32(node.delta)})`;
      if (node.stages >= 2) {
        return `async_step_mul(${add}, ${emitI32(node.factor)})`;
      }
      return add;
    }
    case 'mutable_probe': {
      const state = fresh('state');
      const add = fresh('madd');
      const sub = fresh('msub');
      const mul = fresh('mmul');
      const d = fresh('md');
      const k = fresh('mk');
      const read = fresh('mread');
      const steps = node.steps.map(step => {
        const fn = step.op === 'add' ? add : step.op === 'sub' ? sub : mul;
        return `${fn}(${emitExpr(step.value, ctx)})`;
      }).join('\n    ');
      return `({\n` +
        `    let mut ${state} : Int32 = ${emitExpr(node.init, ctx)}\n` +
        `    let ${add} = fn(${d} : Int32) { ${state} = ${state} + ${d} }\n` +
        `    let ${sub} = fn(${d} : Int32) { ${state} = ${state} - ${d} }\n` +
        `    let ${mul} = fn(${k} : Int32) { ${state} = ${state} * ${k} }\n` +
        `    ${steps}\n` +
        `    let ${read} = fn() { ${state} }\n` +
        `    ${read}()\n` +
        `  })`;
    }
    case 'wrap': {
      const type = MOON_TYPE[node.type];
      if (!type) throw new Error(`unknown wrapper type ${node.type}`);
      const value = emitExpr(node.value, ctx);
      switch (node.wrap) {
        case 'let_alias': {
          const v = fresh('alias');
          return `({\n    let ${v} : ${type} = ${value}\n    ${v}\n  })`;
        }
        case 'shadow': {
          const outer = fresh('sh');
          const inner = fresh('sh');
          return `({\n    let ${outer} : ${type} = ${value}\n    ({\n      let ${inner} : ${type} = ${outer}\n      ${inner}\n    })\n  })`;
        }
        case 'tuple_destructure': {
          const v = fresh('td');
          const t = fresh('tdt');
          const a = fresh('tda');
          const b = fresh('tdb');
          return `({\n` +
            `    let ${v} : ${type} = ${value}\n` +
            `    let ${t} : (${type}, ${type}) = (${v}, ${v})\n` +
            `    let (${a}, ${b}) = ${t}\n` +
            `    ${a}\n` +
            `  })`;
        }
        case 'identity_fn':
          return `generic_identity(${value})`;
        case 'option_match': {
          const v = fresh('om');
          const o = fresh('omo');
          const x = fresh('omx');
          return `({\n` +
            `    let ${v} : ${type} = ${value}\n` +
            `    let ${o} : Option[${type}] = Some(${v})\n` +
            `    match ${o} {\n` +
            `      Some(${x}) => ${x}\n` +
            `      None => ${v}\n` +
            `    }\n` +
            `  })`;
        }
        case 'result_match': {
          const v = fresh('rm');
          const r = fresh('rmr');
          const x = fresh('rmx');
          return `({\n` +
            `    let ${v} : ${type} = ${value}\n` +
            `    let ${r} : Result[${type}, String] = Ok(${v})\n` +
            `    match ${r} {\n` +
            `      Ok(${x}) => ${x}\n` +
            `      Err(_) => ${v}\n` +
            `    }\n` +
            `  })`;
        }
        case 'if_true':
          return `(if true { ${value} } else { ${emitExpr(node.value, ctx)} })`;
        default:
          throw new Error(`unknown wrapper ${node.wrap}`);
      }
    }
    default:
      throw new Error(`cannot emit AST node kind ${node.kind}`);
  }
}

const PRELUDE = `// @generated by regressions/semantic_probes/typed
fn hex2(x : Int32) -> String {
  let raw = (x & 0xff).to_string(radix=16)
  if raw.length() < 2 { "0" + raw } else { raw }
}

fn pad_hex(raw : String, width : Int32) -> String {
  let mut out = raw
  while out.length() < width { out = "0" + out }
  out
}

fn char_of(code : Int32) -> Char {
  match code.to_char() {
    Some(c) => c
    None => '?'
  }
}

fn byte_of(x : Int32) -> Byte { x.to_byte() }

fn bytes_of(xs : Array[Int32]) -> Bytes {
  Bytes::makei(xs.length(), fn(i : Int32) -> Byte { xs[i].to_byte() })
}

fn f32_of(bits : UInt32) -> Float {
  @float.Float::reinterpret_from_uint(bits)
}

fn f64_of(bits : UInt64) -> Double {
  bits.reinterpret_as_double()
}

fn show_i32(x : Int32) -> String { x.to_string() }
fn show_u32(x : UInt32) -> String { x.to_string() }
fn show_i64(x : Int64) -> String { x.to_string() }
fn show_u64(x : UInt64) -> String { x.to_string() }
fn show_bool(x : Bool) -> String { x.to_string() }
fn show_string(x : String) -> String { x }
fn show_byte(x : Byte) -> String { hex2(x.to_int()) }
fn show_char(x : Char) -> String { x.to_int().to_string() }
fn show_f32(x : Float) -> String { pad_hex(x.reinterpret_as_uint().to_string(radix=16), 8) }
fn show_f64(x : Double) -> String { pad_hex(x.reinterpret_as_uint64().to_string(radix=16), 16) }

fn show_bytes(xs : Bytes) -> String {
  let mut out = xs.length().to_string() + ":"
  let mut i = 0
  while i < xs.length() {
    out = out + hex2(xs[i].to_int())
    i += 1
  }
  out
}

fn show_tuple(t : (Int32, Int32)) -> String {
  t.0.to_string() + "|" + t.1.to_string()
}

struct Point {
  x : Int32
  y : Int32
}

fn show_point(p : Point) -> String {
  p.x.to_string() + "|" + p.y.to_string()
}

enum Shape {
  Num(Int32)
  Pair(Int32, Int32)
  Empty
}

trait Score {
  fn score(Self) -> Int32
}

struct Meter {
  value : Int32
}

struct Gain {
  value : Int32
  weight : Int32
}

impl Score for Meter with fn score(self) {
  self.value
}

impl Score for Gain with fn score(self) {
  (self.value * self.weight) + 1
}

fn[T : Score] generic_score(x : T) -> Int32 {
  x.score()
}

fn[T : Score] generic_pair(a : T, b : T) -> Int32 {
  (a.score() * 31) + b.score()
}

fn dynamic_sum(items : Array[&Score]) -> Int32 {
  let mut total = 0
  let mut i = 0
  while i < items.length() {
    total = (total * 31) + items[i].score()
    i += 1
  }
  total
}

fn[T] generic_identity(x : T) -> T { x }

suberror ProbeError {
  ProbeFail(Int32)
}

fn probe_error(code : Int32, amount : Int32, log : Array[String]) -> Int32 raise ProbeError {
  defer log.push("close")
  log.push("open")
  if code < 0 {
    raise ProbeFail((code * 10) + amount)
  }
  if code == 0 {
    log.push("zero")
    return amount
  }
  log.push("commit")
  amount + code
}

fn array_view_probe(v : ArrayView[Int32]) -> String {
  let mut out = v.length().to_string() + ":" + v.start_offset().to_string() + ":"
  let mut i = 0
  while i < v.length() {
    if i > 0 { out = out + "," }
    out = out + v[i].to_string()
    i += 1
  }
  out
}

fn string_view_probe(v : StringView) -> String {
  let mut sum = 0
  let mut i = 0
  while i < v.length() {
    sum += v[i].to_int()
    i += 1
  }
  v.length().to_string() + ":" + v.char_length().to_string() + ":" + sum.to_string()
}
`;

function asyncHelpers(realAsync) {
  if (realAsync) {
    return `
async fn async_step_add(x : Int32, delta : Int32) -> Int32 {
  @async.pause()
  (x + delta)
}

async fn async_step_mul(x : Int32, factor : Int32) -> Int32 {
  @async.pause()
  (x * factor)
}
`;
  }
  return `
// wasm-gc excludes the experimental async runtime; keep the same arithmetic
// probe in synchronous form and report the limitation separately.
fn async_step_add(x : Int32, delta : Int32) -> Int32 {
  x + delta
}

fn async_step_mul(x : Int32, factor : Int32) -> Int32 {
  x * factor
}
`;
}

export function buildProgram(cases, options = {}) {
  const target = options.target ?? 'js';
  const hasAsync = cases.some(item =>
    featuresOf(item.ast).includes('async_probe') ||
    featuresOf(item.transformed.ast).includes('async_probe'));
  const asyncSupportedByTarget = target !== 'wasm-gc';
  const realAsync = hasAsync && asyncSupportedByTarget;
  const asyncSkipped = hasAsync && !asyncSupportedByTarget;

  let source = PRELUDE;
  if (hasAsync) source += asyncHelpers(realAsync);

  const expectedRows = [];
  source += `\n${realAsync ? 'async ' : ''}fn main {\n`;
  for (const item of cases) {
    const ctx = { counter: 0 };
    const type = MOON_TYPE[item.type];
    const show = showFn(item.type);
    const origName = `__case_${item.id}_orig`;
    const origExpr = emitExpr(item.ast, ctx);
    source += `  let ${origName} : ${type} = ${origExpr}\n`;
    source += `  println("T ${item.id} orig " + ${show}(${origName}))\n`;

    const xctx = { counter: 0 };
    const xName = `__case_${item.id}_xform`;
    const xExpr = emitExpr(item.transformed.ast, xctx);
    source += `  let ${xName} : ${type} = ${xExpr}\n`;
    source += `  println("T ${item.id} xform " + ${show}(${xName}))\n`;

    expectedRows.push({
      id: `${item.id}.orig`,
      caseId: item.id,
      phase: 'orig',
      type: item.type,
      expected: item.expected,
    });
    expectedRows.push({
      id: `${item.id}.xform`,
      caseId: item.id,
      phase: 'xform',
      type: item.type,
      expected: item.transformed.expected,
    });
  }
  source += '}\n';

  const imports = ['"moonbitlang/core/float"'];
  if (realAsync) imports.push('"moonbitlang/core/async"');
  const moonPkg = `import {\n  ${imports.join(',\n  ')},\n}\npkgtype(kind: "executable")\n`;
  const limitations = asyncSkipped
    ? [{
        feature: 'async',
        target,
        kind: 'unsupported_backend',
        reason: 'moonbitlang/core/async is unsupported on wasm-gc; synchronous twin executed and reported separately',
      }]
    : [];
  return {
    source,
    moonMod: MOON_MOD,
    moonPkg,
    expectedRows,
    hasAsync,
    realAsync,
    asyncSkipped,
    limitations,
  };
}
