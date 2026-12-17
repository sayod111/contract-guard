import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze, examples, parseFixture } from './guard.mjs';

const { expected, events: [payment, cancel], observed, ...terms } = examples[0].input;
const renewal = { ...payment, id: 3, payment: 2, at: 31, until: 61 };
const refund = { ...examples[2].input.events[0], id: 4 };
const fixture = (events, options = {}) => ({ ...terms, events, ...options });
const run = (events, options) => analyze(fixture(events, options));
const has = (report, code) => report.findings.some(f => f.code === code);
const inDir = fileURLToPath(new URL('.', import.meta.url));
const cli = (args, input) => spawnSync(process.execPath, ['cli.mjs', ...args],
  { cwd: inDir, input, encoding: 'utf8', timeout: 4000, windowsHide: true });

test('same event and equivalent new envelope cannot add grants', () => {
  const r = run([payment, payment, { ...payment, id: 2 }]);
  assert.equal(r.status, 'PASS');
  assert.equal(r.grants, 1);
  assert.equal(r.counts.duplicates, 2);
  assert(has(r, 'SEMANTIC_REPLAY') && has(r, 'REDELIVERY'));
  const conflict = run([payment, { ...payment, amount: 1 }]);
  assert.equal(conflict.access, 'HOLD');
  assert(has(conflict, 'MUTATED_EVENT_ID'));
  const inconsistent = run([payment, { ...payment, id: 2, until: 30 }]);
  assert.equal(inconsistent.status, 'FAIL');
  assert(has(inconsistent, 'CONFLICTING_TRANSACTION'));
});

test('exact amount and currency gate issuance, no partial capture', () => {
  for (const change of [{ amount: 2499 }, { amount: 2501 }, { currency: 'EUR' }]) {
    const r = run([{ ...payment, ...change }]);
    assert.equal(r.status, 'FAIL');
    assert.equal(r.grants, 0);
    assert.equal(r.access, 'HOLD');
  }
});

test('period-end cancellation keeps access until the exclusive end', () => {
  for (const row of [[payment, cancel], [cancel, payment]]) {
    const a = run(row, { asOf: 30, expected });
    assert.equal(a.status, 'PASS');
    assert.equal(a.renewal, 'OFF');
    assert.equal(a.access, 'ACTIVE');
    assert.equal(a.grants, 1);
    assert.equal(run(row, { asOf: 31 }).access, 'EXPIRED');
  }
  const after = run([payment, cancel, renewal], { asOf: 40 });
  assert.equal(after.status, 'HOLD');
  assert.equal(after.grants, 1);
  assert(has(after, 'RENEWAL_AFTER_CANCEL'));
});

test('early reversal suppresses a late capture even across retries', () => {
  const r = run([refund, { ...refund, id: 8 }, payment, { ...payment, id: 9 }]);
  assert.equal(r.access, 'REVOKED');
  assert.equal(r.grants, 0);
  assert.equal(r.status, 'PASS');
  assert.equal(r.counts.duplicates, 2);
  assert.equal(run([refund]).status, 'HOLD');
  assert.equal(run([payment, { ...refund, amount: 30 }]).status, 'HOLD');
  assert.equal(run([payment, refund, payment]).access, 'REVOKED');
});

test('old refund does not undo a distinct paid renewal', () => {
  const r = run([payment, renewal, { ...refund, at: 33 }], { asOf: 41 });
  assert.equal(r.status, 'PASS');
  assert.equal(r.grants, 2);
  assert.equal(r.access, 'ACTIVE');
  const old = run([renewal, payment], { asOf: 34 });
  assert.equal(old.trace[1].decision, 'STALE');
  assert.equal(old.grants, 1);
  assert.equal(old.counts.outOfOrder, 1);
  const overlap = run([payment, { ...renewal, at: 30 }], { asOf: 31 });
  assert.equal(overlap.status, 'FAIL');
  assert.equal(overlap.grants, 1);
});

test('unreconciled dispute, failed vs captured conflict and unknown block issuance', () => {
  for (const type of ['disputed', 'unknown', 'failed']) {
    const r = run([{ ...cancel, type }, payment]);
    assert.equal(r.status, 'HOLD');
    assert.equal(r.grants, 0);
  }
  const failure = run([payment, { ...cancel, payment: 2, type: 'failed' }]);
  assert.equal(failure.grants, 1);
  assert.equal(failure.access, 'ACTIVE');
});

