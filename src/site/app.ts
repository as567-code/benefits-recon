import invoiceCsv from '../../examples/invoice.csv';
import hrCsv from '../../examples/hr.csv';
import payrollCsv from '../../examples/payroll.csv';
import exampleSettings from '../../examples/settings.json' with { type: 'json' };
import evalResults from '../../results/eval.json' with { type: 'json' };
import {
  DEFAULTS, FIELDS, OWNER_LABEL, RULE_NOTES, TIER_LABEL, body, combineDraft, guessSettings, missingFields, prettyMonth, readFile, runCheck, usd,
  type CheckResult, type Cleared, type Decision, type FileInput, type FileKind, type Finding, type MatchQuestion, type Owner, type RowRef, type Settings, type Tier,
} from '../core/index.ts';

// ---- small DOM helper: text always goes in as text, never as HTML ----
type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.flat().filter((c): c is Node | string => !!c || c === ''));
  return el;
}
const $ = (id: string) => document.getElementById(id)!;
const KINDS: FileKind[] = ['invoice', 'hr', 'payroll'];
const FILE_LABEL: Record<FileKind, string> = { invoice: 'Insurer invoice', hr: 'HR list', payroll: 'Payroll' };

// ---- state ----
type View = 'findings' | 'messages' | 'files' | 'rules' | 'tests';
interface Loaded { files: Record<FileKind, FileInput>; settings: Settings; example: boolean }
let data: Loaded = loadExample();
let result: CheckResult;
let view: View = 'findings';
let selected: string | null = null;
let openOnMobile = false;
let plan: string | null = null;
let decisions: Decision[] = [];
let marks = new Map<string, 'approved' | 'dismissed'>();
let texts = new Map<string, string>();
let undo: { kind: FileKind; col: number; rows: number[]; before: string[] }[] = [];
let edited = new Set<string>();
/** A finding that an edit or answer has just removed, kept on screen so the change can be seen and undone. */
let gone: { title: string; how: string } | null = null;
let staged: Partial<Record<FileKind, FileInput & { name: string; dropped: string[] }>> = {};
let problem = '';
let kept = false;

function loadExample(): Loaded {
  return {
    files: { invoice: readFile(invoiceCsv, 'invoice'), hr: readFile(hrCsv, 'hr'), payroll: readFile(payrollCsv, 'payroll') },
    settings: { ...DEFAULTS, ...(exampleSettings as unknown as Partial<Settings>) }, example: true,
  };
}
function reset(next: Loaded) {
  data = next;
  decisions = [];
  marks = new Map();
  texts = new Map();
  undo = [];
  edited = new Set();
  selected = null;
  gone = null;
  openOnMobile = false;
  staged = {};
  kept = false;
  recheck();
  selected = result.findings[0]?.id ?? null;
}
function recheck() {
  try {
    result = runCheck(data.files, data.settings, decisions);
    problem = '';
  } catch (e) {
    problem = (e as Error).message;
  }
}
const say = (t: string) => ($('live').textContent = t);
const open = () => result.findings.filter((f) => marks.get(f.id) !== 'dismissed');

/** Runs a change, then says what it did to the totals. */
function change(apply: () => void, how: string) {
  const before = result;
  const was = before.findings.find((f) => f.id === selected);
  const asked = before.questions.find((q) => q.id === selected);
  apply();
  recheck();
  if (was && !result.findings.some((f) => f.id === selected)) gone = { title: was.title, how };
  else if (asked && !result.questions.some((q) => q.id === selected)) gone = { title: `${asked.recordName} and ${asked.hrName}`, how };
  else gone = null;
  // An approval is for the words that were approved. If the finding now says something else, ask again.
  for (const old of before.findings) {
    const now = result.findings.find((f) => f.id === old.id);
    if (now && now.message.body === old.message.body) continue;
    marks.delete(old.id);
    texts.delete(old.id);
  }
  const diff = result.findings.length - before.findings.length;
  say(`${how} ${diff === 0 ? 'Same number of findings.' : `${Math.abs(diff)} ${diff < 0 ? 'fewer' : 'more'}.`} ${usd(result.totals.thisMonth)} does not match.`);
  render();
}

