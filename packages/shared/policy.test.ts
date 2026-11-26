import { test } from 'node:test';
import { DEFAULT_POLICY, effectivePolicy } from './policy.ts';

// Harsh to write these. Names are the cases; bodies are yours.
test('no overrides returns the default policy', { todo: true }, () => {});
test('valid override (New fee 3) is accepted', { todo: true }, () => {});
test('bad override (New fee 0) throws', { todo: true }, () => {});

// Keeps the imports used until the tests are written.
void DEFAULT_POLICY;
void effectivePolicy;
