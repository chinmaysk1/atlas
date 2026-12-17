// Model tiers: which Claude model a job run uses. light/medium/high map to model aliases from the
// environment (RUNNER_MODEL_LIGHT/MEDIUM/HIGH, default haiku/sonnet/opus; aliases track the latest models).
// RUNNER_CLAUDE_MODEL, when set, overrides every tier. The rules live here, in one place:
//   assets  high always (3D design)
//   extract medium (Sonnet) always, even for a big batch or after an error (the user's call)
//   links   medium; light for <= 3 changed items; high for >= 25
//   canvas  light; medium for > 8 new items to place
//   describe light (Haiku reads a picture fine); medium for > 10 files in one run
//   tune    medium (Sonnet) at effort high; one tier up (Opus) after an errored run
//   tune-revise medium (Sonnet) at effort medium, always (the user is waiting)
//   summaries (a step of the links job) light; medium for > 10 nodes
//   escalation: if the job's previous run ended `error` (not limited/idle), one tier up (max high).
import type { JobName } from './config';
import type { JobResult } from './status';

export const TIERS = ['light', 'medium', 'high'] as const;
export type Tier = (typeof TIERS)[number];
export type TierModels = Record<Tier, string>;

export const DEFAULT_TIER_MODELS: TierModels = { light: 'haiku', medium: 'sonnet', high: 'opus' };

export function baseTier(job: JobName, size = 0): Tier {
  switch (job) {
    case 'assets':
      return 'high';
    case 'extract':
      return 'medium';
    case 'links':
      return size >= 25 ? 'high' : size <= 3 ? 'light' : 'medium';
    case 'canvas':
      return size > 8 ? 'medium' : 'light';
    case 'describe':
      return size > 10 ? 'medium' : 'light';
    case 'tune':
    case 'tune-revise':
      return 'medium';
  }
}

/** The summaries step of the nightly links job: light, medium for a big batch; one up after a failed previous run. */
export function pickSummaryTier(size: number, previous: JobResult | null | undefined): Tier {
  const t: Tier = size > 10 ? 'medium' : 'light';
  if (previous !== 'error') return t;
  return TIERS[Math.min(TIERS.indexOf(t) + 1, TIERS.length - 1)]!;
}

/** The tier for this run: the base tier for the workload, one up after a run that ended in error. */
export function pickTier(job: JobName, size: number, previous: JobResult | null | undefined): Tier {
  const t = baseTier(job, size);
  if (previous !== 'error') return t;
  const max = job === 'extract' || job === 'tune-revise' ? TIERS.indexOf('medium') : TIERS.length - 1;
  return TIERS[Math.min(TIERS.indexOf(t) + 1, max)]!;
}
