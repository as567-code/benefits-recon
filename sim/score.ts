import { runCheck } from '../src/core/check.ts';
import { readFile } from '../src/core/columns.ts';
import type { CheckResult, Decision, FileInput, FileKind, FindingType } from '../src/core/types.ts';
import { spreadsheetCheck, type Flag } from './baseline.ts';
import type { Company, Planted } from './generate.ts';

export const TYPES: FindingType[] = ['left_still_billed', 'billed_not_enrolled', 'missing_from_invoice', 'wrong_tier', 'rate_error', 'deduction_missing', 'deduction_wrong', 'retro_error', 'duplicate_line', 'dependent_over_age'];

export interface Scored {
  hits: { planted: Planted; found: Flag & { owner?: string } }[];
  missed: Planted[];
  extra: Flag[];
}

const squash = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/[^a-z]/g, '');

/** A finding counts only if the type and the person are both right. `nameOf` turns invoice names back into planted names. */
export function score(planted: Planted[], found: Flag[], ownerOfName: (name: string) => string | null): Scored {
  const open = [...planted];
  const hits: Scored['hits'] = [];
  const extra: Flag[] = [];
  for (const f of found) {
    const id = f.personKey.startsWith('id:') ? f.personKey.slice(3) : f.personKey.startsWith('plan:') ? f.personKey : ownerOfName(f.person);
    const i = open.findIndex((p) => p.type === f.type && p.who === id);
    if (i >= 0) hits.push({ planted: open.splice(i, 1)[0], found: f });
    else extra.push(f);
  }
  return { hits, missed: open, extra };
}

export interface CompanyScore {
  company: Company;
  result: CheckResult;
  ours: Scored;
  answered: Scored;
  sheet: Scored;
  sheetIds: Scored;
  questions: number;
  /** Questions where the two records really are the same person. */
  questionsSame: number;
  wrongLinks: { record: string; hrName: string; file: string }[];
  links: number;
  /** Misses that are waiting behind a question. */
  waiting: number;
}

export function readCompany(c: Company): Record<FileKind, FileInput> {
  return { invoice: readFile(c.csv.invoice, 'invoice'), hr: readFile(c.csv.hr, 'hr'), payroll: readFile(c.csv.payroll, 'payroll') };
}

export function scoreCompany(c: Company): CompanyScore {
  const files = readCompany(c);
  const result = runCheck(files, c.settings);
  const inHr = new Set(c.rowOwner.hr);

  // Which planted "who" an invoice or payroll name belongs to.
  const byName = new Map<string, string>();
  const nameCell = (file: 'invoice' | 'payroll', row: number) => files[file].table.rows[row][files[file].mapping.name];
  const flat = (s: string) => squash(s.includes(',') ? `${s.split(',')[1]}${s.split(',')[0]}` : s);
  for (const file of ['invoice', 'payroll'] as const) c.rowOwner[file].forEach((id, row) => byName.set(flat(nameCell(file, row)), id));
  const purged = new Map(c.planted.filter((p) => p.who.startsWith('name:')).map((p) => [p, p.who]));
  const ownerOfName = (name: string): string | null => {
    const id = byName.get(squash(name));
    if (!id) return null;
    if (inHr.has(id)) return id;
    // Somebody HR has never heard of: planted under their true name.
    const rows = c.rowOwner.invoice.map((x, i) => [x, i] as const).filter(([x]) => x === id);
    return rows.length ? (purgedFor(id) ?? id) : id;
  };
  const purgedFor = (id: string) => [...purged.values()].find((w) => c.nameOf[id] === w.slice(5)) ?? null;

  const ours = score(c.planted, result.findings, ownerOfName);

  // A person who knows the staff answers each question truthfully.
  const truth = (q: { file: 'invoice' | 'payroll'; hrKey: string; evidence: { file: FileKind; rows: { row: number }[] }[] }) =>
    `id:${c.rowOwner[q.file][q.evidence[0].rows[0].row]}` === q.hrKey;
  const decisions: Decision[] = [];
  let after = result;
  let questionsSame = 0;
  for (let round = 0; round < 6 && after.questions.length; round++) {
    for (const q of after.questions) {
      const same = truth(q);
      if (same) questionsSame++;
      decisions.push({ id: q.id, same });
    }
    after = runCheck(files, c.settings, decisions);
  }
  const answered = score(c.planted, after.findings, ownerOfName);
  const wrongLinks = result.links.filter((l) => l.rows.some((r) => `id:${c.rowOwner[l.file][r]}` !== l.hrKey)).map((l) => ({ record: l.record, hrName: l.hrName, file: l.file }));
  return {
    company: c, result, ours, answered, sheet: score(c.planted, spreadsheetCheck(files, c.settings), ownerOfName),
    sheetIds: score(c.planted, spreadsheetCheck(files, c.settings, true), ownerOfName),
    questions: decisions.length, questionsSame, wrongLinks, links: result.links.length,
    waiting: ours.missed.filter((m) => answered.hits.some((h) => h.planted === m)).length,
  };
}
