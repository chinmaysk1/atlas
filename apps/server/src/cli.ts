// Server admin CLI, run inside the server container (no browser needed):
//   node_modules/.bin/tsx src/cli.ts create-token --name runner --scope propose
//   node_modules/.bin/tsx src/cli.ts list-tokens
//   node_modules/.bin/tsx src/cli.ts revoke-token <name|id>
//   node_modules/.bin/tsx src/cli.ts wipe-world [--yes]   (dry run without --yes)
//   node_modules/.bin/tsx src/cli.ts requeue-pending [--yes]   (dry run without --yes)
//   node_modules/.bin/tsx src/cli.ts apply-known-landmarks [--yes]   (dry run without --yes)
// The secret is printed once on stdout (nothing else goes to stdout, so it can be captured with $(...)).
import { applyKnownLandmarks, createServices, migrate, tokenScope, type KnownPlan } from '@atlas/core';
import { createDb } from './db';
import { planRequeue, requeuePending, type RequeuePlan } from './requeue';
import { planWipe, wipeWorld, type WipePlan } from './wipe';

export interface CliIo {
  out: (s: string) => void;
  err: (s: string) => void;
}

const USAGE = `usage:
  create-token --name <name> [--scope propose|full|import]   prints the secret once (default scope: propose)
  list-tokens
  revoke-token <name|id>
  wipe-world [--yes]   deletes ALL world data (nodes, files, suggestions, activity...); keeps users,
                       tokens and settings. Without --yes: a dry run that only prints what would go.
  requeue-pending [--yes]   deletes PENDING import and Canvas suggestions (never approved or dismissed ones),
                       re-queues the chat memories they came from, and prints the removed Canvas refs
                       (canvas:<type>:<id>) to drop from the runner's canvasSeen. Without --yes: a dry run.
  apply-known-landmarks [--yes]   gives every "Cal Poly" district the built-in campus, stadium and P (once),
                       drops its area's unstarted AI-model job, and moves places that stand on those
                       landmarks to the nearest open spot. Without --yes: a dry run.`;

const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;

function printPlan(io: CliIo, plan: WipePlan, verb: string) {
  for (const [t, n] of Object.entries(plan.rows)) io.out(`  ${t.padEnd(18)} ${n} rows`);
  for (const [d, f] of Object.entries(plan.files)) io.out(`  ${`<data>/${d}`.padEnd(18)} ${f.count} files, ${mb(f.bytes)}`);
  const rows = Object.values(plan.rows).reduce((a, b) => a + b, 0);
  const files = Object.values(plan.files).reduce((a, f) => a + f.count, 0);
  io.out(`${verb} ${rows} rows and ${files} files. Kept: users, sessions, auth_throttle, tokens, settings.`);
}

function printRequeue(io: CliIo, p: RequeuePlan, done: boolean) {
  for (const s of p.suggestions) io.out(`  ${s.id}  ${(s.sourceRef ?? '-').padEnd(30)} ${s.title}`);
  io.out(`${done ? 'Deleted' : 'Would delete'} ${p.suggestions.length} pending suggestions; ${done ? 're-queued' : 'would re-queue'} ${p.excerpts} chat memories.`);
  io.out(`Canvas refs ${done ? 'removed' : 'that would be removed'} (${p.canvasRefs.length}; drop them from the runner's canvasSeen):`);
  for (const r of p.canvasRefs) io.out(`  ${r}`);
}

