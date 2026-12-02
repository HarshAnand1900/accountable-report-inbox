import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_POLICY, effectivePolicy, policyWithFees, tierFor } from './policy.ts';

// Harsh to write these. Names are the cases; bodies are yours.
test('no overrides returns the default policy', () => {
    assert.deepEqual(effectivePolicy(), DEFAULT_POLICY);
});

test('valid override (New fee 120) is accepted', () => {
  const p = effectivePolicy({
    tiers: { ...DEFAULT_POLICY.tiers, New: {feeCcd: 120, maxOpenReports: 1} },
  });
  assert.equal(p.tiers.New.feeCcd, 120);
  assert.equal(p.tiers.Trusted.feeCcd, DEFAULT_POLICY.tiers.Trusted.feeCcd);
});

test('project fees: must not rise with reputation, stay within 0..150, New and Trusted at least 50', () => {
  assert.equal(policyWithFees({ New: 120, Trusted: 50.5, Proven: 0 }).tiers.Trusted.feeCcd, 50.5);
  assert.throws(() => policyWithFees({ New: 60, Trusted: 70, Proven: 0 }), /must not rise/);
  assert.throws(() => policyWithFees({ New: 100, Trusted: 50, Proven: 60 }), /must not rise/);
  assert.throws(() => policyWithFees({ New: 151, Trusted: 50, Proven: 0 }), /between 0 and 150/);
  assert.throws(() => policyWithFees({ New: NaN, Trusted: 50, Proven: 0 }), /between 0 and 150/);
  assert.throws(() => policyWithFees({ New: 49, Trusted: 49, Proven: 0 }), /at least 50/);
});

test('bad override (New fee 0) throws', () => {
    assert.throws(() =>
        effectivePolicy({
         tiers: {...DEFAULT_POLICY.tiers, New: {feeCcd: 0, maxOpenReports: 1} },
        }),
    );
});

// tierFor cases. Thresholds for Trusted (3 valid) and Proven (10 valid) are proposed, not from the brief. Confirm or change.
const P = DEFAULT_POLICY;

test('fresh account is New', () => {
  assert.equal(tierFor({ validCount: 0, junkCount: 0 }, P), 'New');
});

test('2 valid reports is still New', () => {
  assert.equal(tierFor({ validCount: 2, junkCount: 0 }, P), 'New');
});

test('3 valid reports is Trusted', () => {
  assert.equal(tierFor({ validCount: 3, junkCount: 0 }, P), 'Trusted');
});

test('10 valid reports is Proven', () => {
  assert.equal(tierFor({ validCount: 10, junkCount: 0 }, P), 'Proven');
});

test('2 junk reports is not blocked yet', () => {
  assert.equal(tierFor({ validCount: 0, junkCount: 2 }, P), 'New');
});

test('3 junk and no valid is Blocked', () => {
  assert.equal(tierFor({ validCount: 0, junkCount: 3 }, P), 'Blocked');
});

test('3 junk but more valid than junk is not Blocked', () => {
  assert.equal(tierFor({ validCount: 5, junkCount: 3 }, P), 'Trusted');
});

// v2: a good name can't be spent on a burst of junk.
const tenValid = { validCount: 10, junkCount: 0 };

test('Proven with one recent junk drops to Trusted', () => {
  assert.equal(tierFor(tenValid, P, ['valid']), 'Proven');
  assert.equal(tierFor({ ...tenValid, junkCount: 1 }, P, ['junk', 'valid']), 'Trusted');
});

test('3 junk in the recent window blocks even a long good record', () => {
  assert.equal(tierFor({ validCount: 40, junkCount: 3 }, P, ['junk', 'junk', 'junk', 'valid']), 'Blocked');
});

test('old junk outside the recent window no longer blocks Proven', () => {
  const recent = Array(10).fill('valid');
  assert.equal(tierFor({ validCount: 20, junkCount: 1 }, P, [...recent, 'junk']), 'Proven');
});

test('duplicates count half toward blocking', () => {
  assert.equal(tierFor({ validCount: 0, junkCount: 0, duplicateCount: 4 }, P), 'New', '4 duplicates = 2 bad');
  assert.equal(tierFor({ validCount: 0, junkCount: 0, duplicateCount: 6 }, P), 'Blocked', '6 duplicates = 3 bad');
  assert.equal(tierFor({ validCount: 0, junkCount: 2, duplicateCount: 2 }, P), 'Blocked', '2 junk + 2 duplicates = 3 bad');
});

test('euro fees have their own defaults and limits', () => {
  assert.deepEqual(policyWithFees(null, 'EUR').tiers.New.feeCcd, 2);
  assert.equal(policyWithFees({ New: 5, Trusted: 1, Proven: 0 }, 'EUR').tiers.New.feeCcd, 5);
  assert.throws(() => policyWithFees({ New: 100, Trusted: 50, Proven: 0 }, 'EUR'), /between 0 and 10 EUR/);
  assert.throws(() => policyWithFees({ New: 0.2, Trusted: 0.1, Proven: 0 }, 'EUR'), /at least 0.5 EUR/);
  assert.equal(policyWithFees(null).tiers.New.feeCcd, 100, 'CCD stays the default');
});
