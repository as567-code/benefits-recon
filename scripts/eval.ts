/**
 * Runs the check and the spreadsheet baseline on synthetic companies and compares both with the planted errors.
 *   npm run eval:tune    seeds 1-60, used while building. Prints every miss and false alarm.
 *   npm run eval         held-out seeds plus a harder held-out set, writes results/eval.json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { generate } from '../sim/generate.ts';
import { TYPES, scoreCompany, type CompanyScore, type Scored } from '../sim/score.ts';
import type { FindingType } from '../src/core/types.ts';

export const TUNE = { from: 1, count: 60 };
export const HELD_OUT = { from: 5001, count: 120 };
/** Messier files, never looked at while tuning. */
export const HARD = { from: 9001, count: 60 };

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const money = (n: number) => Math.round(n * 100) / 100;

export function summarise(runs: CompanyScore[], pick: (r: CompanyScore) => Scored) {
  const byType = Object.fromEntries(TYPES.map((t) => {
    const hits = runs.flatMap((r) => pick(r).hits).filter((h) => h.planted.type === t);
    const missed = runs.flatMap((r) => pick(r).missed).filter((p) => p.type === t).length;
    const extra = runs.flatMap((r) => pick(r).extra).filter((f) => f.type === t).length;
    return [t, { planted: hits.length + missed, found: hits.length, falseAlarms: extra, precision: pct(hits.length, hits.length + extra), recall: pct(hits.length, hits.length + missed) }];
  })) as Record<FindingType, { planted: number; found: number; falseAlarms: number; precision: number | null; recall: number | null }>;
  const hits = runs.flatMap((r) => pick(r).hits);
  const missed = runs.flatMap((r) => pick(r).missed);
  const extra = runs.flatMap((r) => pick(r).extra);
  const planted$ = [...hits.map((h) => h.planted), ...missed].reduce((t, p) => t + p.amount, 0);
  return {
    planted: hits.length + missed.length, found: hits.length, falseAlarms: extra.length,
    precision: pct(hits.length, hits.length + extra.length), recall: pct(hits.length, hits.length + missed.length),
    falseAlarmsPerCompany: Math.round((extra.length / runs.length) * 100) / 100,
    companiesWithNoFalseAlarm: runs.filter((r) => !pick(r).extra.length).length,
    dollarsPlanted: money(planted$), dollarsFound: money(hits.reduce((t, h) => t + h.planted.amount, 0)),
    dollarsInFalseAlarms: money(extra.reduce((t, f) => t + f.amount, 0)),
    amountRight: pct(hits.filter((h) => Math.abs(h.found.amount - h.planted.amount) <= 1).length, hits.length),
    byType,
  };
}

/** Splits the seeds over a few threads. The result does not depend on how many. */
async function runAll(from: number, count: number, hard: boolean, threads = 4): Promise<CompanyScore[]> {
  const parts = await Promise.all(Array.from({ length: threads }, (_, t) => new Promise<CompanyScore[]>((ok, fail) => {
    const seeds = Array.from({ length: count }, (_, i) => from + i).filter((_, i) => i % threads === t);
    new Worker(new URL(import.meta.url), { workerData: { seeds, hard } }).once('message', ok).once('error', fail);
  })));
  return parts.flat().sort((a, b) => a.company.seed - b.company.seed);
}

