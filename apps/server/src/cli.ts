// Server admin CLI, run inside the server container (no browser needed):
//   node_modules/.bin/tsx src/cli.ts create-token --name runner --scope propose
//   node_modules/.bin/tsx src/cli.ts list-tokens
//   node_modules/.bin/tsx src/cli.ts revoke-token <name|id>
// The secret is printed once on stdout (nothing else goes to stdout, so it can be captured with $(...)).
import { createServices, migrate, tokenScope } from '@atlas/core';
import { createDb } from './db';

export interface CliIo {
  out: (s: string) => void;
  err: (s: string) => void;
}

const USAGE = `usage:
  create-token --name <name> [--scope propose|full|import]   prints the secret once (default scope: propose)
  list-tokens
  revoke-token <name|id>`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

/** Runs one command. Returns the exit code. */
export async function runCli(args: string[], databaseUrl: string, io: CliIo): Promise<number> {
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
