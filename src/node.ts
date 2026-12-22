/** Shared by the command line and the MCP server: load three CSVs and optional settings, run the check, describe the result. */
import { readFileSync } from 'node:fs';
import { runCheck } from './core/check.ts';
import { missingFields, readFile } from './core/columns.ts';
import { guessSettings } from './core/guess.ts';
import { OWNER_LABEL } from './core/messages.ts';
import type { CheckResult, Decision, FileInput, FileKind, MatchQuestion, Settings } from './core/types.ts';
import { prettyMonth, usd } from './core/values.ts';

/** Accepts CSV text or a path to a .csv file. */
export function csvText(value: string): string {
  if (/[\n\r]/.test(value)) return value;
  if (!/\.(csv|tsv|txt)$/i.test(value)) throw new Error(`Expected CSV text or a path ending in .csv, got "${value.slice(0, 60)}".`);
  return readFileSync(value, 'utf8');
}

export function checkTexts(texts: Record<FileKind, string>, given: Partial<Settings> = {}, decisions: Decision[] = []): CheckResult {
  const files = {} as Record<FileKind, FileInput>;
  const dropped: string[] = [];
  for (const kind of ['invoice', 'hr', 'payroll'] as const) {
    const f = readFile(csvText(texts[kind]), kind);
    const missing = missingFields(f.mapping, kind);
    if (missing.length) throw new Error(`Could not find these columns in the ${kind} file: ${missing.join(', ')}. Its headers are: ${f.table.headers.join(', ')}.`);
    files[kind] = f;
    dropped.push(...f.dropped.map((d) => `${d} (${kind})`));
  }
  const result = runCheck(files, guessSettings(files, given), decisions);
  if (dropped.length) result.notChecked.unshift(`Ignored columns that are not needed here: ${dropped.join(', ')}.`);
  return result;
}

export function describe(r: CheckResult, idOf: (q: MatchQuestion) => string = (q) => q.id): string {
  const s = r.settings;
  const out = [
    `${s.client}, ${prettyMonth(s.invoiceMonth)}`,
    `${usd(r.totals.thisMonth)} on this month's files does not match (${r.findings.length} ${r.findings.length === 1 ? 'finding' : 'findings'}). Up to ${usd(r.totals.toDate)} since the errors began, if earlier months looked the same.`,
    '',
  ];
  r.findings.forEach((f, i) => {
    out.push(`${i + 1}. [${OWNER_LABEL[f.owner]}] ${f.title}: ${usd(f.amount)}${f.recurring ? ' a month' : ' once'}${f.recurring && f.duration.since ? `, since ${prettyMonth(f.duration.since)}` : ''} (${f.match.level === 'no match' ? 'no match' : `match ${f.match.score}/100`})`);
    for (const line of f.why.split('\n')) out.push(`     ${line}`);
  });
  if (r.questions.length) {
    out.push('', 'Needs a person: are these the same?');
    for (const q of r.questions) out.push(`  - "${q.recordName}" (${q.file}) and "${q.hrName}" (HR), score ${q.score}, ${usd(q.held)} waiting. ${q.reasons.join('. ')}.`, `    id: ${idOf(q)}`);
  }
  if (r.cleared.length) {
    out.push('', `Looked wrong but is right (${r.cleared.length}):`);
    for (const c of r.cleared) out.push(`  - ${c.person}: ${c.what}. ${c.why}`);
  }
  if (r.notChecked.length) out.push('', 'Not checked:', ...r.notChecked.map((n) => `  - ${n}`));
  return out.join('\n');
}
