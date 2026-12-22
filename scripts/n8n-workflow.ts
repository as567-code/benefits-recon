/** Builds n8n/benefits-recon.workflow.json from the engine source, so the workflow always runs the same code as the tests. */
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;

export interface Node { id: string; name: string; type: string; typeVersion: number; position: [number, number]; parameters: Record<string, unknown>; [k: string]: unknown }
export interface Workflow { name: string; nodes: Node[]; connections: Record<string, { main: { node: string; type: 'main'; index: number }[][] }>; settings: Record<string, unknown>; pinData: object; active: boolean }

/** Just what n8n/check.js uses, assigned by hand: n8n's sandbox blocks Object.defineProperty, which a normal bundle needs for its exports. */
export function engineBundle(): string {
  const names = ['readFile', 'missingFields', 'guessSettings', 'runCheck', 'usd', 'prettyMonth', 'body', 'OWNER_LABEL'].join(', ');
  const text = buildSync({
    stdin: { contents: `import { ${names} } from './src/core/index.ts';\nengine.api = { ${names} };`, resolveDir: root, loader: 'ts' },
    bundle: true, format: 'iife', target: 'es2022', write: false, legalComments: 'none',
  }).outputFiles[0].text;
  // n8n wraps the node's code in a function. A leading "use strict" would apply to all of it and leave `this`, and so `this.helpers`, undefined.
  return `const engine = {};\n${text.replace(/^"use strict";\n/, '')}const BenefitsRecon = engine.api;`;
}

const slack = (name: string, position: [number, number], text: string): Node => ({
  id: name.toLowerCase().replace(/[^a-z]+/g, '-'), name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position,
  parameters: { method: 'POST', url: "={{ $('Settings').first().json.slackWebhookUrl }}", sendBody: true, specifyBody: 'json', jsonBody: `={{ JSON.stringify({ text: ${text}, unfurl_links: false }) }}`, options: { response: { response: { responseFormat: 'text' } } } },
});

const yes = (left: string, right: string | number, type: 'string' | 'number', operation: string) => ({
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, combinator: 'and', conditions: [{ id: 'c1', leftValue: left, rightValue: right, operator: { type, operation } }] }, options: {},
});

const note = (id: string, position: [number, number], width: number, height: number, content: string): Node => ({ id, name: id, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position, parameters: { width, height, content } });

