'use strict';
/**
 * Builds workflow/*.json (the importable n8n workflows) from workflow/code/*.js (the Code node sources)
 * and workflow/schema.json. Run: node scripts/build_workflow.js
 * The unit tests execute the very same code files, so what is tested is what is deployed.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const code = (f) => fs.readFileSync(path.join(root, 'workflow', 'code', f), 'utf8')
  .replace(/__SCHEMA_JSON__/g, JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'workflow', 'schema.json'), 'utf8'))));

const MAIN_ID = 'leadIntakeClaude01';
const ERR_ID = 'leadIntakeErrors01';
let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const cfgRef = (k) => `$('Config').first().json.${k}`;

function node(name, type, typeVersion, position, parameters, extra = {}) {
  return { parameters, id: uid(), name, type: `n8n-nodes-base.${type}`, typeVersion, position, ...extra };
}
const codeNode = (name, file, pos) => node(name, 'code', 2, pos, { jsCode: code(file) });
const ifNode = (name, pos, leftExpr, kind = 'boolean', op = 'true', right = '') => node(name, 'if', 2.2, pos, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: leftExpr, rightValue: right,
      operator: kind === 'boolean' ? { type: 'boolean', operation: op, singleValue: true } : { type, operation: op } }],
    combinator: 'and',
  },
  options: {},
});
const numLt = (name, pos, l, r) => {
  const nd = ifNode(name, pos, l);
  nd.parameters.conditions.conditions[0].rightValue = r;
  nd.parameters.conditions.conditions[0].operator = { type: 'number', operation: 'lt' };
  return nd;
};
const modeIsDemo = (name, pos) => {
  const nd = ifNode(name, pos, `={{ ${cfgRef('mode')} }}`);
  nd.parameters.conditions.conditions[0].rightValue = 'demo';
  nd.parameters.conditions.conditions[0].operator = { type: 'string', operation: 'equals' };
  return nd;
};
const respond = (name, pos, bodyExpr, code_) => node(name, 'respondToWebhook', 1.1, pos, {
  respondWith: 'json', responseBody: bodyExpr, options: { responseCode: code_ },
});
const setCfg = (pos, fields) => node('Config', 'set', 3.4, pos, {
  assignments: { assignments: Object.entries(fields).map(([name, value]) => ({
    id: uid(), name, value, type: typeof value === 'number' ? 'number' : 'string' })) },
  includeOtherFields: true, options: {},
});

const DEMO_CFG = {
  mode: 'demo',                                 // demo = local mock Sheets/Slack; production = real Google Sheets/Slack nodes
  llm_base_url: 'http://127.0.0.1:8787',        // production: https://api.anthropic.com
  llm_model: 'claude-sonnet-5-5',
  mock_base_url: 'http://127.0.0.1:8788',       // demo only
  sheet_doc_id: 'REPLACE_WITH_GOOGLE_SHEET_ID', // production only
  sheet_name: 'Leads',
  hot_channel: '#hot-leads',                    // production: Slack channel ID
  ops_channel: '#lead-ops',                     // production: Slack channel ID
  max_llm_attempts: 3,
  backoff_base_s: 1,                            // waits 1s, 2s (production: 2 gives 2s, 4s)
  dedupe_ttl_hours: 24,
  hot_min_confidence: 0.6,
};

const CRED_LLM = { httpHeaderAuth: { id: 'demoAnthropicKey', name: 'Anthropic API key (x-api-key)' } };
const CRED_SHEETS = { googleSheetsOAuth2Api: { id: 'demoSheetsPlaceholder', name: 'Google Sheets account (placeholder)' } };
const CRED_SLACK = { slackApi: { id: 'demoSlackPlaceholder', name: 'Slack account (placeholder)' } };

const slackMock = (name, pos, chExpr) => node(name, 'httpRequest', 4.2, pos, {
  method: 'POST', url: `={{ ${cfgRef('mock_base_url')} }}/slack`, sendBody: true, specifyBody: 'json',
  jsonBody: `={{ JSON.stringify({ channel: ${chExpr}, text: $json.alert ? $json.alert.text : $json.text }) }}`, options: { timeout: 10000 },
}, { retryOnFail: true, maxTries: 2, waitBetweenTries: 1000, onError: 'continueRegularOutput' });
const slackReal = (name, pos, chExpr, txtExpr) => node(name, 'slack', 2.3, pos, {
  select: 'channel', channelId: { __rl: true, mode: 'id', value: chExpr }, text: txtExpr, otherOptions: {},
}, { credentials: CRED_SLACK, retryOnFail: true, maxTries: 2, waitBetweenTries: 1000, onError: 'continueRegularOutput' });

// ------------------------------------------------------------------ main workflow
const nodes = [
  node('Webhook: lead form', 'webhook', 2, [0, 300], { httpMethod: 'POST', path: 'lead-intake', responseMode: 'responseNode', options: {} }, { webhookId: 'lead-intake-claude-0001' }),
  setCfg([220, 300], DEMO_CFG),
  codeNode('Validate and normalise', '01-validate-normalize.js', [440, 300]),
  ifNode('Valid input?', [660, 300], '={{ $json.valid }}'),
  respond('Respond 422 rejected', [880, 500], "={{ { status: 'rejected', errors: $json.errors } }}", 422),
  codeNode('Dedupe (idempotency key)', '02-dedupe.js', [880, 300]),
  ifNode('Duplicate?', [1100, 300], '={{ $json.is_duplicate }}'),
  respond('Respond duplicate', [1320, 500], "={{ { status: 'duplicate', lead_id: $json.lead_id, first_seen_at: $json.duplicate_of.first_seen_at } }}", 200),
  codeNode('Prepare LLM call', '03-prepare-llm.js', [1320, 300]),
  node('Call Claude (Messages API)', 'httpRequest', 4.2, [1540, 300], {
    method: 'POST', url: `={{ ${cfgRef('llm_base_url')} }}/v1/messages`,
    authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}', options: { timeout: 90000 },
  }, { credentials: CRED_LLM, onError: 'continueRegularOutput' }),
  codeNode('Parse and validate output', '04-parse-validate.js', [1760, 300]),
  ifNode('Output valid?', [1980, 300], '={{ $json.llm_ok }}'),
  numLt('Attempts left?', [1980, 520], '={{ $json.attempt }}', '={{ $json.max_attempts }}'),
  node('Backoff wait', 'wait', 1.1, [1760, 560], { resume: 'timeInterval', amount: '={{ $json.backoff_seconds }}', unit: 'seconds' }, { webhookId: 'lead-backoff-wait-0001' }),
  codeNode('Fallback (rule-based, flags review)', '05-fallback.js', [2200, 520]),
  codeNode('Build row and alert', '06-build-row.js', [2200, 300]),
  node('Row item', 'code', 2, [2420, 300], { jsCode: 'return [{ json: $input.first().json.row }];' }),
  modeIsDemo('Demo mode? (Sheets)', [2640, 300]),
  node('Sheets upsert (local mock)', 'httpRequest', 4.2, [2860, 220], {
    method: 'POST', url: `={{ ${cfgRef('mock_base_url')} }}/sheets/upsert`, sendBody: true, specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ key: $json.lead_id, row: $json }) }}', options: { timeout: 10000 },
  }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 1500, onError: 'continueErrorOutput' }),
  node('Google Sheets: append or update', 'googleSheets', 4.5, [2860, 400], {
    resource: 'sheet', operation: 'appendOrUpdate',
    documentId: { __rl: true, mode: 'id', value: `={{ ${cfgRef('sheet_doc_id')} }}` },
    sheetName: { __rl: true, mode: 'name', value: `={{ ${cfgRef('sheet_name')} }}` },
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: ['lead_id'], schema: [], attemptToConvertTypes: false, convertFieldsToString: false },
    options: {},
  }, { credentials: CRED_SHEETS, retryOnFail: true, maxTries: 3, waitBetweenTries: 1500, onError: 'continueErrorOutput' }),
  codeNode('Commit dedupe key', '07-commit-dedupe.js', [3100, 300]),
  ifNode('Alert needed?', [3320, 300], '={{ !!$json.alert }}'),
  modeIsDemo('Demo mode? (Slack)', [3540, 220]),
  slackMock('Slack alert (local mock)', [3760, 140], '$json.alert.channel'),
  slackReal('Slack: post alert', [3760, 320], '={{ $json.alert.channel }}', '={{ $json.alert.text }}'),
  respond('Respond 200 created', [3980, 300], "={{ $('Commit dedupe key').first().json.response }}", 200),
  codeNode('Release key, build recovery info', '08-release-and-fail.js', [3100, 560]),
  node('Stop and Error (triggers error workflow)', 'stopAndError', 1, [3320, 560], {
    errorMessage: "={{ 'Sheets write failed after retries: ' + $json.detail + ' | lead_id=' + $json.lead_id + ' | recovery_row=' + $json.recovery_row }}",
  }),
];

const link = (to, idx = 0) => ({ node: to, type: 'main', index: idx });
const c = {};
const wire = (from, outputs) => { c[from] = { main: outputs.map((o) => (Array.isArray(o) ? o : [o]).map((t) => link(t))) }; };
wire('Webhook: lead form', [['Config']]);
wire('Config', [['Validate and normalise']]);
wire('Validate and normalise', [['Valid input?']]);
wire('Valid input?', [['Dedupe (idempotency key)'], ['Respond 422 rejected']]);
wire('Dedupe (idempotency key)', [['Duplicate?']]);
wire('Duplicate?', [['Respond duplicate'], ['Prepare LLM call']]);
wire('Prepare LLM call', [['Call Claude (Messages API)']]);
wire('Call Claude (Messages API)', [['Parse and validate output']]);
wire('Parse and validate output', [['Output valid?']]);
wire('Output valid?', [['Build row and alert'], ['Attempts left?']]);
wire('Attempts left?', [['Backoff wait'], ['Fallback (rule-based, flags review)']]);
wire('Backoff wait', [['Prepare LLM call']]);
wire('Fallback (rule-based, flags review)', [['Build row and alert']]);
wire('Build row and alert', [['Row item']]);
wire('Row item', [['Demo mode? (Sheets)']]);
wire('Demo mode? (Sheets)', [['Sheets upsert (local mock)'], ['Google Sheets: append or update']]);
wire('Sheets upsert (local mock)', [['Commit dedupe key'], ['Release key, build recovery info']]);
wire('Google Sheets: append or update', [['Commit dedupe key'], ['Release key, build recovery info']]);
wire('Commit dedupe key', [['Alert needed?']]);
wire('Alert needed?', [['Demo mode? (Slack)'], ['Respond 200 created']]);
wire('Demo mode? (Slack)', [['Slack alert (local mock)'], ['Slack: post alert']]);
wire('Slack alert (local mock)', [['Respond 200 created']]);
wire('Slack: post alert', [['Respond 200 created']]);
wire('Release key, build recovery info', [['Stop and Error (triggers error workflow)']]);

const main = {
  id: MAIN_ID, name: 'Lead intake: validate, dedupe, Claude classify, Sheets, Slack', nodes, connections: c, active: false,
  settings: { executionOrder: 'v1', errorWorkflow: ERR_ID, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all', saveManualExecutions: true, timezone: 'UTC' },
  pinData: {}, tags: [], meta: { templateCredsSetupCompleted: false }, versionId: '00000000-0000-4000-8000-0000000000a1',
};

// ------------------------------------------------------------------ error workflow
n = 1000;
const errNodes = [
  node('Error Trigger', 'errorTrigger', 1, [0, 200], {}),
  setCfg([220, 200], { mode: 'demo', mock_base_url: 'http://127.0.0.1:8788', ops_channel: '#lead-ops' }),
  codeNode('Format alert', '09-error-format.js', [440, 200]),
  modeIsDemo('Demo mode?', [660, 200]),
  slackMock('Slack error alert (local mock)', [880, 120], '$json.channel'),
  slackReal('Slack: post error alert', [880, 300], '={{ $json.channel }}', '={{ $json.text }}'),
];
const ec = {};
const w2 = (from, outputs) => { ec[from] = { main: outputs.map((o) => o.map((t) => link(t))) }; };
w2('Error Trigger', [['Config']]);
w2('Config', [['Format alert']]);
w2('Format alert', [['Demo mode?']]);
w2('Demo mode?', [['Slack error alert (local mock)'], ['Slack: post error alert']]);
const errWf = {
  id: ERR_ID, name: 'Lead intake: error handler', nodes: errNodes, connections: ec, active: false,
  settings: { executionOrder: 'v1', timezone: 'UTC' }, pinData: {}, tags: [], meta: { templateCredsSetupCompleted: false },
  versionId: '00000000-0000-4000-8000-0000000000b1',
};

fs.writeFileSync(path.join(root, 'workflow', 'lead-intake.workflow.json'), JSON.stringify(main, null, 2) + '\n');
fs.writeFileSync(path.join(root, 'workflow', 'error-handler.workflow.json'), JSON.stringify(errWf, null, 2) + '\n');
fs.mkdirSync(path.join(root, 'workflow', 'credentials'), { recursive: true });
fs.writeFileSync(path.join(root, 'workflow', 'credentials', 'demo-credentials.json'), JSON.stringify([{
  id: 'demoAnthropicKey', name: 'Anthropic API key (x-api-key)', type: 'httpHeaderAuth',
  data: { name: 'x-api-key', value: 'demo-placeholder-not-a-real-key' },
}, {
  // Placeholders so n8n lets you activate the workflow in demo mode (it validates that every node has a credential).
  // They are never used while Config.mode = demo. Replace them with real credentials for production.
  id: 'demoSheetsPlaceholder', name: 'Google Sheets account (placeholder)', type: 'googleSheetsOAuth2Api',
  data: { clientId: 'placeholder', clientSecret: 'placeholder', sheetsAccessType: 'full' },
}, {
  id: 'demoSlackPlaceholder', name: 'Slack account (placeholder)', type: 'slackApi',
  data: { accessToken: 'xoxb-placeholder-not-a-real-token' },
}], null, 2) + '\n');
console.log('built', main.nodes.length, 'nodes +', errWf.nodes.length, 'nodes');
