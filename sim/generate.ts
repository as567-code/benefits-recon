/**
 * Makes fictional companies with known errors.
 * It does its own premium and date arithmetic. From src/core it takes only settings data and types, never the checking logic.
 */
import { DEFAULTS, FEDERAL_AGE_CURVE } from '../src/core/settings.ts';
import type { FileKind, FindingType, Owner, PlanSettings, Settings, Tier } from '../src/core/types.ts';
import { COMPANY_A, COMPANY_B, FIRST, INSURERS, LAST } from './pools.ts';
import { Rng } from './rng.ts';

export interface Planted {
  type: FindingType;
  variant: string;
  /** HR employee ID, "plan:<id>", or the invoice name for someone HR has never heard of. */
  who: string;
  benefits: string[];
  amount: number;
  owner: Owner;
}
export interface LookAlike {
  kind: string;
  who: string;
}
export interface Company {
  seed: number;
  size: number;
  settings: Settings;
  csv: Record<FileKind, string>;
  /** True employee ID behind each data row, in file order. */
  rowOwner: Record<FileKind, string[]>;
  /** True "First Last" for each employee ID. */
  nameOf: Record<string, string>;
  planted: Planted[];
  lookAlikes: LookAlike[];
}

interface Dep { first: string; last: string; rel: 'Spouse' | 'Child'; dob: string; disabled: boolean }
interface Cover { benefit: string; tier: Tier; start: string; end: string | null; deps: Dep[] }
interface Emp {
  id: string; first: string; last: string; preferred: string; former: string; suffix: string; dob: string; hire: string; term: string | null;
  status: 'Active' | 'Terminated' | 'On Leave' | 'COBRA'; covers: Cover[]; waived: string[]; inHr: boolean; paid: boolean;
  invoiceTouched: boolean; payTouched: boolean; memberId: string;
}
interface Line { emp: Emp; benefit: string; tier: Tier; month: string; amount: number; type: string; memberId?: string; first?: string }
interface Pay { emp: Emp; benefit: string; date: string; amount: number; memo: string }

