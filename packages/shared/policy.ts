// Fee and spam rules for the report inbox.
// Numbers are testnet placeholders from the decisions log in CLAUDE.md (Nov 25).

export type Tier = 'Blocked' | 'New' | 'Trusted' | 'Proven';

export interface PaidTier {
  feeCcd: number;        // fee the reporter pays per report
  maxOpenReports: number; // how many reports can be waiting for a decision
}

export interface Policy {
  version: number;       // stored with every report, so old decisions stay explainable
  blockAfterJunk: number; // Blocked when junk >= this AND junk > valid
  tiers: Record<'New' | 'Trusted' | 'Proven', PaidTier>;
}

// Limits a project cannot override past. Stops a maintainer from switching off the spam defense.
export const LIMITS = {
  newFeeMin: 1,          // New fee must be at least this
  newMaxOpenMax: 1,      // New can have at most this many open reports
  blockAfterJunkMax: 5,  // block threshold can be at most this
};

export const DEFAULT_POLICY: Policy = {
  version: 1,
  blockAfterJunk: 3,
  tiers: {
    New: { feeCcd: 5, maxOpenReports: 1 },
    Trusted: { feeCcd: 2, maxOpenReports: 5 },
    Proven: { feeCcd: 0, maxOpenReports: 10 },
  },
};

// Harsh to write: merge overrides into DEFAULT_POLICY, then reject values outside LIMITS.
// Should throw on a bad override (e.g. New fee 0).
export function effectivePolicy(overrides: Partial<Policy> = {}): Policy {
  throw new Error('TODO: effectivePolicy not written yet');
}

// Harsh to write: decide the tier for one owner account from its record.
// Blocked first, then New / Trusted / Proven by track record (see the brief).
export function tierFor(record: { validCount: number; junkCount: number }, policy: Policy): Tier {
  throw new Error('TODO: tierFor not written yet');
}
