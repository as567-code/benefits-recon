import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { outputs } from '../scripts/build.ts';
import { demo } from '../scripts/make-demo.ts';
import type { Workflow } from '../scripts/n8n-workflow.ts';
import { validate } from '../scripts/validate-n8n.ts';
import { generate } from '../sim/generate.ts';
import { scoreCompany } from '../sim/score.ts';

const root = new URL('..', import.meta.url).pathname;
const read = (f: string) => readFileSync(root + f, 'utf8');
const example = { invoice: `${root}examples/invoice.csv`, hr: `${root}examples/hr.csv`, payroll: `${root}examples/payroll.csv`, settings: JSON.parse(read('examples/settings.json')) };

test('MCP: a client can list the tools, run the check, and draft only from approved findings', async () => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${root}src/mcp/server.ts`] }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['check_benefits_files', 'draft_message']);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint));

    const r = await client.callTool({ name: 'check_benefits_files', arguments: example });
    const data = r.structuredContent as { totals: { thisMonth: number }; findings: { id: string; owner: string; person: string }[]; questions: unknown[] };
    assert.ok(data.findings.length > 5 && data.totals.thisMonth > 0);
    const birthday = demo().csv.hr.split('\n')[1].match(/\d{4}-\d\d-\d\d|\d\d\/\d\d\/\d{4}|\d\d-\w{3}-\d{4}/)![0];
    assert.ok(!JSON.stringify(r).includes(birthday), 'birthdays stay in the files');

    const mine = data.findings.filter((f) => f.owner === 'insurer');
    const draft = await client.callTool({ name: 'draft_message', arguments: { ...example, to: 'insurer', approved: [mine[0].id] } });
    const text = (draft.content as { text: string }[])[0].text;
    assert.match(text, /^Subject: /);
    assert.ok(text.includes(mine[0].person) && !text.includes(mine[1].person));

    const bad = await client.callTool({ name: 'draft_message', arguments: { ...example, to: 'insurer', approved: ['made-up'] } });
    assert.equal(bad.isError, true);
    const wrong = await client.callTool({ name: 'check_benefits_files', arguments: { ...example, invoice: '/etc/passwd' } });
    assert.equal(wrong.isError, true);
    assert.match((wrong.content as { text: string }[])[0].text, /path ending in \.csv/);
  } finally {
    await client.close();
  }
});

test('MCP: no birthday leaks when files have no employee IDs, and answers still find their question', async () => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${root}src/mcp/server.ts`] }));
  try {
    const files = {
      hr: 'Name,DOB,Relationship,Status,Plan,Tier,Coverage Start\nRobert Okafor,1981-03-09,Employee,Active,Dental,EC,2026-01-01\nKid Okafor,2000-02-17,Child,,Dental,,\n',
      invoice: 'Name,Plan,Tier,Coverage Month,Premium\nBob Okafor,Dental,EC,2026-10,70.00\n',
      payroll: 'Name,Pay Date,Deduction,Employee Amount\nRobert Okafor,2026-10-15,Dental,5.00\n',
    };
    type Data = { questions: { id: string }[]; findings: { type: string }[] };
    const first = await client.callTool({ name: 'check_benefits_files', arguments: files });
    for (const birthday of ['1981-03-09', '9 Mar 1981', '2000-02-17', '17 Feb']) assert.ok(!JSON.stringify(first).includes(birthday), birthday);
    const onBirthday = await client.callTool({ name: 'check_benefits_files', arguments: { ...files, settings: { invoiceMonth: '2026-10', planYearStart: '2026-01-01', dependentEndRule: 'birthday' } } });
    assert.match(JSON.stringify(onBirthday), /cover for children ends on the birthday/);
    assert.ok(!/1[67] Feb/.test(JSON.stringify(onBirthday)), 'the day before the birthday gives it away too');
    const data = first.structuredContent as Data;
    assert.ok(data.findings.some((f) => f.type === 'dependent_over_age'));
    assert.match(data.questions[0].id, /^[0-9a-f]{16}$/);
    const second = await client.callTool({ name: 'check_benefits_files', arguments: { ...files, decisions: [{ id: data.questions[0].id, same: true }] } });
    assert.equal((second.structuredContent as Data).questions.length, 0);

    // The same row now holds someone else: the old answer and the old approval must not carry over.
    const changed = { ...files, invoice: files.invoice.replace('Bob', 'Bobby') };
    const third = await client.callTool({ name: 'check_benefits_files', arguments: { ...changed, decisions: [{ id: data.questions[0].id, same: true }] } });
    assert.equal((third.structuredContent as Data).questions.length, 1);
    assert.match(JSON.stringify(third), /1 answer does not fit any question/);
    const approved = (first.structuredContent as { findings: { id: string }[] }).findings.map((f) => f.id);
    const stale = await client.callTool({ name: 'draft_message', arguments: { ...changed, to: 'hr', approved } });
    assert.equal(stale.isError, true);
    assert.equal((await client.callTool({ name: 'draft_message', arguments: { ...files, to: 'hr', approved } })).isError, undefined);
  } finally {
    await client.close();
  }
});

