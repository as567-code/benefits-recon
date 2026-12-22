// Runs only on the approved branch. Builds the messages from the findings that were kept.
const esc = (t) => String(t ?? '').replace(/[*_~`]/g, '').replace(/:\/\//g, ': //').replace(/\.(?=[a-z]{2,})/gi, '. ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const check = $('Run the check').first().json;
const form = $input.first().json;
const skip = new Set(String(form['Leave out (numbers)'] || '').split(/[^0-9]+/).filter(Boolean).map(Number));
const kept = check.items.filter((i) => !skip.has(i.number));
const text = (owner) => kept.filter((i) => i.owner === owner).map((i, n) => `${n + 1}. ${i.text.replace(/\n/g, '\n   ')}`).join('\n\n');
const n = kept.filter((i) => i.owner === 'insurer').length;
return [{
  json: {
    approvedBy: esc(form['Your name']),
    insurerCount: n,
    leftOut: check.items.length - kept.length,
    subject: `${check.client}: ${n} ${n === 1 ? 'correction' : 'corrections'} for ${check.month}`,
    body: `Hello ${check.insurer} billing team,\n\nWe checked the ${check.month} invoice and found ${n} ${n === 1 ? 'item that needs' : 'items that need'} your help.\n\n${text('insurer')}\n\nThank you,\nBenefits team, ${check.client}`,
    internal: [['Payroll', text('payroll')], ['HR', text('hr')]].filter(([, t]) => t).map(([who, t]) => `*For ${who}*\n${esc(t)}`).join('\n\n'),
  },
}];