// ---- rendering ----
function render() {
  const focus = document.activeElement?.getAttribute('data-key');
  const scroll = window.scrollY;
  $('nav').replaceChildren(h('ul', {}, ([
    ['findings', 'Findings'], ['messages', `Messages (${[...marks.values()].filter((m) => m === 'approved').length})`], ['files', 'Use your files'], ['rules', 'Rules'], ['tests', 'Test results'],
  ] as [View, string][]).map(([v, label]) => h('li', {}, h('button', { type: 'button', 'data-key': `nav-${v}`, 'aria-current': view === v ? 'page' : undefined, onclick: () => go(v) }, label)))));
  const main = $('main');
  if (problem) main.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'The check could not run'), h('p', {}, problem), h('p', {}, h('button', { class: 'btn', onclick: () => go('rules') }, 'Open the rules')), view === 'rules' ? h('div', {}, ...rulesView()) : null));
  else if (view === 'findings') main.replaceChildren(monthView(), h('div', { class: `desk${openOnMobile ? ' open' : ''}` }, listView(), h('section', { class: 'detail', 'aria-label': 'Selected item' }, detailView())));
  else main.replaceChildren(h('div', { class: 'page' }, ...(view === 'messages' ? messagesView() : view === 'files' ? filesView() : view === 'rules' ? rulesView() : testsView())));
  if (focus) document.querySelector<HTMLElement>(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  window.scrollTo(0, scroll);
}
function go(v: View) {
  view = v;
  gone = null;
  if (v === 'findings') openOnMobile = false;
  render();
  window.scrollTo(0, 0);
}
function select(id: string) {
  selected = id;
  gone = null;
  plan = null;
  openOnMobile = true;
  render();
  if (matchMedia('(max-width: 860px)').matches) {
    document.querySelector('.desk')?.scrollIntoView();
    document.querySelector<HTMLElement>('.back')?.focus({ preventScroll: true });
  }
}

function monthView() {
  const t = result.totals;
  const s = result.settings;
  const n = result.findings.length;
  const part = (label: string, v: number) => h('div', { class: v ? '' : 'zero' }, h('dt', {}, label), h('dd', {}, usd(v)));
  return h('section', { class: 'month' },
    h('p', { class: 'who' }, data.example ? `${s.client}, a made-up company. ${prettyMonth(s.invoiceMonth)}` : `${s.client}, ${prettyMonth(s.invoiceMonth)}`),
    h('h1', {}, t.thisMonth ? `${usd(t.thisMonth)} does not match this month` : 'The three files agree this month'),
    h('p', { class: 'more' },
      `${n} ${n === 1 ? 'finding' : 'findings'} across a ${usd(result.counts.invoiceTotal)} invoice, ${result.counts.hrPeople} people in HR and ${result.counts.payrollLines} payroll deductions.`,
      t.toDate > t.thisMonth ? ` Up to ${usd(t.toDate)} since the errors began, if earlier months looked the same.` : ''),
    kept ? h('p', { class: 'more' }, `Your files have the same columns as the last set, so the rules and rates for ${s.client} were kept. Change them under Rules.`) : null,
    h('dl', { class: 'split' }, part('Charged too much by the insurer', t.byDirection.overbilled), part('Not billed yet, will be owed', t.byDirection.underbilled), part('Not taken from pay', t.byDirection.uncollected), part('Taken from pay by mistake', t.byDirection.overcollected)),
  );
}

function listView() {
  const row = (id: string, title: string, amount: string, sub: string, mark = '') =>
    h('li', {}, h('button', { type: 'button', class: `item ${mark}`, 'data-key': id, 'aria-current': selected === id && !gone ? 'true' : undefined, onclick: () => select(id) },
      h('b', {}, title), h('span', { class: 'amt' }, amount), h('small', {}, sub)));
  const group = (owner: Owner) => {
    const mine = result.findings.filter((f) => f.owner === owner);
    if (!mine.length) return null;
    return h('div', {}, h('h2', {}, h('span', {}, `${OWNER_LABEL[owner]} to fix`), h('span', {}, usd(mine.reduce((t, f) => t + f.amount, 0)))),
      h('ul', {}, mine.map((f) => {
        const m = marks.get(f.id);
        const when = !f.recurring ? 'Once' : f.duration.since && f.duration.months > 1 ? `Every month since ${prettyMonth(f.duration.since)}` : 'Every month until fixed';
        return row(f.id, f.title, f.amount ? usd(f.amount) : 'No cost', m === 'approved' ? 'Approved. In Messages' : m === 'dismissed' ? 'Dismissed' : when, m === 'approved' ? 'done' : m ?? '');
      })));
  };
  return h('div', { class: 'list' },
    result.questions.length ? h('div', {}, h('h2', {}, h('span', {}, 'Same person? You decide')), h('ul', {}, result.questions.map((q) => row(q.id, `${q.recordName} and ${q.hrName}`, usd(q.held), `Their ${q.file === 'invoice' ? 'invoice' : 'payroll'} lines wait for your answer`)))) : null,
    (['insurer', 'payroll', 'hr'] as Owner[]).map(group),
    !result.findings.length && !result.questions.length ? h('p', { class: 'pad' }, 'Nothing to fix. Change a value or load other files to see the check respond.') : null,
    clearedView(),
    result.notChecked.length ? h('div', { class: 'cleared' }, h('details', { open: !data.example }, h('summary', {}, `Not checked (${result.notChecked.length})`), h('ul', {}, result.notChecked.map((n) => h('li', {}, n))))) : null,
  );
}