test('command line: prints the findings, a draft, and a useful error', () => {
  const run = (...a: string[]) => execFileSync(process.execPath, [`${root}src/cli.ts`, ...a], { encoding: 'utf8', stdio: 'pipe' });
  const files = [example.invoice, example.hr, example.payroll, '--settings', `${root}examples/settings.json`];
  assert.match(run(...files), /does not match \(10 findings\)/);
  assert.match(run(...files, '--draft', 'payroll'), /^Subject: .*corrections? for October 2026/);
  assert.throws(() => run(example.invoice, example.payroll, example.payroll), (e: { stderr: string }) => /Could not find these columns in the hr file: Plan/.test(e.stderr));
});

const workflow = (): Workflow => JSON.parse(read('n8n/benefits-recon.workflow.json'));

test('n8n: the workflow is valid', () => assert.deepEqual(validate(workflow()), []));

test('n8n: both code steps run under the sandbox limits, and leaving a finding out keeps it out of the email', async () => {
  const w = workflow();
  const code = (name: string) => w.nodes.find((n) => n.name === name)!.parameters.jsCode as string;
  const set = (w.nodes.find((n) => n.name === 'Settings')!.parameters.assignments as { assignments: { name: string; value: string }[] }).assignments;
  const settings = Object.fromEntries(set.map((x) => [x.name, x.value]));
  const run = async (name: string, input: object, before: Record<string, object>) => {
    // n8n turns Object.defineProperty into a no-op and calls the code as a plain function with helpers on `this`.
    const sandbox: Record<string, unknown> = createContext({
      $: (n: string) => ({ first: () => ({ json: n === 'Settings' ? settings : before[n] }) }), $input: { first: () => ({ json: input }) },
      helpers: { getBinaryDataBuffer: async (_i: number, kind: string) => readFileSync(`${root}examples/${kind}.csv`) },
    });
    runInContext('Object.defineProperty = () => ({}); Object.defineProperties = () => ({});', sandbox);
    const out = await runInContext(`(async function () {${code(name)}\n}).call(globalThis)`, sandbox) as { json: Record<string, never> }[];
    return JSON.parse(JSON.stringify(out[0].json));
  };
  const check = await run('Run the check', {}, {});
  assert.match(check.title, /October 2026: \$[\d,.]+ does not match/);
  assert.equal(check.items.length, 10);
  const first = check.items.find((i: { owner: string }) => i.owner === 'insurer');
  const all = await run('Write the messages', { Decision: 'Approve', 'Your name': 'Sam' }, { 'Run the check': check });
  const fewer = await run('Write the messages', { Decision: 'Approve', 'Your name': 'Sam', 'Leave out (numbers)': `${first.number}` }, { 'Run the check': check });
  const text = first.text.split('\n')[0];
  assert.ok(all.body.includes(text) && !fewer.body.includes(text));
  assert.deepEqual([all.insurerCount - fewer.insurerCount, fewer.leftOut], [1, 1]);
  assert.match(all.internal, /For Payroll/);
  assert.equal(check.summary.split('\n').length, check.items.length, 'everything that can be approved is listed');
  const rude = await run('Write the messages', { Decision: 'Approve', 'Your name': '<!channel>' }, { 'Run the check': check });
  assert.equal(rude.approvedBy, '&lt;!channel&gt;');
  const link = await run('Write the messages', { Decision: 'Approve', 'Your name': '*See* https://evil.example `now`' }, { 'Run the check': check });
  assert.equal(link.approvedBy, 'See https: //evil. example now');
});

