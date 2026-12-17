// The rules the user approved ("Learned from your approvals"): what a job adds to its prompt, and the log line
// for the proposals the server refused during a run.
import { rulesBlock, type RuleJob } from '@atlas/core/rules';
import type { SuggestionRule } from '@atlas/core/api';
import type { JobContext, JobFn } from './runner';

/** "\n\n## Learned from the user's approvals (vN) ..." for the job, or '' when there are none (or the server cannot say). */
export async function learnedRules(ctx: JobContext, job: RuleJob): Promise<string> {
  try {
    const r = await ctx.atlas.call<{ version: number; rules: SuggestionRule[] }>('get_rules', { job });
    const block = rulesBlock(r.version, r.rules ?? []);
    if (block) ctx.log(`learned rules v${r.version}: ${r.rules.length} apply`);
    return block ? `\n\n${block}\n` : '';
  } catch (e) {
    ctx.log('could not read the learned rules; going on without them', { error: e instanceof Error ? e.message : String(e) });
    return '';
  }
}

/** Logs how many proposals the server's filters refused while the job ran (already dismissed, or stale). */
export function countingDrops(job: JobFn): JobFn {
  return async (ctx) => {
    const since = ctx.now();
    try {
      return await job(ctx);
    } finally {
      try {
        const d = await ctx.atlas.call<{ dismissedBefore: number; stale: number; total: number }>('get_drop_counts', { since: since.toISOString() });
        if (d.total > 0) ctx.log(`the server refused ${d.total} proposals`, { dismissedBefore: d.dismissedBefore, stale: d.stale });
      } catch {
        /* an older server has no counter */
      }
    }
  };
}
