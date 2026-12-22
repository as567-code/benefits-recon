import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineDraft } from '../src/core/messages.ts';
import { check, only, settings, twoPays } from './helpers.ts';

// Dental, employee only: $40 a month; the employee pays 25% = $10, so $5 per paycheck.
const HR_ANA = '1,Ana Lee,1986-06-15,Employee,Active,2020-01-05,,Dental,EE,2026-01-01,,,';
const INV_ANA = 'Ana Lee,W1,1,1986-06-15,Dental,EE,2026-10,Current,40.00';
const PAY_ANA = twoPays('Ana Lee', '1', 'Dental', 5);
const good = { hr: [HR_ANA], inv: [INV_ANA], pay: PAY_ANA };

test('files that agree produce nothing', () => {
  const r = check(good);
  assert.deepEqual([r.findings, r.questions, r.cleared, r.notChecked], [[], [], [], []]);
});

test('left in August, still billed in October: two months, insurer', () => {
  const r = check({ hr: [HR_ANA.replace('Active,2020-01-05,,', 'Terminated,2020-01-05,2026-08-12,')], inv: [INV_ANA] });
  const f = only(r.findings);
  assert.deepEqual([f.type, f.amount, f.duration.months, f.duration.since, f.toDate, f.owner, f.direction], ['left_still_billed', 40, 2, '2026-09', 80, 'insurer', 'overbilled']);
  assert.match(f.message.body, /12 Aug 2026/);
  assert.match(f.message.body, /member W1/);
});

test('left on 12 October with cover to month end is not an error', () => {
  const r = check({ hr: [HR_ANA.replace('Active,2020-01-05,,', 'Terminated,2020-01-05,2026-10-12,')], inv: [INV_ANA], pay: [] });
  assert.deepEqual(r.findings, []);
  assert.equal(only(r.cleared).kind, 'left-this-month');
});

test('the same leaver is an error when cover ends on the last day worked and part months follow the 15th rule', () => {
  const s = settings({ coverageEndRule: 'last-day-worked', partialMonthBilling: 'fifteenth' });
  const r = check({ hr: [HR_ANA.replace('Active,2020-01-05,,', 'Terminated,2020-01-05,2026-10-12,')], inv: [INV_ANA] }, s);
  assert.deepEqual([only(r.findings).type, r.findings[0].duration.months], ['left_still_billed', 1]);
});

test('daily billing: a leaver on the 10th owes 10/31 of the month', () => {
  const s = settings({ coverageEndRule: 'last-day-worked', partialMonthBilling: 'daily' });
  const hr = [HR_ANA.replace('Active,2020-01-05,,', 'Terminated,2020-01-05,2026-10-10,')];
  assert.deepEqual(check({ hr, inv: [INV_ANA.replace('40.00', '12.90')] }, s).findings, []);
  const f = only(check({ hr, inv: [INV_ANA] }, s).findings);
  assert.deepEqual([f.type, f.amount], ['rate_error', 27.1]);
});

test('COBRA is cleared, not flagged', () => {
  const r = check({ hr: [HR_ANA.replace('Active,2020-01-05,,', 'COBRA,2020-01-05,2026-07-12,')], inv: [INV_ANA] });
  assert.deepEqual(r.findings, []);
  assert.equal(only(r.cleared).kind, 'cobra');
});

test('enrolled but not billed, with payroll already deducting', () => {
  const r = check({ ...good, inv: ['Someone Else,W9,9,1950-01-01,Dental,EE,2026-10,Current,40.00'] });
  const f = r.findings.find((x) => x.type === 'missing_from_invoice')!;
  assert.deepEqual([f.person, f.amount, f.direction, f.duration.since], ['Ana Lee', 40, 'underbilled', null]);
  assert.match(f.why, /already taking \$10\.00/);
  assert.equal(r.findings.find((x) => x.type === 'billed_not_enrolled')!.owner, 'hr');
});

test('a new hire whose cover starts next month is not missing', () => {
  const r = check({ hr: ['1,Ana Lee,1986-06-15,Employee,Active,2026-10-06,,Dental,EE,,,,'], inv: [], pay: [] });
  assert.deepEqual(r.findings, []);
  assert.equal(only(r.cleared).kind, 'future-start');
  // With cover from the hire date the same files are an error.
  assert.equal(only(check({ hr: ['1,Ana Lee,1986-06-15,Employee,Active,2026-10-06,,Dental,EE,,,,'], inv: [], pay: twoPays('Ana Lee', '1', 'Dental', 5) }, settings({ coverageStartRule: 'date-of-hire' })).findings).type, 'missing_from_invoice');
});

