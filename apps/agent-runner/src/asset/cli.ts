// `atlas-asset check [dir]`: build <dir>/model.ts, write model.glb + preview.png + check.json, print the
// automated STYLE.md check. The asset agent runs it while it works; the runner runs it again before submitting.
import { resolve } from 'node:path';
import { buildModel, formatReport } from './build';

const [cmd = 'check', dirArg = '.', ...rest] = process.argv.slice(2);
if (cmd !== 'check') {
  console.error('usage: atlas-asset check [dir] [--footprint <map radius m: 80 place, 260 area>]');
  process.exit(2);
}
const fi = rest.indexOf('--footprint');
const footprintM = fi >= 0 ? Number(rest[fi + 1]) : undefined;
const r = await buildModel(resolve(process.env.ATLAS_ASSET_CWD ?? process.cwd(), dirArg), { footprintM });
console.log(formatReport(r));
process.exit(r.pass ? 0 : 1);