const CLEARED_LABEL: Record<string, string> = {
  birthday: 'Birthday since renewal', name: 'Names that differ', 'future-start': 'Cover starts later', 'left-this-month': 'Left this month, cover runs on', cobra: 'Left, on COBRA', 'retro-credit': 'Credit for a past month', 'retro-charge': 'Charge for a past month',
  'retro-tier': 'Tier change billed late', leave: 'On leave', disabled: 'Disabled dependent', 'turning-limit': 'Dependent reaching the limit', 'catch-up': 'Catch-up deduction', 'fourth-child': 'Child not charged', 'part-month': 'Part month', 'three-paydays': 'Three paydays',
};
function clearedView() {
  if (!result.cleared.length) return null;
  const kinds = new Map<string, Cleared[]>();
  for (const c of result.cleared) kinds.set(c.kind, [...(kinds.get(c.kind) ?? []), c]);
  return h('div', { class: 'cleared' }, h('h2', {}, h('span', {}, 'Looks wrong, but is right'), h('span', {}, String(result.cleared.length))),
    [...kinds].sort((a, b) => a[1].length - b[1].length).map(([kind, items]) =>
      h('details', {}, h('summary', {}, `${CLEARED_LABEL[kind] ?? kind} (${items.length})`), h('ul', {}, items.map((c) => h('li', {}, `${c.person}: ${c.what}`, h('span', {}, c.why)))))));
}

function detailView(): Child[] {
  const back = h('button', { class: 'btn small back', 'data-key': 'back', onclick: () => { openOnMobile = false; gone = null; render(); } }, 'Back to the list');
  const undoBtn = undo.length ? h('button', { class: 'btn', 'data-key': 'undo', onclick: undoEdit }, 'Undo last edit') : null;
  if (gone) return [back, h('p', { class: 'note right' }, gone.how), h('h2', {}, `Settled: ${gone.title}`), h('p', { class: 'why' }, `This no longer shows as a problem. ${result.findings.length} ${result.findings.length === 1 ? 'finding is' : 'findings are'} left, worth ${usd(result.totals.thisMonth)} this month.`), h('div', { class: 'acts' }, undoBtn, result.findings[0] ? h('button', { class: 'btn main', onclick: () => select(result.findings[0].id) }, 'Go to the largest finding') : null)];
  const f = result.findings.find((x) => x.id === selected);
  const q = result.questions.find((x) => x.id === selected);
  if (q) return [back, ...questionView(q), undoBtn && h('div', { class: 'acts' }, undoBtn)];
  if (f) return [back, ...findingView(f, undoBtn)];
  return [back, h('p', { class: 'why' }, result.findings.length ? 'Choose a finding to see the three source rows.' : 'There is nothing to fix.'), undoBtn && h('div', { class: 'acts' }, undoBtn)];
}

function findingView(f: Finding, undoBtn: Child): Child[] {
  const mark = marks.get(f.id);
  const benefits = f.benefits.filter((b) => f.evidence.some((e) => e.rows.some((r) => r.benefit === b)));
  const shown = plan && benefits.includes(plan) ? plan : benefits[0];
  const d = f.duration;
  const facts: [string, string, string][] = [
    ['Amount', `${usd(f.amount)}${f.recurring ? ' a month' : ' once'}`, { overbilled: 'The insurer charged too much', underbilled: 'The insurer has not charged this yet', uncollected: 'Not taken from pay, so the company is covering it', overcollected: 'Taken from pay by mistake, due back to the employee', none: 'No change in premium' }[f.direction]],
    ['How long', !f.recurring ? 'This invoice only' : d.since ? (d.months > 1 ? `${d.months} months, since ${prettyMonth(d.since)}` : 'Started this month') : 'At least this month', f.recurring && d.months > 1 ? `Up to ${usd(f.toDate)} so far. Dated from the ${d.basis}` : d.since ? `Dated from the ${d.basis}` : `${d.basis[0].toUpperCase()}${d.basis.slice(1)}`],
    ['Who should act', OWNER_LABEL[f.owner], f.ownerReason],
    ['Same person across files?', f.match.level === 'no match' ? 'No one in HR fits' : f.match.level === 'confirmed by you' ? 'You confirmed it' : `${f.match.score} out of 100`, f.match.reasons.join('. ')],
  ];
  const lines = f.why.split('\n');
  return [
    h('h2', {}, f.title),
    h('p', { class: 'why' }, lines.join(' ')),
    f.people ? h('p', { class: 'hint' }, f.people.join(', ')) : null,
    benefits.length > 1 ? h('div', { class: 'plans', role: 'group', 'aria-label': 'Plan' }, benefits.map((b) => h('button', { class: 'btn small', 'data-key': `plan-${b}`, 'aria-pressed': String(b === shown), onclick: () => { plan = b; render(); } }, label(b)))) : null,
    compare(f.evidence.map((e) => ({ ...e, rows: e.rows.filter((r) => !r.benefit || r.benefit === shown).slice(0, 6) })), f.people ? undefined : f.expected.find((x) => x.benefit === shown)),
    h('p', { class: 'hint' }, 'The marked lines are where the files disagree. Change any value and the check runs again.'),
    undoBtn && h('div', { class: 'acts' }, undoBtn),
    h('dl', { class: 'facts' }, facts.map(([k, v, s]) => h('div', {}, h('dt', {}, k), h('dd', {}, v, h('small', {}, s))))),
    h('h3', {}, `Draft message to ${f.owner === 'insurer' ? 'the insurer' : OWNER_LABEL[f.owner] === 'HR' ? 'HR' : 'payroll'}`),
    h('p', { class: 'frame' }, f.message.body.split('\n')[0]),
    h('textarea', { 'aria-label': 'Message text', 'data-key': `msg-${f.id}`, rows: Math.min(12, body(f).split('\n').length + Math.ceil(body(f).length / 90)), value: texts.get(f.id) ?? body(f), oninput: (e: Event) => texts.set(f.id, (e.target as HTMLTextAreaElement).value) }),
    h('p', { class: 'frame' }, f.message.body.split('\n').slice(-2).join('\n')),
    h('div', { class: 'acts' },
      mark ? h('button', { class: 'btn', 'data-key': 'act1', onclick: () => { marks.delete(f.id); render(); } }, mark === 'approved' ? 'Take back approval' : 'Restore')
        : [h('button', { class: 'btn main', 'data-key': 'act1', onclick: () => { marks.set(f.id, 'approved'); say('Approved. Added to Messages.'); render(); } }, 'Approve'), h('button', { class: 'btn', 'data-key': 'act2', onclick: () => { marks.set(f.id, 'dismissed'); say('Dismissed.'); render(); } }, 'Dismiss')],
      h('span', { class: 'hint' }, mark === 'approved' ? 'Approved. It is in Messages, ready to copy.' : mark === 'dismissed' ? 'Dismissed. It will not be in any message.' : 'Approving adds it to Messages. Nothing is ever sent from here.')),
  ];
}

