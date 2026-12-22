/**
 * MCP server (stdio) with two tools: run the check, and draft one message from the findings a person approved.
 * It reads the files it is given and returns text. It cannot send anything.
 */
import { createHash } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { combineDraft } from '../core/messages.ts';
import type { Decision, Finding, MatchQuestion, Settings } from '../core/types.ts';
import { checkTexts, csvText, describe } from '../node.ts';

const files = {
  invoice: z.string().describe("The insurer's invoice: CSV text, or an absolute path to a .csv file"),
  hr: z.string().describe('The HR employee and enrollment list, including dependents: CSV text or a path'),
  payroll: z.string().describe('Payroll deductions for the month: CSV text or a path'),
  settings: z.record(z.string(), z.unknown()).optional().describe('Client settings: invoiceMonth, planYearStart, plans with rate sheets, coverage rules. See examples/settings.json. Anything left out uses a default.'),
  decisions: z.array(z.object({ id: z.string(), same: z.boolean() })).optional().describe('Answers a person gave to match questions from an earlier run. Never answer these yourself.'),
};

const server = new McpServer({ name: 'benefits-recon', version: '1.0.0' });
/**
 * Internal ids can hold a name and birthday when a file has no employee IDs, and hashing those could be reversed by guessing.
 * So public ids are built from the kind of item, the row numbers it rests on, and a digest of the exact files and settings.
 * If any of those change, earlier approvals and answers stop fitting instead of landing on a different person.
 */
const idsFor = (digest: string) => (item: Finding | MatchQuestion) => {
  const rows = item.evidence.flatMap((e) => e.rows.map((r) => `${e.file}${r.row}`)).join(',');
  const kind = 'type' in item ? `${item.type}/${item.owner}/${item.direction}` : `same-person/${item.file}`;
  return createHash('sha256').update(`${digest}/${kind}/${rows}`).digest('hex').slice(0, 16);
};

type Input = { invoice: string; hr: string; payroll: string; settings?: Record<string, unknown>; decisions?: Decision[] };
function run({ invoice, hr, payroll, settings, decisions = [] }: Input) {
  // Read once, so the digest and the check see the same bytes.
  const texts = { invoice: `${csvText(invoice)}\n`, hr: `${csvText(hr)}\n`, payroll: `${csvText(payroll)}\n` };
  const publicId = idsFor(createHash('sha256').update(JSON.stringify([texts, settings ?? {}])).digest('hex'));
  const used = new Set<string>();
  const check = (answers: Decision[]) => checkTexts(texts, settings as Partial<Settings>, answers);
  // Answers arrive with public ids. Settling one question can raise another, so match them up until nothing new fits.
  const answers: Decision[] = [];
  let result = check(answers);
  for (let round = 0; round < 6; round++) {
    const fresh = result.questions.flatMap((q) => decisions.filter((d) => d.id === publicId(q)).map((d) => ({ id: q.id, same: d.same })));
    if (!fresh.length) break;
    answers.push(...fresh);
    for (const q of result.questions) used.add(publicId(q));
    result = check(answers);
  }
  const stray = decisions.filter((d) => !used.has(d.id)).length;
  if (stray) result.notChecked.unshift(`${stray} ${stray === 1 ? 'answer does' : 'answers do'} not fit any question in these files and ${stray === 1 ? 'was' : 'were'} ignored. The files or settings may have changed.`);
  return { r: result, publicId };
}

const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] });

server.registerTool('check_benefits_files', {
  title: 'Check a benefits invoice',
  description: "Compares an insurer's invoice with the HR enrollment list and payroll deductions for one month. Returns what does not match, the dollars, who should fix it, match questions for a person, and things that look wrong but are right. Read-only.",
  inputSchema: files,
  annotations: { readOnlyHint: true, openWorldHint: false },
}, (input) => {
  try {
    const { r, publicId } = run(input);
    return {
      content: [{ type: 'text', text: describe(r, publicId) }],
      structuredContent: {
        totals: r.totals, notChecked: r.notChecked,
        // Row numbers point back to the files, so full birthdays and raw file contents stay out of the conversation.
        findings: r.findings.map((f) => ({ f, ...f })).map(({ f, type, title, person, why, amount, direction, recurring, duration, toDate, owner, ownerReason, match, evidence }) => ({ id: publicId(f), type, title, person, why, amount, direction, recurring, duration, toDate, owner, ownerReason, match, evidence })),
        questions: r.questions.map((q) => ({ q, ...q })).map(({ q, file, recordName, hrName, score, reasons, held }) => ({ id: publicId(q), file, recordName, hrName, score, reasons, held })),
        cleared: r.cleared.map(({ person, what, why }) => ({ person, what, why })),
      },
    };
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('draft_message', {
  title: 'Draft a message from approved findings',
  description: 'Writes one message to the insurer, payroll or HR from the finding ids a person has approved. Returns text only; it does not send.',
  inputSchema: { ...files, to: z.enum(['insurer', 'payroll', 'hr']), approved: z.array(z.string()).min(1).describe('Finding ids from check_benefits_files that a person approved') },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, ({ to, approved, ...input }) => {
  try {
    const { r, publicId } = run(input);
    const unknown = approved.filter((id) => !r.findings.some((f) => publicId(f) === id));
    if (unknown.length) throw new Error(`These ids are not findings in these files: ${unknown.join(', ')}. If the files or settings changed, run the check again and ask for approval again.`);
    const draft = combineDraft(r.findings.filter((f) => approved.includes(publicId(f))), to, r.settings);
    if (!draft) throw new Error(`None of the approved findings is for ${to}.`);
    return { content: [{ type: 'text', text: `Subject: ${draft.subject}\n\n${draft.body}` }] };
  } catch (e) {
    return fail(e);
  }
});

await server.connect(new StdioServerTransport());
