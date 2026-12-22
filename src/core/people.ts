import { nameFromParts, parseName, plain, type PersonName } from './names.ts';
import type { Benefit, FileInput, FileKind, PlanSettings, RowRef, Settings, Tier } from './types.ts';
import {
  isDayFirst, monthOf, normaliseId, parseDate, parseMoney, parseMonth, parseRelationship, parseStatus, parseTier, parseYes,
  type HrStatus,
} from './values.ts';

export interface Dependent {
  name: PersonName;
  relationship: 'spouse' | 'child';
  dob: string | null;
  disabled: boolean;
  start: string | null;
  end: string | null;
  row: number;
}

export interface Enrollment {
  benefit: Benefit;
  tier: Tier | null;
  start: string | null;
  end: string | null;
  dependents: Dependent[];
  row: number;
}

export interface HrPerson {
  key: string;
  id: string;
  display: string;
  /** Legal name first, then names built from the preferred and former-name columns. */
  names: PersonName[];
  dob: string | null;
  hireDate: string | null;
  termDate: string | null;
  status: HrStatus | null;
  enrollments: Enrollment[];
  waived: Set<Benefit>;
  rows: number[];
}

export interface InvoiceLine {
  row: number;
  benefit: Benefit;
  tier: Tier | null;
  month: string;
  amount: number;
  adjustment: boolean;
}

export interface Subscriber {
  key: string;
  id: string;
  memberId: string;
  display: string;
  name: PersonName;
  dob: string | null;
  lines: InvoiceLine[];
}

export interface Deduction {
  row: number;
  benefit: Benefit;
  payDate: string | null;
  amount: number;
  catchUp: boolean;
}

export interface PayPerson {
  key: string;
  id: string;
  display: string;
  name: PersonName;
  dob: null;
  lines: Deduction[];
}

export const refs = (file: FileKind, rows: number[]): RowRef[] => rows.map((row) => ({ file, row }));

/** Built-in words for common lines of cover, used when the settings do not name a plan. */
const KNOWN: [Benefit, string, RegExp][] = [
  ['dental', 'Dental', /\b(dental|dent|den|dhmo|dppo)\b/],
  ['vision', 'Vision', /\b(vision|vis|eye)\b/],
  ['life', 'Life', /\b(life|add|ad d)\b/],
  ['disability', 'Disability', /\b(disability|std|ltd)\b/],
  ['medical', 'Medical', /\b(medical|med|health|ppo|hmo|epo|pos|hdhp|hsa|oap|gold|silver|bronze|platinum)\b/],
];

/** Network types say nothing about the line of cover: "Dental PPO" is not the medical PPO. */
const NETWORK_ONLY = /^(ppo|hmo|epo|pos|gold|silver|bronze|platinum|plan|group|basic|plus|premium|s125|pre tax| )+$/;

/** "MED125" reads as "med 125". */
const words = (s: string) => ` ${s.toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').replace(/[^a-z0-9]+/g, ' ').trim()} `;

export function identifyPlan(text: string, plans: PlanSettings[]): { id: Benefit; label: string } | null {
  const t = words(text);
  let best: { plan: PlanSettings; len: number } | null = null;
  for (const plan of plans)
    for (const alias of [plan.id, plan.label, ...plan.aliases]) {
      const a = words(alias);
      if (!a.trim() || !t.includes(a)) continue;
      const len = NETWORK_ONLY.test(a.trim()) ? a.length / 100 : a.length;
      if (!best || len > best.len) best = { plan, len };
    }
  if (best && best.len >= 1) return { id: best.plan.id, label: best.plan.label };
  const known = KNOWN.find(([, , re]) => re.test(t));
  if (known && (!best || known[0] !== 'medical')) return { id: known[0], label: known[1] };
  return best ? { id: best.plan.id, label: best.plan.label } : null;
}

