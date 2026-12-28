// Equivalence-modulo-inputs (EMI) variants for the expression probes.
//
// A variant is equivalent to the original only for one chosen runtime input:
// every subtree the interpreter never evaluates under that input is replaced
// by poison that would produce a different value, or abort, if it ever ran.
// The compiler cannot know which branch the input selects, so it must still
// compile the poisoned code correctly; a wrong value or an abort is a compiler
// candidate.  This is the black-box complement the expression lane lacked: the
// cross-backend and reference oracles both compare values, and a wrong result
// that every backend and the reference agree on stays invisible to them only
// when the variant is never generated.
//
// The independent interpreter is the check that a variant really is equivalent
// modulo its input: it must evaluate the variant to the original's value
// without ever reaching a trap.  A variant that fails that check is rejected,
// never emitted.
//
// Poison kinds:
//   expr   a random well-defined expression of the same type (it may read the
//          runtime parameters and contain loops, folds, closures and arrays)
//          whose canonical value differs from what the live branch produced in
//          that context.  This is the default for a dead site with an empty
//          environment, i.e. one that is not inside a loop, fold or closure
//          body, where the "live value" is unique.  It stresses the optimizer
//          on dead code that is not trivially a constant.
//   value  a literal of the same type whose canonical value differs from the
//          live value.  Fallback when no expression poison differs, and the
//          only kind in `value` mode.
//   trap   `abort("emi:<tag>")`.  Used whenever the live value is not unique
//          (repeated scopes), where a value poison could coincide with a live
//          value in some iteration and go unnoticed.

import { astHash, isWellDefinedAst } from './ast.mjs';
import { generatePoisonExpr } from './generator.mjs';
import { canonicalValue, evaluateExpr, wrapInt32 } from './interpreter.mjs';
import { classifyExecutionFailure } from './runner.mjs';

export const POISON_MODES = ['auto', 'trap', 'value'];

// Only these types have a canonical value, so only these can be poisoned with
// a literal or an expression.  A dead subtree of any other type (an array) is
// poisoned with a trap.
const SCALAR_POISON_TYPES = new Set(['int', 'bool', 'double', 'string']);

const INT_CANDIDATES = [1, -1, 2, -2, 0, 2147483647, -2147483648];
const DOUBLE_CANDIDATES = [1.0, -1.0, 2.0, 0.0, 0.5];

function valuePoison(type, liveValue) {
  const liveCanonical = canonicalValue(type, liveValue);
  switch (type) {
    case 'int': {
      for (const delta of INT_CANDIDATES) {
        const value = wrapInt32(liveValue + delta);
        if (canonicalValue('int', value) !== liveCanonical) {
          return { kind: 'lit', type, value };
        }
      }
      throw new Error('no distinct int poison value');
    }
    case 'bool':
      return { kind: 'lit', type, value: !liveValue };
    case 'double': {
      for (const delta of DOUBLE_CANDIDATES) {
        const value = liveValue + delta;
        if (!Number.isFinite(value)) continue;
        if (canonicalValue('double', value) !== liveCanonical) {
          return { kind: 'lit', type, value };
        }
      }
      throw new Error('no distinct double poison value');
    }
    case 'string':
      return { kind: 'lit', type, value: `${liveValue}!` };
    default:
      return null;
  }
}

function trapPoison(type, tag) {
  return { kind: 'trap', type, tag };
}

// A random expression poison that provably differs from the live value under
// this input.  Deterministic in `seedBase`; returns null when no attempt
// differs, and the caller falls back to the literal poison.
function exprPoison(type, liveValue, input, seedBase) {
  if (!SCALAR_POISON_TYPES.has(type)) return null;
  const liveCanonical = canonicalValue(type, liveValue);
  for (let attempt = 0; attempt < 4; attempt++) {
    const expr = generatePoisonExpr(type, seedBase + attempt * 7919, 2);
    if (!isWellDefinedAst(expr)) continue;
    let value;
    try {
      value = evaluateExpr(expr, {}, input);
    } catch {
      continue;
    }
    if (canonicalValue(type, value) !== liveCanonical) return expr;
  }
  return null;
}

