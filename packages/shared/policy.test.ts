import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_POLICY, effectivePolicy, tierFor } from './policy.ts';

// Harsh to write these. Names are the cases; bodies are yours.
test('no overrides returns the default policy', () => {
    assert.deepEqual(effectivePolicy(), DEFAULT_POLICY);
});

test('valid override (New fee 3) is accepted', () => {
  const p = effectivePolicy({
    tiers: { ...DEFAULT_POLICY.tiers, New: {feeCcd: 3, maxOpenReports: 1} },
  });
  assert.equal(p.tiers.New.feeCcd, 3);
  assert.equal(p.tiers.Trusted.feeCcd, DEFAULT_POLICY.tiers.Trusted.feeCcd);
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
