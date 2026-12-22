import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv, toCsv } from '../src/core/csv.ts';
import { missingFields, readFile, skippedChecks } from '../src/core/columns.ts';
import { identifyPlan } from '../src/core/people.ts';
import { ageOn, isDayFirst, normaliseId, parseDate, parseMoney, parseMonth, parseTier } from '../src/core/values.ts';

test('csv: quotes, line breaks inside a cell, byte order mark, semicolons', () => {
  const rows = parseCsv('\uFEFFa,b\r\n"x, ""y""","line1\nline2"\r\nlast,1');
  assert.deepEqual(rows.map((r) => r.cells), [['a', 'b'], ['x, "y"', 'line1\nline2'], ['last', '1']]);
  assert.equal(rows[2].line, 4);
  assert.deepEqual(parseCsv('a;b\n1,5;2').map((r) => r.cells), [['a', 'b'], ['1,5', '2']]);
  assert.deepEqual(parseCsv(toCsv([['a,b', 'c"d'], ['e', 'f\ng']])).map((r) => r.cells), [['a,b', 'c"d'], ['e', 'f\ng']]);
});

test('money: every way an invoice writes a credit', () => {
  for (const s of ['($1,234.50)', '-1234.50', '1,234.50-', '$-1,234.50', '1234.50 CR', '-$1,234.50']) assert.equal(parseMoney(s), -1234.5, s);
  assert.equal(parseMoney('$1,234.50'), 1234.5);
  assert.equal(parseMoney('n/a'), null);
  assert.equal(parseMoney(''), null);
});

test('dates: formats, day-first columns, impossible dates', () => {
  for (const s of ['2026-03-04', '3/4/2026', '3/4/26', '04-Mar-2026', 'March 4, 2026', '20260304']) assert.equal(parseDate(s), '2026-03-04', s);
  assert.equal(isDayFirst(['04/03/2026', '25/03/2026']), true);
  assert.equal(isDayFirst(['04/03/2026', '03/25/2026']), false);
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('6/8/72'), '1972-06-08');
  for (const s of ['2026-10', '10/2026', 'Oct 2026', 'OCT-26', '10/01/2026']) assert.equal(parseMonth(s), '2026-10', s);
  assert.equal(ageOn('2000-10-02', '2026-10-01'), 25);
  assert.equal(ageOn('2000-10-01', '2026-10-01'), 26);
});

test('tiers: insurer spellings, and "EE + 1" is left unknown', () => {
  const cases: [string, string | null][] = [['EE', 'EE'], ['Employee Only', 'EE'], ['Single', 'EE'], ['EE/SP', 'ES'], ['Employee + Spouse', 'ES'], ['Employee + Child(ren)', 'EC'], ['EE+CH', 'EC'], ['Family', 'FAM'], ['EE/FAM', 'FAM'], ['Employee + Spouse + Children', 'FAM'], ['Waived', 'WAIVED'], ['EE + 1', null], ['', null]];
  for (const [raw, want] of cases) assert.equal(parseTier(raw), want, raw);
});

test('employee numbers compare without prefixes or leading zeros', () => {
  for (const s of ['42', '00042', 'E-0042', 'EMP42', 'emp 0042']) assert.equal(normaliseId(s), '42', s);
  assert.notEqual(normaliseId('W42'), '42');
});

test('header row is found under a title block, and the total row is not a person', () => {
  const f = readFile('Meridian Mutual\nGroup: Test Co,,Invoice month 2026-10\n\nSubscriber Name,Subscriber ID,Product,Contract Type,Bill Period,Premium Amount\n"LEE, ANA",W1,Dental,EE,10/2026,40.00\nTotal,,,,,40.00\n', 'invoice');
  assert.equal(f.table.headers[0], 'Subscriber Name');
  assert.equal(f.table.lines[0], 5);
  assert.deepEqual(missingFields(f.mapping, 'invoice'), []);
});