function poisonSeed(ast, node, input) {
  const digest = astHash({ ast: astHash(ast), node: astHash(node), input });
  return Number.parseInt(digest.slice(0, 8), 16) >>> 0;
}

// Evaluate `ast` under `input` and report every subtree a branch decision
// skipped, together with the value the live side produced in that context.
// A node that is both visited and skipped is shared between a live and a dead
// position; it is reported separately and never poisoned.
export function collectDead(ast, input) {
  const visited = new Set();
  const dead = new Map();
  const shared = new Set();
  const observer = {
    visited(node) {
      visited.add(node);
    },
    skipped(node, liveValue, env) {
      if (dead.has(node) || shared.has(node)) return;
      if (visited.has(node)) {
        shared.add(node);
        dead.delete(node);
        return;
      }
      dead.set(node, { liveValue, inScope: Object.keys(env).length > 0 });
    },
  };
  const value = evaluateExpr(ast, {}, input, observer);
  // A node reported dead before it was later visited is shared after all.
  for (const node of [...dead.keys()]) {
    if (visited.has(node)) {
      dead.delete(node);
      shared.add(node);
    }
  }
  return { value, dead, shared };
}

function childKeys(node) {
  switch (node.kind) {
    case 'lit':
    case 'param':
    case 'var':
    case 'trap':
      return [];
    case 'int_bin':
    case 'dbl_bin':
    case 'concat':
    case 'and':
    case 'or':
    case 'cmp':
      return ['left', 'right'];
    case 'int_neg':
    case 'dbl_neg':
    case 'not':
    case 'str_len':
      return ['arg'];
    case 'if':
      return ['cond', 'then', 'else'];
    case 'arr_at':
      return ['array', 'index'];
    case 'arr_len':
      return ['array'];
    case 'arr_lit':
      return [];
    case 'arr_fold':
      return ['array', 'init', 'body'];
    case 'apply':
      return ['arg', 'body'];
    case 'loop':
      return ['init', 'bound', 'body'];
    default:
      throw new Error(`unknown AST node kind ${node.kind}`);
  }
}

// Rebuild `node`, substituting poison for every node in `replacements`.
// Unchanged subtrees keep their identity, so the result shares structure with
// the original and only the poisoned paths allocate.
function rebuild(node, replacements) {
  if (replacements.has(node)) {
    return replacements.get(node);
  }
  const keys = childKeys(node);
  let changed = false;
  const copy = { ...node };
  for (const key of keys) {
    const child = node[key];
    if (!child || typeof child !== 'object') continue;
    const next = rebuild(child, replacements);
    if (next !== child) {
      copy[key] = next;
      changed = true;
    }
  }
  if (Array.isArray(node.elems)) {
    const elems = node.elems.map(item => rebuild(item, replacements));
    if (elems.some((item, index) => item !== node.elems[index])) {
      copy.elems = elems;
      changed = true;
    }
  }
  return changed ? copy : node;
}

