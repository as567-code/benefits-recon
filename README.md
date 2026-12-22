# benefits-recon

Once a month, someone on a benefits team opens three files for a client: the insurer's invoice, the HR system's enrollment list, and payroll deductions. They look for what doesn't match, work out what it costs, and write to whoever has to fix it. This does the comparing and the drafting. A person approves.

**[Open the check](https://as567-code.github.io/benefits-recon/)**: it starts on a finished check for a made-up company. Edit any value and the findings update, or load your own three CSVs. Everything runs in the browser, and the page's security policy blocks it from making network requests, so no file leaves the page.

It finds:

- people who left but are still billed, and people billed without being enrolled
- enrolled people missing from the invoice
- the wrong coverage tier, such as family instead of employee only
- wrong rates, including rates that go by age
- missing or wrong payroll deductions
- wrong credits and charges for past months
- duplicate lines
- dependents past the plan's age limit

Each finding shows the rows it came from, the monthly amount, how long it has been going on, how sure the name match is, who should act, and a draft message.

## Two things it takes care over

**Names.** "Bob Lee", "LEE, ROBERT" and employee 0042 may be one person. IDs and birthdays decide first, then a score. If the score isn't clear, it asks, and holds back any finding that depends on the answer. When it links two names that look different, it lists them with the score and the reason, so nothing is merged silently.

**Things that look wrong but are right.** Someone who left on the 12th is still covered until the 31st. A 40th birthday in June doesn't change the premium until renewal. A second line for September is a late enrollment, not a duplicate. These go in their own list with the reason, so nobody checks them again.

When two files disagree, the third is the tie-breaker. If payroll agrees with the invoice, the HR record is probably out of date, and the message goes to HR, not the insurer.

There is no language model in the check. The same files always give the same answer, and every dollar can be traced to a row and a rule.

## Results

<!-- results:start -->
**All of this is synthetic data.** 120 fictional company-months (16 to 192 people each), 856 planted errors, and 1,710 look-alikes that are not errors, from seeds not used while building.

| | This check | Spreadsheet: IDs, then exact names | Spreadsheet: exact names | This check, messier files |
| --- | --- | --- | --- | --- |
| Planted errors found (recall) | 98.6% | 78.7% | 68.5% | 86.3% |
| Flags that were real (precision) | 98.4% | 12.7% | 6.1% | 79.6% |
| False alarms per company | 0.12 | 38.48 | 75.13 | 1.37 |
| Dollars found, of planted | $400,934 of $405,670 | $298,275 of $405,670 | $257,161 of $405,670 | $130,480 of $158,595 |
| Names sent to a person, per company | 1.53 | does not ask | does not ask | 11.87 |
| Records linked to the wrong person | 0 of 16,006 | not measured | not measured | 0 of 5,977 |

The spreadsheet columns were given cleaned-up files and the right rate-sheet prices. What they lack is name matching and any sense of timing. The last column is 60 separate company-months with no IDs or birthdays on the invoice, two to three times the name errors, and gaps in HR. Recall and precision by error type are in [`results/eval.json`](results/eval.json) and on the site.
<!-- results:end -->

The companies are fictional and come from [`sim/generate.ts`](sim/generate.ts), which has its own premium and date arithmetic and doesn't import the checking code. It plants errors and look-alikes, then writes the files the way three different systems would, with nicknames, maiden names, typos, swapped names and missing IDs. The check was tuned on seeds 1–60 only.

## Run it

Needs Node 24 or later.

```bash
npm install
```

```bash
npm run check -- examples/invoice.csv examples/hr.csv examples/payroll.csv --settings examples/settings.json
```

Add `--draft insurer` for the email, or `--json` for everything.

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests with amounts worked out by hand, plus MCP, workflow and site checks |
| `npm run eval` | Both held-out sets, about 10 seconds. Writes `results/eval.json` |
| `npm run eval:tune` | The tuning seeds, listing every miss and false alarm |
| `npm run build` | Rebuilds the site, the n8n workflow and the table above |

### n8n

Import [`n8n/benefits-recon.workflow.json`](n8n/benefits-recon.workflow.json). Three files arrive, the check runs, and Slack gets a summary with a link to a review form. Opening the link does nothing, so a link preview can't approve anything. Submitting "Approve" creates a Gmail **draft**. "Reject", or seven days with no answer, creates nothing. There is no send step.

`npm run n8n:validate` checks the structure, and that no path reaches the draft without approval. `npm run n8n:run` runs it in a real local n8n.

<!-- n8n:start -->
It passed in n8n 2.50.18 on the example files, both approving and rejecting ([`results/n8n-run.json`](results/n8n-run.json)). For that run the Slack address pointed at a local stand-in. The Gmail step needs a Google login, so it was swapped for a stand-in too, and has not itself been run.
<!-- n8n:end -->

### MCP

`npm run mcp` starts a server with two read-only tools: `check_benefits_files` and `draft_message`, which takes the ids of findings a person has approved.

```json
{ "mcpServers": { "benefits-recon": { "command": "node", "args": ["/path/to/benefits-recon/src/mcp/server.ts"] } } }
```

## Rules are settings

Start dates, end dates, part-month billing, age limits and deduction schedules differ by plan, insurer and state. Each is a setting with a stated default in [`src/core/settings.ts`](src/core/settings.ts). They are not legal advice. The defaults lean on [45 CFR 147.102](https://www.law.cornell.edu/cfr/text/45/147.102) (small-group rates use age at issue or renewal, and charge for at most three children under 21), [147.116](https://www.law.cornell.edu/cfr/text/45/147.116) (waiting periods of at most 90 days), [147.120](https://www.law.cornell.edu/cfr/text/45/147.120) (children to age 26) and the [CMS default age curve](https://www.cms.gov/files/document/statespecificagecurvevariations021317pdf).

Without a rate sheet, it uses the most common price per tier and says so. If a column is missing, it lists the checks it couldn't run.

## What this doesn't do

- It hasn't been run on real client files. The check and the test companies come from the same project, so real files will hold surprises these don't.
- It sees one month. How long an error has run comes from dates in HR, not from earlier invoices, so the "since it began" total is an upper estimate.
- It compares tiers and prices, but doesn't notice someone billed for a different medical plan than the one they chose.
- It doesn't handle tobacco rates or cover priced by salary. State age curves have to be supplied.
- A catch-up deduction with no note looks the same as a wrong deduction, so it is flagged.

Independent project, not affiliated with Spine or any insurer, HR or payroll company. Built with Claude Code. The site uses [Atkinson Hyperlegible Next](docs/fonts/LICENSE.txt), a typeface drawn to keep similar letters and digits apart. MIT license.