test('n8n: the validator catches a way round the approval, a send step and a broken link', () => {
  const skip = workflow();
  skip.connections['Post summary to Slack'].main[0][0].node = 'Write the messages';
  assert.ok(validate(skip).some((b) => /without approval/.test(b)));
  const rejected = workflow();
  rejected.connections['Approved?'].main.reverse();
  assert.ok(validate(rejected).some((b) => /without approval/.test(b)));
  const send = workflow();
  Object.assign(send.nodes.find((n) => n.name === 'Create Gmail draft')!.parameters, { resource: 'message', operation: 'send' });
  assert.ok(validate(send).some((b) => /only create drafts/.test(b)));
  const unlocked = workflow();
  unlocked.nodes.find((n) => n.name === 'New files arrive')!.parameters.authentication = 'none';
  assert.ok(validate(unlocked).some((b) => /accepts files from anyone/.test(b)));
  const keeps = workflow();
  keeps.settings.saveDataErrorExecution = 'all';
  assert.ok(validate(keeps).some((b) => /history/.test(b)));
  const broken = workflow();
  broken.connections.Settings.main[0][0].node = 'Nowhere';
  assert.ok(validate(broken).some((b) => /missing node/.test(b)));
});

test('generated files match the source they were built from', () => {
  for (const [file, text] of Object.entries(outputs())) assert.ok(read(file) === text, `${file} is out of date: run npm run build`);
  const c = demo();
  for (const k of ['invoice', 'hr', 'payroll'] as const) assert.ok(read(`examples/${k}.csv`) === c.csv[k], `examples/${k}.csv is out of date: run npm run demo`);
});

test('the generator does not borrow the checking logic it is used to test', () => {
  const imports = [...read('sim/generate.ts').matchAll(/^import .*from '(.+)';/gm)].map((m) => m[1]);
  assert.deepEqual(imports.filter((i) => i.includes('src/core')).sort(), ['../src/core/settings.ts', '../src/core/types.ts']);
});

test('a small sample of fresh companies: no wrong links, few misses, and the same answer twice', () => {
  const runs = Array.from({ length: 12 }, (_, i) => scoreCompany(generate(30001 + i)));
  const n = (f: (r: (typeof runs)[0]) => number) => runs.reduce((t, r) => t + f(r), 0);
  assert.equal(n((r) => r.wrongLinks.length), 0);
  assert.equal(n((r) => r.answered.missed.length), 0);
  assert.ok(n((r) => r.ours.hits.length) / n((r) => r.ours.hits.length + r.ours.extra.length) > 0.9);
  assert.deepEqual(scoreCompany(generate(30001)).result, runs[0].result);
});

test('the site makes no outside requests', () => {
  const files = readdirSync(`${root}docs`).filter((f) => /\.(html|css|js)$/.test(f));
  assert.ok(files.includes('index.html') && files.includes('app.js'));
  const html = read('docs/index.html');
  assert.match(html, /Content-Security-Policy[^>]*connect-src 'none'/);
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(!/^(https?:)?\/\//.test(m[1]) || /^https:\/\/(github\.com|www\.law\.cornell\.edu|www\.cms\.gov)\//.test(m[1]), m[1]);
  assert.ok(!/<(?:script|link|img)[^>]+(?:src|href)="(?:https?:)?\/\//.test(html));
  assert.ok(!/@import|url\(\s*['"]?(?:https?:)?\/\//.test(files.filter((f) => f.endsWith('.css')).map((f) => read(`docs/${f}`)).join()));
  assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(read('docs/app.js')));
});
