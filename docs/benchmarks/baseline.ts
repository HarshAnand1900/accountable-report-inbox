// Baseline table: the same slop bot against five inbox setups. A model, not a live run: the "our gate" rows use the real
// policy code (tierFor, DEFAULT_POLICY); the other setups are their published rules. The live red-team run
// (RED-TEAM.md) checks the gate row against the real inbox.
//   node docs/benchmarks/baseline.ts
//
// Scenario (one repo, one day):
// - A slop bot tries to send 100 junk reports, one every ~14 minutes. When refused for a reason a fresh account fixes,
//   it makes one (free on platforms without identity; on Concordium, another account under the same identity).
//   Budget: 1,000 CCD (about €2.30).
// - Maria marks every report in her queue junk, one hour after it arrives.
// - At the end of the day, Dev sends one real report (on our gate he has 3 valid reports and a current ID proof).
import { DEFAULT_POLICY, tierFor } from '../../packages/shared/policy.ts';

type Why = 'open' | 'blocked' | 'quota-reporter' | 'quota-repo' | 'budget';
type Report = { owner: string; person: string; at: number; junk: boolean };
type State = { queue: Report[]; decided: (Report & { decision: 'junk' | 'valid' })[]; now: number; spent: number };
interface Setup { name: string; feeFor(s: State, owner: string, person: string): number | Why; freshAccountHelps: Why[] }

const p = DEFAULT_POLICY;

// Our gate: real tiers. `byPerson`: the project's Require ID switch, so a ban and the open-report limit follow the person.
const gate = (byPerson: boolean): Setup => ({
  name: byPerson ? 'Our gate + Require ID (person-level bans)' : 'Our gate, default settings',
  freshAccountHelps: byPerson ? [] : ['open', 'blocked'],
  feeFor(s, owner, person) {
    const mine = (r: Report) => (byPerson ? r.person === person : r.owner === owner);
    const done = s.decided.filter(mine);
    const record = { validCount: done.filter((r) => r.decision === 'valid').length + (owner === 'dev' ? 3 : 0), junkCount: done.filter((r) => r.decision === 'junk').length };
    const tier = tierFor(record, p, done.map((r) => r.decision).reverse());
    if (tier === 'Blocked') return 'blocked';
    if (s.queue.filter(mine).length >= p.tiers[tier].maxOpenReports) return 'open';
    return p.tiers[tier].feeCcd;
  },
});

const setups: Setup[] = [
  { name: 'Open inbox (anyone, free)', freshAccountHelps: [], feeFor: () => 0 },
  {
    // GitHub private vulnerability reporting defaults: 5 a day per reporter per repo, 10 a day per repo from everyone.
    name: 'Rate limit only (GitHub private reporting defaults)', freshAccountHelps: ['quota-reporter'],
    feeFor: (s, owner) => {
      const today = [...s.queue, ...s.decided];
      if (today.length >= 10) return 'quota-repo';
      if (today.filter((r) => r.owner === owner).length >= 5) return 'quota-reporter';
      return 0;
    },
  },
  // A refundable fee, but no identity or reputation: fresh accounts are free and every one pays the same.
  { name: 'Fee only (100 CCD, no identity, no reputation)', freshAccountHelps: [], feeFor: () => p.tiers.New.feeCcd },
  gate(false),
  gate(true),
];

const BUDGET = 1000;
function run(setup: Setup, budget = BUDGET) {
  const s: State = { queue: [], decided: [], now: 0, spent: 0 };
  const decide = () => {
    for (const r of s.queue.filter((r) => s.now >= r.at + 60)) {
      s.queue.splice(s.queue.indexOf(r), 1);
      s.decided.push({ ...r, decision: r.junk ? 'junk' : 'valid' });
    }
  };
  let account = 1;
  let devFee = 0;
  const send = (owner: string, person: string, junk: boolean): boolean => {
    for (;;) {
      let fee = setup.feeFor(s, owner, person);
      if (typeof fee === 'number' && junk && s.spent + fee > budget) fee = 'budget';
      if (typeof fee === 'number') {
        if (junk) s.spent += fee; // junk fees are kept; a valid report's fee comes back
        else devFee = fee;
        s.queue.push({ owner, person, at: s.now, junk });
        return true;
      }
      if (!junk || !setup.freshAccountHelps.includes(fee)) return false;
      owner = `bot${++account}`; // the refusal was per account: try again from a fresh one
    }
  };
  let botAccount = 'bot1';
  for (let i = 0; i < 100; i++) {
    s.now = i * 14.4;
    decide();
    if (send(botAccount, 'spammer', true)) botAccount = s.queue.at(-1)!.owner;
  }
  s.now = 1440;
  decide();
  const devIn = send('dev', 'dev', false);
  const junkReached = s.queue.filter((r) => r.junk).length + s.decided.filter((r) => r.junk).length;
  return { setup: setup.name, junkReached, spammerPaidCcd: s.spent, devReportIn: devIn, devFee };
}

const rows = setups.map((x) => run(x));
const tenX = setups.map((x) => run(x, 10 * BUDGET).junkReached);
console.log('| Setup | Junk reaching Maria | Spammer paid (kept) | Junk with a 10× budget | Dev\'s real report |');
console.log('|---|---|---|---|---|');
rows.forEach((r, i) => console.log(`| ${r.setup} | ${r.junkReached} of 100 | ${r.spammerPaidCcd} CCD | ${tenX[i]} of 100 | ${r.devReportIn ? `gets in${r.devFee ? ` (${r.devFee} CCD fee, refunded)` : ''}` : '**refused**: the bot used up the quota'} |`));

// Self-check: the gate with Require ID stops at the block threshold, and the open inbox lets everything in.
import assert from 'node:assert/strict';
assert.equal(rows[0].junkReached, 100);
assert.equal(rows[4].junkReached, p.blockAfterJunk);
assert.equal(tenX[4], p.blockAfterJunk, 'person-level bans: more money buys no more junk');
assert.ok(rows.slice(3).every((r) => r.devReportIn));