test('columns are matched by header and by content', () => {
  const f = readFile('Emp No,Surname,Given Name,DOB,Relation,Status,Start Date,End Date,Plan,Tier,Effective Date,Benefit End Date\n1,Lee,Ana,1990-01-01,Employee,Active,2020-01-05,,Dental,EE,2026-01-01,\n', 'hr');
  const h = (k: string) => f.table.headers[f.mapping[k]];
  assert.equal(h('employeeId'), 'Emp No');
  assert.equal(h('hireDate'), 'Start Date');
  assert.equal(h('termDate'), 'End Date');
  assert.equal(h('coverageStart'), 'Effective Date');
  assert.equal(h('coverageEnd'), 'Benefit End Date');
});

test('an unknown header is recognised by its content, or the check says what it skipped', () => {
  const rows = 'Bob Lee,Dental,EE,Oct 2026,40.00\nAna Diaz,Dental,Family,Oct 2026,$120.00\n';
  const f = readFile(`Insured,Coverage Desc,Lv,Bill Month,Chg\n${rows}`, 'invoice');
  assert.deepEqual([f.mapping.tier, f.mapping.amount], [2, 4]);
  const hr = readFile('ID,Employee,Plan\n1,Bob Lee,Dental\n', 'hr');
  const notes = skippedChecks({ invoice: { name: 0, plan: 1, amount: 2 }, hr: hr.mapping, payroll: {} }).join(' ');
  for (const say of [/wrong tiers were not checked/, /people who left cannot be found/, /no relationship column/, /no coverage month/]) assert.match(notes, say);
});

test('Social Security and bank columns are dropped before anything reads them', () => {
  const f = readFile('Name,SSN,Bank Account No,Plan,Premium\nAna Lee,123-45-6789,999,Dental,40\n', 'invoice');
  assert.deepEqual(f.dropped, ['SSN', 'Bank Account No']);
  assert.ok(!JSON.stringify(f.table).includes('123-45-6789'));
  for (const h of ['SocialSecurityNumber', 'S.S.N.', 'Soc Sec No', 'Tax ID', 'TIN', 'Acct #', 'Annual Salary', 'IBAN'])
    assert.deepEqual(readFile(`Name,${h},Plan,Premium\nAna Lee,1,Dental,40\n`, 'invoice').dropped, [h], h);
  assert.deepEqual(readFile('Name,Ref,Plan,Premium\nAna Lee,123-45-6789,Dental,40\n', 'invoice').dropped, ['Ref'], 'found by its content');
  const kept = readFile('Name,Member ID,Contract No,Plan,Premium\nAna Lee,W1,C1,Dental,40\n', 'invoice');
  assert.deepEqual(kept.dropped, []);
});

test('impossible months are rejected, and formulas are defused on export', () => {
  for (const s of ['2026-13', '00/2026', '2026-00', 'Foo 2026']) assert.equal(parseMonth(s), null, s);
  assert.equal(toCsv([['=1+1', '+cmd', '@x', '-2+3', '-40.00', "O'Brien"]]), "'=1+1,'+cmd,'@x,'-2+3,-40.00,O'Brien\n");
});

test('"Dental PPO" is dental even when the medical plan answers to "ppo"', () => {
  const plans = [
    { id: 'medical', label: 'Medical', aliases: ['ppo', 'medical ppo'], rating: 'unknown' as const },
    { id: 'dental', label: 'Dental', aliases: ['den'], rating: 'unknown' as const },
  ];
  assert.equal(identifyPlan('DEN-PPO', plans)?.id, 'dental');
  assert.equal(identifyPlan('Group Dental PPO', plans)?.id, 'dental');
  assert.equal(identifyPlan('PPO 1500', plans)?.id, 'medical');
  assert.equal(identifyPlan('MED125', plans)?.id, 'medical');
  assert.equal(identifyPlan('401K', plans), null);
});
