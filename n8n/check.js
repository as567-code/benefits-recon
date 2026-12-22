// Runs after the engine above. Reads the three uploaded CSVs and prepares the Slack summary and the draft text.
const B = BenefitsRecon;
const cfg = $('Settings').first().json;
const files = {};
for (const kind of ['invoice', 'hr', 'payroll']) {
  const buffer = await this.helpers.getBinaryDataBuffer(0, kind);
  files[kind] = B.readFile(buffer.toString('utf8'), kind);
  const missing = B.missingFields(files[kind].mapping, kind);
  if (missing.length) throw new Error(`The ${kind} file has no column for: ${missing.join(', ')}`);
}
const given = typeof cfg.client === 'string' ? JSON.parse(cfg.client || '{}') : cfg.client;
const r = B.runCheck(files, B.guessSettings(files, given));
const usd = B.usd;
// Names come from uploaded files. Cleaned like this, they cannot become links, mentions or formatting in Slack.
const esc = (t) => String(t ?? '').replace(/[*_~`]/g, '').replace(/:\/\//g, ': //').replace(/\.(?=[a-z]{2,})/gi, '. ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const line = (f, i) => `${i + 1}. *${esc(f.title)}*: ${usd(f.amount)}${f.recurring ? ' a month' : ' once'} (${B.OWNER_LABEL[f.owner]})`;
// Only what a person can read in Slack can be approved, so both lists come from the same slice.
const listed = r.findings.slice(0, 100);
const shown = listed.map(line);
if (r.findings.length > listed.length) shown.push(`${r.findings.length - listed.length} smaller findings are not listed here and are not part of this approval.`);
const questions = r.questions.map((q) => `• "${esc(q.recordName)}" (${q.file}) and "${esc(q.hrName)}" (HR): ${usd(q.held)} waiting`);
return [{
  json: {
    count: r.findings.length + r.questions.length,
    title: `${esc(r.settings.client)}, ${B.prettyMonth(r.settings.invoiceMonth)}: ${usd(r.totals.thisMonth)} does not match`,
    summary: shown.join('\n') || 'No findings.',
    questions: questions.length ? `*Same person? Please check ${questions.length === 1 ? 'this' : 'these'}*\n${questions.join('\n')}` : '',
    items: listed.map((f, i) => ({ number: i + 1, owner: f.owner, text: B.body(f) })),
    client: r.settings.client,
    slackClient: esc(r.settings.client),
    insurer: r.settings.insurer,
    month: B.prettyMonth(r.settings.invoiceMonth),
  },
}];