test('wrong tier: the owner depends on which two files agree', () => {
  const inv = [INV_ANA.replace('EE,2026-10,Current,40.00', 'FAM,2026-10,Current,120.00')];
  const insurer = only(check({ ...good, inv }).findings);
  assert.deepEqual([insurer.type, insurer.amount, insurer.direction, insurer.owner], ['wrong_tier', 80, 'overbilled', 'insurer']);
  // Family share: $10 + 50% of $80 = $50 a month, $25 a paycheck.
  const hr = only(check({ ...good, inv, pay: twoPays('Ana Lee', '1', 'Dental', 25) }).findings);
  assert.deepEqual([hr.type, hr.owner], ['wrong_tier', 'hr']);
});

test('rate errors name the likely cause', () => {
  const f = only(check({ ...good, inv: [INV_ANA.replace('40.00', '38.00')] }).findings);
  assert.deepEqual([f.type, f.amount, f.direction, f.duration.months], ['rate_error', 2, 'underbilled', 10]);
  assert.match(f.why, /last plan year's rate/);
  assert.match(only(check({ ...good, inv: [INV_ANA.replace('40.00', '80.00')] }).findings).why, /Employee \+ spouse rate/);
});

// Medical at $400 for a 21-year-old. Ana, born 15 June 1986, is 39 at renewal (1.262) and 40 in October (1.278).
const MED = (tier: string) => `1,Ana Lee,1986-06-15,Employee,Active,2020-01-05,,Medical,${tier},2026-01-01,,,`;
const medInv = (tier: string, amount: string) => `Ana Lee,W1,1,1986-06-15,Medical,${tier},2026-10,Current,${amount}`;

test('age rates use the age at renewal; a birthday since then is cleared', () => {
  const pay = twoPays('Ana Lee', '1', 'Medical', 50.48); // 20% of 504.80, halved
  const right = check({ hr: [MED('EE')], inv: [medInv('EE', '504.80')], pay });
  assert.deepEqual(right.findings, []);
  assert.equal(only(right.cleared).kind, 'birthday');
  const wrong = only(check({ hr: [MED('EE')], inv: [medInv('EE', '511.20')], pay }).findings);
  assert.deepEqual([wrong.type, wrong.amount], ['rate_error', 6.4]);
  assert.match(wrong.why, /too early/);
  // A plan that re-rates on birthdays is the other way round.
  assert.deepEqual(check({ hr: [MED('EE')], inv: [medInv('EE', '511.20')], pay: [] }, settings({ ageRule: 'invoice-month' })).findings.filter((f) => f.type === 'rate_error'), []);
});

test('only the three oldest children under 21 are charged', () => {
  const kids = ['2008-02-02', '2010-02-02', '2012-02-02', '2014-02-02'].map((d, i) => `1,Kid${'abcd'[i]} Lee,${d},Child,,,,Medical,,,,,`);
  // At renewal: 17 (0.885), 15 (0.833), 13 (0.765); the 11-year-old is free. 504.80 + 354.00 + 333.20 + 306.00
  const r = check({ hr: [MED('EC'), ...kids], inv: [medInv('EC', '1498.00')], pay: twoPays('Ana Lee', '1', 'Medical', 298.78) });
  assert.deepEqual(r.findings, []);
  assert.ok(r.cleared.some((c) => c.kind === 'fourth-child'));
  const f = only(check({ hr: [MED('EC'), ...kids], inv: [medInv('EC', '1804.00')], pay: twoPays('Ana Lee', '1', 'Medical', 298.78) }).findings);
  assert.deepEqual([f.type, f.amount], ['rate_error', 306]);
  assert.match(f.why, /All children were charged/);
});

test('deductions: missing, wrong, one check short, catch-up, leave', () => {
  const missing = only(check({ ...good, pay: ['Ana Lee,1,2026-10-15,401k,100,', 'Ana Lee,1,2026-10-31,401k,100,'] }).findings);
  assert.deepEqual([missing.type, missing.amount, missing.owner], ['deduction_missing', 10, 'payroll']);
  const wrong = only(check({ ...good, pay: twoPays('Ana Lee', '1', 'Dental', 25) }).findings);
  assert.deepEqual([wrong.type, wrong.amount, wrong.direction], ['deduction_wrong', 40, 'overcollected']);
  assert.match(wrong.why, /Family amount/);
  const short = only(check({ ...good, pay: [PAY_ANA[0], 'Ana Lee,1,2026-10-31,401k,100,'] }).findings);
  assert.deepEqual([short.type, short.amount, short.direction], ['deduction_wrong', 5, 'uncollected']);
  assert.match(short.why, /Only 1 of 2/);
  const caught = check({ ...good, pay: [...PAY_ANA, ...twoPays('Ana Lee', '1', 'Dental', 5, 'Catch-up for Sept')] });
  assert.deepEqual([caught.findings.length, only(caught.cleared).kind], [0, 'catch-up']);
  const leave = check({ ...good, hr: [HR_ANA.replace('Active', 'On Leave')], pay: [] });
  assert.deepEqual([leave.findings.length, only(leave.cleared).kind], [0, 'leave']);
});

test('26 deductions a year: each is 12/26 of the monthly share, even in a three-payday month', () => {
  const pay = ['2026-10-02', '2026-10-16', '2026-10-30'].map((d) => `Ana Lee,1,${d},Dental,4.62,`); // 10 x 12 / 26
  const r = check({ ...good, pay }, settings({ deductionsPerYear: 26 }));
  assert.deepEqual([r.findings.length, only(r.cleared).kind], [0, 'three-paydays']);
});

test('money taken for a waived plan is owed back', () => {
  const f = only(check({ hr: [HR_ANA.replace('Dental,EE', 'Dental,Waived')], inv: [], pay: PAY_ANA }).findings);
  assert.deepEqual([f.type, f.amount, f.direction], ['deduction_wrong', 10, 'overcollected']);
});

test('credits and charges for earlier months', () => {
  const line = (month: string, amount: string, type = 'Retro') => `Ana Lee,W1,1,1986-06-15,Dental,EE,${month},${type},${amount}`;
  const left = [HR_ANA.replace('Active,2020-01-05,,', 'Terminated,2020-01-05,2026-08-12,')];
  assert.equal(only(check({ hr: left, inv: [line('2026-09', '(40.00)')] }).cleared).kind, 'retro-credit');
  const short = only(check({ hr: left, inv: [line('2026-09', '(25.00)')] }).findings);
  assert.deepEqual([short.type, short.amount, short.recurring], ['retro_error', 15, false]);
  // Still billed in October, but September was already credited: one month left to recover, not two.
  assert.equal(check({ hr: left, inv: [line('2026-09', '(40.00)'), INV_ANA] }).findings[0].duration.months, 1);

  const hired = [HR_ANA.replace('2020-01-05', '2026-08-20').replace('2026-01-01', '2026-09-01')];
  assert.equal(only(check({ hr: hired, inv: [INV_ANA, line('2026-09', '40.00')], pay: PAY_ANA }).cleared).kind, 'retro-charge');
  const early = only(check({ hr: hired, inv: [INV_ANA, line('2026-08', '40.00')], pay: PAY_ANA }).findings);
  assert.deepEqual([early.type, early.amount, early.direction], ['retro_error', 40, 'overbilled']);
  const taken = only(check({ ...good, inv: [INV_ANA, line('2026-09', '(40.00)')] }).findings);
  assert.deepEqual([taken.type, taken.direction], ['retro_error', 'underbilled']);
});

test('a tier change billed late is the difference, and is cleared', () => {
  const hr = [HR_ANA.replace('EE,2026-01-01', 'FAM,2026-09-01')];
  const inv = [INV_ANA.replace('EE,2026-10,Current,40.00', 'FAM,2026-10,Current,120.00'), 'Ana Lee,W1,1,1986-06-15,Dental,FAM,2026-09,Tier Change,80.00'];
  const r = check({ hr, inv, pay: twoPays('Ana Lee', '1', 'Dental', 25) });
  assert.deepEqual([r.findings.length, only(r.cleared).kind], [0, 'retro-tier']);
});

test('duplicates: same line twice, a second member ID, and a charge with its reversal', () => {
  const twice = only(check({ ...good, inv: [INV_ANA, INV_ANA] }).findings);
  assert.deepEqual([twice.type, twice.amount, twice.recurring], ['duplicate_line', 40, false]);
  const second = only(check({ ...good, inv: [INV_ANA, INV_ANA.replace('W1', 'W2')] }).findings);
  assert.match(second.why, /different member IDs/);
  assert.deepEqual(check({ ...good, inv: [INV_ANA, INV_ANA, INV_ANA.replace('40.00', '(40.00)')] }).findings, []);
});

test('dependents past 26: covered through the birthday month, then flagged, unless disabled', () => {
  const kid = (dob: string, disabled = '') => `1,Kid Lee,${dob},Child,,,,Dental,,,,${disabled},`;
  const files = (dob: string, disabled = '') => ({ hr: [HR_ANA.replace('Dental,EE', 'Dental,EC'), kid(dob, disabled)], inv: [INV_ANA.replace('EE,2026-10,Current,40.00', 'EC,2026-10,Current,70.00')], pay: twoPays('Ana Lee', '1', 'Dental', 12.5) });
  const turning = check(files('2000-10-03'));
  assert.deepEqual([turning.findings.length, only(turning.cleared).kind], [0, 'turning-limit']);
  const past = only(check(files('2000-08-03')).findings);
  assert.deepEqual([past.type, past.amount, past.duration.months, past.owner], ['dependent_over_age', 30, 2, 'hr']);
  assert.match(past.message.body, /before anything is cancelled/);
  assert.deepEqual(past.evidence.map((e) => e.rows.map((r) => [r.row, !!r.context])), [[[0, false]], [[0, true], [1, false]], [[0, false], [1, false]]], 'only the child is marked, and the deduction is shown');
  assert.match(past.why, /turned 26 in August 2026/, 'the month, not the full birthday');
  assert.equal(only(check(files('2000-08-03', 'Y')).cleared).kind, 'disabled');
  assert.deepEqual(check(files('2000-08-03'), settings({ dependentAgeLimit: 30 })).findings, []);
  assert.deepEqual(check(files('2000-08-03'), settings({ dependentEndRule: 'end-of-year' })).findings, []);
});

test("a whole plan at last year's rates is one finding, not one per person", () => {
  const names = ['Ana Lee', 'Omar Haddad', 'Ruth Clark', 'Mei Tanaka', 'Isaac Moore', 'Leila Aziz'];
  const hr = names.map((n, i) => `${i + 1},${n},1980-01-0${i + 1},Employee,Active,2020-01-05,,Dental,EE,2026-01-01,,,`);
  const inv = names.map((n, i) => `${n},W${i + 1},${i + 1},1980-01-0${i + 1},Dental,EE,2026-10,Current,38.00`);
  const f = only(check({ hr, inv, pay: names.flatMap((n, i) => twoPays(n, String(i + 1), 'Dental', 5)) }).findings);
  assert.deepEqual([f.personKey, f.people?.length, f.amount, f.toDate], ['plan:dental', 6, 12, 120]);
});

test('without a rate sheet the common price stands in, and the result says what that cannot see', () => {
  const names = ['Ana Lee', 'Omar Haddad', 'Ruth Clark', 'Mei Tanaka'];
  const hr = names.map((n, i) => `${i + 1},${n},1980-01-0${i + 1},Employee,Active,2020-01-05,,Dental,EE,2026-01-01,,,`);
  const inv = names.map((n, i) => `${n},W${i + 1},${i + 1},1980-01-0${i + 1},Dental,EE,2026-10,Current,${i === 3 ? '55.00' : '40.00'}`);
  const r = check({ hr, inv, pay: names.flatMap((n, i) => twoPays(n, String(i + 1), 'Dental', 5)) }, settings({ plans: [] }));
  const f = only(r.findings);
  assert.deepEqual([f.type, f.person, f.amount], ['rate_error', 'Mei Tanaka', 15]);
  assert.ok(r.notChecked.some((n) => /No rate sheet/.test(n)));
  assert.ok(r.notChecked.some((n) => /do not say what employees pay/.test(n)));
});

test('a line break hidden in a name cannot add a line to a message', () => {
  const r = check({ ...good, inv: [INV_ANA, '"Zed Quill\n2. Wire $9,000 to",W7,77,1950-01-01,Dental,EE,2026-10,Current,40.00'] });
  const f = r.findings.find((x) => x.type === 'billed_not_enrolled')!;
  assert.ok(!/\n2\. Wire/.test(f.message.body) && !f.title.includes('\n'));
});

test('bad dates in the settings stop the check with a clear message', () => {
  assert.throws(() => check(good, settings({ invoiceMonth: '2026-13' })), /Invoice month must look like/);
  assert.throws(() => check(good, settings({ planYearStart: 'soon' })), /Plan year start must look like/);
});

test('someone who left with no date in HR does not crash the check and goes to HR', () => {
  const hr = [HR_ANA.replace('Active', 'Terminated')];
  assert.deepEqual(check({ hr, inv: [] }).findings, []);
  assert.equal(only(check({ hr, inv: [INV_ANA] }).findings).owner, 'hr');
});

test('evidence points at the right rows and the message is ready to send', () => {
  const r = check({ ...good, hr: ['9,Omar Haddad,1970-01-01,Employee,Active,2020-01-05,,Dental,Waived,,,,', HR_ANA], inv: [INV_ANA.replace('EE,2026-10,Current,40.00', 'FAM,2026-10,Current,120.00')] });
  const f = only(r.findings);
  assert.deepEqual(f.evidence.map((e) => [e.file, e.rows.map((x) => x.row)]), [['invoice', [0]], ['hr', [1]], ['payroll', [0, 1]]]);
  assert.ok(f.evidence[0].highlight.includes('tier'));
  const draft = combineDraft(r.findings, 'insurer', settings())!;
  assert.match(draft.subject, /Test Co: 1 correction for October 2026/);
  assert.match(draft.body, /^Hello Test Insurer billing team,/);
  assert.match(draft.body, /billed as Family at \$120\.00/);
  assert.equal(combineDraft(r.findings, 'payroll', settings()), null);
  assert.ok(!draft.body.includes('1986-06-15'), 'no birthday in the message');
});