function questionView(q: MatchQuestion): Child[] {
  const answer = (same: boolean) => change(() => decisions.push({ id: q.id, same }), same ? `You said ${q.recordName} is ${q.hrName}.` : `You said ${q.recordName} is not ${q.hrName}.`);
  return [
    h('h2', {}, `Is "${q.recordName}" the same person as ${q.hrName}?`),
    h('p', { class: 'why' }, `${q.reasons.join('. ')}. That scores ${q.score} out of 100, and ${result.settings.autoMatch} is needed to link two records without asking.`),
    h('p', { class: 'why' }, `${usd(q.held)} on the ${q.file === 'invoice' ? 'invoice' : 'payroll file'} waits on your answer.`),
    h('div', { class: 'acts' }, h('button', { class: 'btn main', onclick: () => answer(true) }, 'Same person'), h('button', { class: 'btn', onclick: () => answer(false) }, 'Different people')),
    h('h3', {}, 'What each file says'),
    compare(q.evidence.map((e) => ({ ...e, rows: e.rows.slice(0, 4) }))),
  ];
}

const label = (b: string) => result.settings.plans.find((p) => p.id === b)?.label ?? b;

/** One line per kind of fact, and the column that holds it in each file. */
const ASPECTS: { label: string; fields: Record<FileKind, string[]> }[] = [
  { label: 'Name', fields: { invoice: ['name', 'lastName', 'firstName'], hr: ['name', 'lastName', 'firstName'], payroll: ['name', 'lastName', 'firstName'] } },
  { label: 'Also known as', fields: { invoice: [], hr: ['preferredName', 'formerLastName'], payroll: [] } },
  { label: 'Employee ID', fields: { invoice: ['employeeId'], hr: ['employeeId'], payroll: ['employeeId'] } },
  { label: 'Member ID', fields: { invoice: ['subscriberId'], hr: [], payroll: [] } },
  { label: 'Date of birth', fields: { invoice: ['dob'], hr: ['dob'], payroll: [] } },
  { label: 'Relationship', fields: { invoice: [], hr: ['relationship'], payroll: [] } },
  { label: 'Status', fields: { invoice: ['lineType'], hr: ['status'], payroll: ['memo'] } },
  { label: 'Last day of work', fields: { invoice: [], hr: ['termDate'], payroll: [] } },
  { label: 'Plan', fields: { invoice: ['plan'], hr: ['plan'], payroll: ['code'] } },
  { label: 'Who is covered', fields: { invoice: ['tier'], hr: ['tier'], payroll: [] } },
  { label: 'Cover starts', fields: { invoice: [], hr: ['coverageStart'], payroll: [] } },
  { label: 'Cover ends', fields: { invoice: [], hr: ['coverageEnd'], payroll: [] } },
  { label: 'Month or pay date', fields: { invoice: ['month'], hr: [], payroll: ['payDate'] } },
  { label: 'Amount', fields: { invoice: ['amount'], hr: [], payroll: ['amount'] } },
];

const ABSENT: Record<FileKind, string> = { invoice: 'No line for this plan', hr: 'No enrollment for this plan', payroll: 'No deduction for this plan' };

