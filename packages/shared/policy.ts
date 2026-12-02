// Fee and spam rules for the report inbox.
// Numbers are testnet placeholders from the decisions log in CLAUDE.md (Nov 25).

export type Tier = 'Blocked' | 'New' | 'Trusted' | 'Proven';

export interface PaidTier {
  feeCcd: number;        // fee the reporter pays per report, in the project's currency (CCD, or the euro token)
  maxOpenReports: number; // how many reports can be waiting for a decision
}

export interface Policy {
  version: number;        // stored with every report, so old decisions stay explainable
  blockAfterJunk: number; // Blocked when bad >= this AND bad > valid, or bad >= this within the recent window
  recentWindow: number;   // how many of the owner's latest decisions count as "recent"
  trustedMinValid: number; // valid reports needed for Trusted (proposed, not from the brief)
  provenMinValid: number;  // valid reports needed for Proven (proposed, not from the brief)
  tiers: Record<'New' | 'Trusted' | 'Proven', PaidTier>;
}

// Limits a project cannot override past. Stops a maintainer from switching off the spam defense.
export const LIMITS = {
  paidFeeMin: 50,        // New and Trusted fees must be at least this (CCD); only Proven may be free
  newMaxOpenMax: 1,      // New can have at most this many open reports
  blockAfterJunkMax: 5,  // block threshold can be at most this
  feeMaxCcd: 150,        // no tier fee above this (stops typos like 5000)
};

export type FeeSettings = Record<'New' | 'Trusted' | 'Proven', number>;

// A project charges in CCD or in a euro token (a Protocol-Level Token such as EUDemo). Each has its own default fees
// and limits; everything else in the policy is the same. Both have 6 decimals, so amounts are stored the same way.
export type Currency = 'CCD' | 'EUR';
export const FEE_RULES: Record<Currency, { defaults: FeeSettings; paidFeeMin: number; feeMax: number }> = {
  CCD: { defaults: { New: 100, Trusted: 50, Proven: 0 }, paidFeeMin: LIMITS.paidFeeMin, feeMax: LIMITS.feeMaxCcd },
  EUR: { defaults: { New: 2, Trusted: 1, Proven: 0 }, paidFeeMin: 0.5, feeMax: 10 },
};

// A project's own fees (or its currency's defaults) on top of the default policy. Throws if they break the limits.
export const policyWithFees = (fees: FeeSettings | null, currency: Currency = 'CCD'): Policy => {
  const f = fees ?? FEE_RULES[currency].defaults;
  return effectivePolicy({
    tiers: {
      New: { ...DEFAULT_POLICY.tiers.New, feeCcd: f.New },
      Trusted: { ...DEFAULT_POLICY.tiers.Trusted, feeCcd: f.Trusted },
      Proven: { ...DEFAULT_POLICY.tiers.Proven, feeCcd: f.Proven },
    },
  }, currency);
};

export const DEFAULT_POLICY: Policy = {
  version: 3, // v3: Trusted/Proven fees need a current Concordium ID proof. v2: recent window, duplicates half, recent junk demotes Proven
  blockAfterJunk: 3,
  recentWindow: 10,
  trustedMinValid: 3,
  provenMinValid: 10,
  tiers: {
    New: { feeCcd: 100, maxOpenReports: 1 },
    Trusted: { feeCcd: 50, maxOpenReports: 5 },
    Proven: { feeCcd: 0, maxOpenReports: 10 },
  },
};

export function effectivePolicy(overrides: Partial<Policy> = {}, currency: Currency = 'CCD'): Policy {
  const { paidFeeMin, feeMax } = FEE_RULES[currency];
  const unit = currency === 'CCD' ? 'CCD' : 'EUR';
  const p: Policy = {
    ...DEFAULT_POLICY,
    ...overrides,
    tiers: { ...DEFAULT_POLICY.tiers, ...overrides.tiers },
  };

  for (const [tier, t] of Object.entries(p.tiers)) {
    if (!(Number.isFinite(t.feeCcd) && t.feeCcd >= 0 && t.feeCcd <= feeMax)) {
      throw new Error(`${tier} fee must be between 0 and ${feeMax} ${unit}, got ${t.feeCcd}`);
    }
  }
  // A better record must never cost more, or reputation stops being worth earning.
  if (p.tiers.Trusted.feeCcd > p.tiers.New.feeCcd || p.tiers.Proven.feeCcd > p.tiers.Trusted.feeCcd) {
    throw new Error('Fees must not rise with reputation: New ≥ Trusted ≥ Proven');
  }
  if (p.tiers.New.feeCcd < paidFeeMin || p.tiers.Trusted.feeCcd < paidFeeMin) {
    throw new Error(`New and Trusted fees must be at least ${paidFeeMin} ${unit}, got ${p.tiers.New.feeCcd} and ${p.tiers.Trusted.feeCcd}`);
  }
  if (p.tiers.New.maxOpenReports > LIMITS.newMaxOpenMax) {
    throw new Error(`New max open reports must be at most ${LIMITS.newMaxOpenMax}, got ${p.tiers.New.maxOpenReports}`);
  }
  if (p.blockAfterJunk > LIMITS.blockAfterJunkMax) {
    throw new Error(`Block after junk must be at most ${LIMITS.blockAfterJunkMax}, got ${p.blockAfterJunk}`);
  }

  return p;
}

// A duplicate wastes the maintainer's time too, but can be an honest race: it counts as half a junk toward blocking.
const bad = (junk: number, duplicate = 0) => junk + duplicate / 2;

// Decide the tier for one owner account. `recent` is the owner's latest decisions (newest first, at most
// policy.recentWindow), so a good name earned long ago can't be spent on a burst of free junk.
// Checked in order: Blocked, Proven, Trusted, else New.
export function tierFor(
  record: { validCount: number; junkCount: number; duplicateCount?: number },
  policy: Policy,
  recent: readonly string[] = [],
): Tier {
  const lifetimeBad = bad(record.junkCount, record.duplicateCount);
  const window = recent.slice(0, policy.recentWindow);
  const recentJunk = window.filter((d) => d === 'junk').length;
  const recentBad = bad(recentJunk, window.filter((d) => d === 'duplicate').length);
  if ((lifetimeBad >= policy.blockAfterJunk && lifetimeBad > record.validCount) || recentBad >= policy.blockAfterJunk) {
    return 'Blocked';
  }
  if (record.validCount >= policy.provenMinValid && recentJunk === 0) {
    return 'Proven';
  }
  if (record.validCount >= policy.trustedMinValid) {
    return 'Trusted';
  }
  return 'New';
}
