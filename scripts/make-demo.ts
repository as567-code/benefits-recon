/** Writes the example files that the site opens on, the CLI example uses and the n8n run posts. Synthetic. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { generate } from '../sim/generate.ts';
import { scoreCompany } from '../sim/score.ts';

/** Picked from seeds outside the tuning and held-out ranges for showing many kinds of finding at a readable size. */
export const DEMO_SEED = 20119;
export const DEMO_OPTIONS = { size: 38, month: '2026-10' };

export const demo = () => generate(DEMO_SEED, DEMO_OPTIONS);

if (import.meta.main) {
  const c = demo();
  mkdirSync('examples', { recursive: true });
  for (const kind of ['invoice', 'hr', 'payroll'] as const) writeFileSync(`examples/${kind}.csv`, c.csv[kind]);
  const { ageCurve: _curve, autoMatch: _a, reviewMatch: _r, matchMargin: _m, ...settings } = c.settings;
  writeFileSync('examples/settings.json', JSON.stringify(settings, null, 2) + '\n');
  const s = scoreCompany(c);
  console.log(`${c.settings.client}: ${s.result.findings.length} findings, ${s.questions} questions, ${s.result.cleared.length} cleared; planted ${c.planted.length}, missed ${s.ours.missed.length}, false alarms ${s.ours.extra.length}`);
}
