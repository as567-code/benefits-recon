/**
 * Runs the workflow in a real n8n, with no account and nothing leaving this machine.
 *   N8N_BIN=/path/to/node_modules/.bin/n8n npm run n8n:run     (or leave N8N_BIN out to use npx, a large download)
 * Changes made to a temporary copy: the Slack URL points at a stand-in on localhost; the Gmail step, which needs a Google login,
 * is swapped for a POST to the same stand-in; the trigger gets a throwaway header credential; and errors are kept so they can be
 * shown here. Every other node runs as shipped.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Workflow } from './n8n-workflow.ts';

const root = new URL('..', import.meta.url).pathname;
const [cmd, ...pre] = process.env.N8N_BIN ? [process.env.N8N_BIN] : ['npx', '--yes', 'n8n@2.50.18'];
const PORT = 56781;
const MOCK = 56782;
const home = mkdtempSync(join(tmpdir(), 'n8n-recon-'));
const env = {
  ...process.env, N8N_USER_FOLDER: home, N8N_PORT: String(PORT), N8N_HOST: '127.0.0.1', N8N_LISTEN_ADDRESS: '127.0.0.1', N8N_RUNNERS_BROKER_PORT: '56783', WEBHOOK_URL: `http://127.0.0.1:${PORT}/`,
  N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_TEMPLATES_ENABLED: 'false', N8N_PERSONALIZATION_ENABLED: 'false', N8N_LOG_LEVEL: 'warn', DB_SQLITE_POOL_SIZE: '2',
};

const inbox: { path: string; body: Record<string, unknown> }[] = [];
const mock = createServer((req, res) => {
  let text = '';
  req.on('data', (d) => (text += d)).on('end', () => {
    inbox.push({ path: req.url!, body: JSON.parse(text || '{}') });
    res.end('ok');
  });
}).listen(MOCK, '127.0.0.1');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, seconds = 30): Promise<NonNullable<T>> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    const v = await Promise.resolve(f()).catch(() => null);
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const w = JSON.parse(readFileSync(`${root}n8n/benefits-recon.workflow.json`, 'utf8')) as Workflow & { id?: string };
w.id = 'benefitsrecon001';
const settings = w.nodes.find((n) => n.name === 'Settings')!;
(settings.parameters.assignments as { assignments: { name: string; value: string }[] }).assignments[0].value = `http://127.0.0.1:${MOCK}/slack`;
const gmail = w.nodes.find((n) => n.name === 'Create Gmail draft')!;
Object.assign(gmail, { type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, parameters: { method: 'POST', url: `http://127.0.0.1:${MOCK}/gmail-draft`, sendBody: true, specifyBody: 'json', jsonBody: "={{ JSON.stringify({ to: $('Settings').first().json.insurerEmail, subject: $json.subject, body: $json.body }) }}", options: { response: { response: { responseFormat: 'text' } } } } });
const HEADER = 'X-Recon-Key';
const secret = randomUUID();
Object.assign(w.nodes.find((n) => n.name === 'New files arrive')!, { credentials: { httpHeaderAuth: { id: 'reconheader00001', name: 'Local test header' } } });
writeFileSync(join(home, 'credentials.json'), JSON.stringify([{ id: 'reconheader00001', name: 'Local test header', type: 'httpHeaderAuth', data: { name: HEADER, value: secret } }]));
w.settings.saveDataErrorExecution = 'all';
writeFileSync(join(home, 'workflow.json'), JSON.stringify([w]));

const cli = (...args: string[]) => {
  const r = spawnSync(cmd, [...pre, ...args], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`n8n ${args[0]} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

async function post(): Promise<{ text: string; form: string }> {
  const seen = inbox.length;
  const body = new FormData();
  for (const k of ['invoice', 'hr', 'payroll']) body.append(k, new Blob([readFileSync(`${root}examples/${k}.csv`)], { type: 'text/csv' }), `${k}.csv`);
  // n8n answers its health check a moment before it registers webhooks.
  const res = await until('the webhook to be registered', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/webhook/benefits-recon`, { method: 'POST', body, headers: { [HEADER]: secret } });
    return r.status === 404 ? null : r;
  });
  if (!res.ok) throw new Error(`webhook answered ${res.status}: ${await res.text()}`);
  const msg = await until('the Slack summary', () => inbox[seen]);
  const text = String(msg.body.text);
  return { text, form: text.match(/<(http[^|>]+)\|/)![1] };
}

async function answer(form: string, values: string[]): Promise<void> {
  // n8n names form fields field-0, field-1, ... in order.
  const page = await until('the review form', async () => {
    const r = await fetch(form);
    const t = await r.text();
    return r.ok && t.includes('field-0') ? t : null;
  }, 20);
  if (!page.includes('Decision')) throw new Error('the form has no Decision field');
  const body = new FormData();
  values.forEach((v, i) => body.append(`field-${i}`, v));
  const res = await fetch(form, { method: 'POST', body });
  if (!res.ok) throw new Error(`form answered ${res.status}: ${await res.text()}`);
}

/** The last run's error, from n8n's own database, so a failure says which step broke. */
function lastError(): string {
  try {
    const db = new DatabaseSync(join(home, '.n8n', 'database.sqlite'), { readOnly: true });
    const rows = db.prepare('select e.status, d.data from execution_entity e left join execution_data d on d.executionId = e.id order by e.id desc limit 1').all() as { status: string; data: string }[];
    const text = rows[0]?.data ?? '';
    return `last run: ${rows[0]?.status ?? 'none'} ${[...text.matchAll(/"(?:message|description|lastNodeExecuted)":"?([^",]{3,400})/g)].map((m) => m[0]).slice(0, 6).join(' | ')} ${text.slice(0, 1500)}`;
  } catch (e) {
    return `no run details: ${(e as Error).message}`;
  }
}

