#!/usr/bin/env node
// A stand-in for ffmpeg, ffprobe and pdftoppm in the tests (the first argument says which one it plays).
// It writes a tiny jpg wherever the real tool would. FAKE_PDF_PAGES = how many pages pdftoppm "renders".
// An input file that starts with "BAD" makes ffmpeg fail, like a corrupt file.
import { readFileSync, writeFileSync } from 'node:fs';

const JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);
const [tool, ...args] = process.argv.slice(2);

if (tool === 'ffprobe') {
  process.stdout.write('10.0\n');
} else if (tool === 'ffmpeg') {
  const input = args[args.indexOf('-i') + 1];
  if (readFileSync(input).subarray(0, 3).toString() === 'BAD') {
    process.stderr.write('Invalid data found when processing input\n');
    process.exit(1);
  }
  writeFileSync(args[args.length - 1], JPG);
} else if (tool === 'pdftoppm') {
  const last = Number(args[args.indexOf('-l') + 1]);
  const prefix = args[args.length - 1];
  const n = Math.min(last, Number(process.env.FAKE_PDF_PAGES ?? 3));
  for (let p = 1; p <= n; p++) writeFileSync(`${prefix}-${p}.jpg`, JPG);
} else {
  process.stderr.write(`fake-media: unknown tool ${tool}\n`);
  process.exit(2);
}
