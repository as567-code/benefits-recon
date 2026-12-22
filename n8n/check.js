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
const line = (f, i) => `${i + 1}. *${f.title}*: ${usd(f.amount)}${f.recurring ? ' a month' : ' once'} (${B.OWNER_LABEL[f.owner]})`;
const shown = r.findings.slice(0, 20).map(line);
if (r.findings.length > 20) shown.push(`…and ${r.findings.length - 20} more`);
const questions = r.questions.map((q) => `• "${q.recordName}" (${q.file}) and "${q.hrName}" (HR): ${usd(q.held)} waiting`);
return [{
  json: {
    count: r.findings.length + r.questions.length,
    title: `${r.settings.client}, ${B.prettyMonth(r.settings.invoiceMonth)}: ${usd(r.totals.thisMonth)} does not match`,
    summary: shown.join('\n') || 'No findings.',
    questions: questions.length ? `*Same person? Please check ${questions.length === 1 ? 'this' : 'these'}*\n${questions.join('\n')}` : '',
    items: r.findings.map((f, i) => ({ number: i + 1, owner: f.owner, text: B.body(f) })),
    client: r.settings.client,
    insurer: r.settings.insurer,
    month: B.prettyMonth(r.settings.invoiceMonth),
  },
}];
