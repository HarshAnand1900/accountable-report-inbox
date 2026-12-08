// SARIF → one report: severity from CodeQL's security-severity or the SARIF level, filtering, size limits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportProblem } from '../../../packages/shared/submission.ts';
import { sarifToReport } from '../src/sarif.ts';

// Shaped like CodeQL's output: rules carry security-severity and tags, results point at them by index.
const codeql = {
  version: '2.1.0',
  runs: [{
    tool: { driver: { name: 'CodeQL', semanticVersion: '2.19.0', rules: [
      { id: 'js/sql-injection', properties: { 'security-severity': '8.8', tags: ['security', 'external/cwe/cwe-089'] } },
      { id: 'js/unused-local-variable', properties: { tags: ['maintainability'] }, defaultConfiguration: { level: 'note' } },
      { id: 'js/path-injection', properties: { 'security-severity': '7.5', tags: ['security'] } },
    ] } },
    results: [
      { ruleId: 'js/unused-local-variable', ruleIndex: 1, message: { text: 'Unused variable x.' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/a.js' }, region: { startLine: 3 } } }] },
      { ruleId: 'js/path-injection', ruleIndex: 2, message: { text: 'This path depends on a user-provided value.' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/files.js' }, region: { startLine: 40 } } }] },
      { ruleId: 'js/sql-injection', ruleIndex: 0, message: { text: 'This query string depends on a\n user-provided value.' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/db.js' }, region: { startLine: 12 } } }] },
    ],
  }],
};

// Shaped like Semgrep's: no security-severity, level on the result, rule found by id.
const semgrep = {
  version: '2.1.0',
  runs: [{
    tool: { driver: { name: 'Semgrep OSS', semanticVersion: '1.90.0', rules: [{ id: 'python.lang.security.audit.eval-detected', properties: { tags: ['security', 'CWE-95'] } }] } },
    results: [{ ruleId: 'python.lang.security.audit.eval-detected', level: 'error', message: { text: 'Detected eval.' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'app.py' }, region: { startLine: 7 } } }] }],
  }],
};

test('CodeQL: high findings bundled into one valid security report, worst first, lower ones left out', () => {
  const r = sarifToReport(codeql, { source: 'https://github.com/o/r/commit/abc', ref: 'https://github.com/o/r/commit/abc' })!;
  assert.equal(reportProblem(r), null);
  assert.equal(r.kind, 'security');
  assert.equal(r.severity, 'high');
  assert.equal(r.title, 'CodeQL 2.19.0: js/sql-injection at src/db.js:12 (+1 more)');
  assert.match(r.description, /2 finding\(s\) from CodeQL 2\.19\.0 at or above high severity \(1 lower ones left out\)/);
  assert.ok(r.description.indexOf('js/sql-injection') < r.description.indexOf('js/path-injection'));
  assert.match(r.description, /depends on a user-provided value\./, 'whitespace folded');
  assert.ok(!r.description.includes('unused'));
  assert.equal(r.ref, 'https://github.com/o/r/commit/abc');
});

test('Semgrep: severity from the SARIF level', () => {
  const r = sarifToReport(semgrep)!;
  assert.deepEqual([r.kind, r.severity, reportProblem(r)], ['security', 'high', null]);
});

test('nothing at or above the minimum: no report, so nothing is paid', () => {
  assert.equal(sarifToReport(codeql, { minSeverity: 'critical' }), null);
  assert.equal(sarifToReport({ runs: [{ tool: { driver: { name: 'x' } }, results: [] }] }), null);
  assert.equal(sarifToReport({}), null);
});

test('a non-security tool gives a bug report; a bad minimum is refused', () => {
  const lint = { runs: [{ tool: { driver: { name: 'lint' } }, results: [{ ruleId: 'r', level: 'warning', message: { text: 'm' } }] }] };
  const r = sarifToReport(lint, { minSeverity: 'low' })!;
  assert.deepEqual([r.kind, r.severity, reportProblem(r)], ['bug', 'medium', null]);
  assert.throws(() => sarifToReport(lint, { minSeverity: 'urgent' as never }));
});

test('thousands of findings still fit the size limits', () => {
  const big = structuredClone(semgrep);
  big.runs[0].results = Array.from({ length: 5000 }, (_, i) => ({ ...semgrep.runs[0].results[0], message: { text: `Detected eval number ${i}.` } }));
  const r = sarifToReport(big)!;
  assert.equal(reportProblem(r), null);
  assert.match(r.description, /\.\.\.and \d+ more$/);
});

test('break-it: hostile SARIF (huge tool name, huge source, odd scores, junk shapes) still gives a report the inbox accepts', () => {
  const big = 'x'.repeat(30_000);
  const sarif = { runs: [{ tool: { driver: { name: big, version: big } }, results: [
    { ruleId: big, level: 'error', message: { text: big }, locations: [{ physicalLocation: { artifactLocation: { uri: big }, region: { startLine: 1 } } }] },
    { ruleId: 'nan', properties: { 'security-severity': 'abc' }, level: 'error' },
    null, 42, { ruleIndex: 999 },
  ] }, null, { results: 'nope' }] };
  const r = sarifToReport(sarif, { source: big, ref: 'https://github.com/a/b/pull/1' })!;
  assert.ok(r, 'findings at error level are high');
  assert.equal(reportProblem(r), null, 'the inbox would accept it (no 400 after the scan)');
  assert.equal(sarifToReport({ runs: 'nope' }), null);
  assert.equal(sarifToReport(null), null);
});
