import { skippedChecks } from './columns.ts';
import { clone } from './settings.ts';
import { matchPeople, questionId } from './match.ts';
import { wrap } from './messages.ts';
import { compareFirst, compareLast } from './names.ts';
import {
  display, readHr, readInvoice, readPayroll, refs,
  type Deduction, type Enrollment, type HrPerson, type InvoiceLine, type PayPerson, type Subscriber,
} from './people.ts';
import { activeDependents, ageDate, billedShare, childCoverEnds, coverageWindow, isCovered, perPaycheck, price, type Price, type Window } from './rules.ts';
import type {
  Benefit, CheckResult, Cleared, Decision, Direction, Duration, Evidence, FileInput, FileKind, Finding, FindingType, MatchInfo,
  MatchQuestion, Owner, PlanSettings, Settings, Tier,
} from './types.ts';
import { TIER_LABEL, addMonths, ageOn, cents, firstDay, lastDay, monthOf, monthsBetween, parseDate, parseMonth, prettyDate, prettyMonth, usd } from './values.ts';

interface Draft {
  type: FindingType;
  person: HrPerson | null;
  sub: Subscriber | null;
  pay: PayPerson | null;
  benefit: Benefit;
  amount: number;
  direction: Direction;
  recurring: boolean;
  duration: Duration;
  owner: Owner;
  ownerReason: string;
  /** Shared by every plan in the finding. */
  why: string;
  /** What is particular to this plan. */
  detail?: string;
  /** One line for the message: what is wrong for this plan. */
  line: string;
  invoiceRows: number[];
  hrRows: number[];
  payRows: number[];
  highlight: Partial<Record<FileKind, string[]>>;
  /** The right amount for this plan, and the file it belongs in. */
  expected?: { file: 'invoice' | 'payroll'; amount: number };
  /** Marks errors that share one cause, so a plan-wide problem becomes one finding. */
  cause?: string;
  extraKey?: string;
  who?: string;
  /** HR rows shown for context only. */
  contextRows?: number[];
}

const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const sum = (n: number[]) => cents(n.reduce((a, b) => a + b, 0));

