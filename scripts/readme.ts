/** Fills the README's results from the results files, so the numbers there cannot drift. */
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const read = (f: string) => readFileSync(root + f, 'utf8');

interface Side { recall: number; precision: number; falseAlarmsPerCompany: number; dollarsFound: number; dollarsPlanted: number; planted: number }
interface Matching { sentPerCompany: number; wrongLinks: number; linksMadeAutomatically: number }

function between(text: string, name: string, content: string): string {
  const [open, close] = [`<!-- ${name}:start -->`, `<!-- ${name}:end -->`];
  const [a, b] = [text.indexOf(open), text.indexOf(close)];
  if (a < 0 || b < a) throw new Error(`README.md has no ${name} markers`);
  return `${text.slice(0, a + open.length)}\n${content}\n${text.slice(b)}`;
}

export function readme(): string {
  const r = JSON.parse(read('results/eval.json'));
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`;
  const n = (x: number) => x.toLocaleString('en-US');
  const row = (label: string, f: (s: Side, m: Matching | null) => string) =>
    `| ${label} | ${f(r.check, r.matching)} | ${f(r.spreadsheetWithIds, null)} | ${f(r.spreadsheet, null)} | ${f(r.hard.check, r.hard.matching)} |`;
  const results = [
    `**All of this is synthetic data.** ${r.companyMonths} fictional company-months (${r.smallest} to ${r.largest} people each), ${r.check.planted} planted errors, and ${n(r.lookAlikes.total)} look-alikes that are not errors, from seeds not used while building.`,
    '',
    '| | This check | Spreadsheet: IDs, then exact names | Spreadsheet: exact names | This check, messier files |',
    '| --- | --- | --- | --- | --- |',
    row('Planted errors found (recall)', (s) => pct(s.recall)),
    row('Flags that were real (precision)', (s) => pct(s.precision)),
    row('False alarms per company', (s) => String(s.falseAlarmsPerCompany)),
    row('Dollars found, of planted', (s) => `${usd(s.dollarsFound)} of ${usd(s.dollarsPlanted)}`),
    row('Names sent to a person, per company', (_, m) => (m ? String(m.sentPerCompany) : 'does not ask')),
    row('Records linked to the wrong person', (_, m) => (m ? `${m.wrongLinks} of ${n(m.linksMadeAutomatically)}` : 'not measured')),
    '',
    `The spreadsheet columns were given cleaned-up files and the right rate-sheet prices. What they lack is name matching and any sense of timing. The last column is ${r.hard.companyMonths} separate company-months with no IDs or birthdays on the invoice, two to three times the name errors, and gaps in HR. Recall and precision by error type are in [\`results/eval.json\`](results/eval.json) and on the site.`,
  ].join('\n');

  const run = existsSync(`${root}results/n8n-run.json`) ? JSON.parse(read('results/n8n-run.json')) : null;
  const n8n = run?.passed
    ? `It passed in n8n ${run.n8nVersion} on the example files, both approving and rejecting ([\`results/n8n-run.json\`](results/n8n-run.json)). For that run the Slack address pointed at a local stand-in. The Gmail step needs a Google login, so it was swapped for a stand-in too, and has not itself been run.`
    : 'It has not been run in n8n yet.';
  return between(between(read('README.md'), 'results', results), 'n8n', n8n);
}
