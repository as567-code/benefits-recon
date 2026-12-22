import type { Finding, Owner, Settings } from './types.ts';
import { prettyMonth, usd } from './values.ts';

export const OWNER_LABEL: Record<Owner, string> = { insurer: 'Insurer', payroll: 'Payroll', hr: 'HR' };

const greeting: Record<Owner, (s: Settings) => string> = {
  insurer: (s) => `Hello ${s.insurer} billing team,`,
  payroll: () => 'Hi payroll team,',
  hr: () => 'Hi HR team,',
};

export function wrap(to: Owner, s: Settings, lines: string[]): string {
  return [greeting[to](s), '', ...lines, '', 'Thank you,', `Benefits team, ${s.client}`].join('\n');
}

/** Combines approved findings for one recipient into a single message. */
export function combineDraft(findings: Finding[], to: Owner, s: Settings): { to: Owner; subject: string; body: string } | null {
  const mine = findings.filter((f) => f.owner === to);
  if (!mine.length) return null;
  const month = prettyMonth(s.invoiceMonth);
  const items = mine.map((f, i) => {
    const text = body(f);
    return `${i + 1}. ${text.replace(/\n/g, '\n   ')}`;
  });
  const n = mine.length;
  return {
    to,
    subject: `${s.client}: ${n} ${n === 1 ? 'correction' : 'corrections'} for ${month}`,
    body: wrap(to, s, [`We checked the ${month} files and found ${n === 1 ? 'one item' : `${n} items`} that ${n === 1 ? 'needs' : 'need'} your help.`, '', items.join('\n\n')]),
  };
}

/** The part of a finding's message between the greeting and the sign-off. */
export function body(f: Finding): string {
  const lines = f.message.body.split('\n');
  return lines.slice(2, -3).join('\n');
}

export function summaryLine(f: Finding): string {
  return `${f.title}: ${f.amount ? `${usd(f.amount)}${f.recurring ? ' a month' : ' on this invoice'}` : 'no premium difference'}`;
}