const proof: Record<string, unknown> = {};
let server: ReturnType<typeof spawn> | null = null;
try {
  proof.n8nVersion = cli('--version').split('\n').pop();
  cli('import:credentials', `--input=${join(home, 'credentials.json')}`);
  cli('import:workflow', `--input=${join(home, 'workflow.json')}`);
  cli('publish:workflow', `--id=${w.id}`);
  console.log(`n8n ${proof.n8nVersion}: imported and published`);
  let log = '';
  server = spawn(cmd, [...pre, 'start'], { env });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  await until('n8n to start', async () => (await fetch(`http://127.0.0.1:${PORT}/healthz/readiness`)).ok, 90).catch((e) => { throw new Error(`${e.message}\n${log.slice(-2000)}`); });

  const a = await post();
  proof.slackTitle = a.text.split('\n')[0];
  proof.findingsInSlack = a.text.split('\n').filter((l) => /^\d+\. /.test(l)).length;
  const stranger = await fetch(`http://127.0.0.1:${PORT}/webhook/benefits-recon`, { method: 'POST', body: new FormData() });
  proof.filesWithoutTheHeaderAreRefused = stranger.status === 403;
  await (await fetch(a.form)).text();
  await sleep(1500);
  proof.openingTheLinkDoesNothing = inbox.length === 1;
  const leaveOut = a.text.split('\n').find((l) => /^\d+\..*\(Insurer\)/.test(l))!;
  await answer(a.form, ['Approve', leaveOut.split('.')[0], 'Test Reviewer']);
  const draft = await until('the draft', () => inbox.find((m) => m.path === '/gmail-draft'));
  const outcome = await until('the outcome message', () => inbox.find((m) => String(m.body.text).startsWith('Approved by')));
  proof.approve = { draftSubject: draft.body.subject, leftOutFindingIsAbsent: !String(draft.body.body).includes(leaveOut.match(/\*(.+?)( is | left | has )/)?.[1] ?? '\u0000'), slackSays: String(outcome.body.text).split('\n')[0] };

  const drafts = () => inbox.filter((m) => m.path === '/gmail-draft').length;
  const before = drafts();
  const b = await post();
  await answer(b.form, ['Reject', '', 'Test Reviewer']);
  const no = await until('the rejection message', () => inbox.find((m) => String(m.body.text).startsWith('Rejected by')));
  await sleep(1500);
  proof.reject = { slackSays: no.body.text, newDrafts: drafts() - before };
  proof.changedForTheTest = ['Slack webhook URL points at localhost', 'Gmail draft step replaced by a POST to localhost (needs a Google login)', 'trigger given a throwaway header credential', 'error details kept'];
  proof.data = 'synthetic, examples/*.csv';
  const ok = proof.openingTheLinkDoesNothing && proof.filesWithoutTheHeaderAreRefused && (proof.approve as { leftOutFindingIsAbsent: boolean }).leftOutFindingIsAbsent && (proof.reject as { newDrafts: number }).newDrafts === 0;
  proof.passed = ok;
  mkdirSync(`${root}results`, { recursive: true });
  writeFileSync(`${root}results/n8n-run.json`, JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof, null, 2));
  if (!ok) process.exitCode = 1;
} catch (e) {
  console.error((e as Error).message, '\n', lastError());
  process.exitCode = 1;
} finally {
  server?.kill();
  mock.close();
  await sleep(500);
  rmSync(home, { recursive: true, force: true });
}
