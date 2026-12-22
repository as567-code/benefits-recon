/**
 * Generated files: docs/app.js (with the example files and results/eval.json inside it), docs/examples, the n8n workflow and the README's results.
 *   node scripts/build.ts           write them
 *   node scripts/build.ts --check   fail if the committed copies are out of date
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { buildWorkflow } from './n8n-workflow.ts';
import { readme } from './readme.ts';

const root = new URL('..', import.meta.url).pathname;

export function outputs(): Record<string, string> {
  const app: Record<string, string> = existsSync(`${root}src/site/app.ts`)
    ? { 'docs/app.js': buildSync({ entryPoints: [`${root}src/site/app.ts`], bundle: true, format: 'iife', target: 'es2022', minify: true, write: false, legalComments: 'none', loader: { '.csv': 'text' }, charset: 'utf8' }).outputFiles[0].text }
    : {};
  const samples = Object.fromEntries(['invoice', 'hr', 'payroll'].map((k) => [`docs/examples/${k}.csv`, readFileSync(`${root}examples/${k}.csv`, 'utf8')]));
  return { ...app, ...samples, 'README.md': readme(), 'n8n/benefits-recon.workflow.json': JSON.stringify(buildWorkflow(), null, 2) + '\n' };
}

if (import.meta.main) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [file, text] of Object.entries(outputs())) {
    if (check) {
      if (!existsSync(root + file) || readFileSync(root + file, 'utf8') !== text) {
        console.error(`${file} is out of date. Run: npm run build`);
        stale++;
      }
    } else {
      writeFileSync(root + file, text);
      console.log(`${file} ${(text.length / 1024).toFixed(0)} KB`);
    }
  }
  if (stale) process.exit(1);
}
