// Positive and negative self-tests that do not require the MoonBit toolchain.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CATEGORIES,
  encJsonReference,
  encStrSet,
  encodeUtf16Hex,
  encodeUtf8Hex,
  generateCases,
  reference,
} from './cases.mjs';
import { buildProgram } from './emit.mjs';
import { run } from './index.mjs';
import {
  classifyExecutionError,
  judgeOutput,
} from './runner.mjs';

function expectedLines(rows) {
  return rows.map(row => `R ${row.id} ${row.expected}`).join('\n') + '\n';
}

function coreFailureHook(prefix = 'WRONG') {
  return args => {
    const lines = args.expectedRows.map((row, index) =>
      `R ${row.id} ${index === 0 ? `${prefix}_${row.expected}` : row.expected}`);
    const judged = judgeOutput(lines.join('\n'), args.expectedRows);
    return { ...judged, stdout: lines.join('\n') + '\n', stderr: '' };
  };
}

export async function runSelfTests() {
  const cases = [];
  const failures = [];
  let checks = 0;

  const check = (condition, message) => {
    checks += 1;
    if (!condition) throw new Error(message);
  };
  const eq = (actual, expected, message) => {
    check(actual === expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  };

  const groups = [
    ['deterministic-generation-and-coverage', async () => {
      const first = generateCases({ seed: 1214, count: 4, depth: 3 });
      const second = generateCases({ seed: 1214, count: 4, depth: 3 });
      const third = generateCases({ seed: 1215, count: 4, depth: 3 });
      const firstBuilt = buildProgram(first.cases);
      const secondBuilt = buildProgram(second.cases);
      const thirdBuilt = buildProgram(third.cases);
      eq(firstBuilt.source, secondBuilt.source, 'same seed must generate identical source');
      check(firstBuilt.source !== thirdBuilt.source, 'different seed must change generated source');
      eq(first.cases.length, CATEGORIES.length * 4, 'case count is categories * count');
      const ids = new Set();
      const counts = {};
      for (const item of first.cases) {
        check(!ids.has(item.id), `duplicate id ${item.id}`);
        ids.add(item.id);
        counts[item.category] = (counts[item.category] ?? 0) + 1;
        check(/^[\x21-\x7e]+$/.test(item.expected), `expected payload must be ASCII without spaces: ${item.id}`);
        check(item.code.some(line => line.includes('emit(')), `case ${item.id} must emit a record`);
      }
      for (const category of CATEGORIES) {
        eq(counts[category], 4, `category ${category} coverage count`);
      }
      const small = generateCases({ seed: 1214, count: 2, depth: 1 });
      const deep = generateCases({ seed: 1214, count: 2, depth: 5 });
      eq(small.cases.length, CATEGORIES.length * 2, 'count controls cases per category');
      check(buildProgram(small.cases).source !== buildProgram(deep.cases).source,
        'depth must affect generated source');
      let rejected = false;
      try {
        generateCases({ seed: 1, count: 0, depth: 1 });
      } catch {
        rejected = true;
      }
      check(rejected, 'generateCases must reject out-of-limit count');
    }],

    ['category-edge-coverage', async () => {
      const generated = generateCases({ seed: 1, count: 1, depth: 2 });
      const byId = Object.fromEntries(generated.cases.map(item => [item.id, item.expected]));
      check(byId['int_boundary.0'].includes('i32:-2147483648/2147483647') &&
        byId['int_boundary.0'].includes('u64:18446744073709551615/1'),
      'integer boundary edges must be asserted');
      check(byId['shift.0'].includes('i32:0/-1') && byId['shift.0'].includes('i64:0/-1'),
        'shift edges must be asserted');
      check(byId['numeric_conversion.0'].includes('special:0,0,0,0/') &&
        byId['numeric_conversion.0'].includes('reinterp:') &&
        byId['numeric_conversion.0'].includes('byte:'),
      'numeric conversions must include special values and bit reinterpretation');
      check(byId['slices.0'].includes('str:cl=2:00424e2d') &&
        byId['slices.0'].includes('get=N') && byId['slices.0'].includes('split='),
      'slice edges must cover surrogate snapping, None, and split_at');
      check(byId['unicode.0'].includes('chars:00000041,000000e9') &&
        byId['unicode.0'].includes('get:') && byId['unicode.0'].includes('rev:') &&
        byId['unicode.0'].includes(';utf8:') &&
        byId['unicode.0'].includes('decoded=') &&
        byId['unicode.0'].includes('roundtrip='),
      'unicode assertions must cover code points, code units, get_char, rev and UTF-8');
      check(byId['map_set.0'].includes('map:') && byId['map_set.0'].includes('set:') &&
        byId['map_set.0'].includes('eq='),
      'map/set assertions must cover map, set algebra, equality and cleanup');
      check(byId['sorting.0'].includes('ints:') && byId['sorting.0'].includes('stable:') &&
        byId['sorting.0'].includes('edge:[]/[7]/true'),
      'sort assertions must cover sort, stable ties and edge arrays');
      check(byId['regex.0'].includes('r0=') && byId['regex.0'].includes(';split=') &&
        byId['regex.0'].includes(';bad=err'),
      'regex assertions must cover execute/find/replace, split and compile error');
      check(byId['json.0'].includes('valid=true') && byId['json.0'].includes('rt=') &&
        byId['json.0'].includes('bv=false;bs=err'),
      'json assertions must cover parse, roundtrip and invalid input');
      check(byId['error_cleanup.0'].includes('start,d_try,after,d_outer') &&
        byId['error_cleanup.0'].includes('start,d_try,caught,d_outer') &&
        byId['error_cleanup.0'].includes('body,d3,d2,d1'),
      'error/cleanup assertions must cover propagation and defer order');
    }],

    ['independent-reference-positives', async () => {
      eq(encodeUtf16Hex('A😀'), '3:0041d83dde00', 'UTF-16 code unit encoding');
      eq(encodeUtf8Hex('Aé中🙂'), '41c3a9e4b8adf09f9982', 'UTF-8 byte encoding');
      eq(reference.hex32(0x1f642), '0001f642', '32-bit hex padding');
      eq(reference.doubleBitsHex(1), '3ff0000000000000', 'double bit encoding');
      eq(reference.doubleConversionsExpected(NaN), '0,0,0,0', 'NaN saturating conversions');
      eq(reference.doubleConversionsExpected(Infinity),
        '2147483647,4294967295,9223372036854775807,18446744073709551615',
        'positive infinity saturating conversions');
      eq(reference.doubleConversionsExpected(-Infinity),
        '-2147483648,0,-9223372036854775808,0',
        'negative infinity saturating conversions');
      eq(reference.doubleConversionsExpected(-42.75), '-42,0,-42,0', 'truncating negative conversion');
      eq(reference.doubleConversionsExpected(4294967296),
        '2147483647,4294967295,4294967296,4294967296',
        'boundary conversion values');
      const units = Array.from('ab😀cd', (_, i) => 'ab😀cd'.charCodeAt(i));
      eq(reference.clampedStringRange(units, 0, units.length, 0, 3).end, 2,
        'clamped string view snaps end before surrogate pair');
      eq(reference.clampedStringRange(units, 0, units.length, 3, 6).start, 4,
        'clamped string view snaps start after surrogate pair');
      eq(reference.getStringRange(units, 0, units.length, 0, 3), null,
        'get_view rejects split surrogate pair');
      const split = reference.splitAtString('ab😀cd', 3);
      eq(split[0], 'ab', 'split_at prefix snaps down');
      eq(split[1], '😀cd', 'split_at suffix keeps the straddling character');
      eq(encStrSet(['b', 'a']), '[a,b]', 'sorted set encoding');
      eq(encJsonReference([1, 'A']), 'a[n3ff0000000000000,s1:0041]',
        'canonical JSON encoding');
      const regexText = reference.regexReferenceScenario(
        { pattern: '([a-z]+)=([0-9]+)', groups: 2 },
        'xx aa=12 yy',
        1,
      );
      check(regexText.includes(`f=${encodeUtf16Hex('aa=12')}`),
        'regex reference find output');
      check(regexText.endsWith(`r=${encodeUtf16Hex('xx # yy')}`),
        'regex reference limited replacement');
    }],

    ['protocol-judge-positive-and-negative', async () => {
      const expectedRows = [
        { id: 'x.0', category: 'x', expected: 'a=1' },
        { id: 'x.1', category: 'x', expected: 'b=2' },
      ];
      const good = judgeOutput('R x.0 a=1\nR x.1 b=2\n', expectedRows);
      check(good.ok && good.checks === 2 && good.verified === 2 &&
        good.mismatched === 0 && good.inconclusiveCount === 0 &&
        good.all.length === 0,
      'matching output must pass');
      const wrong = judgeOutput('R x.0 a=9\nR x.1 b=2\n', expectedRows);
      check(!wrong.ok && wrong.mismatches.length === 1 &&
        wrong.mismatches[0].kind === 'value_mismatch' &&
        wrong.mismatches[0].clue === 'core' &&
        wrong.checks === 2 && wrong.verified === 2 &&
        wrong.mismatched === 1 && wrong.inconclusiveCount === 0,
      'wrong value is a verified core value_mismatch counted separately');
      const missing = judgeOutput('R x.1 b=2\n', expectedRows);
      check(!missing.ok && missing.missing.length === 1 &&
        missing.missing[0].clue === 'core' &&
        missing.checks === 1 && missing.verified === 1 &&
        missing.mismatched === 0 && missing.inconclusiveCount === 1,
      'missing row is excluded from verified and counted inconclusive');
      const duplicate = judgeOutput('R x.0 a=1\nR x.0 a=1\nR x.1 b=2\n', expectedRows);
      check(!duplicate.ok && duplicate.duplicate.length === 1 &&
        duplicate.duplicate[0].clue === 'core' &&
        duplicate.checks === 1 && duplicate.verified === 1 &&
        duplicate.mismatched === 0 && duplicate.inconclusiveCount === 1,
      'duplicate row is excluded from verified and counted inconclusive');
      const malformed = judgeOutput('R x.0 a=1\nbroken\nR x.1 b=2\n', expectedRows);
      check(!malformed.ok && malformed.malformed.length === 1 &&
        malformed.malformed[0].clue === 'core' &&
        malformed.checks === 2 && malformed.verified === 2 &&
        malformed.mismatched === 0 && malformed.inconclusiveCount === 1,
      'malformed line is separate, unverified and counted inconclusive');
      const unknown = judgeOutput('R x.0 a=1\nR x.1 b=2\nR z.9 q=0\n', expectedRows);
      check(!unknown.ok && unknown.unknown.length === 1 &&
        unknown.unknown[0].clue === 'core' &&
        unknown.checks === 2 && unknown.verified === 2 &&
        unknown.mismatched === 0 && unknown.inconclusiveCount === 1,
      'unknown row is excluded from verified and counted inconclusive');
    }],

    ['clue-classification-positive-and-negative', async () => {
      const ice = classifyExecutionError({
        stderr: 'Oops, the compiler has encountered an unexpected situation.\nThis is a bug in the compiler.',
        message: 'moon exited 1',
      });
      eq(ice.clue, 'toolchain', 'ICE clue');
      eq(ice.classification, 'toolchain_ice', 'ICE classification');
      const compile = classifyExecutionError({
        stderr: 'Error: [4015] Type mismatch\n',
        message: 'moon exited 1',
      });
      eq(compile.clue, 'toolchain', 'compile failure clue');
      eq(compile.classification, 'toolchain_compile', 'compile classification');
      const panic = classifyExecutionError({
        stderr: 'panicked at unreachable code',
        message: 'moon exited 134',
        signal: 'SIGABRT',
      });
      eq(panic.clue, 'runtime', 'runtime panic clue');
      eq(panic.classification, 'runtime_signal', 'signal classification');
      const timeout = classifyExecutionError({
        message: 'spawnSync moon ETIMEDOUT',
        errorCode: 'ETIMEDOUT',
      });
      eq(timeout.clue, 'runtime', 'timeout is a runtime clue');
      eq(timeout.classification, 'runtime_timeout', 'timeout classification');
      const missingTool = classifyExecutionError({
        message: 'spawnSync moon ENOENT',
        errorCode: 'ENOENT',
      });
      eq(missingTool.clue, 'toolchain', 'missing binary clue');
      eq(missingTool.classification, 'toolchain_missing', 'missing binary classification');
    }],

    ['api-defaults-four-backends-two-modes-success', async () => {
      const seen = [];
      const report = await run({
        seed: 11,
        count: 1,
        depth: 1,
        skipToolchain: true,
        runProgramHook: async args => {
          seen.push(`${args.config.target}/${args.config.mode}`);
          const judged = judgeOutput(expectedLines(args.expectedRows), args.expectedRows);
          return { ...judged, stdout: expectedLines(args.expectedRows), stderr: '' };
        },
      });
      check(report.ok, 'simulated success report must be ok');
      eq(seen.length, 8, 'default targets*modes must be 8 configs');
      const expectedLabels = [
        'wasm/debug', 'wasm/release',
        'wasm-gc/debug', 'wasm-gc/release',
        'js/debug', 'js/release',
        'native/debug', 'native/release',
      ];
      eq(seen.join(','), expectedLabels.join(','), 'default four backends and two modes order');
      eq(report.configs.total, 8, 'report config total');
      eq(report.configs.passed, 8, 'report passed configs');
      eq(report.checks, report.expectedRows, 'all expected rows verified');
      eq(report.metrics.generated, report.expectedRows, 'generated planned rows');
      eq(report.metrics.compiled, 8, 'all eight configs compiled');
      eq(report.metrics.executed, 8, 'all eight configs executed');
      eq(report.metrics.verified, report.expectedRows, 'all rows verified');
      eq(report.metrics.mismatched, 0, 'no mismatched rows on success');
      eq(report.metrics.compile_failed, 0, 'no compile failures on success');
      eq(report.metrics.inconclusive, 0, 'no inconclusive rows on success');
      eq(report.metrics.clueCounts.toolchain, 0, 'no toolchain clues on success');
      eq(report.metrics.clueCounts.core, 0, 'no core clues on success');
      eq(report.metrics.clueCounts.runtime, 0, 'no runtime clues on success');
      eq(report.corpus.saved.length, 0, 'success must not write corpus evidence');
    }],

    ['simulated-core-failure-and-corpus-dedupe', async () => {
      const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-stdlib-selftest-'));
      try {
        const options = {
          seed: 1,
          count: 1,
          depth: 1,
          targets: ['js'],
          modes: ['debug'],
          corpus: corpusDir,
          skipToolchain: true,
          runProgramHook: coreFailureHook('BAD'),
        };
        const first = await run(options);
        check(!first.ok, 'core mismatch must fail the run');
        eq(first.metrics.clueCounts.core, 1, 'core clue count');
        eq(first.failures.length, 1, 'one core failure');
        eq(first.failures[0].clue, 'core', 'failure clue');
        eq(first.failures[0].classification, 'core_value_mismatch', 'failure classification');
        eq(first.corpus.saved.length, 1, 'first failure saves evidence');
        eq(first.checks, first.cases, 'value mismatch still counts as verified');
        eq(first.metrics.checksCompleted, first.cases, 'verified checks on executed config');
        eq(first.metrics.generated, first.cases, 'generated planned rows for one config');
        eq(first.metrics.compiled, 1, 'core mismatch config compiled');
        eq(first.metrics.executed, 1, 'core mismatch config executed');
        eq(first.metrics.verified, first.cases, 'all uniquely observed rows verified');
        eq(first.metrics.mismatched, 1, 'value mismatch counted separately');
        eq(first.metrics.compile_failed, 0, 'no compile failure for core mismatch');
        eq(first.metrics.inconclusive, 0, 'no inconclusive rows for core mismatch');
        const dir = first.corpus.saved[0].path;
        for (const name of ['case.json', 'source.mbt', 'expected.json', 'stdout.log', 'stderr.log']) {
          check(existsSync(join(dir, name)), `saved evidence missing ${name}`);
        }
        const meta = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
        eq(meta.config.target, 'js', 'evidence config target');
        eq(meta.failures[0].clue, 'core', 'evidence clue');
        const second = await run(options);
        check(!second.ok, 'repeated failure remains failing');
        eq(second.corpus.saved.length, 0, 'repeated evidence is not saved again');
        eq(second.corpus.duplicates.length, 1, 'repeated evidence is deduplicated');
      } finally {
        rmSync(corpusDir, { recursive: true, force: true });
      }
    }],

    ['simulated-toolchain-and-runtime-failures', async () => {
      const toolchainError = {
        kind: 'execution_error',
        classification: 'toolchain_compile',
        clue: 'toolchain',
        message: 'moon exited 1',
        stderr: 'Error: [4015] simulated compile failure\n',
        stdout: '',
      };
      const toolchainRun = await run({
        seed: 2,
        count: 1,
        depth: 1,
        targets: ['js'],
        modes: ['debug'],
        corpus: false,
        skipToolchain: true,
        runProgramHook: args => ({
          ok: false,
          checks: 0,
          executionError: toolchainError,
          all: [toolchainError],
          mismatches: [],
          missing: [],
          duplicate: [],
          malformed: [],
          unknown: [],
          stdout: '',
          stderr: toolchainError.stderr,
        }),
      });
      check(!toolchainRun.ok && toolchainRun.metrics.clueCounts.toolchain === 1,
        'toolchain failure must be counted as toolchain clue');
      eq(toolchainRun.metrics.clueCounts.core, 0, 'no core clue for compile failure');
      eq(toolchainRun.failures[0].classification, 'toolchain_compile', 'toolchain failure class');
      eq(toolchainRun.checks, 0, 'compile failure verifies zero rows');
      eq(toolchainRun.metrics.generated, toolchainRun.cases, 'planned rows remain generated');
      eq(toolchainRun.metrics.compiled, 0, 'compile failure config not compiled');
      eq(toolchainRun.metrics.executed, 0, 'compile failure config not executed');
      eq(toolchainRun.metrics.verified, 0, 'compile failure verified zero rows');
      eq(toolchainRun.metrics.mismatched, 0, 'compile failure mismatched zero rows');
      eq(toolchainRun.metrics.compile_failed, 1, 'compile failed config count');
      eq(toolchainRun.metrics.inconclusive, 0, 'compile failure not counted inconclusive');

      const runtimeError = {
        kind: 'execution_error',
        classification: 'runtime_failure',
        clue: 'runtime',
        message: 'moon exited 134 (SIGABRT)',
        stderr: 'panicked at runtime\n',
        stdout: '',
      };
      const runtimeRun = await run({
        seed: 2,
        count: 1,
        depth: 1,
        targets: ['js'],
        modes: ['debug'],
        corpus: false,
        skipToolchain: true,
        runProgramHook: args => ({
          ok: false,
          checks: 0,
          executionError: runtimeError,
          all: [runtimeError],
          mismatches: [],
          missing: [],
          duplicate: [],
          malformed: [],
          unknown: [],
          stdout: '',
          stderr: runtimeError.stderr,
        }),
      });
      check(!runtimeRun.ok && runtimeRun.metrics.clueCounts.runtime === 1,
        'runtime failure must be counted as runtime clue');
      eq(runtimeRun.metrics.clueCounts.toolchain, 0, 'no toolchain clue for runtime failure');
      eq(runtimeRun.failures[0].classification, 'runtime_failure', 'runtime failure class');
      eq(runtimeRun.checks, 0, 'runtime failure verifies zero rows');
      eq(runtimeRun.metrics.generated, runtimeRun.cases, 'runtime failure keeps planned rows');
      eq(runtimeRun.metrics.compiled, 1, 'runtime failure config compiled');
      eq(runtimeRun.metrics.executed, 1, 'runtime failure config executed');
      eq(runtimeRun.metrics.verified, 0, 'runtime failure verified zero rows');
      eq(runtimeRun.metrics.mismatched, 0, 'runtime failure mismatched zero rows');
      eq(runtimeRun.metrics.compile_failed, 0, 'runtime failure is not compile failure');
      eq(runtimeRun.metrics.inconclusive, 1, 'runtime failure is inconclusive');
    }],

    ['unverified-protocol-negative-metrics', async () => {
      const report = await run({
        seed: 1,
        count: 1,
        depth: 1,
        targets: ['js'],
        modes: ['debug'],
        corpus: false,
        skipToolchain: true,
        runProgramHook: args => {
          const rows = args.expectedRows;
          const lines = [];
          lines.push(`R ${rows[0].id} ${rows[0].expected}`);
          lines.push(`R ${rows[0].id} ${rows[0].expected}`);
          lines.push('R malformed_line_without_payload_separator');
          for (let i = 2; i < rows.length; i++) {
            const payload = i === 3 ? `WRONG_${rows[i].expected}` : rows[i].expected;
            lines.push(`R ${rows[i].id} ${payload}`);
          }
          lines.push(`R unknown.row ${rows[0].expected}`);
          const text = lines.join('\n');
          return {
            ...judgeOutput(text, rows),
            stdout: text,
            stderr: '',
          };
        },
      });
      check(!report.ok, 'protocol anomalies must fail');
      eq(report.checks, report.cases - 2, 'only unique observed known IDs are verified');
      eq(report.metrics.generated, report.cases, 'planned row count');
      eq(report.metrics.compiled, 1, 'protocol anomaly config compiled');
      eq(report.metrics.executed, 1, 'protocol anomaly config executed');
      eq(report.metrics.verified, report.cases - 2, 'verified excludes missing and duplicate');
      eq(report.metrics.mismatched, 1, 'one surviving known row mismatched');
      eq(report.metrics.compile_failed, 0, 'no compile failure');
      eq(report.metrics.inconclusive, 4,
        'missing, duplicate, unknown, malformed are inconclusive');
      eq(report.failures.filter(item => item.kind === 'missing').length, 1, 'missing reported');
      eq(report.failures.filter(item => item.kind === 'duplicate').length, 1, 'duplicate reported');
      eq(report.failures.filter(item => item.kind === 'unknown').length, 1, 'unknown reported');
      eq(report.failures.filter(item => item.kind === 'malformed').length, 1, 'malformed reported');
      eq(report.failures.filter(item => item.kind === 'value_mismatch').length, 1,
        'mismatched reported separately');
    }],

    ['limit-and-invalid-options-negative', async () => {
      let called = false;
      const hook = async () => {
        called = true;
        return { ok: true, checks: 0, all: [] };
      };
      const zero = await run({
        seed: 1, count: 0, depth: 1, skipToolchain: true, runProgramHook: hook,
      });
      check(!zero.ok && zero.checks === 0 && zero.failures[0].kind === 'limit',
        'count=0 must be rejected without running probes');
      check(!called, 'limit rejection must not call run hook');
      eq(zero.failures[0].clue, 'toolchain', 'option limit clue');
      const deep = await run({
        seed: 1, count: 1, depth: 99, skipToolchain: true, runProgramHook: hook,
      });
      check(!deep.ok && deep.failures[0].kind === 'limit', 'depth=99 must be rejected');
      const badTarget = await run({
        seed: 1, count: 1, depth: 1, targets: ['bogus'], skipToolchain: true, runProgramHook: hook,
      });
      check(!badTarget.ok && badTarget.failures[0].kind === 'limit',
        'unknown target must be rejected');
      const badSeed = await run({
        seed: 'not-a-number', count: 1, depth: 1, skipToolchain: true, runProgramHook: hook,
      });
      check(!badSeed.ok && badSeed.failures[0].kind === 'limit',
        'non-finite seed must be rejected');
      check(!called, 'invalid options must not call run hook');
    }],
  ];

  for (const [name, fn] of groups) {
    try {
      await fn();
      cases.push({ name, ok: true });
    } catch (error) {
      failures.push({
        kind: 'self_test',
        case: name,
        message: error.message,
      });
      cases.push({ name, ok: false, message: error.message });
    }
  }

  return {
    ok: failures.length === 0,
    checks,
    failures,
    seed: 1,
    count: 0,
    depth: 0,
    metrics: {
      selfTestCases: cases.length,
      clueCounts: { toolchain: 0, core: 0, runtime: 0 },
      failureCounts: failures.length === 0 ? {} : { self_test: failures.length },
    },
    selfTest: { cases },
  };
}

async function main() {
  const report = await runSelfTests();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
