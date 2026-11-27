import { randomInt } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alikes

function generate(): string {
  const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${part()}-${part()}-${part()}`;
}

export class SetupCode {
  readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, 'setup-code.txt');
  }

  /** Called at boot while no user exists: keeps an existing code, else creates and logs one. */
  async ensure(): Promise<void> {
    if ((await this.read()) !== null) return;
    const code = generate();
    await mkdir(join(this.path, '..'), { recursive: true });
    await writeFile(this.path, code + '\n', { mode: 0o600 });
    console.log(`[atlas] First run. Setup code: ${code}  (also in ${this.path})`);
  }

  async read(): Promise<string | null> {
    try {
      return (await readFile(this.path, 'utf8')).trim();
    } catch {
      return null;
    }
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}
