import type { Dependent, Enrollment, HrPerson } from './people.ts';
import type { PlanSettings, Settings, Tier } from './types.ts';
import { addDays, addMonths, ageOn, cents, daysInMonth, firstDay, lastDay, monthOf } from './values.ts';

export interface Window {
  start: string;
  /** Last covered day, or null while cover is open. */
  end: string | null;
  /** Set when HR says the person left but gives no date. */
  endUnknown: boolean;
}

export function startFromHire(hire: string, rule: Settings['coverageStartRule']): string {
  if (rule === 'date-of-hire') return hire;
  const wait = rule === 'first-after-30-days' ? 30 : rule === 'first-after-60-days' ? 60 : 0;
  const ready = addDays(hire, wait);
  return ready.endsWith('-01') && wait > 0 ? ready : firstDay(addMonths(monthOf(ready), 1));
}

export function coverageWindow(e: Enrollment, p: HrPerson, s: Settings): Window {
  const start = e.start ?? (p.hireDate ? startFromHire(p.hireDate, s.coverageStartRule) : '1900-01-01');
  if (e.end) return { start, end: e.end, endUnknown: false };
  if (p.status === 'cobra') return { start, end: null, endUnknown: false };
  if (p.termDate) return { start, end: s.coverageEndRule === 'end-of-month' ? lastDay(monthOf(p.termDate)) : p.termDate, endUnknown: false };
  return { start, end: null, endUnknown: p.status === 'left' };
}

/** Share of a month's premium the insurer should bill for this window: 0, 1, or a fraction when billing is daily. */
export function billedShare(w: Window, month: string, s: Settings): number {
  const from = firstDay(month);
  const to = lastDay(month);
  if (w.start > to || (w.end !== null && w.end < from)) return 0;
  const days = daysInMonth(+month.slice(0, 4), +month.slice(5, 7));
  const startDay = w.start > from ? +w.start.slice(8, 10) : 1;
  const endDay = w.end !== null && w.end < to ? +w.end.slice(8, 10) : days;
  if (s.partialMonthBilling === 'full-month') return 1;
  if (s.partialMonthBilling === 'fifteenth') return startDay <= 15 && endDay > 15 ? 1 : 0;
  return (endDay - startDay + 1) / days;
}

export const isCovered = (w: Window, month: string) => w.start <= lastDay(month) && (w.end === null || w.end >= firstDay(month));

export interface Price {
  total: number;
  /** The part for the employee alone, needed to split the cost with payroll. */
  employee: number;
}

/** Date that fixes everyone's age for the month being priced. */
export function ageDate(month: string, s: Settings): string {
  if (s.ageRule === 'invoice-month') return firstDay(month);
  // The renewal on or before this month: same day, this year or the one before.
  const inYear = `${month.slice(0, 4)}${s.planYearStart.slice(4)}`;
  if (monthOf(s.planYearStart) <= month) return s.planYearStart;
  return monthOf(inYear) <= month ? inYear : `${+month.slice(0, 4) - 1}${s.planYearStart.slice(4)}`;
}

const inPlanYear = (month: string, s: Settings) => month >= monthOf(s.planYearStart);

export function ageRate(base: number, age: number, s: Settings): number {
  return cents(base * s.ageCurve[String(Math.min(64, Math.max(14, age)))]);
}

export function activeDependents(e: Enrollment, month: string): Dependent[] {
  return e.dependents.filter((d) => (!d.start || d.start <= lastDay(month)) && (!d.end || d.end >= firstDay(month)));
}

/** Full monthly premium the rate sheet gives. Returns a reason instead when it cannot be worked out. */
export function price(
  plan: PlanSettings, e: Enrollment, p: HrPerson, month: string, s: Settings,
  opts: { tier?: Tier; on?: string; without?: Dependent; previous?: boolean; chargeAllChildren?: boolean } = {},
): Price | string {
  const previous = opts.previous ?? !inPlanYear(month, s);
  if (plan.rating === 'composite') {
    const table = previous ? plan.previousRates : plan.rates;
    const tier = opts.tier ?? (opts.without ? tierWithout(e, opts.without, month) : e.tier);
    if (!table) return previous ? "last year's rates are not in the settings" : 'no rate sheet';
    if (!tier) return 'the HR file has no coverage tier';
    const total = table[tier];
    if (total === undefined) return `no ${tier} rate in the settings`;
    return { total, employee: table.EE ?? total };
  }
  if (plan.rating === 'age') {
    const base = previous ? plan.previousAgeBase : plan.ageBase;
    if (!base) return previous ? "last year's rates are not in the settings" : 'no rate sheet';
    if (!p.dob) return 'the HR file has no date of birth for the employee';
    const on = opts.on ?? ageDate(month, s);
    const own = ageRate(base, ageOn(p.dob, on), s);
    if (opts.tier === 'EE') return { total: own, employee: own };
    const deps = activeDependents(e, month).filter((d) => d !== opts.without);
    if (e.tier !== 'EE' && !e.dependents.length) return 'dependents are not listed in the HR file';
    if (deps.some((d) => !d.dob)) return 'a dependent has no date of birth in the HR file';
    const ages = deps.map((d) => ({ kid: d.relationship === 'child', age: ageOn(d.dob!, on) }));
    const young = ages.filter((a) => a.kid && a.age < s.childRateAge).sort((a, b) => b.age - a.age);
    const charged = [
      ...ages.filter((a) => !(a.kid && a.age < s.childRateAge)),
      ...(opts.chargeAllChildren ? young : young.slice(0, s.maxChildrenCharged)),
    ];
    return { total: cents(own + charged.reduce((t, a) => t + ageRate(base, a.age, s), 0)), employee: own };
  }
  return 'no rate sheet';
}

function tierWithout(e: Enrollment, gone: Dependent, month: string): Tier {
  const rest = activeDependents(e, month).filter((d) => d !== gone);
  const spouse = rest.some((d) => d.relationship === 'spouse');
  const child = rest.some((d) => d.relationship === 'child');
  return spouse && child ? 'FAM' : spouse ? 'ES' : child ? 'EC' : 'EE';
}

/** Last day a child can be covered, by the plan's age limit. */
export function childCoverEnds(dob: string, plan: PlanSettings, s: Settings): string {
  const limit = plan.dependentAgeLimit ?? s.dependentAgeLimit;
  const y = +dob.slice(0, 4) + limit;
  if (s.dependentEndRule === 'end-of-year') return `${y}-12-31`;
  const month = `${y}-${dob.slice(5, 7)}`;
  if (s.dependentEndRule === 'end-of-birthday-month') return lastDay(month);
  return addDays(`${month}-${dob.slice(8, 10)}`, -1);
}

/** Employee's share of the monthly premium, spread over the year's paychecks. */
export function perPaycheck(plan: PlanSettings, cost: Price, s: Settings): number | null {
  if (!plan.employeeShare) return null;
  const monthly = cost.employee * plan.employeeShare.employee + (cost.total - cost.employee) * plan.employeeShare.dependents;
  return cents((monthly * 12) / s.deductionsPerYear);
}
