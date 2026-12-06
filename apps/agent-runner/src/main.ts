// atlas-runner daemon            the scheduler (the container's main process)
// atlas-runner run <job> [--force]   one job now (respects the lock; --force ignores cap and back-off)
// atlas-runner status            the status file, pretty
// atlas-runner health            exit 0 if the daemon's heartbeat is fresh (docker healthcheck)
import { JOB_NAMES, loadConfig, type JobName } from './config';
import { JOBS } from './jobs';
import { runJob } from './runner';
import { startAskServer } from './ask';
import { startScheduler } from './scheduler';
import { StatusStore } from './status';

const cfg = loadConfig();
const status = new StatusStore(cfg.stateDir, cfg.dailyCap);
const [cmd, arg, ...rest] = process.argv.slice(2);

function describe(): string {
  const s = status.read();
  const lines = [
    `daemon: ${s.daemon ? `pid ${s.daemon.pid}, heartbeat ${s.daemon.heartbeatAt}` : 'not running'}`,
    `running: ${s.running ? `${s.running.job} (${s.running.cli ?? 'no CLI yet'}) since ${s.running.startedAt}` : 'nothing'}`,
    `cap: ${s.cap.used}/${s.cap.limit} CLI runs on ${s.cap.day || 'today'}`,
    `ask: ${cfg.ask.secret ? `on (${cfg.ask.order.join(' then ')}; ${cfg.ask.model}, ${cfg.ask.effort})` : 'off'}${s.ask ? `, last ${s.ask.result} by ${s.ask.cli ?? '-'} at ${s.ask.lastAt}` : ''}`,
    ...Object.entries(s.backoff).map(([c, b]) => `backoff ${c}: until ${b!.until} (${b!.strikes} strikes) ${b!.reason}`),
    ...JOB_NAMES.map((j) => {
      const x = s.jobs[j];
      return `${j.padEnd(8)} ${cfg.disabled.has(j) ? '(disabled) ' : ''}${x ? `${x.model ? `[${x.model}] ` : ''}${x.result ?? '-'} at ${x.lastFinishedAt ?? x.lastStartedAt ?? '-'}: ${x.message}` : 'never ran'}`;
    }),
  ];
  return lines.join('\n');
}

if (cmd === 'daemon') {
  const started = new Date().toISOString();
  const heartbeat = () =>
    status.update((s) => {
      s.daemon = { pid: process.pid, startedAt: started, heartbeatAt: new Date().toISOString() };
    });
  // a job interrupted by a restart left `running` behind
  status.update((s) => {
    s.running = null;
  });
  console.log(JSON.stringify({ t: started, msg: 'agent runner started', mcp: cfg.mcpUrl, cap: cfg.dailyCap, disabled: [...cfg.disabled] }));
  if (!cfg.mcpToken) console.log(JSON.stringify({ t: started, msg: 'ATLAS_MCP_TOKEN is not set: every job will fail until it is (docs/P5-NOTES.md)' }));
  // AI mode's endpoint lives in the daemon, beside (never inside) the scheduler: questions skip the job lock and the cap
  const ask = cfg.ask.secret ? startAskServer({ cfg, status }) : null;
  if (!ask) console.log(JSON.stringify({ t: started, msg: 'RUNNER_ASK_SECRET is not set: AI mode is off' }));
  const sched = startScheduler({
    cfg,
    read: () => status.read(),
    heartbeat,
    run: (job) => runJob(job, { config: cfg, status, jobs: JOBS }),
  });
  const stop = async () => {
    await ask?.close();
    await sched.stop();
    status.update((s) => {
      s.daemon = null;
    });
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} else if (cmd === 'run' && arg && (JOB_NAMES as readonly string[]).includes(arg)) {
  const force = rest.includes('--force');
  const run = force
    ? // --force: a manual test run may go past the daily cap and the back-off (the CLI still reports limits)
      { ...cfg, dailyCap: Number.MAX_SAFE_INTEGER }
    : cfg;
  if (force)
    status.update((s) => {
      s.backoff = {};
    });
  const r = await runJob(arg as JobName, { config: run, status: force ? new StatusStore(cfg.stateDir, Number.MAX_SAFE_INTEGER) : status, jobs: JOBS });
  console.log(`${arg}: ${r.result}: ${r.message}`);
  process.exit(r.result === 'error' ? 1 : 0);
} else if (cmd === 'ask-server') {
  // only AI mode's endpoint, no scheduler (dev and the e2e stack)
  const ask = startAskServer({ cfg, status });
  const stop = async () => {
    await ask.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} else if (cmd === 'status') {
  console.log(describe());
} else if (cmd === 'health') {
  const s = status.read();
  const age = s.daemon ? Date.now() - Date.parse(s.daemon.heartbeatAt) : Infinity;
  process.exit(age < 5 * 60_000 ? 0 : 1);
} else {
  console.error(`usage: atlas-runner daemon | run <${JOB_NAMES.join('|')}> [--force] | status | health`);
  process.exit(2);
}
