/**
 * MCP server (stdio) with two tools: run the check, and draft one message from the findings a person approved.
 * It reads the files it is given and returns text. It cannot send anything.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { combineDraft } from '../core/messages.ts';
import type { Settings } from '../core/types.ts';
import { checkTexts, describe } from '../node.ts';

const files = {
  invoice: z.string().describe("The insurer's invoice: CSV text, or an absolute path to a .csv file"),
  hr: z.string().describe('The HR employee and enrollment list, including dependents: CSV text or a path'),
  payroll: z.string().describe('Payroll deductions for the month: CSV text or a path'),
  settings: z.record(z.string(), z.unknown()).optional().describe('Client settings: invoiceMonth, planYearStart, plans with rate sheets, coverage rules. See examples/settings.json. Anything left out uses a default.'),
  decisions: z.array(z.object({ id: z.string(), same: z.boolean() })).optional().describe('Answers a person gave to match questions from an earlier run. Never answer these yourself.'),
};

const server = new McpServer({ name: 'benefits-recon', version: '1.0.0' });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] });

server.registerTool('check_benefits_files', {
  title: 'Check a benefits invoice',
  description: "Compares an insurer's invoice with the HR enrollment list and payroll deductions for one month. Returns what does not match, the dollars, who should fix it, match questions for a person, and things that look wrong but are right. Read-only.",
  inputSchema: files,
  annotations: { readOnlyHint: true, openWorldHint: false },
}, ({ invoice, hr, payroll, settings, decisions }) => {
  try {
    const r = checkTexts({ invoice, hr, payroll }, settings as Partial<Settings>, decisions);
    return {
      content: [{ type: 'text', text: describe(r) }],
      structuredContent: {
        totals: r.totals, notChecked: r.notChecked,
        // Row numbers point back to the files, so birthdays and pay details stay out of the conversation.
        findings: r.findings.map(({ id, type, title, person, why, amount, direction, recurring, duration, toDate, owner, ownerReason, match, evidence }) => ({ id, type, title, person, why, amount, direction, recurring, duration, toDate, owner, ownerReason, match, evidence })),
        questions: r.questions.map(({ id, file, recordName, hrName, score, reasons, held }) => ({ id, file, recordName, hrName, score, reasons, held })),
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
}, ({ invoice, hr, payroll, settings, decisions, to, approved }) => {
  try {
    const r = checkTexts({ invoice, hr, payroll }, settings as Partial<Settings>, decisions);
    const unknown = approved.filter((id) => !r.findings.some((f) => f.id === id));
    if (unknown.length) throw new Error(`These ids are not findings in these files: ${unknown.join(', ')}`);
    const draft = combineDraft(r.findings.filter((f) => approved.includes(f.id)), to, r.settings);
    if (!draft) throw new Error(`None of the approved findings is for ${to}.`);
    return { content: [{ type: 'text', text: `Subject: ${draft.subject}\n\n${draft.body}` }] };
  } catch (e) {
    return fail(e);
  }
});

await server.connect(new StdioServerTransport());
