// The browser scripts aren't run by the other tests: a syntax error there would blank the live app unnoticed.
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Script } from 'node:vm';

const dir = new URL('../src/web/', import.meta.url);
for (const f of readdirSync(dir).filter((n) => n.endsWith('.js')))
  test(`web/${f} parses`, () => void new Script(readFileSync(new URL(f, dir), 'utf8'), { filename: f }));