/** Gives field access by canonical name for one file. */
function reader(input: FileInput) {
  const { table, mapping } = input;
  const cell = (r: number, f: string) => (f in mapping ? (table.rows[r][mapping[f]] ?? '').trim() : '');
  const dayFirst: Record<string, boolean> = {};
  for (const f of ['dob', 'hireDate', 'termDate', 'coverageStart', 'coverageEnd', 'payDate', 'month'])
    if (f in mapping) dayFirst[f] = isDayFirst(table.rows.map((r) => r[mapping[f]] ?? ''));
  return {
    n: table.rows.length,
    has: (f: string) => f in mapping,
    cell,
    date: (r: number, f: string) => parseDate(cell(r, f), dayFirst[f]),
    month: (r: number, f: string) => parseMonth(cell(r, f), dayFirst[f]),
    money: (r: number, f: string) => parseMoney(cell(r, f)),
    name: (r: number): PersonName => {
      const last = cell(r, 'lastName');
      const first = cell(r, 'firstName');
      if (last && first) return nameFromParts(first, last);
      return parseName(cell(r, 'name') || last || first);
    },
  };
}

/** Includes Jr and Sr: a father and son can work at the same place. */
const nameKeyOf = (n: PersonName) => `${plain(n.last)}|${plain(n.first)}${n.suffix ? `|${n.suffix}` : ''}`;

const TOTAL = /^(sub ?total|total|grand total|totals|balance|amount due|page \d|end of)/i;

/** Subtotal and total rows, but not a plan that happens to be called "Total Health". */
const isTotalRow = (cells: string[], name: PersonName, planKnown: boolean) =>
  TOTAL.test(name.raw) || (!planKnown && TOTAL.test(cells.find((c) => c.trim()) ?? ''));

/** A name goes into messages a person approves, so line breaks and control characters in a cell must not add lines to them. */
export function display(n: PersonName): string {
  const raw = n.raw.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 80);
  const m = raw.match(/^([^,]+),\s*(.+)$/);
  const text = m ? `${m[2]} ${m[1]}` : raw;
  // Carriers often print in capitals.
  return text === text.toUpperCase() ? text.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase()) : text;
}

export function readHr(input: FileInput, settings: Settings): { people: HrPerson[]; problems: string[] } {
  const r = reader(input);
  const problems: string[] = [];
  const people = new Map<string, HrPerson>();
  let current: HrPerson | null = null;
  const dependentRows: { person: HrPerson; row: number }[] = [];
  let unknownPlans = 0;

  for (let i = 0; i < r.n; i++) {
    const name = r.name(i);
    if (!name.last || TOTAL.test(name.raw)) continue;
    const rel = parseRelationship(r.cell(i, 'relationship'));
    const id = normaliseId(r.cell(i, 'employeeId'));
    if (rel !== 'employee') {
      const owner: HrPerson | null = id ? (people.get(`id:${id}`) ?? null) : current;
      if (owner) dependentRows.push({ person: owner, row: i });
      else problems.push(`HR row ${input.table.lines[i]}: a dependent with no employee above it was skipped.`);
      continue;
    }
    const dob = r.date(i, 'dob');
    const key = id ? `id:${id}` : `name:${nameKeyOf(name)}|${dob ?? ''}`;
    let p = people.get(key);
    if (!p) {
      const names = [name];
      const preferred = r.cell(i, 'preferredName');
      const former = r.cell(i, 'formerLastName');
      if (preferred) names.push(nameFromParts(preferred, name.last));
      if (former) names.push(nameFromParts(name.first, former));
      if (preferred && former) names.push(nameFromParts(preferred, former));
      p = {
        key, id, names, display: display(name), dob,
        hireDate: r.date(i, 'hireDate'), termDate: r.date(i, 'termDate'), status: parseStatus(r.cell(i, 'status')),
        enrollments: [], waived: new Set(), rows: [],
      };
      if (!p.status) p.status = p.termDate ? 'left' : 'active';
      people.set(key, p);
    }
    p.rows.push(i);
    current = p;
    const planText = r.cell(i, 'plan');
    const plan = identifyPlan(planText, settings.plans);
    const tier = parseTier(r.cell(i, 'tier'));
    const waivedPlan = parseTier(planText) === 'WAIVED';
    if (waivedPlan || tier === 'WAIVED') {
      if (plan) p.waived.add(plan.id);
      continue;
    }
    if (!plan) {
      if (planText) unknownPlans++;
      continue;
    }
    p.enrollments.push({ benefit: plan.id, tier, start: r.date(i, 'coverageStart'), end: r.date(i, 'coverageEnd'), dependents: [], row: i });
  }

  for (const { person, row } of dependentRows) {
    const planText = r.cell(row, 'plan');
    const plan = identifyPlan(planText, settings.plans);
    const dep: Dependent = {
      name: r.name(row),
      relationship: parseRelationship(r.cell(row, 'relationship')) as 'spouse' | 'child',
      dob: r.date(row, 'dob'),
      disabled: parseYes(r.cell(row, 'disabled')),
      start: r.date(row, 'coverageStart'),
      end: r.date(row, 'coverageEnd'),
      row,
    };
    // A dependent row with no plan belongs to every plan whose tier includes dependents.
    for (const e of person.enrollments) if (plan ? e.benefit === plan.id : e.tier !== 'EE') e.dependents.push(dep);
  }
  if (unknownPlans) problems.push(`${unknownPlans} HR rows name a plan that is not in the settings and were skipped.`);
  return { people: [...people.values()], problems };
}

