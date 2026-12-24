// Measured structural and semantic coverage features for generated expressions.

import { SCALAR_TYPES, astSize, featuresOf } from '../expr/ast.mjs';
import { CONTEXT_KINDS, transformInput } from '../expr/contexts.mjs';
import { canonicalValue, evaluateExpr } from '../expr/interpreter.mjs';

export const REQUIRED_EXPR_FEATURES = ['array', 'closure', 'generic', 'loop', 'param'];
export const REQUIRED_EXPR_TYPES = ['int', 'bool', 'double', 'string'];

function intClass(value) {
  const n = Number(value);
  if (n === 0) return 'zero';
  if (n < 0) return 'negative';
  return 'positive';
}

function doubleClass(value) {
  if (Number.isNaN(value)) return 'nan';
  if (Object.is(value, -0)) return 'negzero';
  if (value === 0) return 'zero';
  if (value < 0) return 'negative';
  return 'positive';
}

function stringClass(value) {
  const text = String(value);
  if (text.length === 0) return 'empty';
  const nonAscii = /[^\x00-\x7f]/.test(text);
  const control = /[\x00-\x1f]/.test(text);
  if (nonAscii) return 'nonascii';
  if (control) return 'control';
  return 'ascii';
}

function classifyValue(type, value) {
  switch (type) {
    case 'int': return intClass(value);
    case 'bool': return value ? 'true' : 'false';
    case 'double': return doubleClass(value);
    case 'string': return stringClass(value);
    default: return 'unknown';
  }
}

function classifyLiteral(node, add) {
  if (node.type === 'int') {
    const n = node.value;
    add(`expr:lit:int:${intClass(n)}`);
    if (n === -2147483648) add('expr:lit:int:min');
    if (n === 2147483647) add('expr:lit:int:max');
  } else if (node.type === 'double') {
    add(`expr:lit:double:${doubleClass(node.value)}`);
  } else if (node.type === 'string') {
    add(`expr:lit:string:${stringClass(node.value)}`);
  } else if (node.type === 'bool') {
    add(`expr:lit:bool:${node.value ? 'true' : 'false'}`);
  }
}

function collectStructure(node, profile) {
  if (!node || typeof node !== 'object') return;
  const { kinds, ops, literals } = profile;
  if (node.kind) {
    kinds.add(node.kind);
    if (node.type) profile.types.add(node.type);
  }
  if ((node.kind === 'int_bin' || node.kind === 'dbl_bin') && node.op) {
    ops.add(`${node.kind}:${node.op}`);
  }
  if (node.kind === 'cmp' && node.op) ops.add(`cmp:${node.op}`);
  if (node.kind === 'lit') {
    const entry = `${node.type}:${node.value === undefined ? '' : String(node.value)}`;
    literals.add(entry);
    classifyLiteral(node, value => profile.features.add(value));
  }
  if (node.kind === 'arr_lit' && Array.isArray(node.elems)) {
    profile.literals.add(`array_length:${node.elems.length}`);
  }
  for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
    'index', 'init', 'bound', 'body']) {
    if (node[key]) collectStructure(node[key], profile);
  }
  if (Array.isArray(node.elems)) {
    for (const elem of node.elems) collectStructure(elem, profile);
  }
}

// Pure interpreter profiling: no compiler or backend is consulted, so this is
// deterministic and cheap enough to run for every candidate seed.
export function profileExpressionCase(item) {
  const features = new Set();
  const profile = {
    kinds: new Set(),
    ops: new Set(),
    literals: new Set(),
    types: new Set(),
    features,
  };
  features.add(`expr:type:${item.type}`);
  features.add(`expr:feature:${item.feature}`);
  for (const name of featuresOf(item.ast)) {
    features.add(`expr:feature:${name}`);
  }
  collectStructure(item.ast, profile);
  for (const kind of profile.kinds) features.add(`expr:ast:${kind}`);
  for (const op of profile.ops) features.add(`expr:op:${op}`);

  const outcomes = [];
  for (const input of item.inputs) {
    const value = evaluateExpr(item.ast, {}, input);
    const cls = classifyValue(item.type, value);
    outcomes.push(cls);
    features.add(`expr:semantic:${item.type}:${cls}`);
    features.add(`expr:semantic:${item.type}:input:${input.p_b ? 'T' : 'F'}`);
  }
  const contexts = [];
  const firstInput = item.inputs[0];
  for (const kind of CONTEXT_KINDS) {
    const transformed = transformInput(kind, firstInput);
    const value = evaluateExpr(item.ast, {}, transformed);
    const cls = classifyValue(item.type, value);
    contexts.push({ kind, outcome: cls });
    features.add(`expr:context:${kind}`);
    features.add(`expr:context:${kind}:${item.type}:${cls}`);
  }
  const size = astSize(item.ast);
  if (size <= 8) features.add('expr:size:small');
  else if (size <= 24) features.add('expr:size:medium');
  else features.add('expr:size:large');

  return {
    features: [...features].sort(),
    structure: {
      type: item.type,
      feature: item.feature,
      kind: item.ast?.kind ?? 'unknown',
      kinds: [...profile.kinds].sort(),
      ops: [...profile.ops].sort(),
      literals: [...profile.literals].sort(),
      languageFeatures: [...featuresOf(item.ast)].sort(),
    },
    semantic: {
      outcomes,
      contexts,
      measuredBy: 'expr/interpreter.mjs',
    },
    size,
  };
}

export function profileGeneratedCases(cases) {
  const union = new Set();
  const typeCounts = {};
  const featureCounts = {};
  const caseProfiles = [];
  for (const item of cases) {
    const profiled = profileExpressionCase(item);
    caseProfiles.push(profiled);
    typeCounts[item.type] = (typeCounts[item.type] ?? 0) + 1;
    for (const name of profiled.structure.languageFeatures) {
      featureCounts[name] = (featureCounts[name] ?? 0) + 1;
    }
    for (const feature of profiled.features) union.add(feature);
  }
  const missingTypes = REQUIRED_EXPR_TYPES.filter(type => !typeCounts[type]);
  const missingFeatures = REQUIRED_EXPR_FEATURES.filter(name => !featureCounts[name]);
  return {
    features: [...union].sort(),
    typeCounts,
    featureCounts,
    missingTypes,
    missingFeatures,
    caseProfiles,
    complete: missingTypes.length === 0 && missingFeatures.length === 0 &&
      SCALAR_TYPES.every(type => typeCounts[type] > 0),
  };
}

export function semanticFeatureKeys(features) {
  return features.filter(feature =>
    feature.startsWith('expr:semantic:') || feature.startsWith('expr:context:'));
}
