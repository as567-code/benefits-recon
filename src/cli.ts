/**
 * npm run check -- invoice.csv hr.csv payroll.csv [--settings settings.json] [--draft insurer|payroll|hr] [--json]
 * Reads files and prints. It never sends anything.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { combineDraft } from './core/messages.ts';
import type { Owner } from './core/types.ts';
import { checkTexts, describe } from './node.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { settings: { type: 'string' }, draft: { type: 'string' }, json: { type: 'boolean' } },
});
if (positionals.length !== 3) {
  console.error('Usage: npm run check -- invoice.csv hr.csv payroll.csv [--settings settings.json] [--draft insurer|payroll|hr] [--json]');
  process.exit(2);
}
try {
  const [invoice, hr, payroll] = positionals;
  const result = checkTexts({ invoice, hr, payroll }, values.settings ? JSON.parse(readFileSync(values.settings, 'utf8')) : {});
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else if (values.draft) {
    const draft = combineDraft(result.findings, values.draft as Owner, result.settings);
    console.log(draft ? `Subject: ${draft.subject}\n\n${draft.body}` : `Nothing for ${values.draft}.`);
  } else console.log(describe(result));
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