function compare(evidence: { file: FileKind; rows: RowRef[]; highlight: string[]; absent?: string }[], expected?: Finding['expected'][0]) {
  const by = new Map(evidence.map((e) => [e.file, e]));
  const kinds = KINDS.filter((k) => by.has(k));
  const size = kinds.length === 2 ? ' two' : '';
  const wide = matchMedia('(min-width: 621px)').matches;
  const rows = ASPECTS.flatMap((a) => {
    let broken = false;
    let any = a.label === 'Name';
    const cells = kinds.map((k) => {
      const e = by.get(k)!;
      const { table, mapping } = data.files[k];
      const cols = a.fields[k].filter((f) => f in mapping);
      const inputs: HTMLInputElement[] = [];
      let hit = false;
      for (const f of cols) {
        const col = mapping[f];
        // Rows that all say the same thing are shown, and edited, once.
        const groups = new Map<string, number[]>();
        for (const r of e.rows) groups.set(table.rows[r.row][col] ?? '', [...(groups.get(table.rows[r.row][col] ?? '') ?? []), r.row]);
        const always = ['name', 'amount', 'payDate', 'plan', 'code'].includes(f);
        const named = e.highlight.includes(f) || (e.highlight.includes('name') && ['lastName', 'firstName'].includes(f));
        const context = new Set(e.rows.filter((r) => r.context).map((r) => r.row));
        for (const [value, rs] of groups) {
          const marked = named && value !== '' && rs.some((r) => !context.has(r));
          if (!value && !always) continue;
          if (value && (always || marked || a.label === 'Who is covered' || a.label.endsWith('ID') || a.label === 'Date of birth' || a.label.startsWith('Cover') || a.label === 'Also known as' || (a.label === 'Relationship' && e.rows.length > 1) || a.label === 'Status' || a.label === 'Month or pay date')) any = true;
          if (marked) hit = any = true;
          const cls = marked ? 'hit' : undefined;
          const key = `cell-${k}-${col}-${rs[0]}`;
          inputs.push(h('input', { type: 'text', class: cls, value, title: value, 'data-key': key, 'aria-label': `${table.headers[col]}, ${FILE_LABEL[k]}, line ${table.lines[rs[0]]}`, onchange: (ev: Event) => edit(k, col, rs, (ev.target as HTMLInputElement).value), onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); } }));
        }
      }
      if (hit) broken = true;
      const first = a.label === 'Name';
      const say = first && !e.rows.length ? e.absent ?? ABSENT[k] : a.label === 'Amount' && k === 'hr' && expected ? `${expected.file === 'invoice' ? 'Rate sheet' : 'Their share'}: ${usd(expected.amount)}` : a.label === 'Amount' && expected?.file === k && !e.rows.length ? (k === 'invoice' ? 'Not billed' : 'Nothing taken') : null;
      if (say === 'Not billed' || say === 'Nothing taken') broken = any = true;
      return h('div', { class: `cell${first && inputs.length === 2 && cols.length === 2 ? ' pair' : ''}` }, wide || !(inputs.length || say !== null) ? null : h('span', { class: 'src' }, k === 'invoice' ? 'Invoice' : FILE_LABEL[k]), inputs.length ? inputs : say !== null ? h('span', { class: 'none' }, say) : null);
    });
    if (!any) return [];
    return [{ rank: a.label === 'Name' ? 0 : broken ? 1 : 2, el: h('div', { class: `cols row${size}${broken ? ' broken' : ''}` }, h('div', { class: 'lab' }, a.label, broken ? h('span', { class: 'ne', role: 'img', 'aria-label': 'does not match' }, '≠') : null), cells) }];
  }).sort((x, y) => x.rank - y.rank).map((x) => x.el);
  return h('div', { class: 'compare' }, h('div', { class: `cols head${size}` }, h('div', {}), kinds.map((k) => h('div', {}, FILE_LABEL[k]))), rows);
}

function edit(kind: FileKind, col: number, rows: number[], value: string) {
  const { table } = data.files[kind];
  const before = rows.map((r) => table.rows[r][col]);
  if (before.every((b) => b === value)) return;
  change(() => {
    undo.push({ kind, col, rows, before });
    for (const r of rows) table.rows[r][col] = value;
    edited.add(kind);
  }, `${table.headers[col]} in the ${FILE_LABEL[kind]} changed from "${before[0]}" to "${value}".`);
}
function undoEdit() {
  const last = undo.pop();
  if (!last) return;
  const { table } = data.files[last.kind];
  change(() => last.rows.forEach((r, i) => (table.rows[r][last.col] = last.before[i])), `${table.headers[last.col]} is back to "${last.before[0]}".`);
  if (!result.findings.some((f) => f.id === selected) && !result.questions.some((q) => q.id === selected)) selected = result.findings[0]?.id ?? null;
  gone = null;
  render();
}