test('trace comparison detects handler error even with a correct final assertion', () => {
  const r = analyze(examples[1].input);
  assert.equal(r.status, 'FAIL');
  assert.equal(r.checks.expected, 'PASS');
  assert.equal(r.checks.observed, 'FAIL');
  assert(has(r, 'OBSERVED_GRANTS_MISMATCH'));
  const x = run([payment, cancel], { observed: [
    { ...expected, renewal: 'UNSPECIFIED' }, { ...expected, access: 'REVOKED' }
  ] });
  assert(has(x, 'OBSERVED_ACCESS_MISMATCH'));
  assert.equal(x.findings[0].event, 2);
  assert.equal(x.checks.expected, 'NOT_CHECKED');
  assert.equal(run([payment], { expected }).checks.expected, 'FAIL');
});

test('no raw input values, exception text or unknown fields in result', () => {
  const marker = 'synthetic_canary_89422';
  for (const input of [fixture([payment], { marker }), fixture([{ ...payment, id: marker }]),
    fixture([{ ...payment, type: marker }]), '{"' + marker + '":1}', '{"__proto__":' + marker + '}',
    fixture([payment], { expected: { ...expected, access: marker } })]) {
    const r = analyze(input);
    assert.equal(r.status, 'INVALID');
    assert(!JSON.stringify(r).includes(marker));
  }
  const good = analyze(fixture([{ ...payment, id: 929217, payment: 854381, amount: 133737, currency: 'CAD' }],
    { price: 133737, currency: 'CAD' }));
  assert.equal(good.status, 'PASS');
  assert(!/929217|854381|133737|CAD/.test(JSON.stringify(good)));
});

test('wire grammar rejects duplicate keys, rounding, unknown shape, excess depth and oversize', () => {
  const raw = JSON.stringify(fixture([payment]));
  for (const bad of [raw.replace('"price":', '"price":1,"pr\\u0069ce":'),
    raw.replace('2500', '2500.0000000000000000001'), raw.replace('2500', '25e2'),
    raw.replace('2500', '02500'), raw.replace('2500', 'true'), raw.replace('2500', '9999999999999999'),
    raw + '{}', '['.repeat(10000), ' '.repeat(65537), ' '.repeat(65530) + '"🙈🙈"',
    JSON.stringify(fixture(Array(129).fill(payment))), JSON.stringify(fixture([])),
    JSON.stringify(fixture([payment], { observed: [] })), JSON.stringify(fixture([{ ...payment, at: 21 }]))]) {
    assert.equal(analyze(bad).status, 'INVALID');
    assert.throws(() => parseFixture(bad), TypeError);
  }
  const r = analyze(JSON.stringify(fixture(Array(128).fill(payment))));
  assert.equal(r.counts.duplicates, 127);
  assert.equal(r.status, 'PASS');
});

test('the same fixture yields identical redacted checks in CLI and SDK', () => {
  for (let i = 0; i < examples.length; ++i) {
    const raw = JSON.stringify(examples[i].input);
    const report = analyze(raw);
    assert.deepEqual(analyze(parseFixture(raw)), report);
    assert.deepEqual(analyze(examples[i].input), report);
    const out = cli(['-'], raw);
    assert.equal(out.status, [0, 1, 0, 1][i]);
    assert.equal(out.stderr, '');
    assert.deepEqual(JSON.parse(out.stdout), report);
  }
  assert.equal(cli(['-'], Buffer.of(255)).status, 2);
  assert.equal(cli(['-'], 'a'.repeat(65537)).status, 2);
  assert.equal(cli(['package.json']).status, 2);
  assert.deepEqual(JSON.parse(cli(['--example', '1']).stdout), examples[0].input);
  assert.equal(readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8').includes('fetch('), false);
});

test('strict CI mode never blesses an unobserved integration', () => {
  const noTrace = fixture([payment, cancel], { expected });
  const noFinal = fixture([payment, cancel], { observed });
  const full = examples[0].input;
  assert.equal(analyze(noTrace).status, 'PASS');
  assert(has(analyze(noTrace, { ci: true }), 'CI_REQUIRES_OBSERVED'));
  assert(has(analyze(noFinal, { ci: true }), 'CI_REQUIRES_EXPECTED'));
  assert.equal(cli(['--ci', '-'], JSON.stringify(noTrace)).status, 1);
  assert.equal(cli(['--ci', '-'], JSON.stringify(full)).status, 0);
  assert.equal(cli(['--ci', '--help']).status, 2);
});

test('one overlap finding per payment bounds the evidence size', () => {
  const rows = Array.from({ length: 128 }, (_, i) => ({ ...payment, id: i + 1, payment: i + 1 }));
  const evidence = run(rows);
  assert.equal(evidence.grants, 1);
  assert.equal(evidence.findings.length, 127);
});
