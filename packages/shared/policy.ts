// Fee and spam rules for the report inbox.
// Numbers are testnet placeholders from the decisions log in CLAUDE.md (Nov 25).

export type Tier = 'Blocked' | 'New' | 'Trusted' | 'Proven';

export interface PaidTier {
  feeCcd: number;        // fee the reporter pays per report
  maxOpenReports: number; // how many reports can be waiting for a decision
}

export interface Policy {
  version: number;        // stored with every report, so old decisions stay explainable
  blockAfterJunk: number; // Blocked when junk >= this AND junk > valid
  trustedMinValid: number; // valid reports needed for Trusted (proposed, not from the brief)
  provenMinValid: number;  // valid reports needed for Proven (proposed, not from the brief)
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
  trustedMinValid: 3,
  provenMinValid: 10,
  tiers: {
    New: { feeCcd: 5, maxOpenReports: 1 },
    Trusted: { feeCcd: 2, maxOpenReports: 5 },
    Proven: { feeCcd: 0, maxOpenReports: 10 },
  },
};

export function effectivePolicy(overrides: Partial<Policy> = {}): Policy {
  const p: Policy = {
    ...DEFAULT_POLICY,
    ...overrides,
    tiers: { ...DEFAULT_POLICY.tiers, ...overrides.tiers },
  };

  if (p.tiers.New.feeCcd < LIMITS.newFeeMin) {
    throw new Error(`New fee must be at least ${LIMITS.newFeeMin}, got ${p.tiers.New.feeCcd}`);
  }
  if (p.tiers.New.maxOpenReports > LIMITS.newMaxOpenMax) {
    throw new Error(`New max open reports must be at most ${LIMITS.newMaxOpenMax}, got ${p.tiers.New.maxOpenReports}`);
  }
  if (p.blockAfterJunk > LIMITS.blockAfterJunkMax) {
    throw new Error(`Block after junk must be at most ${LIMITS.blockAfterJunkMax}, got ${p.blockAfterJunk}`);
  }

  return p;
}

// Decide the tier for one owner account from its record. Checked in order: Blocked, Proven, Trusted, else New.
export function tierFor(record: { validCount: number; junkCount: number }, policy: Policy): Tier {
  if (record.junkCount >= policy.blockAfterJunk && record.junkCount > record.validCount) {
    return 'Blocked';
  }
  if (record.validCount >= policy.provenMinValid) {
    return 'Proven';
  }
  if (record.validCount >= policy.trustedMinValid) {
    return 'Trusted';
  }
  return 'New';
}
