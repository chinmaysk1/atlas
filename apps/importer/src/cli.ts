import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialsPath, loadState, runImport, validateCredentials, withRunLock } from './run.js';
import { installLinks, installTask, saveCredentials, uninstallLinks, uninstallTask } from './windows.js';

const USAGE = 'atlas-importer [--dry-run | --status | configure <https://atlas-origin> | install | uninstall | install-links | uninstall-links]';
/** The atlas-open: link handler, next to this file once built (dist/open-link.js). */
const linkEntry = () => fileURLToPath(new URL('./open-link.js', import.meta.url));

async function readToken(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('Pipe the token to configure on standard input.');
  let token = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    token += chunk;
    if (token.length > 256) throw new Error('Enter an Atlas import-scope token.');
  }
  return token.trim();
}

async function credentials(dir: string) {
  const config = JSON.parse(await readFile(credentialsPath(dir), 'utf8')) as { server: string; token: string };
  return validateCredentials(config.server, config.token);
}

export async function runCli(args: string[], opts: {
  home: string;
  dir: string;
  out: (value: string) => void;
  err: (value: string) => void;
  now?: number;
}) {
  const { home, dir, out, err, now } = opts;
  try {
    if (args.length === 1 && args[0] === '--dry-run') {
      const result = await runImport({ home, dir, now });
      out(JSON.stringify({ dryRun: true, ...result }, null, 2));
      return result.stats.errors ? 1 : 0;
    }
    if (args.length === 1 && args[0] === '--status') {
      out(JSON.stringify(await loadState(dir, now ?? Date.now()), null, 2));
      return 0;
    }
    if (args.length === 2 && args[0] === 'configure') {
      await saveCredentials(dir, validateCredentials(args[1]!, await readToken()));
      out('Saved the importer credentials.');
      return 0;
    }
    if (args.length === 1 && args[0] === 'install') {
      await credentials(dir);
      await installTask(dir, fileURLToPath(import.meta.url));
      await installLinks(dir, linkEntry());
      out('Registered the hourly Atlas Importer task and the atlas-open: links (Show in File Explorer).');
      return 0;
    }
    if (args.length === 1 && args[0] === 'install-links') {
      await installLinks(dir, linkEntry());
      out('Registered the atlas-open: links (Show in File Explorer).');
      return 0;
    }
    if (args.length === 1 && args[0] === 'uninstall-links') {
      await uninstallLinks(dir);
      out('Removed the atlas-open: links.');
      return 0;
    }
    if (args.length === 1 && args[0] === 'uninstall') {
      await uninstallTask(dir);
      await uninstallLinks(dir);
      out('Removed the Atlas Importer task and the atlas-open: links.');
      return 0;
    }
    if (!args.length) {
      const config = await credentials(dir);
      const { stats, message } = await withRunLock(dir, () => runImport({ home, dir, now, credentials: config }));
      out(JSON.stringify(stats));
      if (message) err(message);
      return stats.errors ? 1 : 0;
    }
    if (args.length === 1 && args[0] === '--help') {
      out(USAGE);
      return 0;
    }
    err(USAGE);
    return 2;
  } catch (error) {
    // Avoid emitting raw filesystem, network or JSON errors that may contain credentials or paths.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') err('Importer configuration is missing. Run configure first.');
    else if (error instanceof SyntaxError) err('Importer configuration or state is invalid JSON.');
    else if ((error as NodeJS.ErrnoException).code) err('Could not access importer state.');
    else err(error instanceof Error ? error.message : 'Importer failed.');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = homedir();
  const dir = join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'atlas-importer');
  process.exitCode = await runCli(process.argv.slice(2), {
    home, dir, out: (s) => console.log(s), err: (s) => console.error(s),
  });
}