function report(runs: CompanyScore[], set: { from: number; count: number }, heldOut: boolean, data: string) {
  const ours = summarise(runs, (r) => r.ours);
  const answered = summarise(runs, (r) => r.answered);
  const sheet = summarise(runs, (r) => r.sheet);
  const sheetIds = summarise(runs, (r) => r.sheetIds);
  const ownerHits = runs.flatMap((r) => r.ours.hits);
  const sum = (f: (r: CompanyScore) => number) => runs.reduce((t, r) => t + f(r), 0);
  const lookKinds: Record<string, { count: number; flagged: number; flaggedBySpreadsheet: number }> = {};
  for (const r of runs) for (const l of r.company.lookAlikes) {
    const k = (lookKinds[l.kind] ??= { count: 0, flagged: 0, flaggedBySpreadsheet: 0 });
    k.count++;
    const hit = (s: Scored) => s.extra.some((f) => f.personKey === `id:${l.who}` || (f.personKey.startsWith('inv:') && r.company.nameOf[l.who] && f.person.toLowerCase() === r.company.nameOf[l.who].toLowerCase()));
    if (hit(r.ours)) k.flagged++;
    if (hit(r.sheet)) k.flaggedBySpreadsheet++;
  }
  const out = {
    data,
    seeds: `${set.from}-${set.from + set.count - 1}`, heldOut, companyMonths: runs.length,
    employees: sum((r) => r.result.counts.hrPeople), smallest: Math.min(...runs.map((r) => r.result.counts.hrPeople)), largest: Math.max(...runs.map((r) => r.result.counts.hrPeople)),
    invoiceLines: sum((r) => r.result.counts.invoiceLines), payrollLines: sum((r) => r.result.counts.payrollLines),
    check: { ...ours, ownerRight: pct(ownerHits.filter((h) => h.found.owner === h.planted.owner).length, ownerHits.length) },
    checkAfterAnswers: answered,
    spreadsheet: sheet,
    spreadsheetWithIds: sheetIds,
    matching: {
      linksMadeAutomatically: sum((r) => r.links), wrongLinks: sum((r) => r.wrongLinks.length), linkedWithoutAnId: sum((r) => r.result.counts.linkedByName),
      sentToAPerson: sum((r) => r.questions), sentPerCompany: Math.round((sum((r) => r.questions) / runs.length) * 100) / 100, sentThatWereTheSamePerson: sum((r) => r.questionsSame),
      errorsWaitingOnAnAnswer: sum((r) => r.waiting),
    },
    lookAlikes: { total: Object.values(lookKinds).reduce((t, k) => t + k.count, 0), flagged: Object.values(lookKinds).reduce((t, k) => t + k.flagged, 0), flaggedBySpreadsheet: Object.values(lookKinds).reduce((t, k) => t + k.flaggedBySpreadsheet, 0), byKind: lookKinds },
  };
  const row = (name: string, s: typeof ours) => `${name.padEnd(26)} precision ${s.precision}  recall ${s.recall}  false alarms/company ${s.falseAlarmsPerCompany}  $ found ${s.dollarsFound} of ${s.dollarsPlanted}`;
  console.log(`\n${out.companyMonths} company-months (${out.employees} people), seeds ${out.seeds}, synthetic`);
  console.log(row('check', ours));
  console.log(row('check, questions answered', answered));
  console.log(row('spreadsheet, names', sheet));
  console.log(row('spreadsheet, IDs + names', sheetIds));
  console.table(Object.fromEntries(TYPES.map((t) => [t, { planted: ours.byType[t].planted, precision: ours.byType[t].precision, recall: ours.byType[t].recall, answered: answered.byType[t].recall, 'sheet precision': sheet.byType[t].precision, 'sheet recall': sheet.byType[t].recall }])));
  console.log('amounts right', ours.amountRight, 'owner right', out.check.ownerRight);
  console.log('matching', out.matching);
  console.table(lookKinds);
  return out;
}

async function main() {
  const t0 = performance.now();
  const tune = process.argv.includes('--tune');
  const synthetic = 'synthetic: fictional companies from sim/generate.ts, no real people or employers';
  const set = tune ? TUNE : HELD_OUT;
  const runs = await runAll(set.from, set.count, false);
  if (tune) {
    for (const r of runs) {
      for (const m of r.ours.missed) console.log(`seed ${r.company.seed} MISS  ${m.type} ${m.variant} ${m.who} ${r.company.nameOf[m.who] ?? ''} ${m.amount}${r.answered.hits.some((h) => h.planted === m) ? ' (waiting on a question)' : ''}`);
      for (const f of r.ours.extra) console.log(`seed ${r.company.seed} EXTRA ${f.type} ${f.personKey} ${f.person} ${f.amount} | ${(f as unknown as { why?: string }).why ?? ''}`);
      for (const h of r.ours.hits) if (Math.abs(h.found.amount - h.planted.amount) > 1) console.log(`seed ${r.company.seed} AMOUNT ${h.planted.type} ${h.planted.variant} ${h.planted.who} planted ${h.planted.amount} found ${h.found.amount}`);
      for (const h of r.ours.hits) if (h.found.owner !== h.planted.owner) console.log(`seed ${r.company.seed} OWNER ${h.planted.type} ${h.planted.variant} ${h.planted.who} planted ${h.planted.owner} found ${h.found.owner}`);
      for (const w of r.wrongLinks) console.log(`seed ${r.company.seed} WRONG LINK ${w.file} ${w.record} -> ${w.hrName}`);
    }
  }
  const main = report(runs, set, !tune, synthetic);
  if (!tune) {
    console.log('\n=== Harder files ===');
    const hard = report(await runAll(HARD.from, HARD.count, true), HARD, true, `${synthetic}; harder files: no IDs or birthdays on the invoice, more name errors, gaps in HR`);
    mkdirSync('results', { recursive: true });
    writeFileSync('results/eval.json', JSON.stringify({ ...main, hard }, null, 2) + '\n');
    console.log('wrote results/eval.json');
  }
  console.log(`${((performance.now() - t0) / 1000).toFixed(1)}s`);
}

if (!isMainThread) parentPort!.postMessage((workerData.seeds as number[]).map((seed) => scoreCompany(generate(seed, { hard: workerData.hard }))));
else if (import.meta.main) await main();
