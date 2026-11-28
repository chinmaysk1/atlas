import { resolve } from 'node:path';
import { PKG_DIR } from '../src/config';

/** argv prefix that starts the fake CLI (used for both claude and codex). */
export const FAKE_CLI = [process.execPath, resolve(PKG_DIR, 'test/fake-cli.mjs')];