export function runCheck(files: Record<FileKind, FileInput>, given: Settings, decisions: Decision[] = []): CheckResult {
  const s: Settings = clone(given);
  const month = s.invoiceMonth;
  if (parseMonth(month) !== month) throw new Error(`Invoice month must look like 2026-10, not "${month}".`);
  if (parseDate(s.planYearStart) !== s.planYearStart) throw new Error(`Plan year start must look like 2026-01-01, not "${s.planYearStart}".`);
  const near = (a: number, b: number, tol = s.tolerance) => Math.abs(a - b) <= tol + 1e-9;

  const hr = readHr(files.hr, s);
  const invoice = readInvoice(files.invoice, s);
  const payroll = readPayroll(files.payroll, s);
  const notChecked = [...skippedChecks({ invoice: files.invoice.mapping, hr: files.hr.mapping, payroll: files.payroll.mapping }), ...hr.problems, ...invoice.problems, ...payroll.problems];

  const bills = matchPeople('invoice', invoice.subscribers, hr.people, s, decisions);
  const pays = matchPeople('payroll', payroll.people, hr.people, s, decisions);
  // Someone with no benefit deduction has nothing that hangs on the answer, so do not ask.
  const hasDeduction = new Set(payroll.people.filter((p) => p.lines.length).map((p) => p.key));
  pays.questions = pays.questions.filter((q) => hasDeduction.has(q.record.key));

  // ---- Everything known about each HR person ----
  const subsOf = new Map<string, Subscriber[]>();
  const paysOf = new Map<string, PayPerson[]>();
  for (const sub of invoice.subscribers) {
    const l = bills.links.get(sub.key);
    if (l) subsOf.set(l.hr.key, [...(subsOf.get(l.hr.key) ?? []), sub]);
  }
  for (const p of payroll.people) {
    const l = pays.links.get(p.key);
    if (l) paysOf.set(l.hr.key, [...(paysOf.get(l.hr.key) ?? []), p]);
  }
  const waitingInvoice = new Set(bills.questions.map((q) => q.best.hr.key));
  const waitingPayroll = new Set(pays.questions.map((q) => q.best.hr.key));

  pairLeftovers();

  const labels = new Map<Benefit, string>();
  for (const p of s.plans) labels.set(p.id, p.label);
  const label = (b: Benefit) => labels.get(b) ?? b[0].toUpperCase() + b.slice(1);
  const plans = new Map(s.plans.map((p) => [p.id, p]));
  fillMissingRates();

  const drafts: Draft[] = [];
  const cleared: Cleared[] = [];
  const skipped = new Map<string, Set<string>>();
  const skip = (what: string, who: string) => skipped.set(what, (skipped.get(what) ?? new Set()).add(who));

  const payDates = payroll.payDates;
  /** How many deductions a full month should hold. */
  const fullChecks = s.deductionsPerYear === 12 ? 1 : s.deductionsPerYear === 24 ? Math.min(2, payDates.length || 2) : payDates.length || 1;

  for (const person of hr.people) checkPerson(person);
  checkUnmatched();
  if (payDates.length === 3 && s.deductionsPerYear === 24)
    cleared.push({ kind: 'three-paydays', person: 'Everyone', what: `${prettyMonth(month)} has three paydays but only two deductions`, why: 'Deductions are set to 24 a year, so the third payday in a month has none.', evidence: [] });
  if (payDates.length === 3 && s.deductionsPerYear === 26)
    cleared.push({ kind: 'three-paydays', person: 'Everyone', what: `Deductions add up to more than a month's share`, why: `${prettyMonth(month)} has three paydays. With 26 deductions a year, each one is 12/26 of the monthly share, so a three-payday month is higher.`, evidence: [] });

  const findings = combine();
  const tidy = mergeCleared(cleared);
  for (const [what, who] of skipped) notChecked.push(`${what} (${who.size} ${who.size === 1 ? 'person' : 'people'}).`);

  const questions: MatchQuestion[] = [
    ...bills.questions.map((q) => question('invoice', q)),
    ...pays.questions.map((q) => question('payroll', q)),
  ].sort((a, b) => b.held - a.held);

  const byDirection: Record<Direction, number> = { overbilled: 0, underbilled: 0, uncollected: 0, overcollected: 0, none: 0 };
  for (const f of findings) byDirection[f.direction] = cents(byDirection[f.direction] + f.amount);
  return {
    settings: s, findings, questions, cleared: tidy, notChecked,
    links: [
      ...invoice.subscribers.filter((x) => bills.links.has(x.key)).map((x) => ({ file: 'invoice' as const, record: x.display, hrKey: bills.links.get(x.key)!.hr.key, hrName: bills.links.get(x.key)!.hr.display, score: bills.links.get(x.key)!.info.score, rows: x.lines.map((l) => l.row) })),
      ...payroll.people.filter((x) => pays.links.has(x.key)).map((x) => ({ file: 'payroll' as const, record: x.display, hrKey: pays.links.get(x.key)!.hr.key, hrName: pays.links.get(x.key)!.hr.display, score: pays.links.get(x.key)!.info.score, rows: x.lines.map((l) => l.row) })),
    ],
    counts: {
      invoiceLines: invoice.lines, hrPeople: hr.people.length, payrollLines: payroll.lines, invoiceTotal: cents(invoice.total),
      linkedAutomatically: bills.links.size + pays.links.size,
      linkedByName: [...bills.links.values(), ...pays.links.values()].filter((l) => l.byName).length,
    },
    totals: { thisMonth: sum(findings.map((f) => f.amount)), toDate: sum(findings.map((f) => f.toDate)), byDirection },
  };

  /**
   * After matching, someone may be left over on both sides: a bill nobody in HR fits, and an enrolled person nobody billed.
   * If half the name, the plans and the tiers agree, they may be one person who changed their name. Ask, never assume.
   */
  function pairLeftovers(): void {
    const said = new Set(decisions.filter((d) => !d.same).map((d) => d.id));
    const yes = new Map(decisions.filter((d) => d.same).map((d) => [d.id, true]));
    const shape = (items: { benefit: Benefit; tier: Tier | null }[]) => [...new Set(items.map((i) => `${i.benefit}:${i.tier}`))].sort().join();
    for (const rec of [...bills.unmatched]) {
      const sub = rec as Subscriber;
      const mine = shape(sub.lines.filter((l) => l.month === month));
      const fits = hr.people.filter((p) => {
        if (subsOf.has(p.key) || waitingInvoice.has(p.key)) return false;
        if (sub.dob && p.dob && sub.dob !== p.dob) return false;
        if (sub.id && p.id && sub.id !== p.id && hr.people.some((x) => x.id === sub.id)) return false;
        const half = p.names.some((n) => ['exact', 'variant'].includes(compareFirst(sub.name, n)) || compareLast(sub.name, n) === 'exact');
        const open = p.enrollments.filter((e) => isCovered(coverageWindow(e, p, s), month));
        return half && open.length > 0 && shape(open) === mine;
      });
      if (!fits.length) continue;
      const pick = fits.find((p) => yes.has(questionId('invoice', sub, p))) ?? fits.find((p) => !said.has(questionId('invoice', sub, p)));
      if (!pick) continue;
      const id = questionId('invoice', sub, pick);
      const reasons = ['Nobody else fits either of them', 'Half the name, the plans and the tiers agree', ...(sub.dob && pick.dob ? ['Same date of birth'] : [])];
      bills.unmatched.splice(bills.unmatched.indexOf(rec), 1);
      if (yes.has(id)) {
        bills.links.set(sub.key, { hr: pick, info: { score: 100, level: 'confirmed by you', reasons }, byName: true });
        subsOf.set(pick.key, [sub]);
      } else {
        bills.questions.push({ id, record: sub, best: { hr: pick, score: s.reviewMatch, reasons, exactName: false } });
        waitingInvoice.add(pick.key);
      }
    }
  }

  // =====================================================================================
  // Checks for one person
  // =====================================================================================

  function checkPerson(person: HrPerson): void {
    const subs = subsOf.get(person.key) ?? [];
    const pay = paysOf.get(person.key) ?? [];
    const benefits = new Set<Benefit>([
      ...person.enrollments.map((e) => e.benefit),
      ...subs.flatMap((x) => x.lines.map((l) => l.benefit)),
      ...pay.flatMap((x) => x.lines.map((l) => l.benefit)),
    ]);
    for (const b of benefits) checkBenefit(person, b, subs, pay);
    checkDependents(person, subs, pay);
    for (const x of subs) noteName(person, x, 'invoice', x.lines.map((l) => l.row));
    for (const x of pay) noteName(person, x, 'payroll', x.lines.map((l) => l.row));
  }

  function noteName(person: HrPerson, rec: Subscriber | PayPerson, file: FileKind, rows: number[]): void {
    const link = (file === 'invoice' ? bills : pays).links.get(rec.key);
    if (!link || !link.byName || link.info.reasons.includes('Same name')) return;
    cleared.push({
      kind: 'name', person: person.display, what: `"${rec.display}" on the ${file === 'invoice' ? 'invoice' : 'payroll file'} is ${person.display}`,
      why: `${link.info.reasons.join('. ')}. Match score ${link.info.score} of 100.`, evidence: refs(file, rows.slice(0, 1)),
    });
  }

  /** The enrollment in force that month, else the closest one. */
  function enrollmentFor(person: HrPerson, b: Benefit, m: string): { e: Enrollment; w: Window } | null {
    const all = person.enrollments.filter((e) => e.benefit === b).map((e) => ({ e, w: coverageWindow(e, person, s) }));
    if (!all.length) return null;
    return all.filter((x) => isCovered(x.w, m)).sort((a, c) => (a.w.start < c.w.start ? 1 : -1))[0]
      ?? all.sort((a, c) => distance(a.w, m) - distance(c.w, m))[0];
  }

  function distance(w: Window, m: string): number {
    if (w.start > lastDay(m)) return monthsBetween(m, monthOf(w.start));
    return w.end ? Math.abs(monthsBetween(monthOf(w.end), m)) : 0;
  }

  function checkBenefit(person: HrPerson, b: Benefit, subs: Subscriber[], pay: PayPerson[]): void {
    const plan = plans.get(b)!;
    const found = enrollmentFor(person, b, month);
    const lines = subs.flatMap((x) => x.lines.filter((l) => l.benefit === b));
    const current = cancelPairs(lines.filter((l) => l.month === month));
    const past = lines.filter((l) => l.month !== month);
    const deductions = pay.flatMap((x) => x.lines.filter((d) => d.benefit === b));
    const share = found && !found.w.endUnknown ? billedShare(found.w, month, s) : 0;
    const full = found ? price(plan, found.e, person, month, s) : 'not enrolled';
    const base = {
      person, sub: subs[0] ?? null, pay: pay[0] ?? null, benefit: b,
      invoiceRows: current.map((l) => l.row), hrRows: found ? [found.e.row] : person.rows.slice(0, 1), payRows: deductions.map((d) => d.row),
    };
    const L = label(b);
    const credited = past.filter((l) => l.amount < 0).map((l) => l.month);

    if (past.length) checkPast(person, b, plan, past, base);

    // --- Not on the invoice ---
    if (!current.length) {
      if (share > 0 && !waitingInvoice.has(person.key)) {
        const e = found!;
        const known = typeof full !== 'string';
        const start = monthOf(e.w.start);
        const recent = monthsBetween(start, month) <= 6;
        const recharged = new Set(past.filter((l) => l.amount > 0).map((l) => l.month));
        const months = recent ? monthRange(start, month).filter((m) => !recharged.has(m)).length : 1;
        const paying = sum(deductions.map((d) => d.amount));
        drafts.push({
          ...base, type: 'missing_from_invoice', ...(known ? { expected: { file: 'invoice' as const, amount: cents(full.total * share) } } : {}), amount: known ? cents(full.total * share) : 0, direction: 'underbilled', recurring: true,
          duration: recent ? { months, since: start, basis: 'coverage start in HR' } : { months: 1, since: null, basis: 'earlier invoices are not in these files' },
          owner: 'insurer', ownerReason: 'HR shows an active enrollment, so the insurer needs to confirm it has one too.',
          why: `HR shows cover from ${prettyDate(e.w.start)}, but the invoice has no line for it. Claims could be refused until this is fixed.`,
          detail: `${L}: ${known ? `${usd(cents(full.total * share))} not billed` : 'not billed'}${paying > 0 ? `, and payroll is already taking ${usd(paying)} for it` : ''}.`,
          line: `${L}, ${tierName(e.e.tier)}, effective ${prettyDate(e.w.start)}: not on the invoice.`,
          highlight: {},
        });
      } else if (found && share === 0 && found.w.start > lastDay(month)) {
        cleared.push({ kind: 'future-start', person: person.display, what: `Enrolled in ${L.toLowerCase()} but not on the invoice`, why: `Cover starts ${prettyDate(found.w.start)}, after this invoice.`, evidence: refs('hr', [found.e.row]) });
      } else if (found && share === 0 && !found.w.endUnknown && isCovered(found.w, month)) {
        cleared.push({ kind: 'part-month', person: person.display, what: `Covered for part of ${prettyMonth(month)} but not billed for ${L.toLowerCase()}`, why: `Cover ${found.w.start > firstDay(month) ? `starts ${prettyDate(found.w.start)}` : `ended ${prettyDate(found.w.end!)}`}. This insurer bills a month only if cover runs through the 15th.`, evidence: refs('hr', [found.e.row]) });
      }
    } else {
      // --- On the invoice ---
      const billedTotal = sum(current.map((l) => l.amount));
      if (share === 0) {
        const left = person.status === 'left';
        const ended = found?.w.end ?? null;
        const early = found && found.w.start > lastDay(month);
        const endMonth = ended ? monthOf(ended) : null;
        const open = endMonth ? monthRange(addMonths(endMonth, isCovered(found!.w, month) ? 0 : 1), month).filter((m) => !credited.includes(m)) : [month];
        const paid = open.filter((m) => m <= month);
        const cap = Math.min(paid.length, s.retroCreditMonths + 1);
        drafts.push({
          ...base, type: left ? 'left_still_billed' : 'billed_not_enrolled', amount: billedTotal, direction: 'overbilled', recurring: true,
          duration: ended ? { months: Math.max(1, paid.length), since: paid[0] ?? month, basis: 'coverage end in HR' } : { months: 1, since: null, basis: 'HR gives no end date' },
          owner: found?.w.endUnknown ? 'hr' : 'insurer',
          ownerReason: found?.w.endUnknown ? 'HR has them as having left, with no date. The insurer will need one.' : left ? 'The insurer has to end the coverage and credit the premium.' : 'HR shows no cover for this month, so the insurer has to correct the bill.',
          detail: `${L}: billed ${usd(billedTotal)} for ${prettyMonth(month)}.`,
          why: left
            ? `${person.termDate ? `Last day of work was ${prettyDate(person.termDate)}` : 'HR shows they have left'}${ended ? ` and cover ended ${prettyDate(ended)}` : ' but gives no date'}.${paid.length > cap ? ` Insurers often credit only the last ${s.retroCreditMonths} months, so older months may be lost.` : ''}`
            : early ? `HR shows cover starting ${prettyDate(found!.w.start)}, so nothing is owed for ${prettyMonth(month)}.`
            : ended ? `HR shows cover ended ${prettyDate(ended)} while they are still employed.`
            : `HR shows no ${L.toLowerCase()} enrollment${person.waived.has(b) ? ' (they waived it)' : ''}.`,
          line: left
            ? `${L}: billed ${usd(billedTotal)}. ${ended ? `Coverage ended ${prettyDate(ended)}` : 'Coverage has ended'}. Please end the coverage and credit the premium billed after that date.`
            : early ? `${L}: billed ${usd(billedTotal)}. Coverage starts ${prettyDate(found!.w.start)}. Please remove the ${prettyMonth(month)} charge.`
            : `${L}: billed ${usd(billedTotal)}. ${ended ? `Coverage ended ${prettyDate(ended)}.` : 'Our records show no enrollment.'} Please remove the charge, or send us the enrollment you have on file.`,
          highlight: { invoice: ['amount', 'month'], hr: found ? (left ? ['status', 'termDate', 'coverageEnd'] : ['coverageStart', 'coverageEnd', 'tier']) : ['plan', 'tier'] },
        });
      } else {
        const e = found!;
        const target = typeof full === 'string' ? null : cents(full.total * share);
        const main = pickMain(current, target, e.e.tier);
        const extra = current.filter((l) => l !== main);
        if (extra.length) {
          const amount = sum(extra.map((l) => l.amount));
          drafts.push({
            ...base, type: 'duplicate_line', amount, direction: 'overbilled', recurring: false,
            duration: { months: 1, since: month, basis: 'both lines are on this invoice' },
            owner: 'insurer', ownerReason: 'Both lines are on the insurer\'s invoice.',
            why: `${person.display} has ${current.length} ${L.toLowerCase()} lines for ${prettyMonth(month)}${subs.length > 1 ? ', under different member IDs' : ''}. HR shows one enrollment.`,
            line: `${L}: billed ${current.length} times for ${prettyMonth(month)}. Please remove the extra ${usd(amount)}.`,
            highlight: { invoice: ['subscriberId', 'amount'] },
          });
        }
        compareLine(person, b, plan, e, main, target, full, share, deductions, pay.length > 0, base);
        if (person.status === 'left' && person.termDate && monthOf(person.termDate) === month)
          cleared.push({ kind: 'left-this-month', person: person.display, what: `Left ${prettyDate(person.termDate)} and still billed for ${L.toLowerCase()}`, why: `Cover runs to ${prettyDate(e.w.end ?? lastDay(month))}, so ${prettyMonth(month)} is owed.`, evidence: [...refs('invoice', [main.row]), ...refs('hr', [e.e.row])] });
        if (person.status === 'cobra')
          cleared.push({ kind: 'cobra', person: person.display, what: `Left${person.termDate ? ` ${prettyDate(person.termDate)}` : ''} and still billed for ${L.toLowerCase()}`, why: 'HR shows they chose COBRA, so cover continues and they pay for it directly.', evidence: [...refs('invoice', [main.row]), ...refs('hr', [e.e.row])] });
      }
    }
    if (!drafts.some((d) => d.person === person && d.benefit === b && d.type === 'wrong_tier' && d.owner === 'hr')) checkPay(person, b, plan, found, full, share, pay, deductions, base);
  }

  type Base = Pick<Draft, 'person' | 'sub' | 'pay' | 'benefit' | 'invoiceRows' | 'hrRows' | 'payRows'>;

  function compareLine(person: HrPerson, b: Benefit, plan: PlanSettings, x: { e: Enrollment; w: Window }, main: InvoiceLine, target: number | null, full: Price | string, share: number, deductions: Deduction[], onPayroll: boolean, base: Base): void {
    const L = label(b);
    const changed = x.w.start > s.planYearStart && person.hireDate !== null && monthsBetween(monthOf(person.hireDate), monthOf(x.w.start)) > 3;
    const since: Duration = changed && monthsBetween(monthOf(x.w.start), month) >= 0
      ? { months: monthsBetween(monthOf(x.w.start), month) + 1, since: monthOf(x.w.start), basis: 'last change in HR' }
      : { months: 1, since: null, basis: 'earlier invoices are not in these files' };

    if (main.tier && x.e.tier && main.tier !== x.e.tier) {
      const diff = target === null ? 0 : cents(main.amount - target);
      const paid = regular(deductions);
      const each = paid.length ? sum(paid.map((d) => d.amount)) / paid.length : onPayroll ? 0 : null;
      const hrEach = typeof full === 'string' ? null : perPaycheck(plan, full, s);
      const billEach = typeof full === 'string' ? null : perPaycheck(plan, { total: main.amount / (share || 1), employee: full.employee }, s);
      // Two files against one: if payroll agrees with the invoice, the HR record is the likely one to be out of date.
      const hrIsOdd = each !== null && hrEach !== null && billEach !== null && near(each, billEach) && !near(each, hrEach);
      drafts.push({
        ...base, type: 'wrong_tier', ...(target === null ? {} : { expected: { file: 'invoice' as const, amount: target } }), amount: Math.abs(diff), direction: diff >= 0 ? 'overbilled' : 'underbilled', recurring: true, duration: since,
        invoiceRows: [main.row], owner: hrIsOdd ? 'hr' : 'insurer',
        ownerReason: hrIsOdd ? 'The invoice and payroll agree with each other, so the HR record is the likely one to be out of date.' : each !== null && hrEach !== null && near(each, hrEach) ? 'HR and payroll agree with each other, so the invoice is the likely one to be wrong.' : 'The HR enrollment is the record of what was chosen.',
        why: `Billed as ${TIER_LABEL[main.tier]}, but HR has ${TIER_LABEL[x.e.tier]}.${diff < 0 ? ' Dependents may not be covered at the insurer.' : ''}`,
        detail: `${L}: billed ${usd(main.amount)}${target !== null ? `, should be ${usd(target)}` : ''}.`,
        line: hrIsOdd
          ? `${L}: HR has ${TIER_LABEL[x.e.tier]}, but the invoice and the payroll deduction are both for ${TIER_LABEL[main.tier]}. Which one is right? If it is the invoice, please update the HR record.`
          : `${L}: billed as ${TIER_LABEL[main.tier]} at ${usd(main.amount)}. Our records show ${TIER_LABEL[x.e.tier]}${changed ? ` from ${prettyDate(x.w.start)}` : ''}${target !== null ? ` at ${usd(target)}` : ''}. Please correct the tier and adjust the difference.`,
        highlight: { invoice: ['tier', 'amount'], hr: changed ? ['tier', 'coverageStart'] : ['tier'], payroll: hrIsOdd ? ['amount'] : [] },
      });
      return;
    }
    if (target === null) {
      skip(`${L} premium not checked: ${full as string}`, person.key);
      return;
    }
    const onDate = ageDate(month, s);
    if (near(main.amount, target)) {
      if (plan.rating === 'age' && s.ageRule === 'plan-year-start') {
        const today = price(plan, x.e, person, month, s, { on: firstDay(month) });
        if (typeof today !== 'string' && !near(today.total * share, target))
          cleared.push({ kind: 'birthday', person: person.display, what: `${L} premium does not match the family's current ages`, why: `Someone on the plan had a birthday since renewal. Rates use ages on ${prettyDate(onDate)}, so ${usd(target)} is right.`, evidence: refs('invoice', [main.row]) });
        const all = price(plan, x.e, person, month, s, { chargeAllChildren: true });
        if (typeof all !== 'string' && !near(all.total, typeof full === 'string' ? 0 : full.total))
          cleared.push({ kind: 'fourth-child', person: person.display, what: `${L} premium leaves out a child`, why: `Only the ${s.maxChildrenCharged} oldest children under ${s.childRateAge} are charged.`, evidence: refs('invoice', [main.row]) });
      }
      return;
    }
    const diff = cents(main.amount - target);
    const reason = explainRate(person, plan, x.e, main.amount, share);
    const renewal = monthOf(s.planYearStart);
    drafts.push({
      ...base, type: 'rate_error', expected: { file: 'invoice', amount: target }, amount: Math.abs(diff), direction: diff > 0 ? 'overbilled' : 'underbilled', recurring: true,
      duration: reason.sinceRenewal ? { months: monthsBetween(renewal > monthOf(x.w.start) ? renewal : monthOf(x.w.start), month) + 1, since: renewal > monthOf(x.w.start) ? renewal : monthOf(x.w.start), basis: 'last renewal' } : { months: 1, since: null, basis: 'earlier invoices are not in these files' },
      invoiceRows: [main.row], owner: 'insurer', ownerReason: 'The charge does not match the rate sheet.',
      why: `Billed ${usd(main.amount)}; the rate sheet gives ${usd(target)}.${reason.text ? ` ${reason.text}` : ''}`,
      line: `${L}: billed ${usd(main.amount)}, our rate sheet gives ${usd(target)}.${reason.text ? ` ${reason.text}` : ''} Please correct the rate and adjust the difference of ${usd(diff)}.`,
      highlight: { invoice: ['amount'] }, cause: reason.cause,
    });
  }

  /** Tries the usual causes so the message can say what probably happened. */
  function explainRate(person: HrPerson, plan: PlanSettings, e: Enrollment, billed: number, share: number): { text: string; cause?: string; sinceRenewal: boolean } {
    const is = (p: Price | string) => typeof p !== 'string' && near(p.total * share, billed);
    if (is(price(plan, e, person, month, s, { previous: true }))) return { text: "That is last plan year's rate.", cause: 'previous-rate', sinceRenewal: true };
    if (plan.rating === 'composite') {
      for (const t of ['EE', 'ES', 'EC', 'FAM'] as Tier[])
        if (t !== e.tier && is(price(plan, e, person, month, s, { tier: t }))) return { text: `That is the ${TIER_LABEL[t]} rate.`, sinceRenewal: false };
      return { text: '', sinceRenewal: false };
    }
    if (is(price(plan, e, person, month, s, { on: firstDay(month) }))) return { text: `The new age was used too early: rates are fixed by age on ${prettyDate(ageDate(month, s))}.`, sinceRenewal: false };
    if (is(price(plan, e, person, month, s, { chargeAllChildren: true }))) return { text: `All children were charged; only the ${s.maxChildrenCharged} oldest under ${s.childRateAge} should be.`, sinceRenewal: true };
    if (person.dob) {
      const on = ageDate(month, s);
      const age = ageOn(person.dob, on);
      for (const step of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8, 9, -9, 10, -10]) {
        const shifted = { ...person, dob: `${+person.dob.slice(0, 4) - step}${person.dob.slice(4)}`.replace(/-02-29$/, '-02-28') };
        if (is(price(plan, e, shifted, month, s))) return { text: `That matches age ${age + step}; the date of birth in HR makes them ${age} at renewal.`, sinceRenewal: true };
      }
    }
    return { text: '', sinceRenewal: false };
  }

  // ---- Charges and credits for earlier months ----
  function checkPast(person: HrPerson, b: Benefit, plan: PlanSettings, past: InvoiceLine[], base: Base): void {
    const L = label(b);
    for (const m of [...new Set(past.map((l) => l.month))].sort()) {
      const group = past.filter((l) => l.month === m);
      const net = sum(group.map((l) => l.amount));
      if (near(net, 0)) continue;
      const found = enrollmentFor(person, b, m);
      const share = found ? billedShare(found.w, m, s) : 0;
      const full = found ? price(plan, found.e, person, m, s) : 'not enrolled';
      const rows = group.map((l) => l.row);
      const say = (kind: string, what: string, why: string) => cleared.push({ kind, person: person.display, what, why, evidence: [...refs('invoice', rows), ...refs('hr', found ? [found.e.row] : [])] });
      const flag = (amount: number, direction: Direction, why: string, line: string) =>
        drafts.push({
          ...base, type: 'retro_error', amount: Math.abs(cents(amount)), direction, recurring: false, invoiceRows: rows, extraKey: m,
          duration: { months: 1, since: m, basis: `adjustment for ${prettyMonth(m)}` },
          owner: 'insurer', ownerReason: 'The adjustment is on the insurer\'s invoice.', why, line, highlight: { invoice: ['month', 'amount', 'lineType'], hr: ['coverageStart', 'coverageEnd', 'termDate'] },
        });
      const M = prettyMonth(m);
      if (share === 0) {
        if (net > 0) {
          const when = !found ? 'HR shows no enrollment' : found.w.endUnknown ? 'HR shows they have left' : found.w.start > lastDay(m) ? `cover started ${prettyDate(found.w.start)}` : `cover ended ${prettyDate(found.w.end!)}`;
          flag(net, 'overbilled', `The invoice adds ${usd(net)} for ${M}, but ${when}.`, `${L}: ${usd(net)} added for ${M}. Our records show ${when}. Please reverse this charge.`);
          continue;
        }
        if (typeof full === 'string') {
          skip(`${L} credit not checked: ${full}`, person.key);
          continue;
        }
        const gap = cents(full.total + net);
        if (near(gap, 0)) say('retro-credit', `Credit of ${usd(-net)} for ${M}`, `Cover ended ${prettyDate(found!.w.end ?? lastDay(m))}. The insurer billed ${M} before it knew, and this pays it back in full.`);
        else if (gap > 0) flag(gap, 'overbilled', `The credit for ${M} is ${usd(-net)}, but the premium was ${usd(full.total)}. It is short by ${usd(gap)}.`, `${L}: credit for ${M} was ${usd(-net)}; the full premium is ${usd(full.total)}. Please credit the remaining ${usd(gap)}.`);
        else flag(gap, 'underbilled', `The credit for ${M} is ${usd(-net)}, more than the ${usd(full.total)} premium.`, `${L}: credit for ${M} was ${usd(-net)}; the premium is ${usd(full.total)}. Please check the extra ${usd(-gap)}.`);
        continue;
      }
      if (typeof full === 'string') {
        skip(`${L} adjustment not checked: ${full}`, person.key);
        continue;
      }
      const target = cents(full.total * share);
      if (near(net, target)) {
        say('retro-charge', `Extra charge of ${usd(net)} for ${M}`, `Cover started ${prettyDate(found!.w.start)} and was added late, so ${M} is owed. It is not a duplicate of the ${prettyMonth(month)} line.`);
        continue;
      }
      const other = (['EE', 'ES', 'EC', 'FAM'] as Tier[]).find((t) => {
        const p = price(plan, found!.e, person, m, s, { tier: t });
        return t !== found!.e.tier && typeof p !== 'string' && near(net, target - p.total * share);
      });
      // Only a recent change can explain it: a full credit can happen to equal the gap between two tiers.
      if (other && monthOf(found!.w.start) <= m && monthsBetween(monthOf(found!.w.start), month) <= s.retroCreditMonths + 1) {
        say('retro-tier', `Adjustment of ${usd(net)} for ${M}`, `The tier changed from ${TIER_LABEL[other]} to ${tierName(found!.e.tier)} on ${prettyDate(found!.w.start)}. This is the difference for ${M}.`);
        continue;
      }
      if (net < 0) flag(-net, 'underbilled', `The invoice credits ${usd(-net)} for ${M}, but HR shows they were covered that month. The insurer may bill it again later, and claims from ${M} could be reversed.`, `${L}: ${usd(-net)} credited for ${M}, but coverage was in force that month. Please confirm the coverage is intact and reverse the credit.`);
      else flag(net - target, net > target ? 'overbilled' : 'underbilled', `The invoice adds ${usd(net)} for ${M}; the premium for that month is ${usd(target)}.`, `${L}: ${usd(net)} added for ${M}; our rate sheet gives ${usd(target)}. Please correct the difference of ${usd(net - target)}.`);
    }
  }

  // ---- Payroll ----
  function regular(d: Deduction[]): Deduction[] {
    return d.filter((x) => !x.catchUp && x.amount !== 0);
  }

  function checkPay(person: HrPerson, b: Benefit, plan: PlanSettings, found: { e: Enrollment; w: Window } | null, full: Price | string, share: number, pay: PayPerson[], deductions: Deduction[], base: Base): void {
    if (waitingPayroll.has(person.key)) return;
    const L = label(b);
    const usual = regular(deductions);
    const taken = sum(usual.map((d) => d.amount));
    const covered = !!found && !found.w.endUnknown && isCovered(found.w, month);
    const unknown: Duration = { months: 1, since: null, basis: 'earlier payrolls are not in these files' };

    if (!covered || person.status === 'cobra') {
      if (taken <= 0) return;
      // The last paycheck can carry the last covered month's deduction.
      if (found?.w.end && monthsBetween(monthOf(found.w.end), month) === 1 && person.status === 'left') return;
      const started = found && found.w.start > lastDay(month);
      drafts.push({
        ...base, type: 'deduction_wrong', amount: taken, direction: 'overcollected', recurring: true,
        duration: found?.w.end ? { months: Math.max(1, monthsBetween(monthOf(found.w.end), month)), since: addMonths(monthOf(found.w.end), 1), basis: 'coverage end in HR' } : unknown,
        owner: 'payroll', ownerReason: 'Payroll is taking money for cover the person does not have.',
        why: `Payroll took ${usd(taken)} for ${L.toLowerCase()}, but HR shows ${person.status === 'cobra' ? 'they pay for COBRA directly' : started ? `cover starting ${prettyDate(found.w.start)}` : found?.w.end ? `cover ended ${prettyDate(found.w.end)}` : 'no enrollment'}. The employee may be owed it back.`,
        line: `${L}: ${usd(taken)} was deducted in ${prettyMonth(month)}, but they have no ${L.toLowerCase()} cover that month. Please stop the deduction and refund it if you agree.`,
        highlight: { payroll: ['amount', 'code'], hr: found ? ['coverageStart', 'coverageEnd'] : ['plan', 'tier'] },
      });
      return;
    }
    if (share === 0) return;
    const each = typeof full === 'string' ? null : perPaycheck(plan, full, s);
    if (each !== null && each <= s.tolerance) return; // the employer pays all of it
    const changedThisMonth = (person.hireDate !== null && monthOf(person.hireDate) === month) || (person.termDate !== null && monthOf(person.termDate) === month);

    if (!usual.length) {
      if (each === null && !plan.employeeShare) return void skip(`${L} deductions not checked: the settings do not say what employees pay`, person.key);
      if (person.status === 'leave' && !pay.length) {
        cleared.push({ kind: 'leave', person: person.display, what: `No ${L.toLowerCase()} deduction`, why: 'HR shows them on leave with no paycheck this month, so there was nothing to deduct from. Agree how their share will be collected.', evidence: refs('hr', [found!.e.row]) });
        return;
      }
      if (changedThisMonth && person.termDate && !pay.length) return;
      const recent = monthsBetween(monthOf(found!.w.start), month) <= 6;
      const amount = each === null ? 0 : cents(each * fullChecks);
      drafts.push({
        ...base, type: 'deduction_missing', amount, ...(each === null ? {} : { expected: { file: 'payroll' as const, amount } }), direction: 'uncollected', recurring: true,
        duration: recent ? { months: monthsBetween(monthOf(found!.w.start), month) + 1, since: monthOf(found!.w.start), basis: 'coverage start in HR' } : unknown,
        owner: 'payroll', ownerReason: 'HR shows them enrolled, so payroll needs to start the deduction.',
        why: `Enrolled (${tierName(found!.e.tier)}), but nothing was taken from pay${pay.length ? '' : '. They are not in the payroll file at all'}.`,
        detail: `${L}: their share is ${usd(amount)} for ${prettyMonth(month)}.`,
        line: `${L}, ${tierName(found!.e.tier)}: no deduction in ${prettyMonth(month)}. Expected ${each === null ? 'the employee share' : `${usd(each)} per paycheck`}${recent ? ` from ${prettyDate(found!.w.start)}` : ''}. Please add it, and agree any catch-up with the employee first.`,
        highlight: {},
      });
      return;
    }
    const extra = deductions.filter((d) => d.catchUp);
    if (each === null) return void skip(`${L} deduction amounts not checked: ${typeof full === 'string' ? full : 'the settings do not say what employees pay'}`, person.key);
    const due = cents(each * fullChecks);
    const tol = s.tolerance * fullChecks;
    const wholeNumber = usual.every((d) => near(d.amount, each));
    if (near(taken, due, tol) || (changedThisMonth && wholeNumber && usual.length <= fullChecks)) {
      if (extra.length)
        cleared.push({ kind: 'catch-up', person: person.display, what: `${L} deductions are ${usd(sum(extra.map((d) => d.amount)))} higher than usual`, why: 'The extra amount is marked in payroll as a catch-up for a missed month.', evidence: refs('payroll', extra.map((d) => d.row)) });
      return;
    }
    const diff = cents(taken - due);
    let cause = '';
    if (wholeNumber && usual.length < fullChecks) cause = `Only ${usual.length} of ${fullChecks} paychecks had the deduction.`;
    else if (typeof full !== 'string') {
      const avg = taken / usual.length;
      for (const t of ['EE', 'ES', 'EC', 'FAM'] as Tier[]) {
        const p = price(plan, found!.e, person, month, s, { tier: t });
        const pc = typeof p === 'string' ? null : perPaycheck(plan, p, s);
        if (t !== found!.e.tier && pc !== null && near(avg, pc) && (plan.rating === 'composite' || t === 'EE')) {
          cause = `That is the ${TIER_LABEL[t]} amount.`;
          break;
        }
      }
      const old = price(plan, found!.e, person, month, s, { previous: true });
      const oldEach = typeof old === 'string' ? null : perPaycheck(plan, old, s);
      if (!cause && oldEach !== null && near(avg, oldEach)) cause = "That is last plan year's amount.";
    }
    drafts.push({
      ...base, type: 'deduction_wrong', expected: { file: 'payroll', amount: due }, amount: Math.abs(diff), direction: diff < 0 ? 'uncollected' : 'overcollected', recurring: true, duration: unknown,
      owner: 'payroll', ownerReason: 'The HR enrollment and rate sheet give a different amount.',
      why: `Payroll took ${usd(taken)} for ${L.toLowerCase()}; ${tierName(found!.e.tier)} should be ${usd(due)}.${cause ? ` ${cause}` : ''}`,
      line: `${L}, ${tierName(found!.e.tier)}: ${usd(taken)} deducted in ${prettyMonth(month)}; it should be ${usd(due)} (${usd(each)} per paycheck).${cause ? ` ${cause}` : ''} Please correct it${diff > 0 ? ' and refund the difference if you agree' : ''}.`,
      highlight: { payroll: ['amount'] },
    });
  }

  // ---- Dependents past the plan's age limit ----
  function checkDependents(person: HrPerson, subs: Subscriber[], pay: PayPerson[]): void {
    for (const b of new Set(person.enrollments.map((e) => e.benefit))) {
      const found = enrollmentFor(person, b, month);
      if (!found || !isCovered(found.w, month)) continue;
      const plan = plans.get(b)!;
      for (const d of activeDependents(found.e, month)) {
        if (d.relationship !== 'child' || !d.dob) continue;
        const ends = childCoverEnds(d.dob, plan, s);
        const limit = plan.dependentAgeLimit ?? s.dependentAgeLimit;
        // When cover ends on the birthday itself, any end date or month would give the birthday away.
        const onBirthday = s.dependentEndRule === 'birthday';
        const turned = `${+d.dob.slice(0, 4) + limit}${d.dob.slice(4)}`;
        if (ends >= firstDay(month)) {
          if (turned <= lastDay(month) && !d.disabled)
            cleared.push({ kind: 'turning-limit', person: person.display, what: `${display(d.name)} has turned ${limit}`, why: `They are covered until ${onBirthday ? 'the birthday' : prettyDate(ends)}. Remind HR to end cover and offer continuation.`, evidence: refs('hr', [d.row]) });
          continue;
        }
        if (d.disabled) {
          cleared.push({ kind: 'disabled', person: person.display, what: `${display(d.name)} is over ${limit} and still covered`, why: 'HR marks them as a disabled dependent, which plans usually exempt from the age limit.', evidence: refs('hr', [d.row]) });
          continue;
        }
        const now = price(plan, found.e, person, month, s);
        const then = price(plan, found.e, person, month, s, { without: d });
        const amount = typeof now === 'string' || typeof then === 'string' ? 0 : cents(now.total - then.total);
        const since = addMonths(monthOf(ends), 1);
        drafts.push({
          type: 'dependent_over_age', person, sub: subs[0] ?? null, pay: pay[0] ?? null, benefit: b, amount, direction: amount ? 'overbilled' : 'none', recurring: true,
          duration: { months: monthsBetween(since, month) + 1, since, basis: 'end of cover at the age limit' },
          owner: 'hr', ownerReason: 'HR has to confirm the dependent\'s status before anyone ends their cover.',
          why: `${display(d.name)} turned ${limit} in ${prettyMonth(monthOf(turned))}. The plan's cover for children ${onBirthday ? 'ends on the birthday' : `ended ${prettyDate(ends)}`}, so claims could be refused.`,
          detail: `${label(b)}: ${amount ? `${usd(amount)} a month for them` : 'no change in premium, because the rest of the family keeps the tier'}.`,
          line: `${label(b)}: ${display(d.name)} (child) turned ${limit} in ${prettyMonth(monthOf(turned))}. The plan covers children until ${onBirthday ? 'the birthday' : prettyDate(ends)}.`,
          invoiceRows: subs.flatMap((x) => x.lines.filter((l) => l.benefit === b && l.month === month).map((l) => l.row)), hrRows: [found.e.row, d.row], contextRows: [found.e.row],
          payRows: pay.flatMap((x) => x.lines.filter((l) => l.benefit === b).map((l) => l.row)),
          highlight: { hr: ['dob'] }, extraKey: display(d.name), who: display(d.name),
        });
      }
    }
  }

  // ---- People with no HR record ----
  function checkUnmatched(): void {
    const unknown: Duration = { months: 1, since: null, basis: 'nothing in HR to date it from' };
    for (const rec of bills.unmatched) {
      const sub = rec as Subscriber;
      for (const b of new Set(sub.lines.map((l) => l.benefit))) {
        const lines = cancelPairs(sub.lines.filter((l) => l.benefit === b && l.month === month));
        const amount = sum(lines.map((l) => l.amount));
        if (amount <= 0) continue;
        drafts.push({
          type: 'billed_not_enrolled', person: null, sub, pay: null, benefit: b, amount, direction: 'overbilled', recurring: true, duration: unknown,
          owner: 'hr', ownerReason: 'Nobody in the HR file fits this name, so HR should say who it is before the insurer is asked for a credit.',
          why: 'Nobody in the HR file matches this name.',
          detail: `${label(b)}: billed ${usd(amount)} for ${prettyMonth(month)}.`,
          line: `${label(b)}: billed ${usd(amount)} for ${prettyMonth(month)}.`,
          invoiceRows: lines.map((l) => l.row), hrRows: [], payRows: [], highlight: { invoice: ['name', 'amount'] },
        });
      }
    }
    for (const rec of pays.unmatched) {
      const p = payroll.people.find((x) => x.key === rec.key)!;
      for (const b of new Set(p.lines.map((l) => l.benefit))) {
        const lines = regular(p.lines.filter((l) => l.benefit === b));
        const amount = sum(lines.map((l) => l.amount));
        if (amount <= 0) continue;
        drafts.push({
          type: 'deduction_wrong', person: null, sub: null, pay: p, benefit: b, amount, direction: 'overcollected', recurring: true, duration: unknown,
          owner: 'hr', ownerReason: 'Nobody in the HR file fits this name.',
          why: `Payroll took ${usd(amount)} for ${label(b).toLowerCase()} from someone who is not in the HR file.`,
          line: `${label(b)}: ${usd(amount)} deducted in ${prettyMonth(month)}.`,
          invoiceRows: [], hrRows: [], payRows: lines.map((l) => l.row), highlight: { payroll: ['name', 'amount'] },
        });
      }
    }
  }

  // =====================================================================================
  // Turning drafts into findings: one per person and problem, one per plan when it hits everyone
  // =====================================================================================

  function combine(): Finding[] {
    const out: Finding[] = [];
    let rest = drafts;
    for (const plan of s.plans) {
      const same = rest.filter((d) => d.type === 'rate_error' && d.benefit === plan.id && d.cause === 'previous-rate');
      const billed = [...subsOf.values()].filter((subs) => subs.some((x) => x.lines.some((l) => l.benefit === plan.id && l.month === month))).length;
      if (same.length < 5 || same.length < billed * 0.6) continue;
      rest = rest.filter((d) => !same.includes(d));
      out.push(planFinding(plan, same));
    }
    const groups = new Map<string, Draft[]>();
    for (const d of rest) {
      const who = d.person?.key ?? d.sub?.key ?? d.pay?.key ?? '';
      const key = [d.type, who, d.type === 'dependent_over_age' ? d.extraKey : '', d.owner, d.type === 'deduction_wrong' || d.type === 'rate_error' || d.type === 'retro_error' || d.type === 'wrong_tier' ? d.direction : ''].join('|');
      groups.set(key, [...(groups.get(key) ?? []), d]);
    }
    for (const [key, ds] of groups) out.push(personFinding(key, ds));
    return out.sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
  }

  function matchFor(ds: Draft[]): MatchInfo {
    const infos = [
      ...ds.filter((d) => d.sub && d.invoiceRows.length).map((d) => bills.links.get(d.sub!.key)?.info),
      ...ds.filter((d) => d.pay && d.payRows.length).map((d) => pays.links.get(d.pay!.key)?.info),
    ].filter((i): i is MatchInfo => !!i);
    if (!infos.length)
      return ds[0].person
        ? { score: 100, level: 'certain', reasons: ['Taken from the HR record; no other file has a name close to this one for these plans'] }
        : { score: 0, level: 'no match', reasons: [`Nobody in the HR file scored ${s.reviewMatch} or more against this name`] };
    return infos.sort((a, b) => a.score - b.score)[0];
  }

  function evidence(ds: Draft[]): Evidence[] {
    const pick = (f: FileKind, get: (d: Draft) => number[]) => {
      const seen = new Map<number, Benefit>();
      for (const d of ds) for (const r of get(d)) if (!seen.has(r)) seen.set(r, d.benefit);
      const rows = [...seen].sort((a, b) => a[0] - b[0]).map(([row, benefit]) => ({ file: f, row, benefit, ...(f === 'hr' && ds.some((d) => d.contextRows?.includes(row)) ? { context: true } : {}) }));
      const highlight = [...new Set(ds.flatMap((d) => d.highlight[f] ?? []))];
      // With no HR record there is nothing to look the person up by, so do not claim they are absent.
      const unknown = !ds[0].person && 'Not looked up, as HR has no record';
      const waiting = (set: Set<string>) => !!ds[0].person && set.has(ds[0].person.key) && 'Waits on a "same person?" question';
      const absent = { invoice: unknown || waiting(waitingInvoice) || 'No line on this invoice', hr: 'Nobody in the HR file fits this name', payroll: unknown || waiting(waitingPayroll) || (ds[0].pay ? 'No deduction for this plan' : 'Not in the payroll file') }[f];
      return { file: f, rows, highlight, ...(rows.length ? {} : { absent }) };
    };
    return [pick('invoice', (d) => d.invoiceRows), pick('hr', (d) => d.hrRows), pick('payroll', (d) => d.payRows)];
  }

  function personFinding(key: string, ds: Draft[]): Finding {
    const d = ds[0];
    const name = d.person?.display ?? d.sub?.display ?? d.pay?.display ?? 'Unknown';
    const amount = sum(ds.map((x) => x.amount));
    const covers = list([...new Set(ds.map((x) => label(x.benefit).toLowerCase()))]);
    const duration = ds.map((x) => x.duration).sort((a, b) => b.months - a.months)[0];
    const months = d.recurring ? duration.months : 1;
    const title: Record<FindingType, string> = {
      left_still_billed: `${name} left but is still billed`,
      billed_not_enrolled: d.person ? `${name} is billed for ${covers} without being enrolled` : `${name} is on the invoice but not in HR`,
      missing_from_invoice: `${name} is enrolled but not on the invoice`,
      wrong_tier: `${name} is billed at the wrong tier`,
      rate_error: `${name} is billed at the wrong rate`,
      deduction_missing: `Nothing is deducted for ${name}`,
      deduction_wrong: d.direction === 'overcollected' ? `Too much is deducted for ${name}` : `Too little is deducted for ${name}`,
      retro_error: `Past-month adjustment for ${name} is wrong`,
      duplicate_line: `${name} is billed twice`,
      dependent_over_age: `${d.who} is past the age limit`,
    };
    const memberId = d.sub?.lines.length && d.owner === 'insurer' ? memberText(d.sub) : '';
    const intro: Record<FindingType, string> = {
      left_still_billed: `${name}${memberId} no longer works here${d.person?.termDate ? `; the last day was ${prettyDate(d.person.termDate)}` : ''}.`,
      billed_not_enrolled: d.person ? `${name}${memberId} should not be on the ${prettyMonth(month)} invoice for ${covers}.` : `The insurer billed us for ${name}. We cannot find them in the HR file. Do you know who this is? They may have left, or be listed under another name.`,
      missing_from_invoice: `${name} is enrolled but is not on the ${prettyMonth(month)} invoice. Please confirm the coverage is active and tell us the effective date you have.`,
      wrong_tier: `${name}${memberId} has a coverage tier that does not agree with our records.`,
      rate_error: `${name}${memberId} was billed at a rate we cannot match.`,
      deduction_missing: `${name}${d.person?.id ? ` (employee ${d.person.id})` : ''} has cover but no deduction.`,
      deduction_wrong: `${name}${d.person?.id ? ` (employee ${d.person.id})` : ''} has a deduction that does not match their enrollment.`,
      retro_error: `${name}${memberId} has an adjustment for an earlier month that we do not agree with.`,
      duplicate_line: `${name}${memberId} appears more than once.`,
      dependent_over_age: `${d.who}, on ${name}'s plan, is past the age limit. Please confirm whether cover should end. An exception may apply (for example a disability, or a state rule), and they may have continuation rights, so please check before anything is cancelled.`,
    };
    const lines = [intro[d.type], ...ds.map((x) => (ds.length > 1 ? `- ${x.line}` : x.line))];
    return {
      id: key, type: d.type, personKey: d.person?.key ?? d.sub?.key ?? d.pay?.key ?? '', person: name,
      benefits: [...new Set(ds.map((x) => x.benefit))], title: title[d.type], why: [...new Set(ds.map((x) => x.why)), ...ds.flatMap((x) => x.detail ?? [])].join('\n'),
      amount, direction: amount === 0 && d.type === 'dependent_over_age' ? 'none' : d.direction, recurring: d.recurring, duration: { ...duration, months }, toDate: cents(amount * months),
      owner: d.owner, ownerReason: d.ownerReason, match: matchFor(ds), evidence: evidence(ds), expected: ds.flatMap((x) => (x.expected ? [{ benefit: x.benefit, ...x.expected }] : [])),
      message: { to: d.owner, subject: `${title[d.type]} (${prettyMonth(month)})`, body: wrap(d.owner, s, lines) },
    };
  }

  function planFinding(plan: PlanSettings, ds: Draft[]): Finding {
    const signed = sum(ds.map((d) => (d.direction === 'overbilled' ? d.amount : -d.amount)));
    const amount = Math.abs(signed);
    const months = Math.max(...ds.map((d) => d.duration.months));
    const names = ds.map((d) => d.person!.display);
    const title = `${plan.label} is billed at last year's rates`;
    const since = monthOf(s.planYearStart);
    return {
      id: `rate_error|plan:${plan.id}`, type: 'rate_error', personKey: `plan:${plan.id}`, person: `${ds.length} people`, people: names, benefits: [plan.id], title,
      why: `All ${ds.length} of these charges match last plan year's rate sheet, not the one from ${prettyDate(s.planYearStart)}.`,
      amount, direction: signed >= 0 ? 'overbilled' : 'underbilled', recurring: true, duration: { months, since, basis: 'last renewal' }, toDate: cents(sum(ds.map((d) => (d.direction === 'overbilled' ? 1 : -1) * d.amount * d.duration.months)) * (signed >= 0 ? 1 : -1)),
      owner: 'insurer', ownerReason: 'The insurer has not loaded the new rates.', match: matchFor(ds), evidence: evidence(ds), expected: ds.flatMap((x) => (x.expected ? [{ benefit: x.benefit, ...x.expected }] : [])),
      message: {
        to: 'insurer', subject: `${title} (${prettyMonth(month)})`,
        body: wrap('insurer', s, [
          `${plan.label} on the ${prettyMonth(month)} invoice uses last plan year's rates for ${ds.length} people. New rates applied from ${prettyDate(s.planYearStart)}.`,
          `The difference is ${usd(amount)} for ${prettyMonth(month)} (${signed >= 0 ? 'overcharged' : 'undercharged, so we expect a correction'}).`,
          `Please load the current rates and send a corrected invoice.`,
          `People affected: ${names.join(', ')}.`,
        ]),
      },
    };
  }

  function question(file: 'invoice' | 'payroll', q: { id: string; record: { key: string; display: string }; best: { hr: HrPerson; score: number; reasons: string[] } }): MatchQuestion {
    const rows = file === 'invoice'
      ? invoice.subscribers.find((x) => x.key === q.record.key)!.lines
      : payroll.people.find((x) => x.key === q.record.key)!.lines;
    const hrRow = q.best.hr.enrollments[0]?.row ?? q.best.hr.rows[0];
    return {
      id: q.id, file, recordName: q.record.display, hrName: q.best.hr.display, hrKey: q.best.hr.key, score: Math.round(q.best.score), reasons: q.best.reasons,
      held: sum(rows.map((l) => Math.abs(l.amount))),
      evidence: [
        { file, rows: refs(file, rows.map((l) => l.row)), highlight: ['name', 'firstName', 'lastName'] },
        { file: 'hr', rows: refs('hr', [hrRow]), highlight: ['name', 'firstName', 'lastName'] },
      ],
    };
  }

  // =====================================================================================
  // Small helpers that need the settings or files
  // =====================================================================================

  function memberText(sub: Subscriber): string {
    const { table, mapping } = files.invoice;
    const raw = 'subscriberId' in mapping ? table.rows[sub.lines[0].row][mapping.subscriberId] : '';
    return raw ? ` (member ${raw})` : '';
  }

  /** The line that best fits the enrollment; any others are extra. */
  function pickMain(lines: InvoiceLine[], target: number | null, tier: Tier | null): InvoiceLine {
    return [...lines].sort((a, b) => fit(a) - fit(b) || a.row - b.row)[0];
    function fit(l: InvoiceLine) {
      return (tier && l.tier && l.tier !== tier ? 10000 : 0) + (target === null ? 0 : Math.abs(l.amount - target));
    }
  }

  /** A charge and its reversal on the same invoice leave nothing to explain. */
  function cancelPairs(lines: InvoiceLine[]): InvoiceLine[] {
    const left = [...lines];
    for (const neg of lines.filter((l) => l.amount < 0)) {
      const i = left.findIndex((l) => l.amount > 0 && near(l.amount, -neg.amount));
      if (i >= 0) {
        left.splice(i, 1);
        left.splice(left.indexOf(neg), 1);
      }
    }
    return left.filter((l) => l.amount !== 0);
  }

  /**
   * With no rate sheet, the most common price for each tier stands in for one. That finds the odd ones out,
   * but it cannot see an error that hits everybody, so the result says so.
   */
  function fillMissingRates(): void {
    const seen = new Set<Benefit>([...invoice.subscribers.flatMap((x) => x.lines.map((l) => l.benefit)), ...hr.people.flatMap((p) => p.enrollments.map((e) => e.benefit)), ...payroll.people.flatMap((p) => p.lines.map((l) => l.benefit))]);
    for (const b of seen) {
      if (!plans.has(b)) {
        const plan: PlanSettings = { id: b, label: label(b), aliases: [], rating: 'unknown' };
        s.plans.push(plan);
        plans.set(b, plan);
      }
      const plan = plans.get(b)!;
      if (plan.rating !== 'unknown') continue;
      const rates: Partial<Record<Tier, number>> = {};
      let people = 0;
      let agree = 0;
      for (const tier of ['EE', 'ES', 'EC', 'FAM'] as Tier[]) {
        const amounts = invoice.subscribers.flatMap((x) => x.lines.filter((l) => l.benefit === b && l.month === month && l.tier === tier && l.amount > 0).map((l) => l.amount));
        const top = mostCommon(amounts);
        people += amounts.length;
        if (top) {
          agree += top.count;
          rates[tier] = top.value;
        }
      }
      if (people >= 3 && agree / people >= 0.6) {
        plan.rating = 'composite';
        plan.rates = rates;
        notChecked.push(`No rate sheet for ${plan.label.toLowerCase()}, so the most common price for each tier on the invoice was used. A wrong rate that applies to everyone would not show.`);
      } else if (people) notChecked.push(`No rate sheet for ${plan.label.toLowerCase()}, and prices vary too much to infer one. Premium amounts were not checked.`);
    }
  }
}

