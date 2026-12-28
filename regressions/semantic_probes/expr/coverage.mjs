// Static feature coverage for the expression lane.
//
// A feature is a short string describing one structural or value property of
// a generated case: node kinds and operators, the scope a branching construct
// sits in, which row kinds were emitted, and the class of every value the
// independent interpreter computes for it.  Two runs can then be compared by
// what they covered, not only by how many rows they verified.
//
// This is deliberately compiler-independent: it needs no trace and no
// compiler feedback.  Compiler-side signals (optimization fired, coverage
// novelty) belong to the scheduler and are added on top of this.

import { astSize, bindParams } from './ast.mjs';
import { CONTEXT_KINDS, transformInput } from './contexts.mjs';
import { evaluateExpr, wrapInt32 } from './interpreter.mjs';

const PLAIN_CHILDREN = {
  int_bin: ['left', 'right'],
  dbl_bin: ['left', 'right'],
  concat: ['left', 'right'],
  and: ['left', 'right'],
  or: ['left', 'right'],
  cmp: ['left', 'right'],
  int_neg: ['arg'],
  dbl_neg: ['arg'],
  not: ['arg'],
  str_len: ['arg'],
  if: ['cond', 'then', 'else'],
  arr_at: ['array', 'index'],
  arr_len: ['array'],
};

// Children that open a new scope, and which of them are inside it.
const SCOPED_CHILDREN = {
  loop: { outer: ['init', 'bound'], inner: ['body'], scope: 'loop' },
  arr_fold: { outer: ['array', 'init'], inner: ['body'], scope: 'fold' },
  apply: { outer: ['arg'], inner: ['body'], scope: 'apply' },
};

function walk(node, scope, out) {
  if (!node || typeof node !== 'object') return;
  out.add(`kind:${node.kind}`);
  if (typeof node.type === 'string') out.add(`type:${node.type}`);
  if (typeof node.op === 'string') out.add(`op:${node.kind}:${node.op}`);
  if (node.kind === 'lit') out.add(`lit:${node.type}`);
  if (node.kind === 'param') out.add(`param:${node.name}`);
  if (node.kind === 'if' || node.kind === 'and' || node.kind === 'or' ||
      node.kind === 'loop') {
    out.add(`ctx:${node.kind}@${scope}`);
  }
  for (const key of PLAIN_CHILDREN[node.kind] ?? []) {
    walk(node[key], scope, out);
  }
  const scoped = SCOPED_CHILDREN[node.kind];
  if (scoped) {
    for (const key of scoped.outer) walk(node[key], scope, out);
    for (const key of scoped.inner) walk(node[key], scoped.scope, out);
  }
  if (Array.isArray(node.elems)) {
    for (const elem of node.elems) walk(elem, scope, out);
  }
}

function depth(node) {
  if (!node || typeof node !== 'object') return 0;
  let best = 0;
  const visit = child => {
    if (child && typeof child === 'object') best = Math.max(best, depth(child));
  };
  for (const key of PLAIN_CHILDREN[node.kind] ?? []) visit(node[key]);
  const scoped = SCOPED_CHILDREN[node.kind];
  if (scoped) {
    for (const key of scoped.outer) visit(node[key]);
    for (const key of scoped.inner) visit(node[key]);
  }
  if (Array.isArray(node.elems)) node.elems.forEach(visit);
  return best + 1;
}

function sizeBucket(size) {
  if (size <= 4) return 's';
  if (size <= 16) return 'm';
  if (size <= 64) return 'l';
  return 'xl';
}

function depthBucket(value) {
  if (value <= 2) return '0-2';
  if (value <= 4) return '3-4';
  if (value <= 6) return '5-6';
  return '7+';
}