export function buildWorkflow(): Workflow {
  const code = (file: string) => readFileSync(`${root}n8n/${file}`, 'utf8');
  const example = JSON.parse(readFileSync(`${root}examples/settings.json`, 'utf8'));
  const nodes: Node[] = [
    { id: 'files', name: 'New files arrive', type: 'n8n-nodes-base.webhook', typeVersion: 2.1, position: [0, 0], webhookId: 'benefits-recon-files', parameters: { httpMethod: 'POST', path: 'benefits-recon', authentication: 'headerAuth', responseMode: 'onReceived', options: {} } },
    { id: 'settings', name: 'Settings', type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [220, 0], parameters: { mode: 'manual', includeOtherFields: true, include: 'all', assignments: { assignments: [
      { id: 's1', name: 'slackWebhookUrl', type: 'string', value: 'https://hooks.slack.com/services/REPLACE/WITH/YOURS' },
      { id: 's2', name: 'insurerEmail', type: 'string', value: 'billing@insurer.example' },
      { id: 's3', name: 'client', type: 'string', value: JSON.stringify(example) },
    ] }, options: { stripBinary: false } } },
    { id: 'check', name: 'Run the check', type: 'n8n-nodes-base.code', typeVersion: 2, position: [440, 0], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `${engineBundle()}\n${code('check.js')}` } },
    { id: 'any', name: 'Anything to review?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [660, 0], parameters: yes('={{ $json.count }}', 0, 'number', 'gt') },
    slack('Post summary to Slack', [880, -100], "$json.title + '\\n\\n' + $json.summary + ($json.questions ? '\\n\\n' + $json.questions : '') + '\\n\\n<' + $execution.resumeFormUrl + '|Review: approve or reject>'"),
    slack('Post all clear', [880, 160], "$json.slackClient + ', ' + $json.month + ': the three files agree.'"),
    { id: 'wait', name: 'Wait for a person', type: 'n8n-nodes-base.wait', typeVersion: 1.1, position: [1100, -100], webhookId: 'benefits-recon-review', parameters: {
      resume: 'form', formTitle: 'Review benefits findings', formDescription: "={{ $('Run the check').first().json.title }}. Nothing goes to the insurer unless you approve, and then only as a draft.",
      formFields: { values: [
        { fieldLabel: 'Decision', fieldType: 'dropdown', fieldOptions: { values: [{ option: 'Reject' }, { option: 'Approve' }] }, requiredField: true },
        { fieldLabel: 'Leave out (numbers)', placeholder: 'e.g. 3, 7' },
        { fieldLabel: 'Your name', requiredField: true },
      ] }, options: {}, limitWaitTime: true, limitType: 'afterTimeInterval', resumeAmount: 7, resumeUnit: 'days' } },
    { id: 'approved', name: 'Approved?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [1320, -100], parameters: yes("={{ $json.Decision }}", 'Approve', 'string', 'equals') },
    { id: 'write', name: 'Write the messages', type: 'n8n-nodes-base.code', typeVersion: 2, position: [1540, -200], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: code('draft.js') } },
    { id: 'has-insurer', name: 'Any for the insurer?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [1760, -200], parameters: yes('={{ $json.insurerCount }}', 0, 'number', 'gt') },
    { id: 'draft', name: 'Create Gmail draft', type: 'n8n-nodes-base.gmail', typeVersion: 2.1, position: [1980, -300], webhookId: 'benefits-recon-gmail', parameters: { resource: 'draft', operation: 'create', subject: '={{ $json.subject }}', emailType: 'text', message: '={{ $json.body }}', options: { sendTo: "={{ $('Settings').first().json.insurerEmail }}" } } },
    slack('Post outcome to Slack', [2200, -200], "'Approved by ' + $('Write the messages').first().json.approvedBy + '. ' + ($('Write the messages').first().json.insurerCount ? 'The insurer email is in Gmail drafts, not sent.' : 'Nothing was needed from the insurer.') + ($('Write the messages').first().json.internal ? '\\n\\n' + $('Write the messages').first().json.internal : '')"),
    slack('Post rejection to Slack', [1540, 40], "($json['Your name'] ? 'Rejected by ' + $json['Your name'].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : 'No answer in 7 days') + '. Nothing was drafted.'"),
    note('Start here', [-60, -420], 460, 300, '## Benefits reconciliation\nPOST three CSVs as form fields `invoice`, `hr` and `payroll`.\n\n1. In **Settings**: add your Slack webhook URL, the insurer address, and the client settings (rates and rules).\n2. In **Create Gmail draft**: pick your Gmail credential.\n3. In **New files arrive**: create a Header Auth credential. The workflow will not accept files without that header.\n\nTo watch a Drive folder instead, replace the first node and pass the three files on as binary fields with the same names.'),
    note('Nothing is sent', [1060, -420], 420, 200, '## A person decides\nThe Slack link opens a form. Opening it does nothing; only submitting **Approve** goes on. After 7 days with no answer it stops. The last step makes a **draft**: there is no send step in this workflow.'),
  ];
  const link = (...targets: (string | null)[]) => ({ main: targets.map((t) => (t ? [{ node: t, type: 'main' as const, index: 0 }] : [])) });
  return {
    name: 'Benefits reconciliation', nodes, active: false, pinData: {},
    // Employee data should not pile up in n8n's execution history.
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none', saveExecutionProgress: false, saveManualExecutions: false },
    connections: {
      'New files arrive': link('Settings'), Settings: link('Run the check'), 'Run the check': link('Anything to review?'),
      'Anything to review?': link('Post summary to Slack', 'Post all clear'), 'Post summary to Slack': link('Wait for a person'), 'Wait for a person': link('Approved?'),
      'Approved?': link('Write the messages', 'Post rejection to Slack'), 'Write the messages': link('Any for the insurer?'),
      'Any for the insurer?': link('Create Gmail draft', 'Post outcome to Slack'), 'Create Gmail draft': link('Post outcome to Slack'),
    },
  };
}
