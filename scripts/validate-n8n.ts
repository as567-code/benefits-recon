/** Checks the workflow file without n8n: structure, and that a draft can only be reached through a person's approval. */
import { readFileSync } from 'node:fs';
import type { Workflow } from './n8n-workflow.ts';

/** Node types and versions seen in n8n 2.50.18. */
const KNOWN: Record<string, number[]> = {
  'n8n-nodes-base.webhook': [1, 1.1, 2, 2.1, 2.2, 2.3], 'n8n-nodes-base.code': [1, 2], 'n8n-nodes-base.set': [3, 3.1, 3.2, 3.3, 3.4, 3.5], 'n8n-nodes-base.if': [1, 2, 2.1, 2.2, 2.3, 2.4],
  'n8n-nodes-base.httpRequest': [3, 4, 4.1, 4.2, 4.3, 4.4, 4.5], 'n8n-nodes-base.wait': [1, 1.1, 1.2, 1.3], 'n8n-nodes-base.gmail': [1, 2, 2.1, 2.2], 'n8n-nodes-base.stickyNote': [1],
};

export function validate(w: Workflow): string[] {
  const bad: string[] = [];
  const byName = new Map(w.nodes.map((n) => [n.name, n]));
  if (byName.size !== w.nodes.length) bad.push('two nodes share a name');
  if (new Set(w.nodes.map((n) => n.id)).size !== w.nodes.length) bad.push('two nodes share an id');
  for (const n of w.nodes) {
    if (!KNOWN[n.type]?.includes(n.typeVersion)) bad.push(`${n.name}: unknown type or version ${n.type}@${n.typeVersion}`);
    if (n.position?.length !== 2) bad.push(`${n.name}: no position`);
    for (const m of JSON.stringify(n.parameters).matchAll(/\$\('([^']+)'\)/g)) if (!byName.has(m[1])) bad.push(`${n.name}: refers to a missing node "${m[1]}"`);
    if (n.type.endsWith('.code') && /^\s*['"]use strict/.test(n.parameters.jsCode as string)) bad.push(`${n.name}: "use strict" would leave this.helpers undefined`);
    if (n.type.endsWith('.code')) try {
      new (Object.getPrototypeOf(async () => {}).constructor)('$', '$input', n.parameters.jsCode as string);
    } catch (e) {
      bad.push(`${n.name}: code does not parse: ${(e as Error).message}`);
    }
    if (n.type.endsWith('.gmail') && !(n.parameters.resource === 'draft' && n.parameters.operation === 'create')) bad.push(`${n.name}: may only create drafts`);
    if (/emailSend|sendGrid|mailgun/i.test(n.type)) bad.push(`${n.name}: sends email`);
    if ('credentials' in n) bad.push(`${n.name}: carries credentials`);
  }
  for (const [from, { main }] of Object.entries(w.connections)) {
    if (!byName.has(from)) bad.push(`connection from a missing node "${from}"`);
    for (const t of main.flat()) if (!byName.has(t.node)) bad.push(`connection to a missing node "${t.node}"`);
  }
  const start = w.nodes.filter((n) => n.type.endsWith('.webhook'));
  if (start.length !== 1) bad.push('expected one trigger');
  for (const n of start) if (!n.parameters.authentication || n.parameters.authentication === 'none') bad.push(`${n.name}: accepts files from anyone`);
  for (const [key, want] of Object.entries({ saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none', saveExecutionProgress: false, saveManualExecutions: false }))
    if (w.settings[key] !== want) bad.push(`${key} should be ${want}, so employee data does not stay in n8n's history`);

  // Walk every path. The draft step must come after the wait, and through the first (true) output of "Approved?".
  let drafts = 0;
  const reached = new Set<string>();
  const walk = (name: string, waited: boolean, approved: boolean, seen: string[]) => {
    if (seen.includes(name)) return void bad.push(`loop at "${name}"`);
    reached.add(name);
    const n = byName.get(name)!;
    if (n?.type.endsWith('.gmail')) {
      drafts++;
      if (!waited || !approved) bad.push(`"${name}" can run without approval, by way of ${seen.join(' > ')}`);
    }
    (w.connections[name]?.main ?? []).forEach((out, i) => out.forEach((t) => walk(t.node, waited || !!n?.type.endsWith('.wait'), approved || (waited && name === 'Approved?' && i === 0), [...seen, name])));
  };
  if (start[0]) walk(start[0].name, false, false, []);
  if (!drafts) bad.push('the draft step is never reached');
  for (const n of w.nodes) if (!n.type.endsWith('.stickyNote') && !reached.has(n.name)) bad.push(`"${n.name}" is not connected`);
  return bad;
}

if (import.meta.main) {
  const w = JSON.parse(readFileSync(new URL('../n8n/benefits-recon.workflow.json', import.meta.url), 'utf8')) as Workflow;
  const bad = validate(w);
  bad.forEach((b) => console.error(b));
  console.log(bad.length ? `${bad.length} problems` : `Workflow is valid: ${w.nodes.length} nodes, no send step, and the draft needs approval on every path.`);
  process.exit(bad.length ? 1 : 0);
}