function valueClasses(type, value, out) {
  if (type === 'int') {
    const v = wrapInt32(value);
    out.add(`val:int:${v === 0 ? 'zero' : v < 0 ? 'neg' : 'pos'}`);
    if (v === -2147483648) out.add('val:int:min');
    if (v === 2147483647) out.add('val:int:max');
    return;
  }
  if (type === 'bool') {
    out.add(`val:bool:${value ? 'true' : 'false'}`);
    return;
  }
  if (type === 'double') {
    if (Number.isNaN(value)) {
      out.add('val:double:nan');
      return;
    }
    if (!Number.isFinite(value)) {
      out.add('val:double:inf');
      return;
    }
    out.add(`val:double:${value === 0 ? 'zero' : value < 0 ? 'neg' : 'pos'}`);
    if (Number.isInteger(value)) out.add('val:double:int');
    return;
  }
  if (type === 'string') {
    out.add(value.length === 0 ? 'val:string:empty' : 'val:string:nonempty');
    if (/[^\x00-\x7f]/.test(String(value))) out.add('val:string:nonascii');
  }
}

// Every value the interpreter computes for one case, with the row kind it
// belongs to.  Context rows only exist for the first `contextCases` cases,
// exactly as `buildProgram` emits them.
function rowValues(item, { index = 0, contextCases = 0 } = {}) {
  const rows = [];
  const constAst = item.constAst ?? bindParams(item.ast, item.inputs[0]);
  rows.push(['C', 0, evaluateExpr(constAst, {}, item.inputs[0])]);
  item.inputs.forEach((input, j) => {
    rows.push(['R', j, evaluateExpr(item.ast, {}, input)]);
  });
  if (index < contextCases) {
    for (const kind of CONTEXT_KINDS) {
      rows.push([kind, 0, evaluateExpr(item.ast, {}, transformInput(kind, item.inputs[0]))]);
    }
  }
  return rows;
}

// Features of one case.  `variants` is the case's EMI variant list (or null);
// `index` and `contextCases` decide whether context rows were emitted.
export function caseFeatures(item, options = {}) {
  const out = new Set();
  const index = options.index ?? 0;
  const contextCases = options.contextCases ?? 0;
  const variants = options.variants ?? item.emi ?? null;
  out.add(`root:${item.feature ?? 'unknown'}`);
  walk(item.ast, 'top', out);
  out.add(`size:${sizeBucket(astSize(item.ast))}`);
  out.add(`depth:${depthBucket(depth(item.ast))}`);
  try {
    for (const [rowKind, , value] of rowValues(item, { index, contextCases })) {
      out.add(`row:${rowKind}`);
      valueClasses(item.type, value, out);
    }
  } catch (error) {
    // A well-defined case cannot throw here; record it instead of hiding it.
    out.add('val:error');
  }
  if (variants) {
    let dead = 0;
    for (const variant of variants) {
      if (!variant?.ok) continue;
      out.add('row:E');
      const stats = variant.stats ?? {};
      if (stats.exprPoison > 0) out.add('poison:expr');
      if (stats.valuePoison > 0) out.add('poison:value');
      if (stats.trapPoison > 0) out.add('poison:trap');
      dead += stats.deadSites ?? 0;
    }
    out.add(`dead:${dead === 0 ? 0 : dead === 1 ? 1 : '2+'}`);
  }
  return [...out].sort();
}

// Features of a whole program: one list per case id.
export function programFeatures(cases, options = {}) {
  const contextCases = options.contextCases ?? 0;
  const byCase = new Map();
  cases.forEach((item, index) => {
    byCase.set(String(item.id), caseFeatures(item, { ...options, index, contextCases }));
  });
  return byCase;
}

// A counting set of features.  `add` returns only what was new, which is what
// the interesting queue keys on.
export class FeatureUniverse {
  constructor(counts = {}) {
    this.counts = new Map(Object.entries(counts));
  }

  get size() {
    return this.counts.size;
  }

  has(feature) {
    return this.counts.has(feature);
  }

  add(features) {
    const added = [];
    for (const feature of features) {
      const before = this.counts.get(feature) ?? 0;
      if (before === 0) added.push(feature);
      this.counts.set(feature, before + 1);
    }
    return added.sort();
  }

  toJSON() {
    return { version: 1, counts: Object.fromEntries([...this.counts.entries()].sort()) };
  }

  static fromJSON(value) {
    const counts = value && typeof value === 'object' ? value.counts : null;
    if (!counts || typeof counts !== 'object') return new FeatureUniverse();
    return new FeatureUniverse(counts);
  }
}
