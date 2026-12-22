import { parseCsv } from './csv.ts';
import type { FileInput, FileKind, Mapping, Table } from './types.ts';
import { parseDate, parseMoney, parseMonth, parseTier } from './values.ts';

type Shape = 'text' | 'date' | 'money' | 'month' | 'tier';

interface Field {
  key: string;
  label: string;
  /** Header spellings, already lower-case with punctuation removed. */
  names: string[];
  shape: Shape;
  required?: boolean;
}

const NAME_FIELDS: Field[] = [
  { key: 'name', label: 'Full name', shape: 'text', names: ['name', 'full name', 'employee name', 'employee', 'subscriber name', 'subscriber', 'member name', 'member', 'insured', 'insured name', 'covered person', 'person', 'worker', 'participant', 'participant name', 'legal name', 'enrollee', 'enrollee name'] },
  { key: 'firstName', label: 'First name', shape: 'text', names: ['first', 'first name', 'fname', 'given name', 'legal first name', 'employee first name', 'subscriber first name', 'sub first', 'forename'] },
  { key: 'lastName', label: 'Last name', shape: 'text', names: ['last', 'last name', 'lname', 'surname', 'family name', 'legal last name', 'employee last name', 'subscriber last name', 'sub last'] },
];

const EMPLOYEE_ID: Field = {
  key: 'employeeId', label: 'Employee ID', shape: 'text',
  names: ['employee id', 'emp id', 'ee id', 'employee number', 'employee no', 'emp no', 'emp', 'employee num', 'eid', 'worker id', 'staff id', 'file number', 'file no', 'payroll id', 'employer ref', 'employer reference', 'group ref id', 'ee no'],
};

export const FIELDS: Record<FileKind, Field[]> = {
  invoice: [
    ...NAME_FIELDS,
    EMPLOYEE_ID,
    { key: 'subscriberId', label: 'Member ID', shape: 'text', names: ['subscriber id', 'member id', 'certificate', 'cert no', 'cert', 'certificate number', 'policy id', 'contract no', 'contract', 'subscriber no', 'insured id', 'enrollee id'] },
    { key: 'dob', label: 'Date of birth', shape: 'date', names: ['dob', 'birth date', 'date of birth', 'birthdate', 'd o b'] },
    { key: 'plan', label: 'Plan', shape: 'text', required: true, names: ['plan', 'plan name', 'product', 'coverage', 'line of coverage', 'benefit', 'benefit plan', 'coverage type', 'product description', 'line of business', 'lob'] },
    { key: 'tier', label: 'Coverage tier', shape: 'tier', names: ['tier', 'coverage tier', 'coverage level', 'level', 'rate tier', 'contract type', 'family status', 'cov level', 'enrollment tier', 'who is covered', 'lvl', 'cov lvl'] },
    { key: 'month', label: 'Coverage month', shape: 'month', names: ['coverage month', 'coverage period', 'period', 'month', 'bill period', 'billing period', 'cov period', 'cov month', 'service month', 'due month', 'effective month'] },
    { key: 'amount', label: 'Premium', shape: 'money', required: true, names: ['premium', 'amount', 'total premium', 'monthly premium', 'charge', 'total', 'premium amount', 'amount due', 'billed amount', 'billed', 'rate', 'current premium', 'premium due', 'prem amt', 'premium amt', 'prem'] },
    { key: 'lineType', label: 'Line type', shape: 'text', names: ['type', 'line type', 'transaction', 'transaction type', 'activity', 'adjustment', 'adj reason', 'adjustment reason', 'reason', 'description', 'charge type'] },
  ],
  hr: [
    ...NAME_FIELDS,
    EMPLOYEE_ID,
    { key: 'preferredName', label: 'Preferred name', shape: 'text', names: ['preferred name', 'preferred first name', 'nickname', 'goes by', 'known as', 'preferred'] },
    { key: 'formerLastName', label: 'Former last name', shape: 'text', names: ['former last name', 'maiden name', 'previous last name', 'prior last name', 'birth name', 'former name', 'other last name'] },
    { key: 'dob', label: 'Date of birth', shape: 'date', names: ['dob', 'birth date', 'date of birth', 'birthdate', 'd o b'] },
    { key: 'relationship', label: 'Relationship', shape: 'text', names: ['relationship', 'relation', 'relationship to employee', 'member type', 'person type', 'dependent type', 'rel', 'relationship type'] },
    { key: 'status', label: 'Employment status', shape: 'text', names: ['status', 'employment status', 'employee status', 'worker status', 'emp status', 'work status'] },
    { key: 'hireDate', label: 'Hire date', shape: 'date', names: ['hire date', 'date of hire', 'start date', 'hired', 'original hire date', 'doh', 'employment start'] },
    { key: 'termDate', label: 'Last day of work', shape: 'date', names: ['termination date', 'term date', 'end date', 'last day', 'last day worked', 'separation date', 'last day of work', 'date of termination', 'employment end', 'terminated on'] },
    { key: 'plan', label: 'Plan', shape: 'text', required: true, names: ['plan', 'plan name', 'benefit', 'benefit plan', 'coverage', 'enrolled plan', 'benefit type', 'line of coverage', 'election'] },
    { key: 'tier', label: 'Coverage tier', shape: 'tier', names: ['tier', 'coverage tier', 'coverage level', 'level', 'enrollment tier', 'cov level', 'who is covered', 'election tier'] },
    { key: 'coverageStart', label: 'Coverage start', shape: 'date', names: ['coverage start', 'coverage start date', 'coverage effective date', 'effective date', 'coverage begin', 'benefit start', 'benefit start date', 'enrollment effective', 'cov eff date', 'coverage effective', 'cov start', 'effective'] },
    { key: 'coverageEnd', label: 'Coverage end', shape: 'date', names: ['coverage end', 'coverage end date', 'benefit end date', 'benefit end', 'coverage termination date', 'cov end', 'cov term date', 'coverage through'] },
    { key: 'disabled', label: 'Disabled dependent', shape: 'text', names: ['disabled', 'disabled dependent', 'disability', 'disabled dep', 'disabled flag', 'incapacitated dependent'] },
  ],
  payroll: [
    ...NAME_FIELDS,
    EMPLOYEE_ID,
    { key: 'payDate', label: 'Pay date', shape: 'date', names: ['pay date', 'check date', 'paydate', 'payment date', 'date', 'payday', 'paid on', 'chk date'] },
    { key: 'code', label: 'Deduction', shape: 'text', required: true, names: ['deduction', 'deduction code', 'code', 'deduction name', 'ded code', 'description', 'deduction type', 'benefit', 'deduction description', 'item'] },
    { key: 'amount', label: 'Employee amount', shape: 'money', required: true, names: ['employee amount', 'ee amount', 'amount', 'employee deduction', 'deduction amount', 'ee deduction', 'employee contribution', 'ee contribution', 'withheld', 'amount withheld', 'current amount', 'ee amt'] },
    { key: 'memo', label: 'Memo', shape: 'text', names: ['memo', 'note', 'notes', 'comment', 'comments', 'remarks', 'adjustment note'] },
  ],
};

