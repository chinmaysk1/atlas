// Drives Claude Code or Codex non-interactively. Both only get the `atlas` MCP server (Claude:
// --mcp-config + --strict-mcp-config; Codex: a config.toml the runner writes with only that server). The
// token reaches them through the ATLAS_MCP_TOKEN variable, never a file.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PKG_DIR, type CliName, type RunnerConfig } from './config';

export interface CliRun {
  cli: CliName;
  prompt: string;
  cwd: string;
  /** Claude tool allow-list (MCP tools are `mcp__atlas__<tool>`). Codex runs in its sandbox instead. */
  allowedTools: string[];
  /** Codex sandbox override for this run (e.g. read-only for propose-only jobs). */
  codexSandbox?: string;
  isolated?: boolean;
  /** Extra read access (Claude --add-dir), e.g. the kit sources. */
  addDirs?: string[];
  /** Claude model alias for this run (from the job's tier). */
  model?: string;
  /** Claude --effort for this run (the tuner only; other jobs leave the CLI's own default). */
  effort?: string;
}

export interface CliResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  durationMs: number;
}

const MAX_KEEP = 512 * 1024;

export function claudeArgs(cfg: RunnerConfig, run: CliRun, mcpConfigPath: string): string[] {
  return [
    '-p',
    '--output-format',
    'text',
    '--mcp-config',
    mcpConfigPath,
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--allowedTools',
    run.allowedTools.join(','),
    ...(run.addDirs ?? []).flatMap((d) => ['--add-dir', d]),
    ...((cfg.models.claude ?? run.model) ? ['--model', (cfg.models.claude ?? run.model)!] : []),
    ...(run.effort ? ['--effort', run.effort] : []),
  ];
}

export function codexArgs(cfg: RunnerConfig, run: CliRun): string[] {
  return [
    'exec',
    '--skip-git-repo-check',
    '--cd',
    run.cwd,
    '--sandbox',
    run.codexSandbox ?? cfg.codexSandbox,
    ...(cfg.models.codex ? ['--model', cfg.models.codex] : []),
    '-',
  ];
}

/** Codex reads MCP servers from $CODEX_HOME/config.toml; the runner owns that file and lists only atlas. */
export function writeCodexConfig(cfg: RunnerConfig, isolated = false): string {
  mkdirSync(cfg.codexHome, { recursive: true });
  const file = join(cfg.codexHome, 'config.toml');
  writeFileSync(
    file,
    [
      '# Written by the Atlas agent runner on every run. Only the atlas MCP server is allowed.',
      'approval_policy = "never"',
      '',
      ...(isolated ? [] : ['[mcp_servers.atlas]',
      `url = ${JSON.stringify(cfg.mcpUrl)}`,
      'bearer_token_env_var = "ATLAS_MCP_TOKEN"']),
      '',
    ].join('\n'),
  );
  return file;
}

export function writeClaudeMcpConfig(cfg: RunnerConfig, dir: string, isolated = false): string {
  const file = join(dir, '.mcp-atlas.json');
  writeFileSync(
    file,
    JSON.stringify(
      // Claude Code expands ${VAR} in MCP config files, so the secret stays in the environment
      { mcpServers: isolated ? {} : { atlas: { type: 'http', url: cfg.mcpUrl, headers: { Authorization: 'Bearer ${ATLAS_MCP_TOKEN}' } } } },
      null,
      2,
    ),
  );
  return file;
}

export function runCli(cfg: RunnerConfig, run: CliRun, log: (line: string) => void = () => {}): Promise<CliResult> {
  mkdirSync(run.cwd, { recursive: true });
  let args: string[];
  if (run.cli === 'claude') args = claudeArgs(cfg, run, writeClaudeMcpConfig(cfg, run.cwd, run.isolated));
  else {
    writeCodexConfig(cfg, run.isolated);
    args = codexArgs(cfg, run);
  }
  const [cmd, ...pre] = cfg.bins[run.cli];
  const t0 = Date.now();
  const env: NodeJS.ProcessEnv = { ...process.env, ATLAS_MCP_TOKEN: cfg.mcpToken };
  if (run.isolated) {
    delete env.ATLAS_MCP_TOKEN;
    delete env.ATLAS_MCP_URL;
    delete env.ATLAS_RUNNER_TOKEN;
  }
  return new Promise((resolvePromise) => {
    const child = spawn(cmd!, [...pre, ...args], {
      cwd: run.cwd,
      env: {
        ...env,
        CODEX_HOME: cfg.codexHome,
        PATH: `${join(PKG_DIR, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
        // no colour codes or spinners in the log
        NO_COLOR: '1',
        CI: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const take = (b: Buffer) => {
      const s = b.toString('utf8');
      output += s;
      if (output.length > MAX_KEEP) output = output.slice(-MAX_KEEP);
      for (const line of s.split('\n')) if (line.trim()) log(line.trimEnd().slice(0, 400));
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
    }, cfg.jobTimeoutMs);
    child.on('error', (e) => {
      output += `\n[runner] could not start ${run.cli}: ${e.message}\n`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code: timedOut ? null : code, output, timedOut, durationMs: Date.now() - t0 });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(run.prompt);
  });
}