// Build one EMI variant of `ast` for `input`.
//   mode: 'auto' (expression poison in unique contexts, literal when no
//         expression differs, trap inside repeated scopes),
//         'trap' (always trap), 'value' (literal poison wherever a distinct
//         literal exists, including repeated scopes; weaker guarantee).
// Returns { ok: false, reason } when no dead code exists or when the
// interpreter does not confirm equivalence modulo the input.
export function buildEmiVariant(ast, type, input, options = {}) {
  const mode = options.mode ?? 'auto';
  if (!POISON_MODES.includes(mode)) {
    throw new Error(`unknown poison mode ${mode}`);
  }
  const { value, dead, shared } = collectDead(ast, input);
  const stats = {
    deadSites: dead.size,
    sharedSites: shared.size,
    exprPoison: 0,
    valuePoison: 0,
    trapPoison: 0,
  };
  if (dead.size === 0) {
    return { ok: false, reason: 'no_dead_code', stats };
  }
  const replacements = new Map();
  let index = 0;
  for (const [node, info] of dead) {
    index += 1;
    const tag = `${index}:${astHash(node).slice(0, 8)}`;
    // A dead subtree with no canonical value (an array) can only be trapped,
    // in every mode.
    const scalar = SCALAR_POISON_TYPES.has(node.type);
    const useTrap = mode === 'trap' || !scalar || (mode === 'auto' && info.inScope);
    if (useTrap) {
      replacements.set(node, trapPoison(node.type, tag));
      stats.trapPoison += 1;
    } else if (mode === 'auto') {
      const expr = exprPoison(node.type, info.liveValue, input,
        poisonSeed(ast, node, input));
      const literal = expr ? null : valuePoison(node.type, info.liveValue);
      if (expr) {
        replacements.set(node, expr);
        stats.exprPoison += 1;
      } else if (literal) {
        replacements.set(node, literal);
        stats.valuePoison += 1;
      } else {
        replacements.set(node, trapPoison(node.type, tag));
        stats.trapPoison += 1;
      }
    } else {
      const literal = valuePoison(node.type, info.liveValue);
      if (literal) {
        replacements.set(node, literal);
        stats.valuePoison += 1;
      } else {
        replacements.set(node, trapPoison(node.type, tag));
        stats.trapPoison += 1;
      }
    }
  }
  const variant = rebuild(ast, replacements);
  if (astHash(variant) === astHash(ast)) {
    return { ok: false, reason: 'unchanged', stats };
  }
  if (!isWellDefinedAst(variant)) {
    return { ok: false, reason: 'ill_defined', stats };
  }
  let variantValue;
  try {
    variantValue = evaluateExpr(variant, {}, input);
  } catch (error) {
    return {
      ok: false,
      reason: 'not_equivalent',
      detail: String(error?.message ?? error),
      stats,
    };
  }
  const expected = canonicalValue(type, value);
  if (canonicalValue(type, variantValue) !== expected) {
    return { ok: false, reason: 'not_equivalent', detail: 'value differs', stats };
  }
  return {
    ok: true,
    ast: variant,
    expected,
    stats,
    mode,
  };
}

// Negative control: a deliberately wrong variant that poisons a leaf the
// chosen input *does* evaluate.  The pilot keeps the original expectation for
// it, so a run that includes one must report a failure.  The leaf is chosen by
// the same observer that finds dead code, so it is live by construction.
export function buildFaultVariant(ast, type, input) {
  let live = null;
  const observer = {
    visited(node) {
      if (live === null && (node.kind === 'lit' || node.kind === 'param')) {
        live = node;
      }
    },
    skipped() {},
  };
  evaluateExpr(ast, {}, input, observer);
  if (live === null) {
    return { ok: false, reason: 'no_live_leaf' };
  }
  const variant = rebuild(ast, new Map([[live, trapPoison(live.type, 'fault')]]));
  return {
    ok: true,
    ast: variant,
    expected: canonicalValue(type, evaluateExpr(ast, {}, input)),
    stats: { deadSites: 0, sharedSites: 0, valuePoison: 0, trapPoison: 1 },
    mode: 'fault',
    fault: true,
  };
}

// Variants for one generated case: one per runtime input vector.
export function buildEmiVariants(item, options = {}) {
  return item.inputs.map((input, inputIndex) => {
    const built = buildEmiVariant(item.ast, item.type, input, options);
    if (!built.ok) {
      return {
        ok: false,
        inputIndex,
        reason: built.reason,
        detail: built.detail,
        stats: built.stats,
      };
    }
    return {
      ok: true,
      inputIndex,
      ast: built.ast,
      expected: built.expected,
      stats: built.stats,
      mode: built.mode,
    };
  });
}