export const normHeader = (h: string) =>
  h.toLowerCase().replace(/#/g, ' no ').replace(/[^a-z0-9]+/g, ' ').replace(/\bnumber\b|\bnum\b/g, 'no').trim();

const FORBIDDEN = /\b(ssn|ss no|sss?n?4|soc(ial)? sec(urity)?|social insurance|tax ?id|tin|itin|sin|bank|routing|iban|acct|account( no)?|salary|wages?|pay ?rate|hourly rate|annual pay|gross pay|net pay)\b/;
const SSN_VALUE = /^\d{3}-\d{2}-\d{4}$/;

/** Social Security, bank and salary columns are never needed here, so they are removed before anything else sees them. */
export function dropSensitive(t: Table): { table: Table; dropped: string[] } {
  const spaced = (h: string) => normHeader(h.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\bS\.?S\.?N\b\.?/i, 'SSN'));
  const bad = t.headers.map((h, i) => FORBIDDEN.test(spaced(h)) || t.rows.some((r) => SSN_VALUE.test(r[i] ?? '')));
  if (!bad.some(Boolean)) return { table: t, dropped: [] };
  const keep = <T>(r: T[]) => r.filter((_, i) => !bad[i]);
  return {
    table: { headers: keep(t.headers), rows: t.rows.map(keep), lines: t.lines },
    dropped: t.headers.filter((_, i) => bad[i]),
  };
}

function headerScore(header: string, field: Field): number {
  const h = normHeader(header);
  if (!h) return 0;
  const names = field.names.map(normHeader);
  const exact = names.indexOf(h);
  if (exact >= 0) return 100 - Math.min(exact, 20);
  const words = new Set(h.split(' '));
  let best = 0;
  for (const n of names) {
    const nw = n.split(' ');
    const hit = nw.filter((w) => words.has(w)).length;
    if (hit === nw.length && nw.length > 1) best = Math.max(best, 70 - (words.size - nw.length) * 5);
    else if (hit === nw.length) best = Math.max(best, 45 - (words.size - 1) * 5);
  }
  return best;
}

