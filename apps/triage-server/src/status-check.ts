// Runs the read-only live checks (npm run check:live) and saves the result for the public /status page.
// Read-only: sends nothing on chain, moves no CCD. Run by a systemd timer on the server (docs/DEPLOY.md):
//   node apps/triage-server/src/status-check.ts
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { COMMIT } from './app.ts';

export type Check = { name: string; ok: boolean };
export type Run = { at: number; commit?: string; durationMs: number; passed: number; failed: number; checks: Check[] };

// Top-level TAP lines from node --test ("ok 3 - name" / "not ok 3 - name"); subtests are indented and skipped.
export function parseTap(tap: string): Check[] {
  return [...tap.matchAll(/^(not )?ok \d+ - (.+)$/gm)].map((m) => ({ name: m[2].trim(), ok: !m[1] }));
}

const root = new URL('../', import.meta.url);
const once = () => new Promise<{ checks: Check[]; ms: number }>((resolve) => {
  const t0 = Date.now();
  execFile(process.execPath, ['--test', '--test-reporter=tap', 'test/judges.live.ts', 'test/live.readonly.ts'],
    { cwd: fileURLToPath(root), timeout: 10 * 60_000, maxBuffer: 10 * 1024 * 1024 },
    (_err, stdout) => resolve({ checks: parseTap(String(stdout)), ms: Date.now() - t0 }));
});

if (import.meta.main) {
  let r = await once();
  // The public testnet node sometimes answers 502 for a moment: a failed run is tried once more before it shows red.
  if (!r.checks.length || r.checks.some((c) => !c.ok)) { await new Promise((ok) => setTimeout(ok, 60_000)); r = await once(); }
  const run: Run = { at: Date.now(), commit: COMMIT, durationMs: r.ms, passed: r.checks.filter((c) => c.ok).length, failed: r.checks.filter((c) => !c.ok).length, checks: r.checks };
  const dir = new URL('data/', root);
  await mkdir(dir, { recursive: true });
  const file = new URL('status.json', dir);
  const old = await readFile(file, 'utf8').then((s) => JSON.parse(s).runs as Run[], () => [] as Run[]);
  await writeFile(file, JSON.stringify({ runs: [run, ...old].slice(0, 60) }, null, 1));
  console.log(`${run.passed} passed, ${run.failed} failed, ${run.checks.length ? '' : 'no checks ran, '}${Math.round(run.durationMs / 1000)} s`);
  process.exitCode = run.failed || !run.checks.length ? 1 : 0;
}
