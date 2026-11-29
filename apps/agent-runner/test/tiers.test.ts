import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { claudeArgs } from '../src/cli';
import { baseTier, pickTier } from '../src/tiers';

describe('tiers', () => {
  it('base rules per job', () => {
    expect(baseTier('assets', 0)).toBe('high');
    expect(baseTier('extract', 5)).toBe('medium');
    expect(baseTier('extract', 20)).toBe('medium');
    expect(baseTier('extract', 40)).toBe('medium');
    expect(baseTier('links', 3)).toBe('light');
    expect(baseTier('links', 4)).toBe('medium');
    expect(baseTier('links', 24)).toBe('medium');
    expect(baseTier('links', 25)).toBe('high');
    expect(baseTier('canvas', 8)).toBe('light');
    expect(baseTier('canvas', 9)).toBe('medium');
  });
  it('escalates one tier after an error only (max high)', () => {
    expect(pickTier('canvas', 2, 'error')).toBe('medium');
    expect(pickTier('links', 10, 'error')).toBe('high');
    expect(pickTier('assets', 0, 'error')).toBe('high');
    // extract stays on Sonnet (medium), even after an error
    expect(pickTier('extract', 40, 'error')).toBe('medium');
    for (const r of ['ok', 'idle', 'limited', 'skipped', null] as const) expect(pickTier('canvas', 2, r)).toBe('light');
  });
  it('env: defaults, per-tier aliases and the global override', () => {
    expect(loadConfig({}).tierModels).toEqual({ light: 'haiku', medium: 'sonnet', high: 'opus' });
    expect(loadConfig({ RUNNER_MODEL_HIGH: 'opus-x' }).tierModels.high).toBe('opus-x');
    expect(loadConfig({ RUNNER_CLAUDE_MODEL: 'm' }).models.claude).toBe('m');
  });
  it('claudeArgs passes --model (global override wins)', () => {
    const run = { cli: 'claude' as const, prompt: '', cwd: '.', allowedTools: [], model: 'haiku' };
    const args = claudeArgs(loadConfig({}), run, 'x.json');
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'haiku']);
    expect(claudeArgs(loadConfig({ RUNNER_CLAUDE_MODEL: 'm' }), run, 'x.json')).toContain('m');
    expect(claudeArgs(loadConfig({}), { ...run, model: undefined }, 'x.json')).not.toContain('--model');
  });
});