const r2 = (n: number) => Math.round(n * 100 + 1e-7) / 100;
const p2 = (n: number) => String(n).padStart(2, '0');
const dim = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const shift = (m: string, n: number) => {
  const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}`;
};
const age = (dob: string, on: string) => +on.slice(0, 4) - +dob.slice(0, 4) - (on.slice(5) < dob.slice(5) ? 1 : 0);

/**
 * `hard` makes files the check was never tuned on: no IDs or birthdays on the invoice, more nicknames and typos,
 * wrong birthdays and missing leaving dates in HR, and catch-up deductions nobody wrote a note for.
 */
export function generate(seed: number, opts: { size?: number; month?: string; hard?: boolean } = {}): Company {
  const g = new Rng(seed);
  const hard = opts.hard ?? false;
  const size = opts.size ?? Math.round(15 * Math.pow(200 / 15, g.next()));
  const month = opts.month ?? `2026-${p2(g.int(3, 11))}`;
  const renewal = g.weighted([['2026-01-01', 7], [+month.slice(5) >= 4 ? '2026-04-01' : '2026-01-01', 1], [+month.slice(5) >= 7 ? '2026-07-01' : '2025-07-01', 2]] as const);
  const ageRated = size <= 50;
  const first = `${month}-01`;
  const last = `${month}-${dim(month)}`;

  // ---- plans and rules ----
  const rates = (ee: number) => ({ EE: r2(ee), ES: r2(ee * 2.1), EC: r2(ee * 1.85), FAM: r2(ee * 2.95) });
  const growth = 1 + g.int(4, 13) / 100;
  const share = { employee: g.pick([0, 0.1, 0.2, 0.25]), dependents: g.pick([0.3, 0.5, 0.75]) };
  const den = 34 + g.int(0, 1800) / 100;
  const vis = 6 + g.int(0, 500) / 100;
  const med = 520 + g.int(0, 26000) / 100;
  const base = 330 + g.int(0, 16000) / 100;
  const plans: PlanSettings[] = [
    ageRated
      ? { id: 'medical', label: 'Medical', aliases: ['med', 'ppo', 'medical ppo'], rating: 'age', ageBase: r2(base), previousAgeBase: r2(base / growth), employeeShare: share }
      : { id: 'medical', label: 'Medical', aliases: ['med', 'ppo', 'medical ppo'], rating: 'composite', rates: rates(med), previousRates: rates(med / growth), employeeShare: share },
    { id: 'dental', label: 'Dental', aliases: ['den', 'dental ppo'], rating: 'composite', rates: rates(den), previousRates: rates(den / 1.05), employeeShare: { employee: 0.25, dependents: 0.6 } },
    { id: 'vision', label: 'Vision', aliases: ['vis'], rating: 'composite', rates: rates(vis), previousRates: rates(vis / 1.04), employeeShare: { employee: 0.5, dependents: 1 } },
  ];
  const settings: Settings = {
    ...structuredClone(DEFAULTS),
    client: `${g.pick(COMPANY_A)} ${g.pick(COMPANY_B)}`, insurer: g.pick(INSURERS), invoiceMonth: month, planYearStart: renewal,
    coverageStartRule: g.weighted([['first-of-next-month', 6], ['date-of-hire', 2], ['first-after-30-days', 2]] as const),
    coverageEndRule: g.weighted([['end-of-month', 8], ['last-day-worked', 2]] as const),
    partialMonthBilling: g.weighted([['full-month', 6], ['fifteenth', 3], ['daily', 1]] as const),
    dependentEndRule: g.weighted([['end-of-birthday-month', 8], ['end-of-year', 2]] as const),
    deductionsPerYear: g.weighted([[24, 6], [26, 3], [12, 1]] as const),
    plans,
  };
  const S = settings;

  // ---- this file's own arithmetic ----
  const curve = (b: number, a: number) => r2(b * FEDERAL_AGE_CURVE[Math.min(64, Math.max(14, a))]);
  const ageOnDate = (m: string) => (m >= renewal.slice(0, 7) ? renewal : `${+renewal.slice(0, 4) - 1}${renewal.slice(4)}`);
  function premium(e: Emp, c: Cover, m = month, o: { tier?: Tier; old?: boolean; on?: string; allKids?: boolean; ageShift?: number } = {}): { total: number; own: number } {
    const plan = plans.find((p) => p.id === c.benefit)!;
    const old = o.old ?? m < renewal.slice(0, 7);
    if (plan.rating === 'composite') {
      const t = (old ? plan.previousRates! : plan.rates!) as Record<Tier, number>;
      return { total: t[o.tier ?? c.tier], own: t.EE };
    }
    const b = old ? plan.previousAgeBase! : plan.ageBase!;
    const on = o.on ?? ageOnDate(m);
    const own = curve(b, age(e.dob, on) + (o.ageShift ?? 0));
    if (o.tier === 'EE') return { total: own, own };
    let total = own;
    const kids = c.deps.filter((d) => d.rel === 'Child').map((d) => age(d.dob, on)).sort((x, y) => y - x);
    for (const d of c.deps) if (d.rel === 'Spouse') total += curve(b, age(d.dob, on));
    let young = 0;
    for (const k of kids) if (k >= 21 || o.allKids || ++young <= 3) total += curve(b, k);
    return { total: r2(total), own };
  }
  /** Part of the month the insurer bills. */
  function part(c: { start: string; end: string | null }, m = month): number {
    const a = `${m}-01`;
    const z = `${m}-${dim(m)}`;
    if (c.start > z || (c.end && c.end < a)) return 0;
    const s = c.start > a ? +c.start.slice(8) : 1;
    const e = c.end && c.end < z ? +c.end.slice(8) : dim(m);
    if (S.partialMonthBilling === 'full-month') return 1;
    if (S.partialMonthBilling === 'fifteenth') return s <= 15 && e > 15 ? 1 : 0;
    return (e - s + 1) / dim(m);
  }
  function perCheck(benefit: string, cost: { total: number; own: number }): number {
    const sh = plans.find((p) => p.id === benefit)!.employeeShare!;
    return r2(((cost.own * sh.employee + (cost.total - cost.own) * sh.dependents) * 12) / S.deductionsPerYear);
  }
  /** Dates with benefit deductions, and every payday. They differ when 24 deductions are spread over 26 paychecks. */
  const payDates: string[] = [];
  const allPaydays: string[] = [];
  const biweekly = () => {
    for (let d = g.chance(0.5) ? g.int(1, 2) : g.int(3, 14); d <= dim(month); d += 14) allPaydays.push(`${month}-${p2(d)}`);
  };
  if (S.deductionsPerYear === 26) {
    biweekly();
    payDates.push(...allPaydays);
  } else if (S.deductionsPerYear === 24 && g.chance(0.4)) {
    biweekly();
    payDates.push(...allPaydays.slice(0, 2));
  } else if (S.deductionsPerYear === 12) payDates.push(last);
  else payDates.push(`${month}-15`, last);

  if (!allPaydays.length) allPaydays.push(...payDates);

  // ---- people ----
  const ids = new Set<string>();
  const usedNames = new Set<string>();
  const newId = () => {
    for (;;) {
      const id = String(g.int(1000, 9999));
      if (!ids.has(id)) return ids.add(id), id;
    }
  };
  const birth = (lo: number, hi: number) => `${2026 - g.int(lo, hi)}-${p2(g.int(1, 12))}-${p2(g.int(1, 28))}`;
  const hiredBefore = () => {
    const back = g.int(8, 70);
    const m = shift(month, -back);
    return `${m}-${p2(g.int(1, 28))}`;
  };
  const child = (e: { last: string }, lo: number, hi: number): Dep => ({ first: g.pick(FIRST)[0], last: e.last, rel: 'Child', dob: birth(lo, hi), disabled: false });

  function person(over: Partial<Emp> = {}): Emp {
    let f = g.pick(FIRST);
    let l = g.pick(LAST);
    for (let i = 0; i < 50 && usedNames.has(`${f[0]} ${l}`); i++) {
      f = g.pick(FIRST);
      l = g.pick(LAST);
    }
    usedNames.add(`${f[0]} ${l}`);
    const e: Emp = {
      id: newId(), first: f[0], last: l, preferred: f[1].length && g.chance(0.35) ? g.pick(f[1]) : '', former: '', suffix: '', dob: birth(22, 63), hire: hiredBefore(), term: null,
      status: 'Active', covers: [], waived: [], inHr: true, paid: true, invoiceTouched: false, payTouched: false, memberId: `W${g.int(100000000, 999999999)}`, ...over,
    };
    enroll(e, renewal > startAfterHire(e.hire) ? renewal : startAfterHire(e.hire));
    return e;
  }
  function startAfterHire(h: string): string {
    if (S.coverageStartRule === 'date-of-hire') return h;
    if (S.coverageStartRule === 'first-of-next-month') return `${shift(h.slice(0, 7), 1)}-01`;
    const d = new Date(Date.UTC(+h.slice(0, 4), +h.slice(5, 7) - 1, +h.slice(8) + 30)).toISOString().slice(0, 10);
    return d.endsWith('-01') ? d : `${shift(d.slice(0, 7), 1)}-01`;
  }
  function endAfterTerm(t: string): string {
    return S.coverageEndRule === 'end-of-month' ? `${t.slice(0, 7)}-${dim(t.slice(0, 7))}` : t;
  }
  function family(e: Emp, tier: Tier): Dep[] {
    const own = age(e.dob, first);
    const deps: Dep[] = [];
    if (tier === 'ES' || tier === 'FAM') deps.push({ first: g.pick(FIRST)[0], last: g.chance(0.8) ? e.last : g.pick(LAST), rel: 'Spouse', dob: birth(Math.max(21, own - 5), Math.min(66, own + 5)), disabled: false });
    if (tier === 'EC' || tier === 'FAM') for (let i = 0, n = g.weighted([[1, 4], [2, 4], [3, 2], [4, 1]] as const); i < n; i++) deps.push(child(e, 1, Math.max(2, Math.min(24, own - 20))));
    return deps;
  }
  function enroll(e: Emp, start: string): void {
    const tier = g.weighted([['EE', 55], ['ES', 15], ['EC', 10], ['FAM', 20]] as const);
    const deps = family(e, tier);
    for (const b of ['medical', 'dental', 'vision']) {
      if (g.chance(b === 'medical' ? 0.1 : b === 'dental' ? 0.18 : 0.3)) e.waived.push(b);
      else e.covers.push({ benefit: b, tier, start, end: null, deps });
    }
  }
  const staff = Array.from({ length: size }, () => person());
  const lines: Line[] = [];
  const pays: Pay[] = [];
  const planted: Planted[] = [];
  const looks: LookAlike[] = [];
  const look = (kind: string, e: { id: string } | null) => looks.push({ kind, who: e?.id ?? '*' });
  const free = (test: (e: Emp) => boolean = () => true): Emp | null => {
    const c = staff.filter((e) => e.status === 'Active' && e.inHr && !e.invoiceTouched && !e.payTouched && !e.term && e.covers.length > 0 && e.covers[0].start <= first && test(e));
    return c.length ? g.pick(c) : null;
  };
  /** About `n` times out of a hundred employees, at least now and then in small companies. */
  const times = (per100: number) => {
    const x = (size * per100) / 100;
    return Math.floor(x) + (g.chance(x - Math.floor(x)) ? 1 : 0);
  };
  const setDates = (e: Emp, start: string) => e.covers.forEach((c) => (c.start = start));
  const leave = (e: Emp, t: string) => {
    e.term = t;
    e.status = 'Terminated';
    e.covers.forEach((c) => (c.end = endAfterTerm(t)));
  };

  // ---- situations that are right, but look wrong ----
  for (let i = times(2.5); i > 0; i--) {
    const h = `${month}-${p2(g.int(2, 27))}`;
    const e = person({ hire: h });
    setDates(e, S.coverageStartRule === 'date-of-hire' ? `${shift(month, 1)}-01` : startAfterHire(h));
    e.invoiceTouched = e.payTouched = true;
    if (e.covers.length) look('new hire, cover starts later', e);
    staff.push(e);
  }
  for (let i = times(1.5); i > 0; i--) {
    const e = free();
    if (!e) break;
    leave(e, `${month}-${p2(g.int(17, dim(month) - 1))}`);
    e.invoiceTouched = e.payTouched = true;
    look('left this month, cover runs on', e);
  }
  for (let i = times(1); i > 0; i--) {
    const e = free();
    if (!e) break;
    e.term = `${shift(month, -g.int(1, 6))}-${p2(g.int(1, 28))}`;
    e.status = 'COBRA';
    e.paid = false;
    e.invoiceTouched = e.payTouched = true;
    look('left, chose COBRA', e);
  }
  for (let i = times(1); i > 0; i--) {
    const e = free();
    if (!e) break;
    const back = g.int(1, 2);
    leave(e, `${shift(month, -back - 1)}-${p2(g.int(17, 28))}`);
    e.covers.forEach((c) => (c.end = `${shift(month, -back - 1)}-${dim(shift(month, -back - 1))}`));
    e.paid = false;
    e.invoiceTouched = e.payTouched = true;
    for (const c of e.covers) for (let k = back; k >= 1; k--) lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month: shift(month, -k), amount: -premium(e, c, shift(month, -k)).total, type: 'Retro Credit' });
    look('late termination, credited in full', e);
  }
  for (let i = times(1.2); i > 0; i--) {
    const e = free((x) => x.covers.length > 0);
    if (!e) break;
    const m1 = shift(month, -1);
    e.hire = `${shift(month, -2)}-${p2(g.int(2, 27))}`;
    setDates(e, `${m1}-01`);
    e.invoiceTouched = true;
    for (const c of e.covers) lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month: m1, amount: premium(e, c, m1).total, type: 'Retro Add' });
    look('added late, two months billed', e);
  }
  for (let i = times(0.8); i > 0; i--) {
    const e = free((x) => x.covers[0].tier !== 'EE' && x.covers.some((c) => plans.find((p) => p.id === c.benefit)!.rating === 'composite'));
    if (!e) break;
    const m1 = shift(month, -1);
    if (m1 < renewal.slice(0, 7)) break;
    e.invoiceTouched = true;
    for (const c of e.covers) {
      c.start = `${m1}-01`;
      lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month: m1, amount: r2(premium(e, c, m1).total - premium(e, c, m1, { tier: 'EE' }).total), type: 'Tier Change' });
    }
    look('tier change, difference billed late', e);
  }
  for (let i = times(0.8); i > 0; i--) {
    const e = free();
    if (!e) break;
    e.status = 'On Leave';
    e.paid = false;
    e.invoiceTouched = e.payTouched = true;
    look('on leave, no paycheck', e);
  }
  for (let i = times(0.8); i > 0; i--) {
    const e = free((x) => x.covers[0].tier === 'EC' || x.covers[0].tier === 'FAM');
    if (!e) break;
    e.dob = birth(50, 63);
    const d = { ...child(e, 28, 33), disabled: true };
    e.covers[0].deps.push(d);
    e.invoiceTouched = true;
    look('disabled dependent over the limit', e);
  }
  for (let i = times(0.7); i > 0; i--) {
    const e = free((x) => x.covers[0].tier === 'EC' || x.covers[0].tier === 'FAM');
    if (!e) break;
    e.dob = birth(50, 63);
    const d = child(e, 5, 6);
    d.dob = `${+month.slice(0, 4) - 26}-${month.slice(5)}-${p2(g.int(1, 28))}`;
    e.covers[0].deps.push(d);
    e.invoiceTouched = true;
    look('dependent reaches the limit this month', e);
  }
  if (size > 30 && g.chance(0.4)) {
    const a = free();
    if (a) {
      a.suffix = 'Sr';
      a.dob = birth(52, 63);
      const b = person({ last: a.last, first: a.first, preferred: '', suffix: 'Jr', dob: birth(23, 30) });
      a.preferred = '';
      b.invoiceTouched = b.payTouched = a.invoiceTouched = a.payTouched = true;
      staff.push(b);
      look('father and son, same name', a);
      look('father and son, same name', b);
    }
  }
  if (S.partialMonthBilling === 'fifteenth' && g.chance(0.6)) {
    const e = person({ hire: `${month}-${p2(g.int(17, 25))}` });
    setDates(e, e.hire);
    e.invoiceTouched = e.payTouched = true;
    if (e.covers.length) look('started after the 15th, not billed yet', e);
    e.paid = false;
    staff.push(e);
  }
  if (allPaydays.length === 3) look('three paydays', null);

  // ---- planted errors that change who is covered (before the files are written) ----
  const cur = (e: Emp) => e.covers.map((c) => ({ c, p: part(c) }));
  const some = (e: Emp) => (g.chance(0.65) || e.covers.length < 2 ? e.covers : [g.pick(e.covers)]);
  const skipLine = new Set<string>();
  const override = new Map<string, { tier?: Tier; amount: number }>();
  const k = (e: Emp, b: string) => `${e.id}/${b}`;
  const rate = size < 40 ? 1.8 : 1;
  const oldPlan = !ageRated && size >= 40 && g.chance(0.12) ? g.pick(['dental', 'vision', 'medical']) : null;

  for (let i = times(1.1 * rate); i > 0; i--) {
    const e = free();
    if (!e) break;
    leave(e, `${shift(month, -g.int(1, 6))}-${p2(g.int(1, 28))}`);
    e.paid = false;
    e.invoiceTouched = e.payTouched = true;
    const still = some(e);
    let amount = 0;
    for (const c of still) {
      const a = premium(e, c).total;
      amount += a;
      lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month, amount: a, type: 'Current' });
    }
    planted.push({ type: 'left_still_billed', variant: still.length < e.covers.length ? 'one plan left on' : 'all plans', who: e.id, benefits: still.map((c) => c.benefit), amount: r2(amount), owner: 'insurer' });
  }
  for (let i = times(0.8 * rate); i > 0; i--) {
    const v = g.pick(['not in HR', 'waived', 'billed early'] as const);
    if (v === 'waived') {
      const e = free((x) => x.waived.length > 0);
      if (!e) continue;
      const b = g.pick(e.waived);
      const c: Cover = { benefit: b, tier: 'EE', start: renewal, end: null, deps: [] };
      const a = premium(e, c).total;
      lines.push({ emp: e, benefit: b, tier: 'EE', month, amount: a, type: 'Current' });
      e.invoiceTouched = true;
      planted.push({ type: 'billed_not_enrolled', variant: v, who: e.id, benefits: [b], amount: a, owner: 'insurer' });
    } else {
      const e = person(v === 'billed early' ? { hire: `${month}-${p2(g.int(3, 26))}` } : { inHr: false, paid: false });
      if (!e.covers.length) continue;
      if (v === 'billed early') setDates(e, `${shift(month, 1)}-01`);
      e.invoiceTouched = e.payTouched = true;
      let amount = 0;
      for (const c of e.covers) {
        const a = premium(e, c).total;
        amount += a;
        lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month, amount: a, type: 'Current' });
      }
      staff.push(e);
      planted.push({ type: 'billed_not_enrolled', variant: v, who: v === 'not in HR' ? `name:${e.first} ${e.last}` : e.id, benefits: e.covers.map((c) => c.benefit), amount: r2(amount), owner: v === 'not in HR' ? 'hr' : 'insurer' });
    }
  }
  for (let i = times(1 * rate); i > 0; i--) {
    const e = free();
    if (!e) break;
    if (g.chance(0.5)) {
      e.hire = `${shift(month, -3)}-${p2(g.int(2, 27))}`;
      setDates(e, `${shift(month, -g.int(0, 1))}-01`);
    }
    const gone = some(e);
    gone.forEach((c) => skipLine.add(k(e, c.benefit)));
    e.invoiceTouched = true;
    planted.push({ type: 'missing_from_invoice', variant: gone.length < e.covers.length ? 'one plan' : 'all plans', who: e.id, benefits: gone.map((c) => c.benefit), amount: r2(gone.reduce((t, c) => t + premium(e, c).total, 0)), owner: 'insurer' });
  }
  const payAs = new Map<string, { total: number; own: number }>();
  for (let i = times(1.1 * rate); i > 0; i--) {
    const e = free();
    if (!e) break;
    const hrStale = g.chance(0.35);
    const sh = (b: string) => plans.find((p) => p.id === b)!.employeeShare!;
    const from = e.covers[0].tier;
    const to: Tier = from === 'EE' ? g.pick(['ES', 'EC', 'FAM'] as const) : g.chance(0.7) ? 'EE' : from === 'FAM' ? 'ES' : 'FAM';
    let diff = 0;
    const hit: string[] = [];
    for (const c of e.covers) {
      const right = premium(e, c);
      let billed: number;
      if (plans.find((p) => p.id === c.benefit)!.rating === 'composite') billed = premium(e, c, month, { tier: to }).total;
      else if (to === 'EE') billed = right.own;
      else {
        const extra = family(e, to);
        const other: Cover = { ...c, tier: to, deps: extra };
        billed = premium(e, other).total;
      }
      if (Math.abs(billed - right.total) < 0.5) continue;
      override.set(k(e, c.benefit), { tier: to, amount: billed });
      if (hrStale && sh(c.benefit).dependents > 0) payAs.set(k(e, c.benefit), { total: billed, own: right.own });
      diff += billed - right.total;
      hit.push(c.benefit);
    }
    e.invoiceTouched = e.payTouched = true;
    if (hit.length) planted.push({ type: 'wrong_tier', variant: hrStale ? 'HR out of date' : 'insurer wrong', who: e.id, benefits: hit, amount: Math.abs(r2(diff)), owner: hrStale ? 'hr' : 'insurer' });
  }
  for (let i = times(0.9 * rate); i > 0; i--) {
    const e = free((x) => x.covers.some((c) => c.benefit === (ageRated ? 'medical' : c.benefit)));
    if (!e) break;
    const c = ageRated ? e.covers.find((x) => x.benefit === 'medical')! : g.pick(e.covers);
    const right = premium(e, c).total;
    let billed = right;
    let v = '';
    if (ageRated) {
      const today = premium(e, c, month, { on: first }).total;
      const all = premium(e, c, month, { allKids: true }).total;
      if (today !== right && g.chance(0.5)) [billed, v] = [today, 'new age used before renewal'];
      else if (all !== right) [billed, v] = [all, 'every child charged'];
      else {
        [billed, v] = [premium(e, c, month, { ageShift: g.pick([-9, -3, -2, 2, 3, 5, 9]) }).total, 'wrong age band'];
        if (billed === right) [billed, v] = [premium(e, c, month, { old: true }).total, "last year's rate"];
      }
    } else if (c.benefit !== oldPlan && g.chance(0.5)) [billed, v] = [premium(e, c, month, { old: true }).total, "last year's rate"];
    else [billed, v] = [r2(right + g.pick([-1, 1]) * g.int(3, 90)), 'keying error'];
    if (Math.abs(billed - right) < 0.1 || billed <= 0) continue;
    override.set(k(e, c.benefit), { amount: billed });
    e.invoiceTouched = true;
    planted.push({ type: 'rate_error', variant: v, who: e.id, benefits: [c.benefit], amount: Math.abs(r2(billed - right)), owner: 'insurer' });
  }
  for (let i = times(0.8 * rate); i > 0; i--) {
    const v = g.pick(['charged before cover began', 'credit for someone still covered', 'credit too small'] as const);
    const e = free();
    if (!e) break;
    e.invoiceTouched = true;
    const c = g.pick(e.covers);
    const m1 = shift(month, -1);
    if (v === 'charged before cover began') {
      e.hire = `${m1}-${p2(g.int(2, 20))}`;
      setDates(e, first);
      const a = premium(e, c, m1).total;
      lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month: m1, amount: a, type: 'Retro Add' });
      planted.push({ type: 'retro_error', variant: v, who: e.id, benefits: [c.benefit], amount: a, owner: 'insurer' });
    } else if (v === 'credit for someone still covered') {
      setDates(e, renewal < `${shift(month, -3)}-01` ? renewal : `${shift(month, -3)}-01`);
      const a = premium(e, c, m1).total;
      lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month: m1, amount: -a, type: 'Retro Credit' });
      planted.push({ type: 'retro_error', variant: v, who: e.id, benefits: [c.benefit], amount: a, owner: 'insurer' });
    } else {
      leave(e, `${shift(month, -2)}-${p2(g.int(17, 28))}`);
      e.covers.forEach((x) => (x.end = `${shift(month, -2)}-${dim(shift(month, -2))}`));
      e.paid = false;
      e.payTouched = true;
      let short = 0;
      for (const x of e.covers) {
        const full = premium(e, x, m1).total;
        const given = x === c ? r2(full / 2) : full;
        short += x === c ? r2(full - given) : 0;
        lines.push({ emp: e, benefit: x.benefit, tier: x.tier, month: m1, amount: -given, type: 'Retro Credit' });
      }
      planted.push({ type: 'retro_error', variant: v, who: e.id, benefits: [c.benefit], amount: r2(short), owner: 'insurer' });
    }
  }
  for (let i = times(0.7 * rate); i > 0; i--) {
    const e = free();
    if (!e) break;
    e.invoiceTouched = true;
    const c = g.pick(e.covers);
    const a = premium(e, c).total;
    const other = g.chance(0.4);
    const nick = FIRST.find((f) => f[0] === e.first)![1][0];
    lines.push({ emp: e, benefit: c.benefit, tier: c.tier, month, amount: a, type: 'Current', ...(other ? { memberId: `W${g.int(100000000, 999999999)}`, first: nick ?? e.first } : {}) });
    planted.push({ type: 'duplicate_line', variant: other ? 'second member ID' : 'same line twice', who: e.id, benefits: [c.benefit], amount: a, owner: 'insurer' });
  }
  for (let i = times(0.8 * rate); i > 0; i--) {
    const e = free((x) => x.covers[0].tier === 'EC' || x.covers[0].tier === 'FAM');
    if (!e) break;
    e.dob = birth(50, 63);
    const d = child(e, 5, 6);
    const back = S.dependentEndRule === 'end-of-year' ? +month.slice(5) + g.int(0, 8) : g.int(1, 14);
    const born = shift(month, -back);
    d.dob = `${+born.slice(0, 4) - 26}-${born.slice(5)}-${p2(g.int(1, 28))}`;
    e.covers[0].deps.push(d);
    e.invoiceTouched = true;
    const gone = e.covers;
    let amount = 0;
    for (const c of gone) {
      const now = premium(e, c).total;
      const rest = c.deps.filter((x) => x !== d);
      const tier: Tier = rest.some((x) => x.rel === 'Child') ? c.tier : c.tier === 'FAM' ? 'ES' : 'EE';
      amount += now - premium(e, { ...c, deps: rest, tier }).total;
    }
    planted.push({ type: 'dependent_over_age', variant: amount < 0.01 ? 'no premium change' : 'premium falls', who: e.id, benefits: gone.map((c) => c.benefit), amount: r2(amount), owner: 'hr' });
  }

  // Now and then an insurer never loads the new rates for a whole plan.
  if (oldPlan) {
    const b = oldPlan;
    let diff = 0;
    for (const e of staff) {
      const c = e.covers.find((x) => x.benefit === b);
      if (!c || e.invoiceTouched || part(c) === 0 || e.status !== 'Active') continue;
      const right = premium(e, c).total;
      const old = premium(e, c, month, { old: true }).total;
      override.set(k(e, b), { amount: old });
      diff += old - right;
    }
    planted.push({ type: 'rate_error', variant: 'whole plan at old rates', who: `plan:${b}`, benefits: [b], amount: Math.abs(r2(diff)), owner: 'insurer' });
  }

  // ---- write the correct invoice and payroll, with the overrides above ----
  for (const e of staff) {
    if (e.status === 'Terminated' && e.term && e.term < first) continue;
    for (const { c, p } of cur(e)) {
      if (!e.inHr) continue;
      if (p > 0 && !skipLine.has(k(e, c.benefit))) {
        const o = override.get(k(e, c.benefit));
        lines.push({ emp: e, benefit: c.benefit, tier: o?.tier ?? c.tier, month, amount: o?.amount ?? r2(premium(e, c).total * p), type: 'Current' });
      }
      if (e.paid && c.start <= last && p > 0) {
        const each = perCheck(c.benefit, payAs.get(k(e, c.benefit)) ?? premium(e, c));
        for (const d of payDates) if (d >= e.hire && (!e.term || d <= e.term || payDates.length === 1) && each > 0) pays.push({ emp: e, benefit: c.benefit, date: d, amount: each, memo: '' });
      }
    }
  }
  // A charge and its reversal on one invoice.
  for (let i = times(0.6); i > 0; i--) {
    const e = free();
    if (!e) break;
    e.invoiceTouched = true;
    const l = lines.find((x) => x.emp === e && x.month === month);
    if (!l) continue;
    lines.push({ ...l, type: 'Correction' }, { ...l, amount: -l.amount, type: 'Reversal' });
    look('charge and reversal on one invoice', e);
  }

  // ---- payroll errors ----
  const payFree = () => {
    const c = staff.filter((e) => e.status === 'Active' && !e.payTouched && e.paid && !e.term && pays.some((p) => p.emp === e));
    return c.length ? g.pick(c) : null;
  };
  const drop = (e: Emp, b: string, date?: string) => {
    for (let i = pays.length - 1; i >= 0; i--) if (pays[i].emp === e && pays[i].benefit === b && (!date || pays[i].date === date)) pays.splice(i, 1);
  };
  for (let i = times(1 * rate); i > 0; i--) {
    const e = payFree();
    if (!e) break;
    e.payTouched = true;
    const all = [...new Set(pays.filter((p) => p.emp === e).map((p) => p.benefit))];
    const gone = g.chance(0.5) ? all : [g.pick(all)];
    const amount = r2(pays.filter((p) => p.emp === e && gone.includes(p.benefit)).reduce((t, p) => t + p.amount, 0));
    gone.forEach((b) => drop(e, b));
    planted.push({ type: 'deduction_missing', variant: gone.length < all.length ? 'one plan' : 'all plans', who: e.id, benefits: gone, amount, owner: 'payroll' });
  }
  for (let i = times(1.2 * rate); i > 0; i--) {
    const e = payFree();
    if (!e) break;
    e.payTouched = true;
    const mine = pays.filter((p) => p.emp === e);
    const b = g.pick([...new Set(mine.map((p) => p.benefit))]);
    const c = e.covers.find((x) => x.benefit === b)!;
    const rows = mine.filter((p) => p.benefit === b);
    const before = rows.reduce((t, p) => t + p.amount, 0);
    let v = g.pick(['wrong tier', "last year's amount", 'one paycheck missed', 'waived but deducted'] as const);
    if (v === 'one paycheck missed' && rows.length < 2) v = "last year's amount";
    if (v === 'waived but deducted') {
      if (!e.waived.length || e.invoiceTouched) v = 'wrong tier';
      else {
        const w = g.pick(e.waived);
        const each = perCheck(w, premium(e, { benefit: w, tier: 'EE', start: renewal, end: null, deps: [] }));
        if (each > 0.1) {
          payDates.forEach((d) => pays.push({ emp: e, benefit: w, date: d, amount: each, memo: '' }));
          planted.push({ type: 'deduction_wrong', variant: v, who: e.id, benefits: [w], amount: r2(each * payDates.length), owner: 'payroll' });
          continue;
        }
        v = 'wrong tier';
      }
    }
    if (v === 'one paycheck missed') drop(e, b, g.pick(rows).date);
    else {
      let each = v === 'wrong tier' ? perCheck(b, c.tier === 'EE' ? { total: premium(e, c).own * 2.1, own: premium(e, c).own } : premium(e, c, month, { tier: 'EE' })) : perCheck(b, premium(e, c, month, { old: true }));
      if (each < 0.05) each = r2(rows[0].amount / 2);
      rows.forEach((p) => (p.amount = each));
    }
    const after = pays.filter((p) => p.emp === e && p.benefit === b).reduce((t, p) => t + p.amount, 0);
    // A few cents either way is rounding, not an error.
    if (Math.abs(after - before) < 0.25) {
      rows.forEach((p) => (p.amount = r2(before / rows.length)));
      continue;
    }
    planted.push({ type: 'deduction_wrong', variant: v, who: e.id, benefits: [b], amount: Math.abs(r2(after - before)), owner: 'payroll' });
  }
  for (let i = times(0.8); i > 0; i--) {
    const e = payFree();
    if (!e) break;
    e.payTouched = true;
    const noted = g.chance(hard ? 0.5 : 0.85);
    const row = pays.find((p) => p.emp === e)!;
    pays.push({ ...row, memo: noted ? 'Catch-up, prior month' : '' });
    look(noted ? 'catch-up deduction, noted' : 'catch-up deduction, no note', e);
  }
  if (ageRated)
    for (const e of staff) {
      const c = e.covers.find((x) => x.benefit === 'medical');
      if (!c || e.invoiceTouched) continue;
      if (premium(e, c, month, { on: first }).total !== premium(e, c).total) look('birthday since renewal', e);
      if (premium(e, c, month, { allKids: true }).total !== premium(e, c).total) look('fourth child not charged', e);
    }

  return { seed, size, settings, planted, lookAlikes: looks, nameOf: Object.fromEntries(staff.map((e) => [e.id, `${e.first} ${e.last}`])), ...render(g, settings, staff, lines, pays, allPaydays, hard) };
}

// =====================================================================================
// Writing the three files the way three different systems would
// =====================================================================================

function render(g: Rng, s: Settings, staff: Emp[], lines: Line[], pays: Pay[], payDates: string[], hard: boolean): Pick<Company, 'csv' | 'rowOwner'> {
  const mdy = (d: string) => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`;
  const short = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8)}/${d.slice(2, 4)}`;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mon = (d: string) => `${d.slice(8)}-${MON[+d.slice(5, 7) - 1]}-${d.slice(0, 4)}`;
  const isoD = (d: string) => d;
  const strip = (x: string) => x.replace(/ł/g, 'l').replace(/Ł/g, 'L').replace(/ø/g, 'o').replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const TIERS: Record<Tier, string>[] = [
    { EE: 'EE', ES: 'ES', EC: 'EC', FAM: 'FAM' },
    { EE: 'Employee Only', ES: 'Employee + Spouse', EC: 'Employee + Child(ren)', FAM: 'Family' },
    { EE: 'Single', ES: 'EE/SP', EC: 'EE/CH', FAM: 'EE/FAM' },
  ];
  const esc = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
  const csv = (rows: string[][]) => rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
  const typo = (x: string) => {
    if (x.length < 5) return x;
    const i = g.int(1, x.length - 3);
    return g.chance(0.5) ? x.slice(0, i) + x[i + 1] + x[i] + x.slice(i + 2) : x.slice(0, i) + x.slice(i + 1);
  };

  // Married names: some people changed theirs in HR, and the insurer still has the old one.
  const oldLast = new Map<Emp, string>();
  for (const e of staff) if (g.chance(hard ? 0.08 : 0.04)) {
    oldLast.set(e, g.pick(LAST));
    if (g.chance(0.6)) e.former = oldLast.get(e)!;
  }
  const idFmt = g.pick([(x: string) => x, (x: string) => `E-0${x}`, (x: string) => `EMP${x}`]);

  // ---- invoice ----
  const inv = g.int(0, 2);
  const hasId = !hard && g.chance(0.6);
  const hasDob = !hard && g.chance(0.75);
  const it = TIERS[g.int(0, 2)];
  const names = new Map<string, { first: string; last: string; swap: boolean }>();
  const nameOn = (l: Line) => {
    const key = `${l.emp.id}/${l.memberId ?? ''}`;
    if (!names.has(key)) {
      const e = l.emp;
      const nicks = FIRST.find((f) => f[0] === e.first)?.[1] ?? [];
      let first = l.first ?? e.first;
      let last = oldLast.get(e) ?? e.last;
      let swap = false;
      if (!l.first && nicks.length && g.chance(hard ? 0.32 : 0.16)) first = e.preferred || g.pick(nicks);
      else if (g.chance(hard ? 0.1 : 0.035)) g.chance(0.5) ? (last = typo(last)) : (first = typo(first));
      else if (g.chance(0.02)) swap = true;
      if (e.suffix && g.chance(0.6)) last += ` ${e.suffix}`;
      names.set(key, { first: strip(first), last: strip(last), swap });
    }
    return names.get(key)!;
  };
  const idOn = new Map<Emp, string>();
  const invId = (e: Emp) => {
    if (!idOn.has(e)) idOn.set(e, g.chance(0.08) ? '' : g.chance(0.012) ? String(+e.id + g.pick([1, 10, 90])) : e.id);
    return idOn.get(e)!;
  };
  const dobOn = new Map<Emp, string>();
  const invDob = (e: Emp) => {
    if (!dobOn.has(e)) dobOn.set(e, g.chance(0.015) ? `${e.dob.slice(0, 8)}${p2(((+e.dob.slice(8) + 9) % 28) + 1)}` : e.dob);
    return dobOn.get(e)!;
  };
  const planName: Record<string, string> = g.pick([
    { medical: 'Medical PPO 1500', dental: 'Dental PPO', vision: 'Vision Plus' },
    { medical: 'MED-PPO', dental: 'DEN-PPO', vision: 'VIS' },
    { medical: 'PPO Gold 1500 (Medical)', dental: 'Group Dental', vision: 'Group Vision' },
  ]);
  const ordered = [...lines].sort((a, b) => (strip(a.emp.last) + a.emp.id < strip(b.emp.last) + b.emp.id ? -1 : strip(a.emp.last) + a.emp.id > strip(b.emp.last) + b.emp.id ? 1 : a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  const money = inv === 1 ? (n: number) => (n < 0 ? `($${Math.abs(n).toFixed(2)})` : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2 })}`) : (n: number) => n.toFixed(2);
  const idate = [mdy, isoD, short][inv];
  const imonth = [(m: string) => `${m.slice(5)}/${m.slice(0, 4)}`, (m: string) => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`, (m: string) => mdy(`${m}-01`)][inv];
  const cols: [string, (l: Line) => string][] = [];
  const full = (l: Line) => {
    const n = nameOn(l);
    const [f, z] = n.swap ? [n.last, n.first] : [n.first, n.last];
    return inv === 2 ? `${f} ${z}` : inv === 0 ? `${z}, ${f}`.toUpperCase() : `${z}, ${f}`;
  };
  cols.push([['Subscriber Name', 'Member', 'Insured Name'][inv], full]);
  cols.push([['Subscriber ID', 'Member ID', 'Cert No.'][inv], (l) => l.memberId ?? l.emp.memberId]);
  if (hasId) cols.push([['Employer Ref', 'Emp ID', 'Employee No'][inv], (l) => invId(l.emp)]);
  if (hasDob) cols.push([['Birth Date', 'DOB', 'Date of Birth'][inv], (l) => idate(invDob(l.emp))]);
  cols.push([['Product', 'Line of Coverage', 'Plan Name'][inv], (l) => planName[l.benefit]]);
  cols.push([['Contract Type', 'Coverage Tier', 'Tier'][inv], (l) => it[l.tier]]);
  cols.push([['Bill Period', 'Coverage Month', 'Cov Month'][inv], (l) => imonth(l.month)]);
  cols.push([['Activity', 'Transaction Type', 'Adj Reason'][inv], (l) => (inv === 2 && l.type === 'Current' ? '' : l.type)]);
  cols.push([['Premium Amount', 'Total Premium', 'Billed Amount'][inv], (l) => money(l.amount)]);
  const invRows: string[][] = [];
  if (inv === 0) invRows.push([s.insurer], [`Group: ${s.client}`, '', `Invoice month ${s.invoiceMonth}`], []);
  invRows.push(cols.map((c) => c[0]), ...ordered.map((l) => cols.map((c) => c[1](l))));
  const total = lines.reduce((t, l) => t + l.amount, 0);
  invRows.push(cols.map((_, i) => (i === 0 ? 'Total' : i === cols.length - 1 ? money(r2(total)) : '')));

  // ---- HR ----
  const hv = g.int(0, 2);
  const hd = [isoD, mdy, mon][hv];
  const ht = TIERS[[1, 0, 2][hv]];
  const H = [
    ['Employee ID', 'Last Name', 'First Name', 'Preferred Name', 'Former Last Name', 'Date of Birth', 'Relationship', 'Employment Status', 'Hire Date', 'Termination Date', 'Benefit Plan', 'Coverage Level', 'Coverage Start Date', 'Coverage End Date', 'Disabled'],
    ['Emp No', 'Surname', 'Given Name', 'Goes By', 'Maiden Name', 'DOB', 'Relation', 'Status', 'Start Date', 'End Date', 'Plan', 'Tier', 'Effective Date', 'Benefit End Date', 'Disabled Dependent'],
    ['Worker ID', 'Legal Last Name', 'Legal First Name', 'Known As', 'Previous Last Name', 'Birth Date', 'Member Type', 'Worker Status', 'Date of Hire', 'Last Day Worked', 'Election', 'Enrollment Tier', 'Cov Eff Date', 'Cov Term Date', 'Disability'],
  ][hv];
  const hrRows: string[][] = [H];
  const hrOwner: string[] = [];
  const hrPlan: Record<string, string> = { medical: 'PPO Medical', dental: 'Dental', vision: 'Vision' };
  for (const e of staff.filter((x) => x.inHr)) {
    const lastName = e.suffix ? `${e.last} ${e.suffix}` : e.last;
    const status = hv === 1 && e.status === 'Active' ? 'Active Full-Time' : e.status;
    const dob = hard && g.chance(0.03) ? `${+e.dob.slice(0, 4) + g.pick([-1, 1])}${e.dob.slice(4)}` : e.dob;
    const noEnd = hard && e.status === 'Terminated' && g.chance(0.15);
    const own = (plan: string, tier: string, c?: Cover) => {
      const start = c ? hd(c.start) : '';
      hrRows.push([idFmt(e.id), lastName, e.first, e.preferred, e.former, hd(dob), 'Employee', status, hd(e.hire), e.term && !noEnd ? hd(e.term) : '', plan, tier, start, c?.end && !noEnd ? hd(c.end) : '', '']);
      hrOwner.push(e.id);
    };
    for (const c of e.covers) {
      own(hrPlan[c.benefit], ht[c.tier], c);
      for (const d of c.deps) {
        hrRows.push([idFmt(e.id), d.last, d.first, '', '', hd(d.dob), d.rel, '', '', '', hrPlan[c.benefit], '', '', '', d.disabled ? 'Y' : '']);
        hrOwner.push(e.id);
      }
    }
    for (const w of e.waived) own(hrPlan[w], 'Waived');
  }

  // ---- payroll ----
  const pv = g.int(0, 2);
  const pd = [mdy, isoD, short][pv];
  const payHasId = g.chance(hard ? 0.5 : 0.85);
  const code: Record<string, string> = [
    { medical: 'MED125', dental: 'DEN125', vision: 'VIS125' },
    { medical: 'Medical Pre-Tax', dental: 'Dental Pre-Tax', vision: 'Vision Pre-Tax' },
    { medical: 'S125 Medical', dental: 'S125 Dental', vision: 'S125 Vision' },
  ][pv];
  const P = [
    ['Employee', 'File #', 'Check Date', 'Deduction Code', 'EE Amount', 'Memo'],
    ['Employee Name', 'Employee ID', 'Pay Date', 'Deduction', 'Employee Deduction', 'Notes'],
    ['Name', 'Emp ID', 'Payday', 'Description', 'Amount Withheld', 'Comment'],
  ][pv];
  const payName = new Map<Emp, string>();
  const nameP = (e: Emp) => {
    if (!payName.has(e)) {
      const nicks = FIRST.find((f) => f[0] === e.first)?.[1] ?? [];
      let f = nicks.length && g.chance(0.07) ? g.pick(nicks) : e.first;
      let l = g.chance(0.01) ? typo(e.last) : e.last;
      if (pv === 0) [f, l] = [strip(f), strip(l)];
      if (e.suffix) l += ` ${e.suffix}`;
      payName.set(e, pv === 1 ? `${f} ${l}` : `${l}, ${f}`);
    }
    return payName.get(e)!;
  };
  const payId = new Map<Emp, string>();
  const idP = (e: Emp) => {
    if (!payId.has(e)) payId.set(e, g.chance(0.03) ? '' : e.id.padStart(6, '0'));
    return payId.get(e)!;
  };
  const payRows: string[][] = [payHasId ? P : P.filter((_, i) => i !== 1)];
  const payOwner: string[] = [];
  const order = new Map(staff.map((e, i) => [e, i]));
  const push = (e: Emp, date: string, c: string, amount: number, memo: string) => {
    const row = [nameP(e), idP(e), pd(date), c, amount.toFixed(2), memo];
    payRows.push(payHasId ? row : row.filter((_, i) => i !== 1));
    payOwner.push(e.id);
  };
  // Every paycheck has a 401(k) line too, so people with no benefit deductions still appear.
  const all: [Emp, string, string, number, string][] = pays.map((p) => [p.emp, p.date, code[p.benefit], p.amount, p.memo]);
  for (const e of staff) if (e.paid && e.inHr && e.status === 'Active') for (const d of payDates) if (d >= e.hire) all.push([e, d, '401K', 100 + (+e.id % 250), '']);
  for (const [e, d, c, a, m] of all.sort((x, y) => (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : order.get(x[0])! - order.get(y[0])!))) push(e, d, c, a, m);

  return {
    csv: { invoice: csv(invRows), hr: csv(hrRows), payroll: csv(payRows) },
    rowOwner: { invoice: ordered.map((l) => l.emp.id), hr: hrOwner, payroll: payOwner },
  };
}