// ---- messages ----
function messagesView(): Child[] {
  const yes = open().filter((f) => marks.get(f.id) === 'approved').map((f) => (texts.has(f.id) ? { ...f, message: { ...f.message, body: [...f.message.body.split('\n').slice(0, 2), texts.get(f.id)!, ...f.message.body.split('\n').slice(-3)].join('\n') } } : f));
  const drafts = (['insurer', 'payroll', 'hr'] as Owner[]).map((o) => combineDraft(yes, o, result.settings)).filter((d) => d !== null);
  const rest = open().length - yes.length;
  return [
    h('h1', {}, 'Messages'),
    h('p', {}, drafts.length ? 'One message for each team, built from what you approved. Copy them into your own email; this page cannot send anything.' : 'Approve a finding and its message appears here, grouped by who has to act.'),
    rest ? h('div', { class: 'acts' }, h('button', { class: 'btn', 'data-key': 'all', onclick: () => { open().forEach((f) => marks.set(f.id, 'approved')); render(); } }, `Approve the other ${rest}`)) : null,
    ...drafts.flatMap((d) => {
      const area = h('textarea', { rows: Math.min(26, d.body.split('\n').length + 2), 'aria-label': `Message to ${OWNER_LABEL[d.to]}`, value: d.body });
      return [h('h2', {}, `To ${d.to === 'insurer' ? result.settings.insurer : OWNER_LABEL[d.to]}`), h('p', {}, `Subject: ${d.subject}`), h('div', { class: 'acts' }, area, h('button', { class: 'btn main', onclick: (e: Event) => copy(area, e.target as HTMLElement) }, 'Copy message'))];
    }),
  ];
}
async function copy(area: HTMLTextAreaElement, btn: HTMLElement) {
  try {
    await navigator.clipboard.writeText(area.value);
  } catch {
    area.select();
    document.execCommand('copy');
  }
  btn.textContent = 'Copied';
  say('Copied.');
  setTimeout(() => (btn.textContent = 'Copy message'), 1600);
}

// ---- files ----
const NEEDS: Record<FileKind, string> = {
  invoice: 'One row per person and plan: name, plan, tier, coverage month, premium. Member or employee ID and date of birth help matching.',
  hr: 'One row per person and plan, dependents included: name, plan, tier, status, hire and end dates, coverage dates, relationship.',
  payroll: 'One row per deduction: name, pay date, deduction, employee amount.',
};
async function take(kind: FileKind, file: File | undefined) {
  if (!file) return;
  staged[kind] = { ...readFile(await file.text(), kind), name: file.name };
  tryStaged();
}
function tryStaged() {
  const ready = KINDS.every((k) => staged[k] && staged[k]!.table.rows.length && !missingFields(staged[k]!.mapping, k).length);
  if (!ready) return render();
  const files = staged as Record<FileKind, FileInput>;
  // Same columns as the files already open: treat it as the same client in another month, and keep its rules and rates.
  const same = KINDS.every((k) => files[k].table.headers.join() === data.files[k].table.headers.join());
  const settings = guessSettings(files, same ? { ...data.settings, invoiceMonth: '' } : { client: 'Your company', insurer: 'your insurer' });
  const dropped = KINDS.flatMap((k) => staged[k]!.dropped);
  reset({ files, settings, example: false });
  kept = same;
  if (dropped.length) result.notChecked.unshift(`Ignored columns that are not needed: ${dropped.join(', ')}.`);
  go('findings');
  say('Your files were checked.');
}
function filesView(): Child[] {
  return [
    h('h1', {}, 'Use your own files'),
    h('p', {}, 'Choose three CSV files for one month. They are read in this tab only: nothing is uploaded, and columns that look like Social Security, bank or salary details are dropped as the file is read.'),
    h('p', {}, 'No files to hand? Save the example set, change something, and load it back: ', KINDS.flatMap((k, i) => [i ? ', ' : '', h('a', { href: `examples/${k}.csv`, download: `${k}.csv` }, `${k}.csv`)]), '.'),
    h('div', { class: 'files' }, KINDS.map((k) => {
      const f = staged[k];
      const missing = f ? missingFields(f.mapping, k) : [];
      const box = h('div', { class: `file${f && !missing.length ? ' ready' : ''}` },
        h('h2', {}, FILE_LABEL[k]), h('p', {}, NEEDS[k]),
        h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', 'data-key': `file-${k}`, 'aria-label': `Choose the ${FILE_LABEL[k]} file`, onchange: (e: Event) => take(k, (e.target as HTMLInputElement).files?.[0]) }),
        f ? h('p', {}, `${f.name}: ${f.table.rows.length} rows read${f.dropped.length ? `, ${f.dropped.join(', ')} dropped` : ''}`) : null,
        missing.length ? h('p', { class: 'err' }, `Choose the column for: ${missing.join(', ')}`) : null,
        f ? mapper(k, f, tryStaged, missing.length > 0) : null);
      box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
      box.addEventListener('dragleave', () => box.classList.remove('over'));
      box.addEventListener('drop', (e) => { e.preventDefault(); void take(k, e.dataTransfer?.files[0]); });
      return box;
    })),
    data.example ? null : h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => { reset(loadExample()); go('findings'); } }, 'Go back to the example')),
    h('h2', {}, 'How the columns were read'),
    h('p', {}, `These are the columns in use now${data.example ? ', from the example files' : ''}. Change one if it was read wrongly.`),
    h('div', { class: 'files' }, KINDS.map((k) => h('div', { class: 'file ready' }, h('h2', {}, FILE_LABEL[k]), mapper(k, data.files[k], () => change(() => { gone = null; }, 'Columns changed.'), true)))),
  ];
}
function mapper(k: FileKind, f: FileInput, done: () => void, isOpen: boolean) {
  return h('details', { open: isOpen }, h('summary', {}, 'Columns'), h('div', { class: 'map' }, FIELDS[k].map((field) =>
    h('label', {}, field.label, h('select', { 'data-key': `map-${k}-${field.key}`, onchange: (e: Event) => {
      const v = Number((e.target as HTMLSelectElement).value);
      if (v < 0) delete f.mapping[field.key];
      else f.mapping[field.key] = v;
      done();
    } }, h('option', { value: '-1' }, 'Not in this file'), f.table.headers.map((t, i) => h('option', { value: i, selected: f.mapping[field.key] === i }, t || `Column ${i + 1}`)))))));
}

