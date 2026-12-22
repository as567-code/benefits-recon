/**
 * The spreadsheet way: look each person up by exact name, compare, flag what differs.
 * It is given a head start: columns already mapped, tiers and dates already cleaned, and the correct rate-sheet price.
 * What it lacks is name matching beyond an exact lookup, and any idea of timing.
 * `useIds` gives the stronger version: look up the employee ID where a file has one, and the exact name otherwise.
 */
import { activeDependents, perPaycheck, price } from '../src/core/rules.ts';
import { readHr, readInvoice, readPayroll, type HrPerson } from '../src/core/people.ts';
import type { FileInput, FileKind, FindingType, Settings } from '../src/core/types.ts';
import { ageOn, cents, lastDay } from '../src/core/values.ts';

export interface Flag { type: FindingType; personKey: string; person: string; amount: number }

export function spreadsheetCheck(files: Record<FileKind, FileInput>, s: Settings, useIds = false): Flag[] {
  const { people } = readHr(files.hr, s);
  const { subscribers } = readInvoice(files.invoice, s);
  const pay = readPayroll(files.payroll, s);
  const plans = new Map(s.plans.map((p) => [p.id, p]));
  const key = (n: string) => n.toLowerCase().replace(/\s+/g, ' ').trim();
  const roster = new Map<string, HrPerson>();
  const byId = new Map(people.filter((p) => p.id).map((p) => [p.id, p]));
  for (const p of people) if (!roster.has(key(p.display))) roster.set(key(p.display), p);
  /** The stronger version looks up the employee ID first and falls back to the name. */
  const find = (r: { id: string; display: string }) => key((useIds && r.id && byId.get(r.id)?.display) || r.display);

  const bill = new Map<string, { name: string; total: number; count: number; tier: string | null; benefit: string }>();
  for (const sub of subscribers)
    for (const l of sub.lines) {
      const k = `${find(sub)}|${l.benefit}`;
      const b = bill.get(k) ?? { name: sub.display, total: 0, count: 0, tier: l.tier, benefit: l.benefit };
      b.total += l.amount;
      b.count++;
      bill.set(k, b);
    }
  const taken = new Map<string, number>();
  for (const p of pay.people) for (const l of p.lines) taken.set(`${find(p)}|${l.benefit}`, (taken.get(`${find(p)}|${l.benefit}`) ?? 0) + l.amount);
  const checks = s.deductionsPerYear === 12 ? 1 : s.deductionsPerYear === 24 ? 2 : pay.payDates.length;

  const flags = new Map<string, Flag>();
  const flag = (type: FindingType, p: { key: string; display: string }, amount: number, extra = '') => {
    const k = `${type}|${p.key}|${extra}`;
    const f = flags.get(k) ?? { type, personKey: p.key, person: p.display, amount: 0 };
    f.amount = cents(f.amount + Math.abs(amount));
    flags.set(k, f);
  };
  for (const [k, b] of bill) {
    const p = roster.get(k.split('|')[0]);
    if (!p) flag('billed_not_enrolled', { key: `inv:${b.name}`, display: b.name }, b.total);
    else if (p.status === 'left' || p.status === 'cobra') flag('left_still_billed', p, b.total);
    else if (!p.enrollments.some((e) => e.benefit === b.benefit)) flag('billed_not_enrolled', p, b.total);
  }
  for (const p of people) {
    if (p.status === 'left' || p.status === 'cobra') continue;
    for (const e of p.enrollments) {
      const k = `${key(p.display)}|${e.benefit}`;
      const b = bill.get(k);
      const cost = price(plans.get(e.benefit)!, e, p, s.invoiceMonth, s);
      const due = typeof cost === 'string' ? null : cost.total;
      if (!b) flag('missing_from_invoice', p, due ?? 0);
      else {
        if (b.tier && e.tier && b.tier !== e.tier) flag('wrong_tier', p, due === null ? 0 : b.total - due);
        else if (b.count > 1) flag('duplicate_line', p, due === null ? 0 : b.total - due);
        else if (due !== null && Math.abs(b.total - due) > 0.05) flag('rate_error', p, b.total - due);
      }
      if (typeof cost !== 'string') {
        const each = perPaycheck(plans.get(e.benefit)!, cost, s) ?? 0;
        const want = cents(each * checks);
        const got = taken.get(k) ?? 0;
        if (want > 0.05 && got === 0) flag('deduction_missing', p, want);
        else if (Math.abs(want - got) > 0.2) flag('deduction_wrong', p, want - got);
      }
      for (const d of activeDependents(e, s.invoiceMonth))
        if (d.relationship === 'child' && d.dob && ageOn(d.dob, lastDay(s.invoiceMonth)) >= s.dependentAgeLimit) flag('dependent_over_age', p, 0, d.name.raw);
    }
    for (const b of p.waived) {
      const got = taken.get(`${key(p.display)}|${b}`) ?? 0;
      if (got > 0) flag('deduction_wrong', p, got);
    }
  }
  return [...flags.values()];
}
