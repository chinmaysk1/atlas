import type { JobName } from '../config';
import type { JobFn } from '../runner';
import { assetsJob } from './assets';
import { canvasJob } from './canvas';
import { extractJob } from './extract';
import { linksJob } from './links';

export const JOBS: Record<JobName, JobFn> = {
  assets: assetsJob,
  canvas: canvasJob(),
  extract: extractJob,
  links: linksJob,
};