function shapeFits(values: string[], shape: Shape): number {
  const filled = values.filter((v) => v.trim());
  if (!filled.length) return 0.5;
  const ok = (v: string) =>
    shape === 'date' ? parseDate(v) !== null || parseDate(v, true) !== null
    : shape === 'money' ? parseMoney(v) !== null
    : shape === 'month' ? parseMonth(v) !== null || parseMonth(v, true) !== null
    : shape === 'tier' ? parseTier(v) !== null
    : true;
  return filled.filter(ok).length / filled.length;
}

/** Matches headers to the fields the check needs. Each column is used once; the content must fit the field. */
export function guessMapping(table: Table, kind: FileKind): Mapping {
  const sample = table.rows.slice(0, 40);
  const options: { key: string; col: number; score: number }[] = [];
  for (const field of FIELDS[kind]) {
    table.headers.forEach((h, col) => {
      let score = headerScore(h, field);
      if (!score) return;
      if (field.shape !== 'text') {
        const fit = shapeFits(sample.map((r) => r[col] ?? ''), field.shape);
        if (fit < 0.4) return;
        score *= 0.5 + fit / 2;
      }
      options.push({ key: field.key, col, score });
    });
  }
  options.sort((a, b) => b.score - a.score);
  const map: Mapping = {};
  const used = new Set<number>();
  for (const o of options) {
    if (o.score < 25 || o.key in map || used.has(o.col)) continue;
    map[o.key] = o.col;
    used.add(o.col);
  }
  // An unknown header can still be recognised by what is under it, if exactly one spare column fits.
  for (const [key, fits] of [
    ['tier', (v: string) => parseTier(v) !== null],
    ['amount', (v: string) => /[$.]\d/.test(v) && parseMoney(v) !== null],
  ] as const) {
    if (key in map || !FIELDS[kind].some((f) => f.key === key)) continue;
    const spare = table.headers.map((_, i) => i).filter((i) => {
      if (used.has(i)) return false;
      const filled = sample.map((r) => r[i] ?? '').filter(Boolean);
      return filled.length > 0 && filled.filter(fits).length / filled.length >= (key === 'tier' ? 0.9 : 0.5);
    });
    if (spare.length === 1) {
      map[key] = spare[0];
      used.add(spare[0]);
    }
  }
  return map;
}

/** Checks that cannot run because a column is missing. Said out loud, so a clean result is never mistaken for a full one. */
export function skippedChecks(mapping: Record<FileKind, Mapping>): string[] {
  const has = (k: FileKind, f: string) => f in mapping[k];
  return [
    !has('invoice', 'tier') && 'The invoice has no coverage tier column, so wrong tiers were not checked.',
    !has('hr', 'tier') && 'The HR list has no coverage tier column, so tiers, prices and deductions were not checked.',
    !has('invoice', 'month') && 'The invoice has no coverage month column, so every line was read as this month and past-month charges cannot be told apart.',
    !has('hr', 'status') && !has('hr', 'termDate') && !has('hr', 'coverageEnd') && 'The HR list has no status or end dates, so people who left cannot be found.',
    !has('hr', 'relationship') && 'The HR list has no relationship column, so dependents were not checked for age, and any listed there were read as employees.',
    has('hr', 'relationship') && !has('hr', 'dob') && 'The HR list has no dates of birth, so age limits and age-based prices were not checked.',
  ].filter((x): x is string => !!x);
}

/** Fields that must be mapped before the file can be checked. */
export function missingFields(mapping: Mapping, kind: FileKind): string[] {
  const out = FIELDS[kind].filter((f) => f.required && !(f.key in mapping)).map((f) => f.label);
  if (!('name' in mapping) && !('lastName' in mapping)) out.unshift('Name');
  return out;
}

/** Invoices often open with a title block. The header is the early row with the most recognisable column names. */
function readTable(text: string, kind: FileKind): Table {
  const raw = parseCsv(text).filter((r) => r.cells.some((c) => c !== ''));
  if (!raw.length) return { headers: [], rows: [], lines: [] };
  let best = 0;
  let bestScore = -1;
  raw.slice(0, 15).forEach((r, i) => {
    const score = r.cells.filter((c) => FIELDS[kind].some((f) => headerScore(c, f) >= 60)).length;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  const headers = raw[best].cells;
  const width = headers.length;
  const body = raw.slice(best + 1);
  return {
    headers,
    rows: body.map((r) => Array.from({ length: width }, (_, i) => r.cells[i] ?? '')),
    lines: body.map((r) => r.line),
  };
}

export function readFile(text: string, kind: FileKind): FileInput & { dropped: string[] } {
  const { table, dropped } = dropSensitive(readTable(text, kind));
  return { table, mapping: guessMapping(table, kind), dropped };
}