export function readInvoice(input: FileInput, settings: Settings): { subscribers: Subscriber[]; problems: string[]; total: number; lines: number } {
  const r = reader(input);
  const problems: string[] = [];
  const subs = new Map<string, Subscriber>();
  let total = 0;
  let lines = 0;
  for (let i = 0; i < r.n; i++) {
    const name = r.name(i);
    const amount = r.money(i, 'amount');
    const plan = identifyPlan(r.cell(i, 'plan'), settings.plans);
    if (!name.last || isTotalRow(input.table.rows[i], name, !!plan)) continue;
    if (amount === null) {
      problems.push(`Invoice row ${input.table.lines[i]}: could not read the amount for ${display(name)}.`);
      continue;
    }
    if (!plan) {
      problems.push(`Invoice row ${input.table.lines[i]}: plan "${r.cell(i, 'plan')}" not recognised.`);
      continue;
    }
    total += amount;
    lines++;
    const id = normaliseId(r.cell(i, 'employeeId'));
    const memberId = normaliseId(r.cell(i, 'subscriberId'));
    const dob = r.date(i, 'dob');
    const nameKey = nameKeyOf(name);
    const key = `${id}/${memberId}/${memberId || id ? '' : `${nameKey}|${dob ?? ''}`}`;
    let s = subs.get(key);
    // The same number printed with two different names is two people until someone says otherwise.
    if (s && nameKeyOf(s.name) !== nameKey) s = subs.get(`${key}~${nameKey}`);
    if (!s) {
      const k = subs.has(key) ? `${key}~${nameKey}` : key;
      s = { key: k, id, memberId, display: display(name), name, dob, lines: [] };
      subs.set(k, s);
    }
    const month = r.month(i, 'month') ?? settings.invoiceMonth;
    const tier = parseTier(r.cell(i, 'tier'));
    s.lines.push({
      row: i, benefit: plan.id, tier: tier === 'WAIVED' ? null : tier, month, amount,
      adjustment: month !== settings.invoiceMonth || /adj|retro|credit|prior/i.test(r.cell(i, 'lineType')),
    });
  }
  return { subscribers: [...subs.values()], problems, total, lines };
}

export function readPayroll(input: FileInput, settings: Settings): { people: PayPerson[]; problems: string[]; payDates: string[]; lines: number } {
  const r = reader(input);
  const problems: string[] = [];
  const people = new Map<string, PayPerson>();
  const dates = new Set<string>();
  let lines = 0;
  let otherMonths = 0;
  for (let i = 0; i < r.n; i++) {
    const name = r.name(i);
    const plan = identifyPlan(r.cell(i, 'code'), settings.plans);
    if (!name.last || isTotalRow(input.table.rows[i], name, !!plan)) continue;
    const payDate = r.date(i, 'payDate');
    if (payDate && monthOf(payDate) !== settings.invoiceMonth) {
      otherMonths++;
      continue;
    }
    if (payDate) dates.add(payDate);
    const id = normaliseId(r.cell(i, 'employeeId'));
    const key = `${id}|${nameKeyOf(name)}`;
    let p = people.get(key);
    if (!p) {
      p = { key, id, display: display(name), name, dob: null, lines: [] };
      people.set(key, p);
    }
    const amount = r.money(i, 'amount');
    if (!plan || amount === null) continue; // taxes, 401(k) and other deductions
    lines++;
    p.lines.push({ row: i, benefit: plan.id, payDate, amount, catchUp: /catch|retro|arrear|prior|missed|correct|refund/i.test(r.cell(i, 'memo')) });
  }
  if (otherMonths) problems.push(`${otherMonths} payroll rows are for other months and were left out.`);
  return { people: [...people.values()], problems, payDates: [...dates].sort(), lines };
}