/** The same reason on three plans is one thing to know, not three. */
function mergeCleared(items: Cleared[]): Cleared[] {
  const out = new Map<string, Cleared & { plans: string[] }>();
  for (const c of items) {
    const key = [c.kind, c.person, c.what.replace(/\$[\d,.]+/g, ''), c.why.replace(/\$[\d,.]+/g, '')].join('|').replace(/\b(medical|dental|vision)\b/gi, '');
    const seen = out.get(key);
    if (!seen) out.set(key, { ...c, evidence: [...c.evidence], plans: [] });
    else {
      seen.plans.push(c.what);
      for (const e of c.evidence) if (!seen.evidence.some((x) => x.file === e.file && x.row === e.row)) seen.evidence.push(e);
    }
  }
  return [...out.values()].map(({ plans, ...c }) => (plans.length ? { ...c, what: `${c.what} (and ${plans.length} more ${plans.length === 1 ? 'plan' : 'plans'})` } : c));
}

const tierName = (t: Tier | null) => (t ? TIER_LABEL[t] : 'tier not given');

function mostCommon(values: number[]): { value: number; count: number } | null {
  const m = new Map<number, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  const top = [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return top ? { value: top[0], count: top[1] } : null;
}

function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 240; m = addMonths(m, 1)) out.push(m);
  return out;
}