// ---- rules ----
function rulesView(): Child[] {
  const s = data.settings;
  const set = (patch: Partial<Settings>, how: string) => change(() => { Object.assign(data.settings, patch); }, how);
  const text = (key: 'client' | 'insurer' | 'invoiceMonth' | 'planYearStart', name: string, note: string) => h('label', {}, name, h('input', { 'data-key': `r-${key}`, value: s[key], onchange: (e: Event) => set({ [key]: (e.target as HTMLInputElement).value.trim() }, `${name} changed.`) }), h('small', {}, note));
  const num = (get: number | undefined, name: string, key: string, put: (n: number) => void, step = '0.01') => h('label', {}, name, h('input', { type: 'number', step, min: 0, 'data-key': key, value: get ?? '', onchange: (e: Event) => { const n = Number((e.target as HTMLInputElement).value); if (Number.isFinite(n)) change(() => put(n), `${name} changed.`); } }));
  return [
    h('h1', {}, 'Rules for this client'),
    h('p', {}, 'Benefits rules differ by plan, insurer and state, so each one is a setting. The defaults are common in US group plans. Check them against the plan documents; they are not legal advice.'),
    h('div', { class: 'rules' },
      text('client', 'Client', 'Used in the messages.'), text('insurer', 'Insurer', 'Used in the messages.'),
      text('invoiceMonth', 'Invoice month', 'Year and month, like 2026-10.'), text('planYearStart', 'Last renewal', 'Year, month and day, like 2026-01-01. Rates and ages are fixed from this date.'),
      RULE_NOTES.map((r) => h('label', {}, r.label, h('select', { 'data-key': `r-${r.key}`, onchange: (e: Event) => set({ [r.key]: (e.target as HTMLSelectElement).value }, `Rule changed: ${r.label.toLowerCase()} ${r.options[(e.target as HTMLSelectElement).value]}.`) }, Object.entries(r.options).map(([v, t]) => h('option', { value: v, selected: s[r.key] === v }, t))), h('small', {}, r.note))),
      h('label', {}, 'Deductions a year', h('select', { 'data-key': 'r-ded', onchange: (e: Event) => set({ deductionsPerYear: Number((e.target as HTMLSelectElement).value) as Settings['deductionsPerYear'] }, 'Deductions a year changed.') }, [12, 24, 26, 52].map((n) => h('option', { value: n, selected: s.deductionsPerYear === n }, String(n)))), h('small', {}, 'With 26, each paycheck holds 12/26 of the monthly share. With 24, a third payday in a month has none.')),
      h('div', {}, num(s.dependentAgeLimit, 'Children are covered until age', 'r-age', (n) => (data.settings.dependentAgeLimit = n), '1'), h('small', {}, 'Federal rules require 26 for medical. Dental and vision plans can set another age, and some states allow longer.')),
      h('div', {}, num(s.retroCreditMonths, 'Months an insurer will usually credit', 'r-retro', (n) => (data.settings.retroCreditMonths = n), '1'), h('small', {}, 'Used to warn when an old overcharge may be lost. Check the group contract.')),
    ),
    ...(result?.settings.plans ?? []).flatMap((shown) => {
      const p = data.settings.plans.find((x) => x.id === shown.id);
      const target = () => {
        let t = data.settings.plans.find((x) => x.id === shown.id);
        if (!t) data.settings.plans.push((t = { id: shown.id, label: shown.label, aliases: [], rating: 'composite', rates: { ...shown.rates } }));
        return t;
      };
      return [
        h('h2', {}, `${shown.label} rates`),
        !p || p.rating === 'unknown' ? h('p', {}, shown.rates ? 'No rate sheet was given, so these are the most common prices on the invoice. Type the real rates to check for errors that hit everyone.' : 'No rate sheet was given and prices vary, as they do when rates go by age. Premium amounts are not checked for this plan.') : null,
        shown.rating === 'age'
          ? h('div', { class: 'rates' }, num(shown.ageBase, 'Monthly rate at 21', `rate-${shown.id}-base`, (n) => (target().ageBase = n)))
          : h('div', { class: 'rates' }, (['EE', 'ES', 'EC', 'FAM'] as Tier[]).map((t) => num(shown.rates?.[t], TIER_LABEL[t], `rate-${shown.id}-${t}`, (n) => { const x = target(); x.rating = 'composite'; x.rates = { ...shown.rates, ...x.rates, [t]: n }; }))),
        shown.rating === 'age' ? h('p', { class: 'hint' }, 'Each person is priced by age on the federal default curve, then added up. Some states set their own curve.') : null,
        h('div', { class: 'rates' },
          num(p?.employeeShare ? Math.round(p.employeeShare.employee * 100) : undefined, 'Employee pays, % of own', `share-${shown.id}-e`, (n) => { const x = target(); x.employeeShare = { employee: n / 100, dependents: x.employeeShare?.dependents ?? 1 }; }, '1'),
          num(p?.employeeShare ? Math.round(p.employeeShare.dependents * 100) : undefined, 'Employee pays, % of dependents', `share-${shown.id}-d`, (n) => { const x = target(); x.employeeShare = { employee: x.employeeShare?.employee ?? 0, dependents: n / 100 }; }, '1')),
      ];
    }),
  ];
}

