import { DEFAULTS } from '../src/core/settings.ts';
import { runCheck } from '../src/core/check.ts';
import { readFile } from '../src/core/columns.ts';
import type { Decision, Settings } from '../src/core/types.ts';

/** October 2026, renewal 1 January, two semi-monthly paychecks. Dental: $40 / $80 / $70 / $120, employee pays 25% + 50%. */
export const settings = (over: Partial<Settings> = {}): Settings => ({
  ...structuredClone(DEFAULTS),
  client: 'Test Co', insurer: 'Test Insurer', invoiceMonth: '2026-10', planYearStart: '2026-01-01',
  plans: [
    { id: 'dental', label: 'Dental', aliases: ['den'], rating: 'composite', rates: { EE: 40, ES: 80, EC: 70, FAM: 120 }, previousRates: { EE: 38, ES: 76, EC: 66, FAM: 114 }, employeeShare: { employee: 0.25, dependents: 0.5 } },
    { id: 'medical', label: 'Medical', aliases: ['med'], rating: 'age', ageBase: 400, previousAgeBase: 380, employeeShare: { employee: 0.2, dependents: 0.5 } },
  ],
  ...over,
});

const HR = 'Employee ID,Name,DOB,Relationship,Status,Hire Date,Termination Date,Plan,Tier,Coverage Start,Coverage End,Disabled,Former Last Name';
const INV = 'Name,Member ID,Employee ID,DOB,Plan,Tier,Coverage Month,Type,Premium';
const PAY = 'Name,Employee ID,Pay Date,Deduction,Employee Amount,Memo';

export const table = (head: string, rows: string[]) => [head, ...rows].join('\n');

export function check(rows: { hr: string[]; inv: string[]; pay?: string[] }, s = settings(), decisions: Decision[] = []) {
  return runCheck({
    hr: readFile(table(HR, rows.hr), 'hr'),
    invoice: readFile(table(INV, rows.inv), 'invoice'),
    payroll: readFile(table(PAY, rows.pay ?? []), 'payroll'),
  }, s, decisions);
}

/** Two paychecks of the same deduction. */
export const twoPays = (name: string, id: string, plan: string, amount: number, memo = '') =>
  ['2026-10-15', '2026-10-31'].map((d) => `"${name}",${id},${d},${plan},${amount.toFixed(2)},${memo}`);

export const only = <T>(list: T[]): T => {
  if (list.length !== 1) throw new Error(`expected one item, got ${list.length}: ${JSON.stringify(list, null, 1).slice(0, 1500)}`);
  return list[0];
};