function printKnown(io: CliIo, p: KnownPlan, done: boolean) {
  const w = (a: string, b: string) => (done ? a : b);
  if (!p.districts.length) io.out('No known district (e.g. "Cal Poly") on the map.');
  for (const d of p.districts) {
    io.out(`${d.title} (${d.districtId}):`);
    io.out(`  landmarks: ${d.added.length ? `${w('added', 'would add')} ${d.added.length} (calpoly-campus, stadium-bowl, p-letter)` : 'already there (nothing to add)'}`);
    io.out(`  area model job: ${d.droppedJobs ? `${w('dropped', 'would drop')} ${d.droppedJobs}` : 'none waiting'}${d.areaJobClaimed ? ' (one is being built right now: left alone)' : ''}`);
    for (const n of d.nudged)
      io.out(`  place "${n.title}": (${Math.round(n.from.x)}, ${Math.round(n.from.z)}) -> ${n.to ? `(${Math.round(n.to.x)}, ${Math.round(n.to.z)})` : 'no open spot near (stays)'}`);
    if (!d.nudged.length) io.out('  places: none on the landmarks');
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

/** Runs one command. Returns the exit code. */
export async function runCli(args: string[], databaseUrl: string, io: CliIo, opts: { dataDir?: string } = {}): Promise<number> {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === 'help' || cmd === '--help') {
    io.err(USAGE);
    return cmd ? 0 : 2;
  }
  const { sql, db } = createDb(databaseUrl);
  try {
    await migrate(sql);
    const svc = createServices(db);
    if (cmd === 'create-token') {
      const name = flag(rest, 'name');
      const scope = flag(rest, 'scope') ?? 'propose';
      if (!name || !tokenScope.safeParse(scope).success) {
        io.err(USAGE);
        return 2;
      }
      const r = await svc.tokens.create({ name, scope });
      io.err(`created token "${r.token.name}" (scope ${r.token.scope}, id ${r.token.id}). The secret is shown once:`);
      io.out(r.secret);
      return 0;
    }
    if (cmd === 'list-tokens') {
      for (const t of await svc.tokens.list())
        io.out(`${t.id}  ${t.name.padEnd(20)} ${t.scope.padEnd(8)} ${t.revokedAt ? 'revoked' : 'live'}  last used ${t.lastUsedAt ?? 'never'}`);
      return 0;
    }
    if (cmd === 'revoke-token') {
      const key = rest[0];
      const live = (await svc.tokens.list()).filter((t) => !t.revokedAt && (t.id === key || t.name === key));
      if (!key || live.length !== 1) {
        io.err(key ? `no single live token named or with id "${key}"` : USAGE);
        return 1;
      }
      await svc.tokens.revoke(live[0]!.id);
      io.err(`revoked "${live[0]!.name}"`);
      return 0;
    }
    if (cmd === 'wipe-world') {
      const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? '/data';
      if (!rest.includes('--yes')) {
        io.out(`Dry run (nothing deleted). wipe-world --yes would delete, data dir ${dataDir}:`);
        printPlan(io, await planWipe(sql, dataDir), 'Would delete');
        return 0;
      }
      const plan = await wipeWorld(sql, dataDir);
      io.out(`Wiped the world, data dir ${dataDir}:`);
      printPlan(io, plan, 'Deleted');
      io.out('The island stays blank after a restart (the seed never runs again). Restart the server now.');
      return 0;
    }
    if (cmd === 'requeue-pending') {
      if (!rest.includes('--yes')) {
        io.out('Dry run (nothing deleted). requeue-pending --yes would:');
        printRequeue(io, await planRequeue(sql), false);
        return 0;
      }
      printRequeue(io, await requeuePending(sql), true);
      io.out('The extract job picks the chat memories up on its next run; restart the runner after editing canvasSeen.');
      return 0;
    }
    if (cmd === 'apply-known-landmarks') {
      const yes = rest.includes('--yes');
      io.out(yes ? 'Applied the known landmarks:' : 'Dry run (nothing changed). apply-known-landmarks --yes would:');
      printKnown(io, await applyKnownLandmarks(svc.ctx, { dryRun: !yes }), yes);
      if (yes) io.out('Open maps pick it up on their next refresh: restart the server (`docker compose restart server`) so every open page resyncs now.');
      return 0;
    }
    io.err(USAGE);
    return 2;
  } catch (e) {
    io.err(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    await sql.end();
  }
}

const isMain = process.argv[1] && /cli\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(2);
  }
  process.exitCode = await runCli(process.argv.slice(2), url, {
    out: (s) => process.stdout.write(s + '\n'),
    err: (s) => process.stderr.write(s + '\n'),
  });
}