// ---- test results, straight from results/eval.json ----
const TYPE_LABEL: Record<string, string> = {
  left_still_billed: 'Left but still billed', billed_not_enrolled: 'Billed without being enrolled', missing_from_invoice: 'Enrolled but not billed', wrong_tier: 'Wrong tier', rate_error: 'Wrong rate',
  deduction_missing: 'Deduction missing', deduction_wrong: 'Deduction wrong', retro_error: 'Wrong past-month adjustment', duplicate_line: 'Billed twice', dependent_over_age: 'Dependent past the limit',
};
function testsView(): Child[] {
  const r = evalResults;
  const pc = (n: number | null) => (n === null ? 'none flagged' : `${(n * 100).toFixed(1)}%`);
  const big = (n: number) => n.toLocaleString('en-US');
  const col = (s: typeof r.check | typeof r.spreadsheet, m?: typeof r.matching) => [pc(s.recall), pc(s.precision), String(s.falseAlarmsPerCompany), `${usd(s.dollarsFound)}`, m ? String(m.sentPerCompany) : 'does not ask'];
  const table = (head: string[], rows: string[][]) => h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Results table' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, rows.map((row) => h('tr', {}, h('th', { scope: 'row' }, row[0]), row.slice(1).map((c) => h('td', {}, c)))))));
  const transpose = (labels: string[], cols: string[][]) => labels.map((l, i) => [l, ...cols.map((c) => c[i])]);
  const labels = ['Planted errors found', 'Flags that were real errors', 'False alarms per company', 'Dollars found', 'Match questions per company'];
  return [
    h('h1', {}, 'How well it works, on made-up companies'),
    h('p', {}, `All data here is synthetic. ${r.companyMonths} fictional company-months, ${r.smallest} to ${r.largest} people each, with ${r.check.planted} planted errors worth ${usd(r.check.dollarsPlanted)} a month and ${big(r.lookAlikes.total)} situations that look wrong but are right. None of these were used while building the check.`),
    table(['', 'This check', 'Spreadsheet, IDs then exact names', 'Spreadsheet, exact names'], transpose(labels, [col(r.check, r.matching), col(r.spreadsheetWithIds), col(r.spreadsheet)])),
    h('p', {}, `It linked ${big(r.matching.linksMadeAutomatically)} records across files without asking, ${big(r.matching.linkedWithoutAnId)} of them with no shared ID, and got ${r.matching.wrongLinks} wrong. The spreadsheet versions were given clean columns and the right rate-sheet prices. They fall behind on names that differ and on timing, such as a new hire whose cover starts next month.`),
    h('h2', {}, 'By type of error'),
    table(['', 'Planted', 'Found', 'Flags that were real', 'Spreadsheet with IDs found', 'Its flags that were real'], Object.entries(r.check.byType).map(([t, v]) => { const x = (r.spreadsheetWithIds.byType as unknown as Record<string, { recall: number; precision: number | null }>)[t]; return [TYPE_LABEL[t], String(v.planted), pc(v.recall), pc(v.precision), pc(x.recall), pc(x.precision)]; })),
    h('h2', {}, 'On messier files it does worse'),
    h('p', {}, `A second set of ${r.hard.companyMonths} company-months has no IDs or birthdays on the invoice, two to three times the name errors, wrong birthdays and missing end dates in HR, and catch-up deductions with no note. It was not looked at while building. The check found ${pc(r.hard.check.recall)} of errors, ${pc(r.hard.check.precision)} of its flags were real, and it asked about ${r.hard.matching.sentPerCompany} names per company. It still made ${r.hard.matching.wrongLinks} wrong links in ${big(r.hard.matching.linksMadeAutomatically)}.`),
    h('h2', {}, 'What this does not show'),
    h('ul', { class: 'plain' },
      h('li', {}, 'The same person wrote the check and the companies it is tested on, so real files will hold surprises these do not.'),
      h('li', {}, 'It sees one month. How long an error has run is worked out from dates in HR, not from earlier invoices.'),
      h('li', {}, 'It compares tiers and prices, not which of two medical plans someone chose.'),
      h('li', {}, 'It does not handle tobacco rates, state age curves unless you supply them, or cover that is priced by salary.')),
    h('p', {}, 'Run it yourself: npm run eval writes the same numbers to results/eval.json.'),
  ];
}

recheck();
selected = result!.findings[0]?.id ?? null;
render();
matchMedia('(min-width: 621px)').addEventListener('change', render);