export function summarizeEmi(cases, variants) {
  const summary = {
    cases: cases.length,
    inputs: 0,
    variants: 0,
    noDeadCode: 0,
    rejected: 0,
    deadSites: 0,
    sharedSites: 0,
    exprPoison: 0,
    valuePoison: 0,
    trapPoison: 0,
  };
  for (const perCase of variants) {
    for (const variant of perCase) {
      summary.inputs += 1;
      summary.deadSites += variant.stats?.deadSites ?? 0;
      summary.sharedSites += variant.stats?.sharedSites ?? 0;
      summary.exprPoison += variant.stats?.exprPoison ?? 0;
      summary.valuePoison += variant.stats?.valuePoison ?? 0;
      summary.trapPoison += variant.stats?.trapPoison ?? 0;
      if (variant.ok) {
        summary.variants += 1;
      } else if (variant.reason === 'no_dead_code') {
        summary.noDeadCode += 1;
      } else {
        summary.rejected += 1;
      }
    }
  }
  return summary;
}

// The site tag a trap poison prints when it is executed.
export function parseEmiTag(stderr) {
  const match = /emi:([0-9a-z]+)/.exec(String(stderr ?? ''));
  return match ? match[1] : null;
}

// `classifyExecutionFailure` plus the EMI reading.  When the program carried
// trap poison and died after linking, the abort is explained by dead code
// having been executed: everything else in an EMI program is well-defined and
// bounded.  Compile failures, link failures and timeouts are never
// reclassified, and not every backend prints the tag, so "trap poison present
// and the run died at runtime" is the signal and the tag is extra evidence.
export function classifyEmiFailure(stderr, message, options = {}) {
  const info = classifyExecutionFailure(stderr, message);
  const trapPoison = Number(options.trapPoison ?? 0) > 0;
  const emiTrap = trapPoison && !info.compileFailed &&
    info.classification !== 'timeout' &&
    info.stage !== 'link' && info.stage !== 'compile';
  return {
    ...info,
    classification: emiTrap ? 'emi_trap' : info.classification,
    emiTrap,
    emiTag: parseEmiTag(stderr),
  };
}

// Equivalence-modulo-inputs variants for every case and input vector.  Off
// unless `options.emi` is true, so the existing lane is unchanged by default.
// `options.injectFault` (case index or 'auto') is the negative control: it
// poisons a live leaf and keeps the original expectation, so the run must fail.
export function buildEmiForCases(cases, options) {
  if (options.emi !== true) return { enabled: false, summary: null, trapPoison: 0 };
  const mode = options.poison ?? 'auto';
  if (!POISON_MODES.includes(mode)) {
    throw new Error(`poison must be one of ${POISON_MODES.join(', ')}`);
  }
  const variants = cases.map(item => buildEmiVariants(item, { mode }));
  let injected = null;
  if (options.injectFault !== undefined) {
    const wanted = options.injectFault === 'auto' ? null : Number(options.injectFault);
    const candidates = wanted === null ? cases.map((_, index) => index) : [wanted];
    for (const index of candidates) {
      const item = cases[index];
      if (!item) throw new Error(`injectFault: no case ${index}`);
      const fault = buildFaultVariant(item.ast, item.type, item.inputs[0]);
      if (fault.ok) {
        variants[index][0] = { ...fault, inputIndex: 0 };
        injected = { caseIndex: index, inputIndex: 0 };
        break;
      }
      if (wanted !== null) throw new Error(`injectFault: case ${index} has no live leaf`);
    }
    if (injected === null) throw new Error('injectFault: no case has a live leaf');
  }
  cases.forEach((item, index) => {
    item.emi = variants[index];
  });
  const summary = { mode, ...summarizeEmi(cases, variants) };
  if (injected) summary.injected = injected;
  return { enabled: true, summary, trapPoison: summary.trapPoison, injected };
}
